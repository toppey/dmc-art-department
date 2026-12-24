#!/usr/bin/env python3
"""
Art Department Studio Management Web App Server
Zero external dependencies (Python 3 standard library + SQLite).
Accessible from Mac browser (localhost) and iPhone on the same Wi-Fi LAN.
"""

import hashlib
import hmac
import io
import json
import mimetypes
import os
import re
import shutil
import socket
import subprocess
import sys
import time
import uuid
import zipfile
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from database import (
    ATTACHMENTS_DIR,
    ATTACHMENTS_PAGES_DIR,
    BASE_DIR,
    DATA_DIR,
    DATA_ROOT,
    DB_PATH,
    LOGO_UPLOADS_DIR,
    UPLOADS_DIR,
    calc_project_financials,
    calc_timeline_summary,
    fiscal_year_dates,
    get_connection,
    hash_password,
    init_db,
    now_iso,
    verify_password_hash,
)

STATIC_DIR = BASE_DIR / "static"
PDF_RENDER_BIN = BASE_DIR / "pdf_render"
MAX_UPLOAD_BYTES = 25 * 1024 * 1024  # 25 MB per receipt/attachment
MAX_RESTORE_BYTES = 150 * 1024 * 1024  # 150 MB for full backup zip
SESSION_COOKIE_NAME = "artdept_session"
SESSION_TTL_SECONDS = 30 * 24 * 3600  # 30 days
PRIVATE_SETTING_KEYS = {"auth_secret", "auth_password_hash", "auth_password_custom"}

ALLOWED_EXTENSIONS = {
    ".jpg", ".jpeg", ".png", ".gif", ".webp", ".heic", ".heif", ".svg", ".pdf"
}


def get_lan_ip() -> str:
    """Detect local LAN IP for opening the webapp from iPhone on the same Wi-Fi."""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(0.3)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        if ip and not ip.startswith("127."):
            return ip
    except Exception:
        pass
    # Fallback for macOS local Wi-Fi (works even without internet)
    import subprocess
    for iface in ("en0", "en1"):
        try:
            out = subprocess.check_output(
                ["ipconfig", "getifaddr", iface], stderr=subprocess.DEVNULL, timeout=1
            ).decode("utf-8").strip()
            if out and not out.startswith("127."):
                return out
        except Exception:
            continue
    try:
        return socket.gethostbyname(socket.gethostname())
    except Exception:
        return "127.0.0.1"


def rows_to_dicts(rows) -> list[dict]:
    return [dict(r) for r in rows]


def get_settings_dict(conn, include_private: bool = False) -> dict:
    rows = conn.execute("SELECT key, value FROM settings").fetchall()
    result = {r["key"]: r["value"] for r in rows}
    if not include_private:
        for k in PRIVATE_SETTING_KEYS:
            result.pop(k, None)
    return result


def get_auth_secret(conn) -> str:
    env_sec = os.environ.get("SESSION_SECRET", "").strip()
    if env_sec:
        return env_sec
    row = conn.execute("SELECT value FROM settings WHERE key = 'auth_secret'").fetchone()
    return row["value"] if row else "fallback-art-dept-secret"


def verify_login_password(conn, candidate: str) -> bool:
    if not candidate:
        return False
    settings = get_settings_dict(conn, include_private=True)
    env_pw = os.environ.get("APP_PASSWORD", "").strip()
    if env_pw and settings.get("auth_password_custom") != "1":
        return hmac.compare_digest(candidate, env_pw)
    stored_hash = settings.get("auth_password_hash", "")
    if stored_hash:
        return verify_password_hash(candidate, stored_hash)
    return False


def create_session_token(secret: str) -> str:
    exp = int(time.time()) + SESSION_TTL_SECONDS
    payload = str(exp)
    sig = hmac.new(secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{payload}.{sig}"


def is_valid_session_token(secret: str, token: str) -> bool:
    if not token or "." not in token:
        return False
    payload, sig = token.split(".", 1)
    if not payload.isdigit():
        return False
    if int(payload) < int(time.time()):
        return False
    expected = hmac.new(secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig, expected)


def generate_next_codes(conn, fiscal_year_be: int) -> tuple[str, str]:
    prefix = f"ART-{fiscal_year_be}-"
    rows = conn.execute(
        "SELECT code FROM projects WHERE code LIKE ?", (f"{prefix}%",)
    ).fetchall()
    max_num = 0
    for r in rows:
        m = re.search(r"(\d+)$", r["code"])
        if m:
            max_num = max(max_num, int(m.group(1)))
    next_num = max_num + 1
    return f"ART-{fiscal_year_be}-{next_num:03d}", f"QT-{fiscal_year_be}-{next_num:03d}"


def ensure_attachment_pages(att: dict) -> list[str]:
    """Return list of image URLs representing every page of an attachment (macOS PDFKit or Linux pdftoppm)."""
    mime = (att.get("mime_type") or "").lower()
    name = (att.get("stored_name") or "").lower()
    is_pdf = "pdf" in mime or name.endswith(".pdf")
    if not is_pdf:
        return [f"/uploads/attachments/{att['stored_name']}"]

    out_dir = ATTACHMENTS_PAGES_DIR / f"att_{att['id']}"
    pdf_path = ATTACHMENTS_DIR / att["stored_name"]

    def list_rendered():
        return sorted(
            out_dir.glob("page_*.png"),
            key=lambda p: int(re.search(r"(\d+)", p.stem).group(1)) if re.search(r"(\d+)", p.stem) else 0,
        ) if out_dir.exists() else []

    existing = list_rendered()

    if not existing and pdf_path.exists():
        out_dir.mkdir(parents=True, exist_ok=True)
        # 1. Try native macOS PDFKit binary on macOS
        if sys.platform == "darwin" and PDF_RENDER_BIN.exists():
            try:
                subprocess.run(
                    [str(PDF_RENDER_BIN), str(pdf_path), str(out_dir)],
                    capture_output=True,
                    timeout=20,
                    check=False,
                )
                existing = list_rendered()
            except Exception:
                existing = []

        # 2. Cross-platform fallback: pdftoppm (poppler-utils on Linux Docker / Cloud)
        if not existing:
            pdftoppm = shutil.which("pdftoppm")
            if pdftoppm:
                try:
                    subprocess.run(
                        [pdftoppm, "-png", "-r", "150", str(pdf_path), str(out_dir / "rawpage")],
                        capture_output=True,
                        timeout=30,
                        check=False,
                    )
                    raw_pages = sorted(
                        out_dir.glob("rawpage-*.png"),
                        key=lambda p: int(re.search(r"(\d+)$", p.stem).group(1)) if re.search(r"(\d+)$", p.stem) else 0,
                    )
                    for idx, rp in enumerate(raw_pages, start=1):
                        rp.rename(out_dir / f"page_{idx}.png")
                    existing = list_rendered()
                except Exception:
                    existing = []

    return [f"/uploads/attachment_pages/att_{att['id']}/{p.name}" for p in existing]


def build_project_summary(conn, project_row) -> dict:
    p = dict(project_row)
    pid = p["id"]
    b_items = rows_to_dicts(
        conn.execute(
            "SELECT * FROM budget_items WHERE project_id = ? ORDER BY sort_order, id",
            (pid,),
        ).fetchall()
    )
    tasks = rows_to_dicts(
        conn.execute(
            "SELECT * FROM timeline_tasks WHERE project_id = ? ORDER BY sort_order, start_date, id",
            (pid,),
        ).fetchall()
    )
    expenses = rows_to_dicts(
        conn.execute(
            "SELECT * FROM expenses WHERE project_id = ? ORDER BY expense_date DESC, id DESC",
            (pid,),
        ).fetchall()
    )
    receipt_count = conn.execute(
        "SELECT COUNT(*) FROM receipts WHERE project_id = ?", (pid,)
    ).fetchone()[0]
    attachment_count = conn.execute(
        "SELECT COUNT(*) FROM quotation_attachments WHERE project_id = ?", (pid,)
    ).fetchone()[0]
    pending_receipt_count = sum(1 for e in expenses if e.get("receipt_status") == "pending")

    p["financials"] = calc_project_financials(p, b_items, expenses)
    p["timeline_summary"] = calc_timeline_summary(tasks)
    p["receipt_count"] = receipt_count
    p["pending_receipt_count"] = pending_receipt_count
    p["attachment_count"] = attachment_count
    p["budget_item_count"] = len(b_items)
    p["expense_count"] = len(expenses)
    return p


def build_project_detail(conn, project_id: int) -> dict | None:
    row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    if not row:
        return None
    p = dict(row)
    b_items = rows_to_dicts(
        conn.execute(
            "SELECT * FROM budget_items WHERE project_id = ? ORDER BY sort_order, id",
            (project_id,),
        ).fetchall()
    )
    tasks = rows_to_dicts(
        conn.execute(
            "SELECT * FROM timeline_tasks WHERE project_id = ? ORDER BY sort_order, start_date, id",
            (project_id,),
        ).fetchall()
    )
    expenses = rows_to_dicts(
        conn.execute(
            "SELECT * FROM expenses WHERE project_id = ? ORDER BY expense_date DESC, id DESC",
            (project_id,),
        ).fetchall()
    )
    receipts = rows_to_dicts(
        conn.execute(
            "SELECT * FROM receipts WHERE project_id = ? ORDER BY uploaded_at DESC, id DESC",
            (project_id,),
        ).fetchall()
    )
    for r in receipts:
        r["url"] = f"/uploads/receipts/{r['stored_name']}"

    # Attach receipts to each expense for convenience
    rec_by_exp: dict[int, list[dict]] = {}
    for r in receipts:
        eid = r.get("expense_id")
        if eid is not None:
            rec_by_exp.setdefault(eid, []).append(r)
    for e in expenses:
        e["receipts"] = rec_by_exp.get(e["id"], [])

    attachments = rows_to_dicts(
        conn.execute(
            "SELECT * FROM quotation_attachments WHERE project_id = ? ORDER BY sort_order ASC, id ASC",
            (project_id,),
        ).fetchall()
    )
    for a in attachments:
        a["attachment_type"] = a.get("attachment_type") or "item"
        a["url"] = f"/uploads/attachments/{a['stored_name']}"
        a["pages"] = ensure_attachment_pages(a)

    p["budget_items"] = b_items
    p["timeline_tasks"] = tasks
    p["expenses"] = expenses
    p["receipts"] = receipts
    p["quotation_attachments"] = attachments
    p["pending_receipt_count"] = sum(1 for e in expenses if e.get("receipt_status") == "pending")
    p["financials"] = calc_project_financials(p, b_items, expenses)
    p["timeline_summary"] = calc_timeline_summary(tasks)
    return p


def build_dashboard(conn, fiscal_year_be: int | None) -> dict:
    fiscal_years = rows_to_dicts(
        conn.execute("SELECT * FROM fiscal_years ORDER BY year_be DESC").fetchall()
    )
    if not fiscal_years:
        return {
            "selected_fiscal_year": None,
            "fiscal_years": [],
            "projects": [],
            "dashboard": {},
        }

    available_years = [fy["year_be"] for fy in fiscal_years]
    if fiscal_year_be not in available_years:
        from datetime import datetime
        current_be = datetime.now().year + 543
        fiscal_year_be = current_be if current_be in available_years else available_years[0]

    fy_obj = next(fy for fy in fiscal_years if fy["year_be"] == fiscal_year_be)
    proj_rows = conn.execute(
        "SELECT * FROM projects WHERE fiscal_year_be = ? ORDER BY created_at DESC, id DESC",
        (fiscal_year_be,),
    ).fetchall()
    projects = [build_project_summary(conn, r) for r in proj_rows]

    allocated = float(fy_obj["allocated_budget"] or 0)
    total_proposed = round(sum(p["financials"]["proposed_total"] for p in projects), 2)
    total_actual = round(sum(p["financials"]["actual_total"] for p in projects), 2)
    remaining_from_allocated = round(allocated - total_actual, 2)
    unallocated_ceiling = round(allocated - total_proposed, 2)
    remaining_from_proposed = round(total_proposed - total_actual, 2)

    by_work_type: dict[str, dict] = {}
    by_status: dict[str, int] = {}
    by_category: dict[str, dict] = {}

    for p in projects:
        wt = p["work_type"]
        entry = by_work_type.setdefault(wt, {"work_type": wt, "count": 0, "proposed": 0.0, "actual": 0.0})
        entry["count"] += 1
        entry["proposed"] = round(entry["proposed"] + p["financials"]["proposed_total"], 2)
        entry["actual"] = round(entry["actual"] + p["financials"]["actual_total"], 2)

        st = p["status"]
        by_status[st] = by_status.get(st, 0) + 1

        for cs in p["financials"]["category_summary"]:
            c = cs["category"]
            ce = by_category.setdefault(c, {"category": c, "proposed": 0.0, "actual": 0.0})
            ce["proposed"] = round(ce["proposed"] + cs["proposed"], 2)
            ce["actual"] = round(ce["actual"] + cs["actual"], 2)

    dashboard = {
        "fiscal_year": fy_obj,
        "allocated_budget": allocated,
        "total_proposed": total_proposed,
        "total_actual": total_actual,
        "remaining_from_allocated": remaining_from_allocated,
        "unallocated_ceiling": unallocated_ceiling,
        "remaining_from_proposed": remaining_from_proposed,
        "proposed_pct_of_allocated": round((total_proposed / allocated) * 100, 1) if allocated > 0 else 0.0,
        "actual_pct_of_allocated": round((total_actual / allocated) * 100, 1) if allocated > 0 else 0.0,
        "actual_pct_of_proposed": round((total_actual / total_proposed) * 100, 1) if total_proposed > 0 else 0.0,
        "project_count": len(projects),
        "total_pending_receipts": sum(int(p.get("pending_receipt_count") or 0) for p in projects),
        "by_status": by_status,
        "by_work_type": list(by_work_type.values()),
        "by_category": list(by_category.values()),
    }

    return {
        "selected_fiscal_year": fiscal_year_be,
        "fiscal_years": fiscal_years,
        "projects": projects,
        "dashboard": dashboard,
    }


class ArtDeptHandler(BaseHTTPRequestHandler):
    server_version = "ArtDeptStudioServer/1.0"

    def log_message(self, format: str, *args) -> None:
        # Clean concise server log
        sys.stdout.write(f"[{self.log_date_time_string()}] {self.address_string()} - {format % args}\n")
        sys.stdout.flush()

    def _send_json(self, data: dict | list, status: int = 200, extra_headers: list[tuple[str, str]] | None = None) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for hk, hv in extra_headers or []:
            self.send_header(hk, hv)
        self.end_headers()
        self.wfile.write(body)

    def _send_error_json(self, message: str, status: int = 400) -> None:
        self._send_json({"error": message}, status=status)

    def _is_https(self) -> bool:
        proto = (self.headers.get("X-Forwarded-Proto") or "").lower()
        return proto == "https"

    def _get_session_cookie(self) -> str:
        raw_cookie = self.headers.get("Cookie", "")
        if not raw_cookie:
            return ""
        c = SimpleCookie()
        try:
            c.load(raw_cookie)
        except Exception:
            return ""
        morsel = c.get(SESSION_COOKIE_NAME)
        return morsel.value if morsel else ""

    def _is_authenticated(self) -> bool:
        token = self._get_session_cookie()
        if not token:
            return False
        conn = get_connection()
        try:
            secret = get_auth_secret(conn)
            return is_valid_session_token(secret, token)
        finally:
            conn.close()

    def _require_auth(self) -> bool:
        if self._is_authenticated():
            return True
        self._send_json({"error": "กรุณาเข้าสู่ระบบก่อนใช้งาน", "auth_required": True}, status=401)
        return False

    def _build_session_cookie_header(self, token: str, clear: bool = False) -> tuple[str, str]:
        parts = [f"{SESSION_COOKIE_NAME}={'' if clear else token}", "Path=/", "HttpOnly", "SameSite=Lax"]
        if clear:
            parts.append("Max-Age=0")
        else:
            parts.append(f"Max-Age={SESSION_TTL_SECONDS}")
        if self._is_https():
            parts.append("Secure")
        return ("Set-Cookie", "; ".join(parts))

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _serve_file(self, file_path: Path, cache_control: str = "no-cache") -> None:
        if not file_path.exists() or not file_path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        mime, _ = mimetypes.guess_type(str(file_path))
        if not mime:
            if file_path.suffix.lower() == ".svg":
                mime = "image/svg+xml"
            elif file_path.suffix.lower() == ".webp":
                mime = "image/webp"
            elif file_path.suffix.lower() in {".heic", ".heif"}:
                mime = "image/heic"
            else:
                mime = "application/octet-stream"
        data = file_path.read_bytes()
        self.send_response(HTTPStatus.OK)
        if mime.startswith("text/") or mime in {"application/javascript", "application/json"}:
            self.send_header("Content-Type", f"{mime}; charset=utf-8")
        else:
            self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache_control)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        try:
            # Public health check for Render / Railway
            if path == "/healthz":
                self._send_json({"ok": True})
                return

            # Public auth status check
            if path == "/api/auth/status":
                conn = get_connection()
                try:
                    settings = get_settings_dict(conn)
                    secret = get_auth_secret(conn)
                    authed = is_valid_session_token(secret, self._get_session_cookie())
                    logo_url = settings.get("org_logo") or "/logo.png"
                    if not authed and logo_url.startswith("/uploads/"):
                        logo_url = "/logo.png"
                    self._send_json({
                        "authenticated": authed,
                        "org_name": settings.get("org_name", "แผนกศิลปกรรม"),
                        "org_subtitle": settings.get("org_subtitle", "(Art Department)"),
                        "org_logo": logo_url,
                    })
                finally:
                    conn.close()
                return

            # Auth guard for all protected API and upload routes
            if path.startswith("/api/") or path.startswith("/uploads/"):
                if not self._require_auth():
                    return

            # Uploaded receipts
            if path.startswith("/uploads/receipts/"):
                rel = unquote(path[len("/uploads/receipts/"):])
                safe_name = os.path.basename(rel)
                target = (UPLOADS_DIR / safe_name).resolve()
                if target.parent != UPLOADS_DIR.resolve():
                    self.send_error(HTTPStatus.FORBIDDEN)
                    return
                self._serve_file(target, cache_control="public, max-age=86400")
                return

            # Uploaded custom logos
            if path.startswith("/uploads/logos/"):
                rel = unquote(path[len("/uploads/logos/"):])
                safe_name = os.path.basename(rel)
                target = (LOGO_UPLOADS_DIR / safe_name).resolve()
                if target.parent != LOGO_UPLOADS_DIR.resolve():
                    self.send_error(HTTPStatus.FORBIDDEN)
                    return
                self._serve_file(target, cache_control="public, max-age=86400")
                return

            # Uploaded quotation attachments (PDF drawings, specs, images)
            if path.startswith("/uploads/attachments/"):
                rel = unquote(path[len("/uploads/attachments/"):])
                safe_name = os.path.basename(rel)
                target = (ATTACHMENTS_DIR / safe_name).resolve()
                if target.parent != ATTACHMENTS_DIR.resolve():
                    self.send_error(HTTPStatus.FORBIDDEN)
                    return
                self._serve_file(target, cache_control="public, max-age=86400")
                return

            # Rendered PDF attachment pages (PNG)
            m_pg = re.fullmatch(r"/uploads/attachment_pages/(att_\d+)/(page_\d+\.png)", path)
            if m_pg:
                folder, fname = m_pg.group(1), m_pg.group(2)
                target = (ATTACHMENTS_PAGES_DIR / folder / fname).resolve()
                if not str(target).startswith(str(ATTACHMENTS_PAGES_DIR.resolve())):
                    self.send_error(HTTPStatus.FORBIDDEN)
                    return
                self._serve_file(target, cache_control="public, max-age=86400")
                return

            # API routes
            if path == "/api/bootstrap":
                fy_param = qs.get("fiscal_year", [None])[0]
                fy_int = int(fy_param) if fy_param and fy_param.isdigit() else None
                conn = get_connection()
                try:
                    data = build_dashboard(conn, fy_int)
                    data["settings"] = get_settings_dict(conn)
                    data["catalog"] = rows_to_dicts(
                        conn.execute("SELECT * FROM price_catalog ORDER BY category ASC, item_name ASC").fetchall()
                    )
                    port = self.server.server_port
                    lan_ip = get_lan_ip()
                    data["network"] = {
                        "lan_ip": lan_ip,
                        "port": port,
                        "lan_url": f"http://{lan_ip}:{port}",
                        "local_url": f"http://localhost:{port}",
                    }
                    self._send_json(data)
                finally:
                    conn.close()
                return

            if path == "/api/catalog":
                conn = get_connection()
                try:
                    rows = conn.execute(
                        "SELECT * FROM price_catalog ORDER BY category ASC, item_name ASC"
                    ).fetchall()
                    self._send_json(rows_to_dicts(rows))
                finally:
                    conn.close()
                return

            if path == "/api/settings":
                conn = get_connection()
                try:
                    self._send_json(get_settings_dict(conn))
                finally:
                    conn.close()
                return

            if path == "/api/fiscal-years":
                conn = get_connection()
                try:
                    rows = conn.execute("SELECT * FROM fiscal_years ORDER BY year_be DESC").fetchall()
                    self._send_json(rows_to_dicts(rows))
                finally:
                    conn.close()
                return

            if path == "/api/projects":
                fy_param = qs.get("fiscal_year", [None])[0]
                conn = get_connection()
                try:
                    if fy_param and fy_param.isdigit():
                        rows = conn.execute(
                            "SELECT * FROM projects WHERE fiscal_year_be = ? ORDER BY created_at DESC, id DESC",
                            (int(fy_param),),
                        ).fetchall()
                    else:
                        rows = conn.execute(
                            "SELECT * FROM projects ORDER BY fiscal_year_be DESC, created_at DESC"
                        ).fetchall()
                    self._send_json([build_project_summary(conn, r) for r in rows])
                finally:
                    conn.close()
                return

            m = re.fullmatch(r"/api/projects/(\d+)", path)
            if m:
                pid = int(m.group(1))
                conn = get_connection()
                try:
                    detail = build_project_detail(conn, pid)
                    if not detail:
                        self._send_error_json("ไม่พบโครงการที่ต้องการ", 404)
                        return
                    self._send_json(detail)
                finally:
                    conn.close()
                return

            if path == "/api/export":
                conn = get_connection()
                try:
                    export_data = {
                        "exported_at": now_iso(),
                        "settings": get_settings_dict(conn),
                        "fiscal_years": rows_to_dicts(conn.execute("SELECT * FROM fiscal_years ORDER BY year_be DESC").fetchall()),
                        "catalog": rows_to_dicts(conn.execute("SELECT * FROM price_catalog ORDER BY category ASC, item_name ASC").fetchall()),
                        "projects": [
                            build_project_detail(conn, r["id"])
                            for r in conn.execute("SELECT id FROM projects ORDER BY fiscal_year_be DESC, id ASC").fetchall()
                        ],
                    }
                    body = json.dumps(export_data, ensure_ascii=False, indent=2).encode("utf-8")
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Disposition", 'attachment; filename="art_department_backup.json"')
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                finally:
                    conn.close()
                return

            # Full ZIP backup (SQLite DB + all receipts, logos, and PDF attachments)
            if path == "/api/backup-zip":
                buf = io.BytesIO()
                with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
                    if DB_PATH.exists():
                        zf.write(DB_PATH, arcname="data/art_department.db")
                    uploads_root = DATA_ROOT / "uploads"
                    if uploads_root.exists():
                        for fp in uploads_root.rglob("*"):
                            if fp.is_file():
                                rel_arc = Path("uploads") / fp.relative_to(uploads_root)
                                zf.write(fp, arcname=str(rel_arc))
                body = buf.getvalue()
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "application/zip")
                self.send_header("Content-Disposition", 'attachment; filename="dmc_art_department_full_backup.zip"')
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            # Static files (SPA)
            if path == "/" or path == "":
                self._serve_file(STATIC_DIR / "index.html")
                return

            safe_rel = path.lstrip("/")
            static_target = (STATIC_DIR / safe_rel).resolve()
            if str(static_target).startswith(str(STATIC_DIR.resolve())) and static_target.is_file():
                self._serve_file(static_target)
                return

            # Fallback to index.html for client-side navigation
            if not path.startswith("/api/"):
                self._serve_file(STATIC_DIR / "index.html")
                return

            self._send_error_json("API endpoint not found", 404)
        except Exception as exc:
            self._send_error_json(f"Server error: {exc}", 500)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        try:
            # Public Auth endpoints
            if path == "/api/auth/login":
                payload = self._read_json_body()
                password = str(payload.get("password") or "")
                conn = get_connection()
                try:
                    if not verify_login_password(conn, password):
                        self._send_error_json("รหัสผ่านไม่ถูกต้อง กรุณาลองใหม่", 401)
                        return
                    token = create_session_token(get_auth_secret(conn))
                    self._send_json(
                        {"ok": True},
                        status=200,
                        extra_headers=[self._build_session_cookie_header(token)],
                    )
                finally:
                    conn.close()
                return

            if path == "/api/auth/logout":
                self._send_json(
                    {"ok": True},
                    status=200,
                    extra_headers=[self._build_session_cookie_header("", clear=True)],
                )
                return

            # Auth guard for all remaining POST endpoints
            if not self._require_auth():
                return

            if path == "/api/auth/change-password":
                payload = self._read_json_body()
                current_pw = str(payload.get("current_password") or "")
                new_pw = str(payload.get("new_password") or "").strip()
                if len(new_pw) < 4:
                    self._send_error_json("รหัสผ่านใหม่ต้องมีอย่างน้อย 4 ตัวอักษร", 400)
                    return
                conn = get_connection()
                try:
                    if not verify_login_password(conn, current_pw):
                        self._send_error_json("รหัสผ่านเดิมไม่ถูกต้อง", 400)
                        return
                    conn.execute(
                        "INSERT INTO settings (key, value) VALUES ('auth_password_hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                        (hash_password(new_pw),),
                    )
                    conn.execute(
                        "INSERT INTO settings (key, value) VALUES ('auth_password_custom', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
                    )
                    conn.commit()
                    token = create_session_token(get_auth_secret(conn))
                    self._send_json(
                        {"ok": True},
                        status=200,
                        extra_headers=[self._build_session_cookie_header(token)],
                    )
                finally:
                    conn.close()
                return

            # Full ZIP restore (for migrating Mac data -> Cloud or restoring backups)
            if path == "/api/restore-zip":
                length = int(self.headers.get("Content-Length", "0") or "0")
                if length <= 0 or length > MAX_RESTORE_BYTES:
                    self._send_error_json("ไฟล์สำรองไม่ถูกต้องหรือมีขนาดเกิน 150 MB", 400)
                    return
                raw_zip = self.rfile.read(length)
                try:
                    with zipfile.ZipFile(io.BytesIO(raw_zip), "r") as zf:
                        names = zf.namelist()
                        if "data/art_department.db" not in names:
                            self._send_error_json("ไฟล์ ZIP นี้ไม่ใช่ไฟล์สำรองข้อมูลของระบบ (ไม่พบ data/art_department.db)", 400)
                            return
                        # Preserve current auth credentials so user isn't unexpectedly locked out
                        cur_conn = get_connection()
                        try:
                            cur_priv = {
                                r["key"]: r["value"]
                                for r in cur_conn.execute(
                                    "SELECT key, value FROM settings WHERE key IN ('auth_secret', 'auth_password_hash', 'auth_password_custom')"
                                ).fetchall()
                            }
                        finally:
                            cur_conn.close()

                        for member in zf.infolist():
                            if member.is_dir():
                                continue
                            norm = Path(member.filename)
                            if norm.is_absolute() or ".." in norm.parts:
                                continue
                            if norm.parts[0] not in {"data", "uploads"}:
                                continue
                            dest = (DATA_ROOT / norm).resolve()
                            if not str(dest).startswith(str(DATA_ROOT.resolve())):
                                continue
                            dest.parent.mkdir(parents=True, exist_ok=True)
                            dest.write_bytes(zf.read(member))

                        init_db()
                        # Keep session working cleanly with preserved auth secret
                        if cur_priv:
                            rc = get_connection()
                            try:
                                for pk, pv in cur_priv.items():
                                    rc.execute(
                                        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                                        (pk, pv),
                                    )
                                rc.commit()
                            finally:
                                rc.close()
                    self._send_json({"ok": True})
                except zipfile.BadZipFile:
                    self._send_error_json("ไฟล์ที่อัปโหลดไม่ใช่ไฟล์ ZIP ที่ถูกต้อง", 400)
                return

            # Receipt file upload (raw binary body + X-Filename header)
            m_rec = re.fullmatch(r"/api/projects/(\d+)/receipts", path)
            if m_rec:
                pid = int(m_rec.group(1))
                length = int(self.headers.get("Content-Length", "0") or "0")
                if length <= 0:
                    self._send_error_json("ไม่พบข้อมูลไฟล์ที่อัปโหลด", 400)
                    return
                if length > MAX_UPLOAD_BYTES:
                    self._send_error_json("ไฟล์มีขนาดใหญ่เกิน 25 MB", 413)
                    return

                raw_filename = unquote(self.headers.get("X-Filename", "receipt.jpg"))
                orig_name = os.path.basename(raw_filename) or "receipt.jpg"
                ext = Path(orig_name).suffix.lower()
                mime_type = (self.headers.get("Content-Type") or "application/octet-stream").split(";")[0].strip()

                if not ext:
                    guessed_ext = mimetypes.guess_extension(mime_type) or ".jpg"
                    ext = guessed_ext
                    orig_name = f"{orig_name}{ext}"

                if ext not in ALLOWED_EXTENSIONS:
                    self._send_error_json("รองรับเฉพาะไฟล์รูปภาพ (JPG, PNG, WebP, HEIC) และ PDF เท่านั้น", 400)
                    return

                expense_id_str = qs.get("expense_id", [None])[0]
                expense_id = int(expense_id_str) if expense_id_str and expense_id_str.isdigit() else None

                file_bytes = self.rfile.read(length)
                stored_name = f"p{pid}_{uuid.uuid4().hex[:12]}{ext}"
                target = UPLOADS_DIR / stored_name
                target.write_bytes(file_bytes)

                conn = get_connection()
                try:
                    cur = conn.execute(
                        """
                        INSERT INTO receipts (project_id, expense_id, original_name, stored_name, mime_type, file_size, uploaded_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        (pid, expense_id, orig_name, stored_name, mime_type, len(file_bytes), now_iso()),
                    )
                    if expense_id is not None:
                        conn.execute(
                            "UPDATE expenses SET receipt_status = 'attached' WHERE id = ? AND receipt_status = 'pending'",
                            (expense_id,),
                        )
                    conn.commit()
                    rec = dict(conn.execute("SELECT * FROM receipts WHERE id = ?", (cur.lastrowid,)).fetchone())
                    rec["url"] = f"/uploads/receipts/{rec['stored_name']}"
                    self._send_json(rec, 201)
                finally:
                    conn.close()
                return

            # Upload quotation attachment (PDF/images: drawings, equipment specs)
            m_att = re.fullmatch(r"/api/projects/(\d+)/attachments", path)
            if m_att:
                pid = int(m_att.group(1))
                length = int(self.headers.get("Content-Length", "0") or "0")
                if length <= 0:
                    self._send_error_json("ไม่พบข้อมูลไฟล์ที่อัปโหลด", 400)
                    return
                if length > MAX_UPLOAD_BYTES:
                    self._send_error_json("ไฟล์มีขนาดใหญ่เกิน 25 MB", 413)
                    return

                raw_filename = unquote(self.headers.get("X-Filename", "document.pdf"))
                orig_name = os.path.basename(raw_filename) or "document.pdf"
                title = unquote(self.headers.get("X-Title", "")).strip() or orig_name
                att_type = (self.headers.get("X-Attachment-Type", "item") or "item").strip().lower()
                if att_type not in {"design", "item"}:
                    att_type = "item"
                raw_bi = (self.headers.get("X-Budget-Item-Id", "") or "").strip()
                budget_item_id = int(raw_bi) if raw_bi.isdigit() and att_type != "design" else None
                ext = Path(orig_name).suffix.lower()
                mime_type = (self.headers.get("Content-Type") or "application/octet-stream").split(";")[0].strip()

                if not ext:
                    ext = mimetypes.guess_extension(mime_type) or ".pdf"
                    orig_name = f"{orig_name}{ext}"

                if ext not in ALLOWED_EXTENSIONS:
                    self._send_error_json("รองรับเฉพาะไฟล์ PDF และรูปภาพ (JPG, PNG, WebP, HEIC) เท่านั้น", 400)
                    return

                file_bytes = self.rfile.read(length)
                stored_name = f"att_p{pid}_{uuid.uuid4().hex[:12]}{ext}"
                (ATTACHMENTS_DIR / stored_name).write_bytes(file_bytes)

                conn = get_connection()
                try:
                    max_sort = conn.execute(
                        "SELECT COALESCE(MAX(sort_order), 0) FROM quotation_attachments WHERE project_id = ?",
                        (pid,),
                    ).fetchone()[0]
                    cur = conn.execute(
                        """
                        INSERT INTO quotation_attachments (
                            project_id, title, original_name, stored_name, mime_type, file_size,
                            uploaded_at, attachment_type, budget_item_id, sort_order
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            pid,
                            title,
                            orig_name,
                            stored_name,
                            mime_type,
                            len(file_bytes),
                            now_iso(),
                            att_type,
                            budget_item_id,
                            max_sort + 1,
                        ),
                    )
                    conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now_iso(), pid))
                    conn.commit()
                    row = dict(conn.execute("SELECT * FROM quotation_attachments WHERE id = ?", (cur.lastrowid,)).fetchone())
                    row["url"] = f"/uploads/attachments/{row['stored_name']}"
                    row["pages"] = ensure_attachment_pages(row)
                    self._send_json(row, 201)
                finally:
                    conn.close()
                return

            # Upload custom logo
            if path == "/api/settings/logo":
                length = int(self.headers.get("Content-Length", "0") or "0")
                if length <= 0 or length > 10 * 1024 * 1024:
                    self._send_error_json("ไฟล์โลโก้ต้องมีขนาดไม่เกิน 10 MB", 400)
                    return
                raw_filename = unquote(self.headers.get("X-Filename", "logo.png"))
                orig_name = os.path.basename(raw_filename) or "logo.png"
                ext = Path(orig_name).suffix.lower() or ".png"
                if ext not in {".png", ".jpg", ".jpeg", ".webp", ".svg", ".gif"}:
                    self._send_error_json("รองรับเฉพาะไฟล์รูปภาพ PNG, JPG, WebP, SVG เท่านั้น", 400)
                    return
                file_bytes = self.rfile.read(length)
                stored_name = f"logo_{uuid.uuid4().hex[:10]}{ext}"
                (LOGO_UPLOADS_DIR / stored_name).write_bytes(file_bytes)
                logo_url = f"/uploads/logos/{stored_name}"
                conn = get_connection()
                try:
                    conn.execute(
                        "INSERT INTO settings (key, value) VALUES ('org_logo', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                        (logo_url,),
                    )
                    conn.commit()
                    self._send_json({"org_logo": logo_url}, 201)
                finally:
                    conn.close()
                return

            payload = self._read_json_body()

            # Create catalog reference item
            if path == "/api/catalog":
                item_name = (payload.get("item_name") or "").strip()
                if not item_name:
                    self._send_error_json("กรุณาระบุชื่อวัสดุ/รายการ", 400)
                    return
                conn = get_connection()
                try:
                    cur = conn.execute(
                        """
                        INSERT INTO price_catalog (category, item_name, spec_notes, unit, reference_price, supplier, reference_url, price_note, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            payload.get("category") or "101",
                            item_name,
                            payload.get("spec_notes") or "",
                            payload.get("unit") or "ชุด",
                            float(payload.get("reference_price") or 0),
                            payload.get("supplier") or "",
                            (payload.get("reference_url") or "").strip(),
                            (payload.get("price_note") or "").strip(),
                            now_iso(),
                        ),
                    )
                    conn.commit()
                    row = dict(conn.execute("SELECT * FROM price_catalog WHERE id = ?", (cur.lastrowid,)).fetchone())
                    self._send_json(row, 201)
                finally:
                    conn.close()
                return

            # Create fiscal year
            if path == "/api/fiscal-years":
                year_be = int(payload.get("year_be", 0))
                if year_be < 2500 or year_be > 2700:
                    self._send_error_json("กรุณาระบุปีงบประมาณ พ.ศ. ที่ถูกต้อง (เช่น 2570)", 400)
                    return
                s_date, e_date = fiscal_year_dates(year_be)
                allocated = float(payload.get("allocated_budget") or 0)
                notes = payload.get("notes") or f"งบประมาณประจำปี {year_be} (1 ม.ค. {year_be} – 31 ธ.ค. {year_be})"
                conn = get_connection()
                try:
                    conn.execute(
                        """
                        INSERT INTO fiscal_years (year_be, label, start_date, end_date, allocated_budget, notes)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (year_be, f"ปีงบประมาณ {year_be}", s_date, e_date, allocated, notes),
                    )
                    conn.commit()
                    row = dict(conn.execute("SELECT * FROM fiscal_years WHERE year_be = ?", (year_be,)).fetchone())
                    self._send_json(row, 201)
                except Exception as exc:
                    self._send_error_json(f"ไม่สามารถเพิ่มปีงบประมาณได้ (อาจมีอยู่แล้ว): {exc}", 400)
                finally:
                    conn.close()
                return

            # Create project
            if path == "/api/projects":
                name = (payload.get("name") or "").strip()
                if not name:
                    self._send_error_json("กรุณาระบุชื่อโครงการ", 400)
                    return
                fy = int(payload.get("fiscal_year_be") or 2570)
                conn = get_connection()
                try:
                    # Ensure fiscal year exists
                    fy_row = conn.execute("SELECT * FROM fiscal_years WHERE year_be = ?", (fy,)).fetchone()
                    if not fy_row:
                        s_d, e_d = fiscal_year_dates(fy)
                        conn.execute(
                            "INSERT INTO fiscal_years (year_be, label, start_date, end_date, allocated_budget, notes) VALUES (?, ?, ?, ?, ?, ?)",
                            (fy, f"ปีงบประมาณ {fy}", s_d, e_d, 0, ""),
                        )

                    settings = get_settings_dict(conn)
                    auto_code, auto_qt = generate_next_codes(conn, fy)
                    code = (payload.get("code") or auto_code).strip()
                    qt_no = (payload.get("quotation_no") or auto_qt).strip()
                    ts = now_iso()
                    today_str = ts[:10]

                    cur = conn.execute(
                        """
                        INSERT INTO projects (
                            code, fiscal_year_be, name, work_type, studio_location, program_name,
                            owner_name, status, start_date, end_date, description, objective,
                            quotation_no, quotation_date, quotation_valid_days, quotation_client,
                            quotation_preparer, quotation_reviewer, quotation_approver, quotation_notes,
                            discount_amount, vat_enabled, vat_rate, contingency_percent, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            code,
                            fy,
                            name,
                            payload.get("work_type") or "set_fabrication",
                            payload.get("studio_location") or "",
                            payload.get("program_name") or "",
                            payload.get("owner_name") or "",
                            payload.get("status") or "draft",
                            payload.get("start_date") or today_str,
                            payload.get("end_date") or today_str,
                            payload.get("description") or "",
                            payload.get("objective") or "",
                            qt_no,
                            payload.get("quotation_date") or today_str,
                            int(payload.get("quotation_valid_days") or 30),
                            payload.get("quotation_client") or payload.get("program_name") or "",
                            payload.get("quotation_preparer") or settings.get("default_preparer") or "กุณฑล สีสาม",
                            payload.get("quotation_reviewer") or "",
                            payload.get("quotation_approver") or settings.get("default_approver") or "พระอนรรฆ สุขชโย",
                            payload.get("quotation_notes") or "",
                            float(payload.get("discount_amount") or 0),
                            0,
                            0.0,
                            float(payload.get("contingency_percent") or 0),
                            ts,
                            ts,
                        ),
                    )
                    conn.commit()
                    detail = build_project_detail(conn, cur.lastrowid)
                    self._send_json(detail, 201)
                finally:
                    conn.close()
                return

            # Add budget item
            m_bi = re.fullmatch(r"/api/projects/(\d+)/budget-items", path)
            if m_bi:
                pid = int(m_bi.group(1))
                item_name = (payload.get("item_name") or "").strip()
                if not item_name:
                    self._send_error_json("กรุณาระบุชื่อรายการ", 400)
                    return
                conn = get_connection()
                try:
                    max_sort = conn.execute(
                        "SELECT COALESCE(MAX(sort_order), 0) FROM budget_items WHERE project_id = ?",
                        (pid,),
                    ).fetchone()[0]
                    cur = conn.execute(
                        """
                        INSERT INTO budget_items (project_id, sort_order, category, item_name, spec_notes, quantity, unit, unit_price, shipping_cost)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            pid,
                            int(payload.get("sort_order") or max_sort + 1),
                            payload.get("category") or "101",
                            item_name,
                            payload.get("spec_notes") or "",
                            float(payload.get("quantity") or 1),
                            payload.get("unit") or "ชุด",
                            float(payload.get("unit_price") or 0),
                            float(payload.get("shipping_cost") or 0),
                        ),
                    )
                    conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now_iso(), pid))
                    conn.commit()
                    row = dict(conn.execute("SELECT * FROM budget_items WHERE id = ?", (cur.lastrowid,)).fetchone())
                    self._send_json(row, 201)
                finally:
                    conn.close()
                return

            # Add timeline task
            m_task = re.fullmatch(r"/api/projects/(\d+)/tasks", path)
            if m_task:
                pid = int(m_task.group(1))
                title = (payload.get("title") or "").strip()
                if not title:
                    self._send_error_json("กรุณาระบุชื่องาน/ขั้นตอน", 400)
                    return
                today_str = now_iso()[:10]
                start_d = payload.get("start_date") or today_str
                end_d = payload.get("end_date") or start_d
                progress = max(0, min(100, int(payload.get("progress") or 0)))
                status = payload.get("status") or ("done" if progress >= 100 else "pending")
                if status == "done":
                    progress = 100

                conn = get_connection()
                try:
                    max_sort = conn.execute(
                        "SELECT COALESCE(MAX(sort_order), 0) FROM timeline_tasks WHERE project_id = ?",
                        (pid,),
                    ).fetchone()[0]
                    cur = conn.execute(
                        """
                        INSERT INTO timeline_tasks (project_id, sort_order, title, phase, assignee, start_date, end_date, progress, status, notes)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            pid,
                            int(payload.get("sort_order") or max_sort + 1),
                            title,
                            payload.get("phase") or "fabrication",
                            payload.get("assignee") or "",
                            start_d,
                            end_d,
                            progress,
                            status,
                            payload.get("notes") or "",
                        ),
                    )
                    conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now_iso(), pid))
                    conn.commit()
                    row = dict(conn.execute("SELECT * FROM timeline_tasks WHERE id = ?", (cur.lastrowid,)).fetchone())
                    self._send_json(row, 201)
                finally:
                    conn.close()
                return

            # Add expense
            m_exp = re.fullmatch(r"/api/projects/(\d+)/expenses", path)
            if m_exp:
                pid = int(m_exp.group(1))
                desc = (payload.get("description") or "").strip()
                if not desc:
                    self._send_error_json("กรุณาระบุรายละเอียดค่าใช้จ่าย", 400)
                    return
                ts = now_iso()
                conn = get_connection()
                try:
                    cur = conn.execute(
                        """
                        INSERT INTO expenses (project_id, expense_date, category, description, vendor, receipt_no, amount, payment_method, payer_name, receipt_status, notes, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            pid,
                            payload.get("expense_date") or ts[:10],
                            payload.get("category") or "101",
                            desc,
                            payload.get("vendor") or "",
                            payload.get("receipt_no") or "",
                            float(payload.get("amount") or 0),
                            payload.get("payment_method") or "transfer",
                            payload.get("payer_name") or "",
                            payload.get("receipt_status") or "pending",
                            payload.get("notes") or "",
                            ts,
                        ),
                    )
                    conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (ts, pid))
                    conn.commit()
                    row = dict(conn.execute("SELECT * FROM expenses WHERE id = ?", (cur.lastrowid,)).fetchone())
                    row["receipts"] = []
                    self._send_json(row, 201)
                finally:
                    conn.close()
                return

            self._send_error_json("POST endpoint not found", 404)
        except Exception as exc:
            self._send_error_json(f"Server error: {exc}", 500)

    def do_PUT(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        try:
            if not self._require_auth():
                return
            payload = self._read_json_body()

            # Update catalog item
            m_cat = re.fullmatch(r"/api/catalog/(\d+)", path)
            if m_cat:
                cid = int(m_cat.group(1))
                conn = get_connection()
                try:
                    row = conn.execute("SELECT * FROM price_catalog WHERE id = ?", (cid,)).fetchone()
                    if not row:
                        self._send_error_json("ไม่พบรายการในคลังราคากลาง", 404)
                        return
                    conn.execute(
                        """
                        UPDATE price_catalog
                        SET category = ?, item_name = ?, spec_notes = ?, unit = ?, reference_price = ?, supplier = ?, reference_url = ?, price_note = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (
                            payload.get("category", row["category"]),
                            payload.get("item_name", row["item_name"]),
                            payload.get("spec_notes", row["spec_notes"]),
                            payload.get("unit", row["unit"]),
                            float(payload.get("reference_price", row["reference_price"])),
                            payload.get("supplier", row["supplier"]),
                            (payload.get("reference_url", row["reference_url"] or "") or "").strip(),
                            (payload.get("price_note", row["price_note"] or "") or "").strip(),
                            now_iso(),
                            cid,
                        ),
                    )
                    conn.commit()
                    updated = dict(conn.execute("SELECT * FROM price_catalog WHERE id = ?", (cid,)).fetchone())
                    self._send_json(updated)
                finally:
                    conn.close()
                return

            # Update settings
            if path == "/api/settings":
                conn = get_connection()
                try:
                    for k, v in payload.items():
                        if str(k) in PRIVATE_SETTING_KEYS:
                            continue
                        conn.execute(
                            "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                            (str(k), str(v)),
                        )
                    conn.commit()
                    self._send_json(get_settings_dict(conn))
                finally:
                    conn.close()
                return

            # Update fiscal year
            m_fy = re.fullmatch(r"/api/fiscal-years/(\d+)", path)
            if m_fy:
                year_be = int(m_fy.group(1))
                conn = get_connection()
                try:
                    row = conn.execute("SELECT * FROM fiscal_years WHERE year_be = ?", (year_be,)).fetchone()
                    if not row:
                        self._send_error_json("ไม่พบปีงบประมาณนี้", 404)
                        return
                    allocated = float(payload.get("allocated_budget", row["allocated_budget"]))
                    notes = payload.get("notes", row["notes"])
                    conn.execute(
                        "UPDATE fiscal_years SET allocated_budget = ?, notes = ? WHERE year_be = ?",
                        (allocated, notes, year_be),
                    )
                    conn.commit()
                    updated = dict(conn.execute("SELECT * FROM fiscal_years WHERE year_be = ?", (year_be,)).fetchone())
                    self._send_json(updated)
                finally:
                    conn.close()
                return

            # Update project (info or quotation metadata)
            m_proj = re.fullmatch(r"/api/projects/(\d+)", path)
            if m_proj:
                pid = int(m_proj.group(1))
                allowed = {
                    "code", "fiscal_year_be", "name", "work_type", "studio_location",
                    "program_name", "owner_name", "status", "start_date", "end_date",
                    "description", "objective", "quotation_no", "quotation_date",
                    "quotation_valid_days", "quotation_client", "quotation_preparer",
                    "quotation_reviewer", "quotation_approver", "quotation_notes",
                    "discount_amount", "shipping_cost", "vat_enabled", "vat_rate", "contingency_percent",
                }
                updates = []
                params = []
                for k, v in payload.items():
                    if k in allowed:
                        if k == "vat_enabled":
                            v = 1 if v else 0
                        updates.append(f"{k} = ?")
                        params.append(v)
                if not updates:
                    self._send_error_json("ไม่มีข้อมูลที่ต้องการแก้ไข", 400)
                    return
                updates.append("updated_at = ?")
                params.append(now_iso())
                params.append(pid)

                conn = get_connection()
                try:
                    conn.execute(f"UPDATE projects SET {', '.join(updates)} WHERE id = ?", params)
                    conn.commit()
                    detail = build_project_detail(conn, pid)
                    if not detail:
                        self._send_error_json("ไม่พบโครงการ", 404)
                        return
                    self._send_json(detail)
                finally:
                    conn.close()
                return

            # Reorder budget items
            m_bi_re = re.fullmatch(r"/api/projects/(\d+)/budget-items/reorder", path)
            if m_bi_re:
                pid = int(m_bi_re.group(1))
                ids = [int(x) for x in (payload.get("ids") or []) if str(x).isdigit()]
                conn = get_connection()
                try:
                    for idx, bid in enumerate(ids, start=1):
                        conn.execute(
                            "UPDATE budget_items SET sort_order = ? WHERE id = ? AND project_id = ?",
                            (idx, bid, pid),
                        )
                    conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now_iso(), pid))
                    conn.commit()
                    self._send_json({"ok": True})
                finally:
                    conn.close()
                return

            # Reorder quotation attachments
            m_att_re = re.fullmatch(r"/api/projects/(\d+)/attachments/reorder", path)
            if m_att_re:
                pid = int(m_att_re.group(1))
                ids = [int(x) for x in (payload.get("ids") or []) if str(x).isdigit()]
                conn = get_connection()
                try:
                    for idx, aid in enumerate(ids, start=1):
                        conn.execute(
                            "UPDATE quotation_attachments SET sort_order = ? WHERE id = ? AND project_id = ?",
                            (idx, aid, pid),
                        )
                    conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now_iso(), pid))
                    conn.commit()
                    self._send_json({"ok": True})
                finally:
                    conn.close()
                return

            # Update attachment metadata (title, attachment_type, budget_item_id, sort_order)
            m_att_u = re.fullmatch(r"/api/attachments/(\d+)", path)
            if m_att_u:
                aid = int(m_att_u.group(1))
                conn = get_connection()
                try:
                    row = conn.execute("SELECT * FROM quotation_attachments WHERE id = ?", (aid,)).fetchone()
                    if not row:
                        self._send_error_json("ไม่พบเอกสารแนบ", 404)
                        return
                    att_type = payload.get("attachment_type", row["attachment_type"] or "item")
                    if att_type not in {"design", "item"}:
                        att_type = "item"
                    if "budget_item_id" in payload:
                        raw_bid = payload.get("budget_item_id")
                        bid_val = int(raw_bid) if raw_bid not in (None, "", 0, "0") and att_type != "design" else None
                    else:
                        bid_val = None if att_type == "design" else row["budget_item_id"]
                    conn.execute(
                        """
                        UPDATE quotation_attachments
                        SET title = ?, attachment_type = ?, budget_item_id = ?, sort_order = ?
                        WHERE id = ?
                        """,
                        (
                            (payload.get("title", row["title"]) or "").strip() or row["original_name"],
                            att_type,
                            bid_val,
                            int(payload.get("sort_order", row["sort_order"] or 0)),
                            aid,
                        ),
                    )
                    conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now_iso(), row["project_id"]))
                    conn.commit()
                    updated = dict(conn.execute("SELECT * FROM quotation_attachments WHERE id = ?", (aid,)).fetchone())
                    updated["url"] = f"/uploads/attachments/{updated['stored_name']}"
                    updated["pages"] = ensure_attachment_pages(updated)
                    self._send_json(updated)
                finally:
                    conn.close()
                return

            # Update budget item
            m_bi = re.fullmatch(r"/api/budget-items/(\d+)", path)
            if m_bi:
                bid = int(m_bi.group(1))
                conn = get_connection()
                try:
                    row = conn.execute("SELECT * FROM budget_items WHERE id = ?", (bid,)).fetchone()
                    if not row:
                        self._send_error_json("ไม่พบรายการงบประมาณ", 404)
                        return
                    conn.execute(
                        """
                        UPDATE budget_items
                        SET category = ?, item_name = ?, spec_notes = ?, quantity = ?, unit = ?, unit_price = ?, shipping_cost = ?
                        WHERE id = ?
                        """,
                        (
                            payload.get("category", row["category"]),
                            payload.get("item_name", row["item_name"]),
                            payload.get("spec_notes", row["spec_notes"]),
                            float(payload.get("quantity", row["quantity"])),
                            payload.get("unit", row["unit"]),
                            float(payload.get("unit_price", row["unit_price"])),
                            float(payload.get("shipping_cost", row["shipping_cost"])),
                            bid,
                        ),
                    )
                    conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now_iso(), row["project_id"]))
                    conn.commit()
                    updated = dict(conn.execute("SELECT * FROM budget_items WHERE id = ?", (bid,)).fetchone())
                    self._send_json(updated)
                finally:
                    conn.close()
                return

            # Update timeline task
            m_task = re.fullmatch(r"/api/tasks/(\d+)", path)
            if m_task:
                tid = int(m_task.group(1))
                conn = get_connection()
                try:
                    row = conn.execute("SELECT * FROM timeline_tasks WHERE id = ?", (tid,)).fetchone()
                    if not row:
                        self._send_error_json("ไม่พบขั้นตอนงาน", 404)
                        return
                    progress = max(0, min(100, int(payload.get("progress", row["progress"]))))
                    status = payload.get("status", row["status"])
                    if "status" in payload and status == "done" and "progress" not in payload:
                        progress = 100
                    elif "progress" in payload and progress == 100 and "status" not in payload:
                        status = "done"
                    elif "progress" in payload and 0 < progress < 100 and row["status"] in ("pending", "done") and "status" not in payload:
                        status = "in_progress"

                    conn.execute(
                        """
                        UPDATE timeline_tasks
                        SET title = ?, phase = ?, assignee = ?, start_date = ?, end_date = ?, progress = ?, status = ?, notes = ?
                        WHERE id = ?
                        """,
                        (
                            payload.get("title", row["title"]),
                            payload.get("phase", row["phase"]),
                            payload.get("assignee", row["assignee"]),
                            payload.get("start_date", row["start_date"]),
                            payload.get("end_date", row["end_date"]),
                            progress,
                            status,
                            payload.get("notes", row["notes"]),
                            tid,
                        ),
                    )
                    conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now_iso(), row["project_id"]))
                    conn.commit()
                    updated = dict(conn.execute("SELECT * FROM timeline_tasks WHERE id = ?", (tid,)).fetchone())
                    self._send_json(updated)
                finally:
                    conn.close()
                return

            # Update expense
            m_exp = re.fullmatch(r"/api/expenses/(\d+)", path)
            if m_exp:
                eid = int(m_exp.group(1))
                conn = get_connection()
                try:
                    row = conn.execute("SELECT * FROM expenses WHERE id = ?", (eid,)).fetchone()
                    if not row:
                        self._send_error_json("ไม่พบรายการเบิกจ่าย", 404)
                        return
                    conn.execute(
                        """
                        UPDATE expenses
                        SET expense_date = ?, category = ?, description = ?, vendor = ?, receipt_no = ?, amount = ?, payment_method = ?, payer_name = ?, receipt_status = ?, notes = ?
                        WHERE id = ?
                        """,
                        (
                            payload.get("expense_date", row["expense_date"]),
                            payload.get("category", row["category"]),
                            payload.get("description", row["description"]),
                            payload.get("vendor", row["vendor"]),
                            payload.get("receipt_no", row["receipt_no"]),
                            float(payload.get("amount", row["amount"])),
                            payload.get("payment_method", row["payment_method"]),
                            payload.get("payer_name", row["payer_name"]),
                            payload.get("receipt_status", row["receipt_status"]),
                            payload.get("notes", row["notes"]),
                            eid,
                        ),
                    )
                    conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now_iso(), row["project_id"]))
                    conn.commit()
                    updated = dict(conn.execute("SELECT * FROM expenses WHERE id = ?", (eid,)).fetchone())
                    self._send_json(updated)
                finally:
                    conn.close()
                return

            self._send_error_json("PUT endpoint not found", 404)
        except Exception as exc:
            self._send_error_json(f"Server error: {exc}", 500)

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        try:
            if not self._require_auth():
                return
            # Delete project (and clean up receipt files on disk)
            m_proj = re.fullmatch(r"/api/projects/(\d+)", path)
            if m_proj:
                pid = int(m_proj.group(1))
                conn = get_connection()
                try:
                    rec_rows = conn.execute("SELECT stored_name FROM receipts WHERE project_id = ?", (pid,)).fetchall()
                    att_rows = conn.execute("SELECT id, stored_name FROM quotation_attachments WHERE project_id = ?", (pid,)).fetchall()
                    conn.execute("DELETE FROM projects WHERE id = ?", (pid,))
                    conn.commit()
                    for r in rec_rows:
                        f = UPLOADS_DIR / r["stored_name"]
                        if f.exists() and not r["stored_name"].startswith("sample_"):
                            f.unlink(missing_ok=True)
                    for a in att_rows:
                        f = ATTACHMENTS_DIR / a["stored_name"]
                        if f.exists():
                            f.unlink(missing_ok=True)
                        pg_dir = ATTACHMENTS_PAGES_DIR / f"att_{a['id']}"
                        if pg_dir.exists():
                            shutil.rmtree(pg_dir, ignore_errors=True)
                    self._send_json({"ok": True})
                finally:
                    conn.close()
                return

            # Delete budget item
            m_bi = re.fullmatch(r"/api/budget-items/(\d+)", path)
            if m_bi:
                bid = int(m_bi.group(1))
                conn = get_connection()
                try:
                    conn.execute("UPDATE quotation_attachments SET budget_item_id = NULL WHERE budget_item_id = ?", (bid,))
                    conn.execute("DELETE FROM budget_items WHERE id = ?", (bid,))
                    conn.commit()
                    self._send_json({"ok": True})
                finally:
                    conn.close()
                return

            # Delete timeline task
            m_task = re.fullmatch(r"/api/tasks/(\d+)", path)
            if m_task:
                tid = int(m_task.group(1))
                conn = get_connection()
                try:
                    conn.execute("DELETE FROM timeline_tasks WHERE id = ?", (tid,))
                    conn.commit()
                    self._send_json({"ok": True})
                finally:
                    conn.close()
                return

            # Delete expense (and linked receipt files)
            m_exp = re.fullmatch(r"/api/expenses/(\d+)", path)
            if m_exp:
                eid = int(m_exp.group(1))
                conn = get_connection()
                try:
                    rec_rows = conn.execute("SELECT stored_name FROM receipts WHERE expense_id = ?", (eid,)).fetchall()
                    conn.execute("DELETE FROM expenses WHERE id = ?", (eid,))
                    conn.commit()
                    for r in rec_rows:
                        f = UPLOADS_DIR / r["stored_name"]
                        if f.exists() and not r["stored_name"].startswith("sample_"):
                            f.unlink(missing_ok=True)
                    self._send_json({"ok": True})
                finally:
                    conn.close()
                return

            # Delete single receipt
            m_rec = re.fullmatch(r"/api/receipts/(\d+)", path)
            if m_rec:
                rid = int(m_rec.group(1))
                conn = get_connection()
                try:
                    row = conn.execute("SELECT stored_name FROM receipts WHERE id = ?", (rid,)).fetchone()
                    if row:
                        conn.execute("DELETE FROM receipts WHERE id = ?", (rid,))
                        conn.commit()
                        f = UPLOADS_DIR / row["stored_name"]
                        if f.exists():
                            f.unlink(missing_ok=True)
                    self._send_json({"ok": True})
                finally:
                    conn.close()
                return

            # Delete quotation attachment
            m_att = re.fullmatch(r"/api/attachments/(\d+)", path)
            if m_att:
                aid = int(m_att.group(1))
                conn = get_connection()
                try:
                    row = conn.execute("SELECT stored_name FROM quotation_attachments WHERE id = ?", (aid,)).fetchone()
                    if row:
                        conn.execute("DELETE FROM quotation_attachments WHERE id = ?", (aid,))
                        conn.commit()
                        f = ATTACHMENTS_DIR / row["stored_name"]
                        if f.exists():
                            f.unlink(missing_ok=True)
                        pg_dir = ATTACHMENTS_PAGES_DIR / f"att_{aid}"
                        if pg_dir.exists():
                            shutil.rmtree(pg_dir, ignore_errors=True)
                    self._send_json({"ok": True})
                finally:
                    conn.close()
                return

            # Delete catalog item
            m_cat = re.fullmatch(r"/api/catalog/(\d+)", path)
            if m_cat:
                cid = int(m_cat.group(1))
                conn = get_connection()
                try:
                    conn.execute("DELETE FROM price_catalog WHERE id = ?", (cid,))
                    conn.commit()
                    self._send_json({"ok": True})
                finally:
                    conn.close()
                return

            self._send_error_json("DELETE endpoint not found", 404)
        except Exception as exc:
            self._send_error_json(f"Server error: {exc}", 500)


def main() -> None:
    init_db()
    port = int(os.environ.get("PORT", "8080"))
    host = os.environ.get("HOST", "0.0.0.0")
    lan_ip = get_lan_ip()

    server = ThreadingHTTPServer((host, port), ArtDeptHandler)
    print("=" * 64)
    print("  Art Department Studio Manager - Server Started")
    print("=" * 64)
    print(f"  Mac Browser : http://localhost:{port}")
    print(f"  iPhone (LAN): http://{lan_ip}:{port}")
    print("  (กด Ctrl+C เพื่อหยุดเซิร์ฟเวอร์)")
    print("=" * 64)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping server...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
