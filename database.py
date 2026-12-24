import hashlib
import hmac
import os
import secrets
import sqlite3
from datetime import datetime
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DATA_ROOT = Path(os.environ.get("DATA_ROOT") or BASE_DIR).resolve()
DATA_DIR = DATA_ROOT / "data"
UPLOADS_DIR = DATA_ROOT / "uploads" / "receipts"
LOGO_UPLOADS_DIR = DATA_ROOT / "uploads" / "logos"
ATTACHMENTS_DIR = DATA_ROOT / "uploads" / "attachments"
ATTACHMENTS_PAGES_DIR = DATA_ROOT / "uploads" / "attachment_pages"
DB_PATH = DATA_DIR / "art_department.db"

DEFAULT_APP_PASSWORD = os.environ.get("DEFAULT_APP_PASSWORD") or "dmc2569"


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return f"pbkdf2_sha256${salt}${dk.hex()}"


def verify_password_hash(password: str, stored_hash: str) -> bool:
    try:
        scheme, salt, hex_digest = stored_hash.split("$", 2)
        if scheme != "pbkdf2_sha256":
            return False
        dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
        return hmac.compare_digest(dk.hex(), hex_digest)
    except Exception:
        return False


def get_connection() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    LOGO_UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    ATTACHMENTS_DIR.mkdir(parents=True, exist_ok=True)
    ATTACHMENTS_PAGES_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def now_iso() -> str:
    return datetime.now().isoformat(timespec="seconds")


def fiscal_year_dates(year_be: int) -> tuple[str, str]:
    """Calendar fiscal year: Jan 1 to Dec 31 of year_be (in CE)."""
    ce = year_be - 543
    return f"{ce:04d}-01-01", f"{ce:04d}-12-31"


def init_db() -> None:
    conn = get_connection()
    try:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS fiscal_years (
                year_be INTEGER PRIMARY KEY,
                label TEXT NOT NULL,
                start_date TEXT NOT NULL,
                end_date TEXT NOT NULL,
                allocated_budget REAL NOT NULL DEFAULT 0,
                notes TEXT DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS projects (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                code TEXT UNIQUE NOT NULL,
                fiscal_year_be INTEGER NOT NULL,
                name TEXT NOT NULL,
                work_type TEXT NOT NULL DEFAULT 'set_fabrication',
                studio_location TEXT DEFAULT '',
                program_name TEXT DEFAULT '',
                owner_name TEXT DEFAULT '',
                status TEXT NOT NULL DEFAULT 'draft',
                start_date TEXT DEFAULT '',
                end_date TEXT DEFAULT '',
                description TEXT DEFAULT '',
                quotation_no TEXT DEFAULT '',
                quotation_date TEXT DEFAULT '',
                quotation_valid_days INTEGER DEFAULT 30,
                quotation_client TEXT DEFAULT '',
                quotation_preparer TEXT DEFAULT '',
                quotation_reviewer TEXT DEFAULT '',
                quotation_approver TEXT DEFAULT '',
                quotation_notes TEXT DEFAULT '',
                discount_amount REAL DEFAULT 0,
                vat_enabled INTEGER DEFAULT 1,
                vat_rate REAL DEFAULT 7.0,
                contingency_percent REAL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (fiscal_year_be) REFERENCES fiscal_years(year_be) ON DELETE RESTRICT
            );

            CREATE TABLE IF NOT EXISTS budget_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL,
                sort_order INTEGER DEFAULT 0,
                category TEXT NOT NULL DEFAULT '101',
                item_name TEXT NOT NULL,
                spec_notes TEXT DEFAULT '',
                quantity REAL NOT NULL DEFAULT 1,
                unit TEXT NOT NULL DEFAULT 'ชุด',
                unit_price REAL NOT NULL DEFAULT 0,
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS timeline_tasks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL,
                sort_order INTEGER DEFAULT 0,
                title TEXT NOT NULL,
                phase TEXT NOT NULL DEFAULT 'fabrication',
                assignee TEXT DEFAULT '',
                start_date TEXT NOT NULL,
                end_date TEXT NOT NULL,
                progress INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'pending',
                notes TEXT DEFAULT '',
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS expenses (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL,
                expense_date TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT '101',
                description TEXT NOT NULL,
                vendor TEXT DEFAULT '',
                receipt_no TEXT DEFAULT '',
                amount REAL NOT NULL DEFAULT 0,
                payment_method TEXT NOT NULL DEFAULT 'transfer',
                payer_name TEXT DEFAULT '',
                receipt_status TEXT NOT NULL DEFAULT 'attached',
                notes TEXT DEFAULT '',
                created_at TEXT NOT NULL,
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS receipts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL,
                expense_id INTEGER,
                original_name TEXT NOT NULL,
                stored_name TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                file_size INTEGER NOT NULL DEFAULT 0,
                uploaded_at TEXT NOT NULL,
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
                FOREIGN KEY (expense_id) REFERENCES expenses(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS quotation_attachments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL,
                title TEXT DEFAULT '',
                original_name TEXT NOT NULL,
                stored_name TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                file_size INTEGER NOT NULL DEFAULT 0,
                uploaded_at TEXT NOT NULL,
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS price_catalog (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                category TEXT NOT NULL DEFAULT '101',
                item_name TEXT NOT NULL,
                spec_notes TEXT DEFAULT '',
                unit TEXT NOT NULL DEFAULT 'ชุด',
                reference_price REAL NOT NULL DEFAULT 0,
                supplier TEXT DEFAULT '',
                updated_at TEXT NOT NULL
            );
            """
        )

        # Safe column migrations for existing databases
        proj_cols = {r["name"] for r in conn.execute("PRAGMA table_info(projects)").fetchall()}
        if "objective" not in proj_cols:
            conn.execute("ALTER TABLE projects ADD COLUMN objective TEXT DEFAULT ''")
            # Populate initial objective from description for existing projects so it's not blank
            conn.execute("UPDATE projects SET objective = description WHERE objective = '' AND description != ''")
        if "shipping_cost" not in proj_cols:
            conn.execute("ALTER TABLE projects ADD COLUMN shipping_cost REAL NOT NULL DEFAULT 0")

        bi_cols = {r["name"] for r in conn.execute("PRAGMA table_info(budget_items)").fetchall()}
        if "shipping_cost" not in bi_cols:
            conn.execute("ALTER TABLE budget_items ADD COLUMN shipping_cost REAL NOT NULL DEFAULT 0")

        cat_cols = {r["name"] for r in conn.execute("PRAGMA table_info(price_catalog)").fetchall()}
        if "reference_url" not in cat_cols:
            conn.execute("ALTER TABLE price_catalog ADD COLUMN reference_url TEXT DEFAULT ''")
        if "price_note" not in cat_cols:
            conn.execute("ALTER TABLE price_catalog ADD COLUMN price_note TEXT DEFAULT ''")

        att_cols = {r["name"] for r in conn.execute("PRAGMA table_info(quotation_attachments)").fetchall()}
        if "attachment_type" not in att_cols:
            conn.execute("ALTER TABLE quotation_attachments ADD COLUMN attachment_type TEXT NOT NULL DEFAULT 'item'")
        if "budget_item_id" not in att_cols:
            conn.execute("ALTER TABLE quotation_attachments ADD COLUMN budget_item_id INTEGER")
        if "sort_order" not in att_cols:
            conn.execute("ALTER TABLE quotation_attachments ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0")

        # Turn off VAT globally since internal studio quotations do not include VAT
        conn.execute("UPDATE projects SET vat_enabled = 0 WHERE vat_enabled != 0")

        # Seed default settings if empty
        default_settings = {
            "org_logo": "/logo.png",
            "org_name": "แผนกศิลปกรรม",
            "org_subtitle": "(Art Department)",
            "org_address": "DMC Studio • โทร. 096-364-9655",
            "org_tax_id": "",
            "default_vat_rate": "0",
            "default_preparer": "กุณฑล สีสาม",
            "default_reviewer": "",
            "default_approver": "พระอนรรฆ สุขชโย",
        }
        for k, v in default_settings.items():
            conn.execute(
                "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)", (k, v)
            )

        # Ensure authentication secret & password hash exist
        if not conn.execute("SELECT 1 FROM settings WHERE key = 'auth_secret'").fetchone():
            conn.execute(
                "INSERT INTO settings (key, value) VALUES ('auth_secret', ?)",
                (secrets.token_hex(32),),
            )
        if not conn.execute("SELECT 1 FROM settings WHERE key = 'auth_password_hash'").fetchone():
            conn.execute(
                "INSERT INTO settings (key, value) VALUES ('auth_password_hash', ?)",
                (hash_password(DEFAULT_APP_PASSWORD),),
            )
        # Update old header texts to the requested DMC Studio Art Department format
        conn.execute(
            """
            UPDATE settings SET value = 'แผนกศิลปกรรม'
            WHERE key = 'org_name'
              AND value IN (
                'ฝ่ายศิลปกรรมและงานฉากสตูดิโอ (Art Department)',
                'DMC Studio — ฝ่ายศิลปกรรมและงานฉากสตูดิโอ',
                'ฝ่ายศิลปกรรม (Art Department)'
              )
            """
        )
        conn.execute(
            """
            UPDATE settings SET value = '(Art Department)'
            WHERE key = 'org_subtitle'
              AND value IN (
                'ส่วนงานจัดทำ จัดซ่อม และจัดซื้อวัสดุอุปกรณ์ฉากสตูดิโอ',
                'ส่วนงานจัดทำ จัดซ่อม และจัดซื้อวัสดุอุปกรณ์งานฉากสตูดิโอ'
              )
            """
        )
        conn.execute(
            "UPDATE settings SET value = ? WHERE key = 'default_preparer' AND value IN ('', 'หัวหน้างานจัดทำฉาก')",
            ("กุณฑล สีสาม",),
        )
        conn.execute(
            "UPDATE settings SET value = ? WHERE key = 'default_approver' AND value IN ('', 'ผู้อำนวยการฝ่ายผลิต')",
            ("พระอนรรฆ สุขชโย",),
        )

        # Seed reference price catalog if empty
        cat_count = conn.execute("SELECT COUNT(*) FROM price_catalog").fetchone()[0]
        if cat_count == 0:
            ts_now = now_iso()
            seed_catalog = [
                ("101", "ไม้อัดยางเกรด A หนา 15 มม.", "ขนาด 122x244 ซม. สำหรับขึ้นโครงฉาก/โต๊ะ", "แผ่น", 780, "ร้านค้าไม้มาตรฐาน"),
                ("101", "ไม้อัดยางเกรด A หนา 10 มม.", "ขนาด 122x244 ซม. ปิดผิวผนังฉาก", "แผ่น", 560, "ร้านค้าไม้มาตรฐาน"),
                ("101", "เหล็กกล่อง 1.5x1.5 นิ้ว หนา 1.8 มม.", "ความยาว 6 เมตร สำหรับโครงสร้างฉาก", "เส้น", 340, "ร้านค้าเหล็ก"),
                ("101", "แผ่นพลาสวูด (Plaswood) หนา 10 มม.", "ขนาด 122x244 ซม. สำหรับงานตัด CNC/ตกแต่ง", "แผ่น", 1250, "ร้านวัสดุฉาก"),
                ("101", "แผ่นอะคริลิกสีขาวนม หนา 5 มม.", "ขนาด 122x244 ซม. สำหรับกล่องไฟหลังฉาก", "แผ่น", 1850, "ร้านอะคริลิก"),
                ("101", "พื้นไวนิลสตูดิโอผิวมัน (Glossy)", "พร้อมกาวติดพื้น กันรอยขีดข่วน", "ตร.ม.", 620, "ผู้จำหน่ายพื้นสตูดิโอ"),
                ("102", "เทปผ้า Gaffer Tape สีดำด้าน 2 นิ้ว", "ProGaff แท้ ไม่ทิ้งคราบกาวบนพื้นสตูดิโอ", "ม้วน", 490, "โปรเทป/อุปกรณ์สตูดิโอ"),
                ("102", "แถบไฟ LED Strip 12V + หม้อแปลง", "Warm/Cool White ยาว 5 เมตร สำหรับซ่อนไฟฉาก", "ชุด", 850, "ร้านอุปกรณ์ไฟ"),
                ("102", "สีทาฉาก Chroma Key Green", "ขนาดแกลลอน 3.78 ลิตร สูตรด้านไม่สะท้อนแสง", "แกลลอน", 3200, "โปรสตูดิโอซัพพลาย"),
                ("103", "สีน้ำอะคริลิกกึ่งเงา / สีพ่นอุตสาหกรรม", "สำหรับซ่อมเก็บสีและดัดแปลงฉากเดิม", "แกลลอน", 690, "ไทวัสดุ / โฮมโปร"),
                ("103", "ปูนฉาบสกิมโค้ท + เทปผ้าปิดรอยต่อ", "สำหรับซ่อมผิวโค้ง Cyclorama และรอยแตกร้าว", "ชุด", 950, "ไทวัสดุ / โฮมโปร"),
                ("104", "ชุดลูกรอกรางม่านสตูดิโอ Heavy Duty", "4 ล้อลูกปืน รองรับน้ำหนัก 40 กก./จุด", "ชุด", 480, "สเตจริกกิ้ง"),
                ("104", "ล้อเลื่อนสตูดิโอ Heavy Duty มีเบรก 4 นิ้ว", "ล้อยางนิ่มไม่ทำให้พื้นสตูดิโอเป็นรอย", "ลูก", 450, "ร้านฮาร์ดแวร์"),
            ]
            for row in seed_catalog:
                conn.execute(
                    """
                    INSERT INTO price_catalog (category, item_name, spec_notes, unit, reference_price, supplier, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (*row, ts_now),
                )

        # Migrate legacy work types and budget categories to DMC Studio codes
        work_type_map = {
            "fabrication": "set_fabrication",
            "mixed": "set_fabrication",
            "repair": "set_repair",
            "procurement": "equip_procurement",
        }
        for old_wt, new_wt in work_type_map.items():
            conn.execute(
                "UPDATE projects SET work_type = ? WHERE work_type = ?",
                (new_wt, old_wt),
            )

        category_map = {
            "materials": "101",
            "labor": "101",
            "logistics": "101",
            "other": "101",
            "equipment": "102",
            "repair": "103",
        }
        for old_cat, new_cat in category_map.items():
            conn.execute(
                "UPDATE budget_items SET category = ? WHERE category = ?",
                (new_cat, old_cat),
            )
            conn.execute(
                "UPDATE expenses SET category = ? WHERE category = ?",
                (new_cat, old_cat),
            )

        # Migrate fiscal year date ranges to Calendar Year (Jan 1 – Dec 31)
        for fy_row in conn.execute("SELECT year_be, start_date, end_date, notes FROM fiscal_years").fetchall():
            yb = int(fy_row["year_be"])
            s_date, e_date = fiscal_year_dates(yb)
            new_notes = fy_row["notes"] or ""
            if "ต.ค." in new_notes and "ก.ย." in new_notes:
                new_notes = f"งบประมาณประจำปี {yb} (1 ม.ค. {yb} – 31 ธ.ค. {yb})"
            if fy_row["start_date"] != s_date or fy_row["end_date"] != e_date or new_notes != (fy_row["notes"] or ""):
                conn.execute(
                    "UPDATE fiscal_years SET start_date = ?, end_date = ?, notes = ? WHERE year_be = ?",
                    (s_date, e_date, new_notes, yb),
                )

        # Seed sample data only on brand-new database
        fy_count = conn.execute("SELECT COUNT(*) FROM fiscal_years").fetchone()[0]
        if fy_count == 0:
            _seed_sample_data(conn)

        conn.commit()
    finally:
        conn.close()


def _create_sample_receipt_svg(filename: str, shop: str, receipt_no: str, date_str: str, items: list[tuple[str, str]], total: str) -> int:
    rows_svg = ""
    y = 185
    for desc, price in items:
        rows_svg += (
            f'<text x="36" y="{y}" font-family="sans-serif" font-size="14" fill="#1f2937">{desc}</text>'
            f'<text x="384" y="{y}" text-anchor="end" font-family="monospace" font-size="14" fill="#111827">{price}</text>'
        )
        y += 28
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="420" height="440" viewBox="0 0 420 440">
  <rect width="420" height="440" fill="#f3f4f6"/>
  <rect x="20" y="16" width="380" height="408" rx="8" fill="#ffffff" stroke="#d1d5db" stroke-width="1.5"/>
  <text x="210" y="54" text-anchor="middle" font-family="sans-serif" font-size="18" font-weight="700" fill="#111827">{shop}</text>
  <text x="210" y="76" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#6b7280">ใบเสร็จรับเงิน / ใบกำกับภาษีอย่างย่อ (ตัวอย่าง)</text>
  <line x1="36" y1="94" x2="384" y2="94" stroke="#e5e7eb" stroke-dasharray="4 4"/>
  <text x="36" y="118" font-family="sans-serif" font-size="13" fill="#4b5563">เลขที่: {receipt_no}</text>
  <text x="384" y="118" text-anchor="end" font-family="sans-serif" font-size="13" fill="#4b5563">วันที่: {date_str}</text>
  <text x="36" y="142" font-family="sans-serif" font-size="13" fill="#4b5563">ลูกค้า: ฝ่ายศิลปกรรมและฉากสตูดิโอ</text>
  <line x1="36" y1="158" x2="384" y2="158" stroke="#d1d5db"/>
  {rows_svg}
  <line x1="36" y1="336" x2="384" y2="336" stroke="#111827" stroke-width="1.5"/>
  <text x="36" y="366" font-family="sans-serif" font-size="16" font-weight="700" fill="#111827">ยอดชำระสุทธิ</text>
  <text x="384" y="366" text-anchor="end" font-family="monospace" font-size="17" font-weight="700" fill="#059669">{total}</text>
  <text x="210" y="404" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#9ca3af">เอกสารตัวอย่างสำหรับระบบ Art Department</text>
</svg>"""
    target = UPLOADS_DIR / filename
    target.write_text(svg, encoding="utf-8")
    return target.stat().st_size


def _seed_sample_data(conn: sqlite3.Connection) -> None:
    ts = now_iso()

    # Fiscal Years (Calendar Fiscal Year Jan - Dec)
    for year_be, budget, note in [
        (2569, 1450000, "งบประมาณประจำปี 2569 (1 ม.ค. 2569 – 31 ธ.ค. 2569)"),
        (2570, 1800000, "งบประมาณประจำปี 2570 (1 ม.ค. 2570 – 31 ธ.ค. 2570)"),
    ]:
        s_date, e_date = fiscal_year_dates(year_be)
        conn.execute(
            """
            INSERT INTO fiscal_years (year_be, label, start_date, end_date, allocated_budget, notes)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (year_be, f"ปีงบประมาณ {year_be}", s_date, e_date, budget, note),
        )

    # Project 1 (FY 2570 - Fabrication - In Progress)
    cur = conn.execute(
        """
        INSERT INTO projects (
            code, fiscal_year_be, name, work_type, studio_location, program_name,
            owner_name, status, start_date, end_date, description,
            quotation_no, quotation_date, quotation_valid_days, quotation_client,
            quotation_preparer, quotation_reviewer, quotation_approver, quotation_notes,
            discount_amount, vat_enabled, vat_rate, contingency_percent, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "ART-2570-001", 2570,
            "จัดทำฉากรายการข่าวค่ำ โฉมใหม่ 2570",
            "fabrication", "Studio 1 (Main News)", "รายการข่าวค่ำ Prime Time",
            "คุณธนกร ศิลป์สร้าง", "in_progress", "2026-11-10", "2026-12-20",
            "ออกแบบและขึ้นโครงฉากหลักใหม่พร้อมโต๊ะผู้ประกาศ ผนังอะคริลิกซ่อนไฟ LED และพื้นไวนิลเงา",
            "QT-2570-001", "2026-11-02", 30, "ฝ่ายข่าวและรายการสาระ",
            "คุณธนกร ศิลป์สร้าง", "คุณสมชาย หัวหน้าฝ่ายศิลปกรรม", "คุณวิภา ผู้อำนวยการฝ่ายผลิต",
            "1. ราคาดังกล่าวรวมค่าวัสดุ ค่าแรงขึ้นโครง และค่าติดตั้งใน Studio 1\n2. ระยะเวลาดำเนินงานประมาณ 40 วัน หลังอนุมัติแบบ 3D",
            0, 1, 7.0, 5.0, ts, ts,
        ),
    )
    p1 = cur.lastrowid

    p1_budget = [
        (1, "materials", "ไม้อัดยางเกรด A หนา 15 มม. (โครงฉากและโต๊ะ)", "ขนาด 122x244 ซม. เคลือบกันชื้น", 45, "แผ่น", 780),
        (2, "materials", "โครงเหล็กกล่อง 1.5x1.5 นิ้ว หนา 1.8 มม.", "ยาว 6 เมตร พร้อมสีรองพื้นกันสนิม", 60, "เส้น", 340),
        (3, "materials", "แผ่นอะคริลิกสีขาวนม หนา 5 มม. + แถบไฟ LED Strip", "สำหรับกล่องไฟหลังฉาก Warm/Cool White", 18, "แผ่น", 1850),
        (4, "materials", "พื้นไวนิลสตูดิโอ Glossy Dark Slate + กาวติดพื้น", "พื้นที่ 64 ตร.ม. กันรอยขีดข่วน", 64, "ตร.ม.", 620),
        (5, "materials", "สีอุตสาหกรรม สีพ่นรองพื้น และวัสดุตกแต่งผิวลามิเนต", "สีเทาด้าน น้ำเงินเข้ม และคิ้วอลูมิเนียม", 1, "เหมา", 28500),
        (6, "labor", "ค่าแรงทีมช่างไม้-ช่างเหล็ก ขึ้นโครงและทำสี Workshop", "ทีมช่าง 6 คน x 15 วัน", 1, "งาน", 95000),
        (7, "logistics", "ค่าขนย้ายฉากเข้า Studio 1 และติดตั้งหน้างาน", "รถ 6 ล้อ 2 เที่ยว พร้อมทีมติดตั้งกลางคืน", 1, "งาน", 24000),
    ]
    for row in p1_budget:
        conn.execute(
            "INSERT INTO budget_items (project_id, sort_order, category, item_name, spec_notes, quantity, unit, unit_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (p1, *row),
        )

    p1_tasks = [
        (1, "สรุปแบบ 3D และแบบก่อสร้าง (Shop Drawing)", "design", "ทีมออกแบบฉาก", "2026-11-10", "2026-11-16", 100, "done", "อนุมัติแบบเรียบร้อย"),
        (2, "จัดซื้อไม้ โครงเหล็ก อะคริลิก และวัสดุทำสี", "procurement", "คุณนภา จัดซื้อ", "2026-11-15", "2026-11-22", 100, "done", "วัสดุเข้า Workshop ครบแล้ว"),
        (3, "เชื่อมโครงเหล็กและประกอบโต๊ะผู้ประกาศ", "fabrication", "ช่างเอก และทีม", "2026-11-20", "2026-12-03", 85, "in_progress", "เหลือขัดแต่งผิวและติดตั้งรางสายไฟ"),
        (4, "งานทำสี ติตตั้งลามิเนต และทดสอบไฟ LED หลังฉาก", "fabrication", "ช่างมานะ ทีมสี", "2026-12-02", "2026-12-11", 35, "in_progress", "กำลังพ่นสีรองพื้นชุดผนังหลัก"),
        (5, "ขนย้ายเข้า Studio 1 ปูพื้นไวนิล และประกอบฉาก", "installation", "ทีมติดตั้งฉาก", "2026-12-12", "2026-12-17", 0, "pending", "จองคิว Studio 1 ช่วงกลางคืน"),
        (6, "ตรวจแสงร่วมกับฝ่ายกล้อง เก็บสี และส่งมอบงาน", "inspection", "คุณธนกร / ฝ่ายกล้อง", "2026-12-18", "2026-12-20", 0, "pending", "ซ้อมกล้อง 19 ธ.ค."),
    ]
    for row in p1_tasks:
        conn.execute(
            "INSERT INTO timeline_tasks (project_id, sort_order, title, phase, assignee, start_date, end_date, progress, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (p1, *row),
        )

    e1 = conn.execute(
        """
        INSERT INTO expenses (project_id, expense_date, category, description, vendor, receipt_no, amount, payment_method, payer_name, receipt_status, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (p1, "2026-11-18", "materials", "ไม้อัดยาง 15 มม. 45 แผ่น และโครงเหล็กกล่อง 60 เส้น", "บจก. สยามค้าไม้และเหล็ก", "INV-6911-0482", 54800, "transfer", "คุณนภา", "attached", "ส่งของเข้า Workshop ครบตามจำนวน", ts),
    ).lastrowid
    e2 = conn.execute(
        """
        INSERT INTO expenses (project_id, expense_date, category, description, vendor, receipt_no, amount, payment_method, payer_name, receipt_status, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (p1, "2026-11-21", "materials", "แผ่นอะคริลิกขาวนม 18 แผ่น พร้อมชุดไฟ LED Strip + หม้อแปลง", "ร้านแสงไทย อะคริลิก", "RC-2026-883", 34950, "transfer", "คุณนภา", "attached", "รวมภาษีมูลค่าเพิ่มแล้ว", ts),
    ).lastrowid
    conn.execute(
        """
        INSERT INTO expenses (project_id, expense_date, category, description, vendor, receipt_no, amount, payment_method, payer_name, receipt_status, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (p1, "2026-11-26", "materials", "สีอุตสาหกรรม สีพ่นรองพื้น ทินเนอร์ และลามิเนตปิดผิว", "ไทวัสดุ สาขาบางนา", "POS-991042", 26420, "credit", "คุณธนกร", "attached", "", ts),
    )
    conn.execute(
        """
        INSERT INTO expenses (project_id, expense_date, category, description, vendor, receipt_no, amount, payment_method, payer_name, receipt_status, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (p1, "2026-11-30", "labor", "เบิกงวดที่ 1 ค่าแรงช่างไม้-ช่างเหล็ก (50%)", "ทีมช่างเอก สตูดิโอ", "PV-2570-019", 47500, "transfer", "คุณธนกร", "voucher", "เบิกตามความก้าวหน้าโครงสร้าง", ts),
    )

    # Generate 2 clean sample receipt SVG files
    f1_size = _create_sample_receipt_svg(
        "sample_receipt_wood.svg",
        "บจก. สยามค้าไม้และเหล็ก",
        "INV-6911-0482",
        "18/11/2569",
        [
            ("ไม้อัดยาง 15 มม. x 45 แผ่น", "34,650.00"),
            ("เหล็กกล่อง 1.5x1.5 x 60 เส้น", "20,150.00"),
        ],
        "54,800.00 บาท",
    )
    conn.execute(
        "INSERT INTO receipts (project_id, expense_id, original_name, stored_name, mime_type, file_size, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (p1, e1, "ใบเสร็จ_สยามค้าไม้และเหล็ก_0482.svg", "sample_receipt_wood.svg", "image/svg+xml", f1_size, ts),
    )
    f2_size = _create_sample_receipt_svg(
        "sample_receipt_acrylic.svg",
        "ร้านแสงไทย อะคริลิก",
        "RC-2026-883",
        "21/11/2569",
        [
            ("อะคริลิกขาวนม 5 มม. x 18 แผ่น", "27,900.00"),
            ("LED Strip + Power Supply 12V", "7,050.00"),
        ],
        "34,950.00 บาท",
    )
    conn.execute(
        "INSERT INTO receipts (project_id, expense_id, original_name, stored_name, mime_type, file_size, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (p1, e2, "ใบเสร็จ_แสงไทยอะคริลิก_883.svg", "sample_receipt_acrylic.svg", "image/svg+xml", f2_size, ts),
    )

    # Project 2 (FY 2570 - Repair - In Progress)
    p2 = conn.execute(
        """
        INSERT INTO projects (
            code, fiscal_year_be, name, work_type, studio_location, program_name,
            owner_name, status, start_date, end_date, description,
            quotation_no, quotation_date, quotation_valid_days, quotation_client,
            quotation_preparer, quotation_reviewer, quotation_approver, quotation_notes,
            discount_amount, vat_enabled, vat_rate, contingency_percent, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "ART-2570-002", 2570,
            "จัดซ่อมรางม่านไซโคลรามาและซ่อมพื้น Studio 2",
            "repair", "Studio 2 (Variety)", "งานบำรุงรักษาประจำปีสตูดิโอ",
            "คุณปรีชา ช่างเทคนิค", "in_progress", "2026-11-24", "2026-12-10",
            "เปลี่ยนลูกรอกรางม่านดำ ซ่อมรอยแตกร้าวโค้ง Cyclorama และทาสี Chroma Green ใหม่",
            "QT-2570-002", "2026-11-18", 15, "ฝ่ายบริหารสตูดิโอ",
            "คุณปรีชา ช่างเทคนิค", "คุณสมชาย หัวหน้าฝ่ายศิลปกรรม", "คุณวิภา ผู้อำนวยการฝ่ายผลิต",
            "ซ่อมบำรุงช่วงวันหยุดการถ่ายทำ ใช้สี Chroma Key มาตรฐานสตูดิโอ",
            0, 1, 7.0, 0, ts, ts,
        ),
    ).lastrowid

    for row in [
        (1, "repair", "ชุดลูกรอกรางม่านสตูดิโอ Heavy Duty พร้อมลูกปืน", "รุ่น 4 ล้อ รองรับน้ำหนัก 40 กก./จุด", 24, "ชุด", 480),
        (2, "materials", "สีทาฉาก Chroma Key Green (Rosco/เทียบเท่า)", "แกลลอน 3.78 ลิตร ทา 2 เที่ยว", 6, "แกลลอน", 3200),
        (3, "materials", "ปูนฉาบสกิมโค้ท ผ้าเทปปิดรอยต่อ และกระดาษทราย", "ซ่อมรอยร้าวโค้ง Cyclorama", 1, "ชุด", 6500),
        (4, "labor", "ค่าแรงช่างซ่อมรางที่สูงและช่างสีสตูดิโอ", "รวมนั่งร้านเคลื่อนที่ 5 วัน", 1, "งาน", 28000),
    ]:
        conn.execute(
            "INSERT INTO budget_items (project_id, sort_order, category, item_name, spec_notes, quantity, unit, unit_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (p2, *row),
        )

    for row in [
        (1, "สำรวจความเสียหายรางม่านและผิวโค้ง Cyclorama", "inspection", "คุณปรีชา", "2026-11-24", "2026-11-25", 100, "done", ""),
        (2, "จัดซื้ออะไหล่ลูกรอกและสี Chroma Green", "procurement", "คุณนภา", "2026-11-26", "2026-11-29", 100, "done", ""),
        (3, "เปลี่ยนลูกรอกรางม่านและปรับระดับราง", "repair", "ทีมช่างเทคนิค", "2026-11-30", "2026-12-04", 70, "in_progress", "เปลี่ยนแล้ว 18/24 จุด"),
        (4, "ฉาบซ่อมผิวโค้ง ขัดเรียบ และทาสี Chroma 2 เที่ยว", "repair", "ทีมช่างสี", "2026-12-05", "2026-12-09", 0, "pending", ""),
        (5, "ทดสอบการดึงม่านและตรวจค่าแสงสีเขียว", "inspection", "คุณปรีชา", "2026-12-10", "2026-12-10", 0, "pending", ""),
    ]:
        conn.execute(
            "INSERT INTO timeline_tasks (project_id, sort_order, title, phase, assignee, start_date, end_date, progress, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (p2, *row),
        )

    conn.execute(
        """
        INSERT INTO expenses (project_id, expense_date, category, description, vendor, receipt_no, amount, payment_method, payer_name, receipt_status, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (p2, "2026-11-28", "repair", "อะไหล่ลูกรอกรางม่าน Heavy Duty 24 ชุด", "บจก. สเตจริกกิ้ง ไทยแลนด์", "IV-2611-219", 12326, "transfer", "คุณนภา", "attached", "รวม VAT 7%", ts),
    )
    conn.execute(
        """
        INSERT INTO expenses (project_id, expense_date, category, description, vendor, receipt_no, amount, payment_method, payer_name, receipt_status, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (p2, "2026-11-29", "materials", "สี Chroma Key Green 6 แกลลอน และอุปกรณ์โป๊วขัด", "ร้านโปรสตูดิโอ ซัพพลาย", "RC-7741", 26850, "transfer", "คุณปรีชา", "attached", "", ts),
    )

    # Project 3 (FY 2570 - Procurement - Completed)
    p3 = conn.execute(
        """
        INSERT INTO projects (
            code, fiscal_year_be, name, work_type, studio_location, program_name,
            owner_name, status, start_date, end_date, description,
            quotation_no, quotation_date, quotation_valid_days, quotation_client,
            quotation_preparer, quotation_reviewer, quotation_approver, quotation_notes,
            discount_amount, vat_enabled, vat_rate, contingency_percent, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "ART-2570-003", 2570,
            "จัดซื้อเครื่องมือช่างและวัสดุสิ้นเปลืองงานฉาก ไตรมาส 1/2570",
            "procurement", "โรงช่างฉาก (Workshop)", "สต็อกวัสดุกลางฝ่ายศิลปกรรม",
            "คุณนภา คลังวัสดุ", "completed", "2026-10-05", "2026-10-25",
            "จัดซื้อสว่านไร้สาย เครื่องเลื่อยวงเดือน เทปผ้า Gaffer Tape และน็อตสกรูสำรองเข้าคลัง",
            "QT-2570-003", "2026-10-02", 30, "ฝ่ายศิลปกรรม",
            "คุณนภา คลังวัสดุ", "คุณสมชาย หัวหน้าฝ่ายศิลปกรรม", "คุณวิภา ผู้อำนวยการฝ่ายผลิต",
            "ตรวจรับเข้าทะเบียนครุภัณฑ์และคลังวัสดุกลาง",
            1500, 1, 7.0, 0, ts, ts,
        ),
    ).lastrowid

    for row in [
        (1, "equipment", "ชุดสว่านไขควงกระแทกไร้สาย 18V (พร้อมแบต 2 ก้อน)", "Makita / DeWalt รุ่นงานหนัก", 4, "ชุด", 6900),
        (2, "equipment", "เลื่อยวงเดือนตัดไม้ 7 นิ้ว พร้อมใบเลื่อยละเอียด", "สำหรับตัดไม้อัดและพลาสวูด", 2, "เครื่อง", 4800),
        (3, "materials", "เทปผ้า Gaffer Tape สีดำด้าน ขนาด 2 นิ้ว", "ProGaff แท้ไม่ทิ้งคราบกาวบนพื้นสตูดิโอ", 48, "ม้วน", 490),
        (4, "materials", "สกรูเกลียวปล่อย ตะปูลม กาวร้อน และแผ่นขัดกระดาษทราย", "ชุดวัสดุสิ้นเปลืองประจำไตรมาส 1", 1, "เหมา", 14500),
    ]:
        conn.execute(
            "INSERT INTO budget_items (project_id, sort_order, category, item_name, spec_notes, quantity, unit, unit_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (p3, *row),
        )

    for row in [
        (1, "รวบรวมรายการขอซื้อและเทียบราคา 3 ร้านค้า", "procurement", "คุณนภา", "2026-10-05", "2026-10-10", 100, "done", ""),
        (2, "ออกใบสั่งซื้อ (PO) และติดตามการจัดส่ง", "procurement", "คุณนภา", "2026-10-11", "2026-10-20", 100, "done", ""),
        (3, "ตรวจรับอุปกรณ์ ลงทะเบียนสต็อกและจ่ายให้ทีมช่าง", "inspection", "คุณนภา / หัวหน้าช่าง", "2026-10-21", "2026-10-25", 100, "done", "ครบถ้วนตามสเปค"),
    ]:
        conn.execute(
            "INSERT INTO timeline_tasks (project_id, sort_order, title, phase, assignee, start_date, end_date, progress, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (p3, *row),
        )

    conn.execute(
        """
        INSERT INTO expenses (project_id, expense_date, category, description, vendor, receipt_no, amount, payment_method, payer_name, receipt_status, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (p3, "2026-10-18", "equipment", "สว่านไร้สาย 4 ชุด + เลื่อยวงเดือน 2 เครื่อง", "บจก. เกรียงไทยวัฒนา", "INV-1026-5501", 38400, "po", "คุณนภา", "attached", "ได้ส่วนลดพิเศษ", ts),
    )
    conn.execute(
        """
        INSERT INTO expenses (project_id, expense_date, category, description, vendor, receipt_no, amount, payment_method, payer_name, receipt_status, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (p3, "2026-10-21", "materials", "Gaffer Tape 48 ม้วน + วัสดุสิ้นเปลืองงานช่าง", "ร้านโปรเทปและฮาร์ดแวร์", "RC-6910-112", 38920, "transfer", "คุณนภา", "attached", "", ts),
    )

    # Project 4 (FY 2570 - Draft / Proposal)
    p4 = conn.execute(
        """
        INSERT INTO projects (
            code, fiscal_year_be, name, work_type, studio_location, program_name,
            owner_name, status, start_date, end_date, description,
            quotation_no, quotation_date, quotation_valid_days, quotation_client,
            quotation_preparer, quotation_reviewer, quotation_approver, quotation_notes,
            discount_amount, vat_enabled, vat_rate, contingency_percent, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "ART-2570-004", 2570,
            "จัดทำฉากเวทีงานเคานต์ดาวน์และถ่ายทอดสดปีใหม่ 2570",
            "fabrication", "Studio 3 + Outdoor Stage", "รายการพิเศษส่งท้ายปีเก่าต้อนรับปีใหม่",
            "คุณธนกร ศิลป์สร้าง", "draft", "2026-12-10", "2026-12-30",
            "ฉากเวทีประดับไฟนีออนดัดและกรอบจอ LED ขนาดใหญ่ พร้อมพร็อพตกแต่งธีมปีใหม่",
            "QT-2570-004", "2026-12-01", 15, "ฝ่ายรายการพิเศษ",
            "คุณธนกร ศิลป์สร้าง", "คุณสมชาย หัวหน้าฝ่ายศิลปกรรม", "คุณวิภา ผู้อำนวยการฝ่ายผลิต",
            "อยู่ระหว่างรอผลอนุมัติงบประมาณและยืนยันผังเวทีจากผู้กำกับรายการ",
            0, 1, 7.0, 5.0, ts, ts,
        ),
    ).lastrowid

    for row in [
        (1, "materials", "โครงทรัสต์ตกแต่งและพลาสวูดตัด CNC รูปทรงเรขาคณิต", "ความหนา 10 มม. พ่นสีเมทัลลิก", 1, "ชุด", 88000),
        (2, "materials", "ป้ายไฟ Neon Flex ข้อความปีใหม่ 2027 + โครงอะคริลิกใส", "ขนาด 4.5 x 1.8 เมตร", 2, "ชุด", 24500),
        (3, "equipment", "พร็อพตกแต่งเวที ดอกไม้ประดิษฐ์ และพรมแดง", "สำหรับโซนสัมภาษณ์แขกรับเชิญ", 1, "เหมา", 32000),
        (4, "labor", "ค่าแรงช่างประกอบ-ติดตั้ง และรื้อถอนหลังจบงาน", "ทำงานล่วงเวลาคืนวันที่ 31 ธ.ค.", 1, "งาน", 65000),
    ]:
        conn.execute(
            "INSERT INTO budget_items (project_id, sort_order, category, item_name, spec_notes, quantity, unit, unit_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (p4, *row),
        )

    for row in [
        (1, "นำเสนอแบบและขออนุมัติงบประมาณ", "design", "คุณธนกร", "2026-12-02", "2026-12-09", 60, "in_progress", "รออนุมัติจากผู้บริหาร"),
        (2, "สั่งตัด CNC และผลิตป้าย Neon Flex", "fabrication", "Supplier / ทีมฉาก", "2026-12-10", "2026-12-22", 0, "pending", ""),
        (3, "ติดตั้งเวทีและทดสอบไฟร่วมกับทีม Lighting", "installation", "ทีมติดตั้งฉาก", "2026-12-26", "2026-12-30", 0, "pending", ""),
    ]:
        conn.execute(
            "INSERT INTO timeline_tasks (project_id, sort_order, title, phase, assignee, start_date, end_date, progress, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (p4, *row),
        )

    # Historical FY 2569 Projects (Completed)
    p5 = conn.execute(
        """
        INSERT INTO projects (
            code, fiscal_year_be, name, work_type, studio_location, program_name,
            owner_name, status, start_date, end_date, description,
            quotation_no, quotation_date, quotation_valid_days, quotation_client,
            quotation_preparer, quotation_reviewer, quotation_approver, quotation_notes,
            discount_amount, vat_enabled, vat_rate, contingency_percent, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "ART-2569-012", 2569,
            "จัดทำฉากรายการทอล์กโชว์ ฤดูกาลที่ 4",
            "fabrication", "Studio 2 (Variety)", "รายการคุยสบายสไตล์สตูดิโอ",
            "คุณธนกร ศิลป์สร้าง", "completed", "2026-04-01", "2026-05-15",
            "ฉากห้องนั่งเล่นสไตล์โมเดิร์น พร้อมชั้นวางของตกแต่งและชุดโซฟา",
            "QT-2569-012", "2026-03-20", 30, "ฝ่ายผลิตรายการบันเทิง",
            "คุณธนกร ศิลป์สร้าง", "คุณสมชาย หัวหน้าฝ่ายศิลปกรรม", "คุณวิภา ผู้อำนวยการฝ่ายผลิต",
            "ส่งมอบและปิดงบเรียบร้อยแล้ว",
            0, 1, 7.0, 0, ts, ts,
        ),
    ).lastrowid

    for row in [
        (1, "materials", "วัสดุโครงสร้างไม้ระแนง วอลล์เปเปอร์ และโคมไฟประดับ", "", 1, "เหมา", 142000),
        (2, "equipment", "ชุดเฟอร์นิเจอร์โซฟา โต๊ะกลาง และพร็อพตกแต่ง", "", 1, "ชุด", 98000),
        (3, "labor", "ค่าแรงจัดทำและติดตั้งฉาก Studio 2", "", 1, "งาน", 85000),
    ]:
        conn.execute(
            "INSERT INTO budget_items (project_id, sort_order, category, item_name, spec_notes, quantity, unit, unit_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (p5, *row),
        )
    conn.execute(
        "INSERT INTO timeline_tasks (project_id, sort_order, title, phase, assignee, start_date, end_date, progress, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (p5, 1, "จัดทำและติดตั้งฉากทอล์กโชว์จนเสร็จสมบูรณ์", "installation", "ทีมศิลปกรรม", "2026-04-01", "2026-05-15", 100, "done", "ปิดโครงการเรียบร้อย"),
    )
    conn.execute(
        "INSERT INTO expenses (project_id, expense_date, category, description, vendor, receipt_no, amount, payment_method, payer_name, receipt_status, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (p5, "2026-04-12", "materials", "ไม้ระแนง วอลล์เปเปอร์ และอุปกรณ์ตกแต่ง", "บจก. โมเดิร์นเดคคอร์", "IV-6904-112", 148500, "transfer", "คุณนภา", "attached", "", ts),
    )
    conn.execute(
        "INSERT INTO expenses (project_id, expense_date, category, description, vendor, receipt_no, amount, payment_method, payer_name, receipt_status, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (p5, "2026-04-22", "equipment", "ชุดโซฟาและพร็อพตกแต่งสตูดิโอ", "Index Living Mall", "RC-6904-882", 96400, "credit", "คุณธนกร", "attached", "", ts),
    )
    conn.execute(
        "INSERT INTO expenses (project_id, expense_date, category, description, vendor, receipt_no, amount, payment_method, payer_name, receipt_status, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (p5, "2026-05-14", "labor", "ค่าแรงช่างประกอบและติดตั้งฉากครบงวด", "ทีมช่างเอก สตูดิโอ", "PV-2569-094", 88000, "transfer", "คุณธนกร", "voucher", "", ts),
    )

    p6 = conn.execute(
        """
        INSERT INTO projects (
            code, fiscal_year_be, name, work_type, studio_location, program_name,
            owner_name, status, start_date, end_date, description,
            quotation_no, quotation_date, quotation_valid_days, quotation_client,
            quotation_preparer, quotation_reviewer, quotation_approver, quotation_notes,
            discount_amount, vat_enabled, vat_rate, contingency_percent, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "ART-2569-018", 2569,
            "จัดซื้อระบบล้อเลื่อนและโครง Riser เวทีปรับระดับ",
            "procurement", "คลังอุปกรณ์ฉากกลาง", "อุปกรณ์ฉากใช้งานร่วมทุกสตูดิโอ",
            "คุณปรีชา ช่างเทคนิค", "completed", "2026-07-05", "2026-08-10",
            "จัดซื้อชุดเวที Riser อลูมิเนียม 1x2 เมตร จำนวน 12 แผ่น พร้อมขาปรับระดับและล้อล็อกเบรก",
            "QT-2569-018", "2026-06-28", 30, "ฝ่ายศิลปกรรม",
            "คุณปรีชา ช่างเทคนิค", "คุณสมชาย หัวหน้าฝ่ายศิลปกรรม", "คุณวิภา ผู้อำนวยการฝ่ายผลิต",
            "จัดซื้อพร้อมรับประกันโครงสร้าง 2 ปี",
            0, 1, 7.0, 0, ts, ts,
        ),
    ).lastrowid

    for row in [
        (1, "equipment", "เวที Riser อลูมิเนียมกันลื่น 1x2 ม. + ขาปรับระดับ", "", 12, "ชุด", 14500),
        (2, "equipment", "ล้อเลื่อนสตูดิโอ Heavy Duty ล็อกเบรกได้ 2 ทิศทาง", "", 48, "ลูก", 450),
    ]:
        conn.execute(
            "INSERT INTO budget_items (project_id, sort_order, category, item_name, spec_notes, quantity, unit, unit_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (p6, *row),
        )
    conn.execute(
        "INSERT INTO timeline_tasks (project_id, sort_order, title, phase, assignee, start_date, end_date, progress, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (p6, 1, "จัดซื้อและตรวจรับชุด Riser เข้าคลัง", "inspection", "คุณปรีชา", "2026-07-05", "2026-08-10", 100, "done", ""),
    )
    conn.execute(
        "INSERT INTO expenses (project_id, expense_date, category, description, vendor, receipt_no, amount, payment_method, payer_name, receipt_status, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (p6, "2026-08-05", "equipment", "เวที Riser 12 ชุด พร้อมล้อล็อกเบรก (รวม VAT)", "บจก. สเตจริกกิ้ง ไทยแลนด์", "IV-2608-092", 205800, "po", "คุณนภา", "attached", "", ts),
    )


def calc_project_financials(project: dict, budget_items: list[dict], expenses: list[dict]) -> dict:
    subtotal = sum(float(i["quantity"]) * float(i["unit_price"]) for i in budget_items)
    item_shipping_total = sum(float(i.get("shipping_cost") or 0) for i in budget_items)
    project_shipping_cost = float(project.get("shipping_cost") or 0)
    shipping_total = round(item_shipping_total + project_shipping_cost, 2)

    contingency_pct = float(project.get("contingency_percent") or 0)
    contingency_amount = round(subtotal * contingency_pct / 100.0, 2)
    discount = float(project.get("discount_amount") or 0)
    grand_total = round(max(0.0, subtotal + shipping_total + contingency_amount - discount), 2)

    actual_total = round(sum(float(e["amount"]) for e in expenses), 2)
    remaining = round(grand_total - actual_total, 2)
    utilization_pct = round((actual_total / grand_total) * 100.0, 1) if grand_total > 0 else 0.0

    # Category breakdown (base proposed + item shipping vs actual)
    cat_proposed: dict[str, float] = {}
    for item in budget_items:
        c = item["category"]
        cat_proposed[c] = (
            cat_proposed.get(c, 0.0)
            + float(item["quantity"]) * float(item["unit_price"])
            + float(item.get("shipping_cost") or 0)
        )

    cat_actual: dict[str, float] = {}
    for exp in expenses:
        c = exp["category"]
        cat_actual[c] = cat_actual.get(c, 0.0) + float(exp["amount"])

    all_cats = sorted(set(cat_proposed.keys()) | set(cat_actual.keys()))
    category_summary = [
        {
            "category": c,
            "proposed": round(cat_proposed.get(c, 0.0), 2),
            "actual": round(cat_actual.get(c, 0.0), 2),
            "variance": round(cat_proposed.get(c, 0.0) - cat_actual.get(c, 0.0), 2),
        }
        for c in all_cats
    ]

    return {
        "subtotal": round(subtotal, 2),
        "item_shipping_total": round(item_shipping_total, 2),
        "project_shipping_cost": round(project_shipping_cost, 2),
        "shipping_total": shipping_total,
        "contingency_percent": contingency_pct,
        "contingency_amount": contingency_amount,
        "discount_amount": round(discount, 2),
        "before_vat": grand_total,
        "vat_enabled": False,
        "vat_rate": 0.0,
        "vat_amount": 0.0,
        "proposed_total": grand_total,
        "actual_total": actual_total,
        "remaining": remaining,
        "utilization_pct": utilization_pct,
        "category_summary": category_summary,
    }


def calc_timeline_summary(tasks: list[dict]) -> dict:
    total = len(tasks)
    if total == 0:
        return {"total_tasks": 0, "done_tasks": 0, "delayed_tasks": 0, "avg_progress": 0}
    done = sum(1 for t in tasks if t["status"] == "done" or int(t["progress"]) >= 100)
    today = datetime.now().strftime("%Y-%m-%d")
    delayed = sum(
        1
        for t in tasks
        if t["status"] == "delayed"
        or (t["status"] != "done" and int(t["progress"]) < 100 and t["end_date"] and t["end_date"] < today)
    )
    avg_progress = round(sum(int(t["progress"]) for t in tasks) / total)
    return {
        "total_tasks": total,
        "done_tasks": done,
        "delayed_tasks": delayed,
        "avg_progress": avg_progress,
    }
