// Dual-mode API Client:
// 1) Google Apps Script + Google Drive mode (GitHub Pages / Cloud)
// 2) Local Python + SQLite Server mode (localhost / LAN)

import { APP_CONFIG } from './config.js';
import { renderPdfBytesToPngUrls } from './pdf_client.js';

const GAS_URL_STORAGE_KEY = 'artdept_gas_url';
const GAS_TOKEN_STORAGE_KEY = 'artdept_gas_token';

const blobUrlCache = new Map(); // fileId -> { blobUrl, mime, bytes }
const pdfPagesCache = new Map(); // fileId -> string[] (data URLs)

export function getGasUrl() {
  const configured = (APP_CONFIG.GAS_WEB_APP_URL || '').trim();
  if (configured) return configured;
  return (localStorage.getItem(GAS_URL_STORAGE_KEY) || '').trim();
}

export function setGasUrl(url) {
  const clean = String(url || '').trim();
  if (clean) localStorage.setItem(GAS_URL_STORAGE_KEY, clean);
  else localStorage.removeItem(GAS_URL_STORAGE_KEY);
}

export function isLocalDevHost() {
  const h = window.location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h.startsWith('192.168.') || h.startsWith('10.');
}

export function isStaticHost() {
  const h = window.location.hostname;
  return h.endsWith('.github.io') || window.location.protocol === 'file:';
}

export function isGasMode() {
  if (isLocalDevHost()) {
    return Boolean((localStorage.getItem(GAS_URL_STORAGE_KEY) || '').trim());
  }
  return Boolean(getGasUrl()) || isStaticHost();
}

export function needsGasSetup() {
  return isStaticHost() && !getGasUrl();
}

function getGasToken() {
  return localStorage.getItem(GAS_TOKEN_STORAGE_KEY) || '';
}

function setGasToken(token) {
  if (token) localStorage.setItem(GAS_TOKEN_STORAGE_KEY, token);
  else localStorage.removeItem(GAS_TOKEN_STORAGE_KEY);
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const str = String(reader.result || '');
      const idx = str.indexOf(',');
      resolve(idx >= 0 ? str.slice(idx + 1) : str);
    };
    reader.onerror = () => reject(new Error('ไม่สามารถอ่านไฟล์ได้'));
    reader.readAsDataURL(file);
  });
}

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function gasCall(action, payload = {}) {
  const url = getGasUrl();
  if (!url) {
    const err = new Error('ยังไม่ได้เชื่อมต่อ Google Apps Script URL');
    err.needsSetup = true;
    throw err;
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action,
      payload,
      token: getGasToken(),
    }),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error('Google Apps Script ตอบกลับไม่ถูกต้อง กรุณาตรวจสอบว่าตั้งค่า Deploy เป็น "ทุกคน (Anyone)" แล้ว');
  }
  if (data && data.error) {
    const err = new Error(data.error);
    err.status = data._status || 400;
    err.authRequired = Boolean(data.auth_required);
    if (err.authRequired) setGasToken('');
    throw err;
  }
  return data;
}

async function localRequest(url, options = {}) {
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || `HTTP Error ${res.status}`);
    err.status = res.status;
    err.authRequired = Boolean(data && data.auth_required);
    throw err;
  }
  return data;
}

/**
 * Resolves a 'gdrive://<fileId>' URL into an in-memory Blob URL (cached).
 * Local '/uploads/...' or './logo.png' URLs pass through unchanged.
 */
export async function resolveMediaUrl(url) {
  if (!url || !String(url).startsWith('gdrive://')) {
    if (url === '/logo.png') return './logo.png';
    return url;
  }
  const fileId = String(url).slice('gdrive://'.length);
  if (blobUrlCache.has(fileId)) {
    return blobUrlCache.get(fileId).blobUrl;
  }
  const res = await gasCall('get_file_data', { file_id: fileId });
  const bytes = base64ToUint8Array(res.base64);
  const blob = new Blob([bytes], { type: res.mime_type || 'application/octet-stream' });
  const blobUrl = URL.createObjectURL(blob);
  blobUrlCache.set(fileId, { blobUrl, mime: res.mime_type, bytes });
  return blobUrl;
}

/**
 * Resolves all printable image page URLs for an attachment (renders Google Drive PDFs client-side with PDF.js).
 */
export async function resolveAttachmentPages(att) {
  if (!att) return [];
  if (att.pages && att.pages.length) return att.pages;

  const isPdf =
    (att.mime_type || '').toLowerCase().includes('pdf') ||
    (att.original_name || '').toLowerCase().endsWith('.pdf');

  if (!String(att.url || '').startsWith('gdrive://')) {
    return isPdf ? [] : [att.url];
  }

  const fileId = String(att.url).slice('gdrive://'.length);
  if (!isPdf) {
    const blobUrl = await resolveMediaUrl(att.url);
    return [blobUrl];
  }
  if (pdfPagesCache.has(fileId)) {
    return pdfPagesCache.get(fileId);
  }
  if (!blobUrlCache.has(fileId)) {
    await resolveMediaUrl(att.url);
  }
  const entry = blobUrlCache.get(fileId);
  if (!entry || !entry.bytes) return [];
  const pageUrls = await renderPdfBytesToPngUrls(entry.bytes.slice());
  pdfPagesCache.set(fileId, pageUrls);
  return pageUrls;
}

export const api = {
  isGasMode,
  needsGasSetup,
  getGasUrl,
  setGasUrl,
  resolveMediaUrl,
  resolveAttachmentPages,

  async getAuthStatus() {
    if (isGasMode()) return gasCall('auth_status');
    return localRequest('/api/auth/status');
  },
  async login(password) {
    if (isGasMode()) {
      const res = await gasCall('login', { password });
      if (res.token) setGasToken(res.token);
      return res;
    }
    return localRequest('/api/auth/login', { method: 'POST', body: JSON.stringify({ password }) });
  },
  async logout() {
    if (isGasMode()) {
      setGasToken('');
      blobUrlCache.clear();
      pdfPagesCache.clear();
      return { ok: true };
    }
    return localRequest('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) });
  },
  async changePassword(currentPassword, newPassword) {
    if (isGasMode()) {
      const res = await gasCall('change_password', {
        current_password: currentPassword,
        new_password: newPassword,
      });
      if (res.token) setGasToken(res.token);
      return res;
    }
    return localRequest('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    });
  },
  async getBootstrap(fiscalYear) {
    if (isGasMode()) return gasCall('bootstrap', { fiscal_year: fiscalYear || null });
    const q = fiscalYear ? `?fiscal_year=${encodeURIComponent(fiscalYear)}` : '';
    return localRequest(`/api/bootstrap${q}`);
  },
  async updateSettings(payload) {
    if (isGasMode()) return gasCall('update_settings', payload);
    return localRequest('/api/settings', { method: 'PUT', body: JSON.stringify(payload) });
  },
  async uploadLogo(file) {
    if (isGasMode()) {
      const b64 = await fileToBase64(file);
      return gasCall('upload_logo', {
        filename: file.name || 'logo.png',
        mime_type: file.type || 'image/png',
        base64_data: b64,
      });
    }
    const res = await fetch('/api/settings/logo', {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'image/png',
        'X-Filename': encodeURIComponent(file.name || 'logo.png'),
      },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `อัปโหลดโลโก้ไม่สำเร็จ (${res.status})`);
    return data;
  },
  async createFiscalYear(payload) {
    if (isGasMode()) return gasCall('create_fiscal_year', payload);
    return localRequest('/api/fiscal-years', { method: 'POST', body: JSON.stringify(payload) });
  },
  async updateFiscalYear(yearBe, payload) {
    if (isGasMode()) return gasCall('update_fiscal_year', { year_be: yearBe, ...payload });
    return localRequest(`/api/fiscal-years/${yearBe}`, { method: 'PUT', body: JSON.stringify(payload) });
  },
  async getProject(id) {
    if (isGasMode()) return gasCall('get_project', { id });
    return localRequest(`/api/projects/${id}`);
  },
  async createProject(payload) {
    if (isGasMode()) return gasCall('create_project', payload);
    return localRequest('/api/projects', { method: 'POST', body: JSON.stringify(payload) });
  },
  async updateProject(id, payload) {
    if (isGasMode()) return gasCall('update_project', { id, data: payload });
    return localRequest(`/api/projects/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
  },
  async deleteProject(id) {
    if (isGasMode()) return gasCall('delete_project', { id });
    return localRequest(`/api/projects/${id}`, { method: 'DELETE' });
  },
  async addBudgetItem(projectId, payload) {
    if (isGasMode()) return gasCall('add_budget_item', { project_id: projectId, data: payload });
    return localRequest(`/api/projects/${projectId}/budget-items`, { method: 'POST', body: JSON.stringify(payload) });
  },
  async updateBudgetItem(itemId, payload) {
    if (isGasMode()) return gasCall('update_budget_item', { id: itemId, data: payload });
    return localRequest(`/api/budget-items/${itemId}`, { method: 'PUT', body: JSON.stringify(payload) });
  },
  async reorderBudgetItems(projectId, ids) {
    if (isGasMode()) return gasCall('reorder_budget_items', { project_id: projectId, ids });
    return localRequest(`/api/projects/${projectId}/budget-items/reorder`, { method: 'PUT', body: JSON.stringify({ ids }) });
  },
  async deleteBudgetItem(itemId) {
    if (isGasMode()) return gasCall('delete_budget_item', { id: itemId });
    return localRequest(`/api/budget-items/${itemId}`, { method: 'DELETE' });
  },
  async addTask(projectId, payload) {
    if (isGasMode()) return gasCall('add_task', { project_id: projectId, data: payload });
    return localRequest(`/api/projects/${projectId}/tasks`, { method: 'POST', body: JSON.stringify(payload) });
  },
  async updateTask(taskId, payload) {
    if (isGasMode()) return gasCall('update_task', { id: taskId, data: payload });
    return localRequest(`/api/tasks/${taskId}`, { method: 'PUT', body: JSON.stringify(payload) });
  },
  async deleteTask(taskId) {
    if (isGasMode()) return gasCall('delete_task', { id: taskId });
    return localRequest(`/api/tasks/${taskId}`, { method: 'DELETE' });
  },
  async addExpense(projectId, payload) {
    if (isGasMode()) return gasCall('add_expense', { project_id: projectId, data: payload });
    return localRequest(`/api/projects/${projectId}/expenses`, { method: 'POST', body: JSON.stringify(payload) });
  },
  async updateExpense(expenseId, payload) {
    if (isGasMode()) return gasCall('update_expense', { id: expenseId, data: payload });
    return localRequest(`/api/expenses/${expenseId}`, { method: 'PUT', body: JSON.stringify(payload) });
  },
  async deleteExpense(expenseId) {
    if (isGasMode()) return gasCall('delete_expense', { id: expenseId });
    return localRequest(`/api/expenses/${expenseId}`, { method: 'DELETE' });
  },
  async uploadReceipt(projectId, file, expenseId = null) {
    if (isGasMode()) {
      const b64 = await fileToBase64(file);
      return gasCall('upload_receipt', {
        project_id: projectId,
        expense_id: expenseId,
        filename: file.name || 'receipt.jpg',
        mime_type: file.type || 'image/jpeg',
        base64_data: b64,
      });
    }
    const q = expenseId ? `?expense_id=${encodeURIComponent(expenseId)}` : '';
    const res = await fetch(`/api/projects/${projectId}/receipts${q}`, {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-Filename': encodeURIComponent(file.name || 'receipt.jpg'),
      },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `อัปโหลดไม่สำเร็จ (${res.status})`);
    return data;
  },
  async deleteReceipt(receiptId) {
    if (isGasMode()) return gasCall('delete_receipt', { id: receiptId });
    return localRequest(`/api/receipts/${receiptId}`, { method: 'DELETE' });
  },
  async uploadAttachment(projectId, file, title = '', opts = {}) {
    const attachmentType = opts.attachment_type === 'design' ? 'design' : 'item';
    const budgetItemId = attachmentType !== 'design' && opts.budget_item_id ? Number(opts.budget_item_id) : null;
    if (isGasMode()) {
      const b64 = await fileToBase64(file);
      return gasCall('upload_attachment', {
        project_id: projectId,
        title: title || file.name || 'เอกสารแนบ',
        filename: file.name || 'document.pdf',
        mime_type: file.type || 'application/pdf',
        attachment_type: attachmentType,
        budget_item_id: budgetItemId,
        base64_data: b64,
      });
    }
    const headers = {
      'Content-Type': file.type || 'application/octet-stream',
      'X-Filename': encodeURIComponent(file.name || 'document.pdf'),
      'X-Title': encodeURIComponent(title || file.name || 'เอกสารแนบ'),
      'X-Attachment-Type': attachmentType,
    };
    if (budgetItemId) headers['X-Budget-Item-Id'] = String(budgetItemId);
    const res = await fetch(`/api/projects/${projectId}/attachments`, {
      method: 'POST',
      headers,
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `อัปโหลดเอกสารแนบไม่สำเร็จ (${res.status})`);
    return data;
  },
  async updateAttachment(attachmentId, payload) {
    if (isGasMode()) return gasCall('update_attachment', { id: attachmentId, data: payload });
    return localRequest(`/api/attachments/${attachmentId}`, { method: 'PUT', body: JSON.stringify(payload) });
  },
  async reorderAttachments(projectId, ids) {
    if (isGasMode()) return gasCall('reorder_attachments', { project_id: projectId, ids });
    return localRequest(`/api/projects/${projectId}/attachments/reorder`, { method: 'PUT', body: JSON.stringify({ ids }) });
  },
  async deleteAttachment(attachmentId) {
    if (isGasMode()) return gasCall('delete_attachment', { id: attachmentId });
    return localRequest(`/api/attachments/${attachmentId}`, { method: 'DELETE' });
  },
  async getCatalog() {
    if (isGasMode()) return gasCall('get_catalog');
    return localRequest('/api/catalog');
  },
  async createCatalogItem(payload) {
    if (isGasMode()) return gasCall('create_catalog_item', payload);
    return localRequest('/api/catalog', { method: 'POST', body: JSON.stringify(payload) });
  },
  async updateCatalogItem(id, payload) {
    if (isGasMode()) return gasCall('update_catalog_item', { id, data: payload });
    return localRequest(`/api/catalog/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
  },
  async deleteCatalogItem(id) {
    if (isGasMode()) return gasCall('delete_catalog_item', { id });
    return localRequest(`/api/catalog/${id}`, { method: 'DELETE' });
  },
  async exportJson() {
    if (isGasMode()) return gasCall('export_json');
    return localRequest('/api/export');
  },
  async importJson(data) {
    if (isGasMode()) return gasCall('import_json', data);
    throw new Error('รองรับการนำเข้า JSON ในโหมด Google Drive (ใช้ไฟล์ ZIP ในโหมด Local)');
  },
  async restoreBackupZip(file) {
    const res = await fetch('/api/restore-zip', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/zip',
        'X-Filename': encodeURIComponent(file.name || 'backup.zip'),
      },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `นำเข้าข้อมูลไม่สำเร็จ (${res.status})`);
    return data;
  },
};
