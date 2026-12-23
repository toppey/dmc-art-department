// REST API Client for Art Department Studio Manager

async function request(url, options = {}) {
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

export const api = {
  getAuthStatus() {
    return request('/api/auth/status');
  },
  login(password) {
    return request('/api/auth/login', { method: 'POST', body: JSON.stringify({ password }) });
  },
  logout() {
    return request('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) });
  },
  changePassword(currentPassword, newPassword) {
    return request('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    });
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
    if (!res.ok) {
      throw new Error(data.error || `นำเข้าข้อมูลไม่สำเร็จ (${res.status})`);
    }
    return data;
  },
  getBootstrap(fiscalYear) {
    const q = fiscalYear ? `?fiscal_year=${encodeURIComponent(fiscalYear)}` : '';
    return request(`/api/bootstrap${q}`);
  },
  updateSettings(payload) {
    return request('/api/settings', { method: 'PUT', body: JSON.stringify(payload) });
  },
  async uploadLogo(file) {
    const res = await fetch('/api/settings/logo', {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'image/png',
        'X-Filename': encodeURIComponent(file.name || 'logo.png'),
      },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `อัปโหลดโลโก้ไม่สำเร็จ (${res.status})`);
    }
    return data;
  },
  createFiscalYear(payload) {
    return request('/api/fiscal-years', { method: 'POST', body: JSON.stringify(payload) });
  },
  updateFiscalYear(yearBe, payload) {
    return request(`/api/fiscal-years/${yearBe}`, { method: 'PUT', body: JSON.stringify(payload) });
  },
  getProject(id) {
    return request(`/api/projects/${id}`);
  },
  createProject(payload) {
    return request('/api/projects', { method: 'POST', body: JSON.stringify(payload) });
  },
  updateProject(id, payload) {
    return request(`/api/projects/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
  },
  deleteProject(id) {
    return request(`/api/projects/${id}`, { method: 'DELETE' });
  },
  addBudgetItem(projectId, payload) {
    return request(`/api/projects/${projectId}/budget-items`, { method: 'POST', body: JSON.stringify(payload) });
  },
  updateBudgetItem(itemId, payload) {
    return request(`/api/budget-items/${itemId}`, { method: 'PUT', body: JSON.stringify(payload) });
  },
  deleteBudgetItem(itemId) {
    return request(`/api/budget-items/${itemId}`, { method: 'DELETE' });
  },
  addTask(projectId, payload) {
    return request(`/api/projects/${projectId}/tasks`, { method: 'POST', body: JSON.stringify(payload) });
  },
  updateTask(taskId, payload) {
    return request(`/api/tasks/${taskId}`, { method: 'PUT', body: JSON.stringify(payload) });
  },
  deleteTask(taskId) {
    return request(`/api/tasks/${taskId}`, { method: 'DELETE' });
  },
  addExpense(projectId, payload) {
    return request(`/api/projects/${projectId}/expenses`, { method: 'POST', body: JSON.stringify(payload) });
  },
  updateExpense(expenseId, payload) {
    return request(`/api/expenses/${expenseId}`, { method: 'PUT', body: JSON.stringify(payload) });
  },
  deleteExpense(expenseId) {
    return request(`/api/expenses/${expenseId}`, { method: 'DELETE' });
  },
  async uploadReceipt(projectId, file, expenseId = null) {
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
    if (!res.ok) {
      throw new Error(data.error || `อัปโหลดไม่สำเร็จ (${res.status})`);
    }
    return data;
  },
  deleteReceipt(receiptId) {
    return request(`/api/receipts/${receiptId}`, { method: 'DELETE' });
  },
  async uploadAttachment(projectId, file, title = '') {
    const res = await fetch(`/api/projects/${projectId}/attachments`, {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-Filename': encodeURIComponent(file.name || 'document.pdf'),
        'X-Title': encodeURIComponent(title || file.name || 'เอกสารแนบ'),
      },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `อัปโหลดเอกสารแนบไม่สำเร็จ (${res.status})`);
    }
    return data;
  },
  deleteAttachment(attachmentId) {
    return request(`/api/attachments/${attachmentId}`, { method: 'DELETE' });
  },
  getCatalog() {
    return request('/api/catalog');
  },
  createCatalogItem(payload) {
    return request('/api/catalog', { method: 'POST', body: JSON.stringify(payload) });
  },
  updateCatalogItem(id, payload) {
    return request(`/api/catalog/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
  },
  deleteCatalogItem(id) {
    return request(`/api/catalog/${id}`, { method: 'DELETE' });
  },
};
