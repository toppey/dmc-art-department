/**
 * DMC Studio — แผนกศิลปกรรม (Art Department Studio Manager)
 * Google Apps Script Backend (Google Sheets Database + Google Drive File Storage)
 *
 * วิธีติดตั้ง (ทำครั้งเดียว):
 * 1. เข้า https://script.google.com → กด "โปรเจกต์ใหม่ (New Project)"
 * 2. ตั้งชื่อโปรเจกต์ เช่น "DMC Art Department API"
 * 3. ลบโค้ดเดิมในไฟล์ Code.gs แล้ววางโค้ดทั้งหมดนี้ลงไป แล้วกดบันทึก (Cmd+S)
 * 4. กดปุ่ม "ทำให้ใช้งานได้ (Deploy)" → "การทำให้ใช้งานได้รายการใหม่ (New deployment)"
 * 5. เลือกประเภท: "เว็บแอป (Web app)"
 *    - ดำเนินการในฐานะ (Execute as): ฉัน (Me)
 *    - ผู้มีสิทธิ์เข้าถึง (Who has access): ทุกคน (Anyone)
 *    (ไม่ต้องกังวลเรื่องความปลอดภัย เพราะระบบมีหน้าล็อกอินด้วยรหัสผ่านของแอปป้องกันทุกคำสั่งครับ)
 * 6. กด "ทำให้ใช้งานได้" → อนุญาตสิทธิ์ Google Drive & Sheets → คัดลอก "URL ของเว็บแอป" (ลงท้ายด้วย /exec)
 * 7. นำ URL ไปวางในหน้าเว็บ GitHub Pages หรือไฟล์ config.js แล้วล็อกอินด้วยรหัสผ่านเริ่มต้น: dmc2569
 */

const APP_FOLDER_NAME = 'DMC Art Department Studio Manager';
const SPREADSHEET_NAME = 'DMC_Art_Department_Database';
const DEFAULT_PASSWORD = 'dmc2569';
const SESSION_TTL_SEC = 30 * 24 * 3600; // 30 days

const TABLES = {
  settings: ['key', 'value'],
  fiscal_years: ['year_be', 'label', 'start_date', 'end_date', 'allocated_budget', 'notes'],
  projects: [
    'id', 'code', 'fiscal_year_be', 'name', 'work_type', 'studio_location', 'program_name',
    'owner_name', 'status', 'start_date', 'end_date', 'description', 'objective',
    'quotation_no', 'quotation_date', 'quotation_valid_days', 'quotation_client',
    'quotation_preparer', 'quotation_reviewer', 'quotation_approver', 'quotation_notes',
    'discount_amount', 'shipping_cost', 'vat_enabled', 'vat_rate', 'contingency_percent',
    'created_at', 'updated_at',
  ],
  budget_items: [
    'id', 'project_id', 'sort_order', 'category', 'item_name', 'spec_notes',
    'quantity', 'unit', 'unit_price', 'shipping_cost',
  ],
  timeline_tasks: [
    'id', 'project_id', 'sort_order', 'title', 'phase', 'assignee',
    'start_date', 'end_date', 'progress', 'status', 'notes',
  ],
  expenses: [
    'id', 'project_id', 'expense_date', 'category', 'description', 'vendor',
    'receipt_no', 'amount', 'payment_method', 'payer_name', 'receipt_status',
    'notes', 'created_at',
  ],
  receipts: [
    'id', 'project_id', 'expense_id', 'original_name', 'stored_name', 'drive_file_id',
    'mime_type', 'file_size', 'uploaded_at',
  ],
  quotation_attachments: [
    'id', 'project_id', 'title', 'original_name', 'stored_name', 'drive_file_id',
    'mime_type', 'file_size', 'uploaded_at', 'attachment_type', 'budget_item_id', 'sort_order',
  ],
  price_catalog: [
    'id', 'category', 'item_name', 'spec_notes', 'unit', 'reference_price',
    'supplier', 'updated_at', 'reference_url', 'price_note',
  ],
};

const PRIVATE_SETTINGS = { auth_secret: true, auth_password_hash: true };

// -------------------- Entry Points --------------------
function doGet(e) {
  return jsonOut({
    ok: true,
    service: 'DMC Art Department Google Drive Backend',
    time: nowIso(),
  });
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const req = JSON.parse(raw);
    const action = String(req.action || '');
    const payload = req.payload || {};
    const token = String(req.token || '');

    const ctx = ensureDatabase();

    // Public endpoints
    if (action === 'health') {
      return jsonOut({ ok: true });
    }
    if (action === 'auth_status') {
      const settings = getSettingsMap(ctx.ss, true);
      const authed = verifyToken(settings.auth_secret, token);
      return jsonOut({
        authenticated: authed,
        org_name: settings.org_name || 'แผนกศิลปกรรม',
        org_subtitle: settings.org_subtitle || '(Art Department)',
        org_logo: './logo.png',
      });
    }
    if (action === 'login') {
      const pw = String(payload.password || '');
      const settings = getSettingsMap(ctx.ss, true);
      if (!verifyPassword(pw, settings.auth_password_hash)) {
        return jsonOut({ error: 'รหัสผ่านไม่ถูกต้อง กรุณาลองใหม่' }, 401);
      }
      const newToken = createToken(settings.auth_secret);
      return jsonOut({ ok: true, token: newToken });
    }
    if (action === 'logout') {
      return jsonOut({ ok: true });
    }

    // Auth check for all other actions
    const allSettings = getSettingsMap(ctx.ss, true);
    if (!verifyToken(allSettings.auth_secret, token)) {
      return jsonOut({ error: 'กรุณาเข้าสู่ระบบก่อนใช้งาน', auth_required: true }, 401);
    }

    // Protected Actions
    switch (action) {
      case 'change_password':
        return handleChangePassword(ctx.ss, payload, allSettings);
      case 'bootstrap':
        return jsonOut(handleBootstrap(ctx.ss, payload.fiscal_year));
      case 'update_settings':
        return jsonOut(handleUpdateSettings(ctx.ss, payload));
      case 'upload_logo':
        return jsonOut(handleUploadLogo(ctx, payload));
      case 'create_fiscal_year':
        return jsonOut(handleCreateFiscalYear(ctx.ss, payload));
      case 'update_fiscal_year':
        return jsonOut(handleUpdateFiscalYear(ctx.ss, payload));
      case 'get_project':
        return jsonOut(handleGetProject(ctx.ss, Number(payload.id)));
      case 'create_project':
        return jsonOut(handleCreateProject(ctx.ss, payload));
      case 'update_project':
        return jsonOut(handleUpdateProject(ctx.ss, Number(payload.id), payload.data || {}));
      case 'delete_project':
        return jsonOut(handleDeleteProject(ctx.ss, Number(payload.id)));
      case 'add_budget_item':
        return jsonOut(handleAddBudgetItem(ctx.ss, Number(payload.project_id), payload.data || {}));
      case 'update_budget_item':
        return jsonOut(handleUpdateBudgetItem(ctx.ss, Number(payload.id), payload.data || {}));
      case 'reorder_budget_items':
        return jsonOut(handleReorderRows(ctx.ss, 'budget_items', Number(payload.project_id), payload.ids || []));
      case 'delete_budget_item':
        return jsonOut(handleDeleteBudgetItem(ctx.ss, Number(payload.id)));
      case 'add_task':
        return jsonOut(handleAddTask(ctx.ss, Number(payload.project_id), payload.data || {}));
      case 'update_task':
        return jsonOut(handleUpdateTask(ctx.ss, Number(payload.id), payload.data || {}));
      case 'delete_task':
        return jsonOut(handleDeleteRow(ctx.ss, 'timeline_tasks', Number(payload.id)));
      case 'add_expense':
        return jsonOut(handleAddExpense(ctx.ss, Number(payload.project_id), payload.data || {}));
      case 'update_expense':
        return jsonOut(handleUpdateExpense(ctx.ss, Number(payload.id), payload.data || {}));
      case 'delete_expense':
        return jsonOut(handleDeleteExpense(ctx.ss, Number(payload.id)));
      case 'upload_receipt':
        return jsonOut(handleUploadReceipt(ctx, payload));
      case 'delete_receipt':
        return jsonOut(handleDeleteReceipt(ctx.ss, Number(payload.id)));
      case 'upload_attachment':
        return jsonOut(handleUploadAttachment(ctx, payload));
      case 'update_attachment':
        return jsonOut(handleUpdateAttachment(ctx.ss, Number(payload.id), payload.data || {}));
      case 'reorder_attachments':
        return jsonOut(handleReorderRows(ctx.ss, 'quotation_attachments', Number(payload.project_id), payload.ids || []));
      case 'delete_attachment':
        return jsonOut(handleDeleteAttachment(ctx.ss, Number(payload.id)));
      case 'get_file_data':
        return jsonOut(handleGetFileData(String(payload.file_id || '')));
      case 'get_catalog':
        return jsonOut(readTable(ctx.ss, 'price_catalog'));
      case 'create_catalog_item':
        return jsonOut(handleCreateCatalogItem(ctx.ss, payload));
      case 'update_catalog_item':
        return jsonOut(handleUpdateCatalogItem(ctx.ss, Number(payload.id), payload.data || {}));
      case 'delete_catalog_item':
        return jsonOut(handleDeleteRow(ctx.ss, 'price_catalog', Number(payload.id)));
      case 'export_json':
        return jsonOut(handleExportJson(ctx.ss));
      case 'import_json':
        return jsonOut(handleImportJson(ctx.ss, payload));
      default:
        return jsonOut({ error: 'Unknown action: ' + action }, 400);
    }
  } catch (err) {
    return jsonOut({ error: String(err && err.message ? err.message : err) }, 500);
  }
}

function jsonOut(obj, statusCode) {
  if (statusCode && statusCode >= 400 && !obj._status) {
    obj._status = statusCode;
  }
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// -------------------- Database & Drive Setup --------------------
function ensureDatabase() {
  const props = PropertiesService.getScriptProperties();
  let rootFolderId = props.getProperty('ROOT_FOLDER_ID');
  let ssId = props.getProperty('SPREADSHEET_ID');
  let rootFolder = null;

  if (rootFolderId) {
    try { rootFolder = DriveApp.getFolderById(rootFolderId); } catch (e) { rootFolder = null; }
  }
  if (!rootFolder) {
    const it = DriveApp.getFoldersByName(APP_FOLDER_NAME);
    rootFolder = it.hasNext() ? it.next() : DriveApp.createFolder(APP_FOLDER_NAME);
    props.setProperty('ROOT_FOLDER_ID', rootFolder.getId());
  }

  const receiptsFolder = getOrCreateSubfolder(rootFolder, 'Receipts');
  const attachmentsFolder = getOrCreateSubfolder(rootFolder, 'Attachments');
  const logosFolder = getOrCreateSubfolder(rootFolder, 'Logos');

  let ss = null;
  if (ssId) {
    try { ss = SpreadsheetApp.openById(ssId); } catch (e) { ss = null; }
  }
  if (!ss) {
    const files = rootFolder.getFilesByName(SPREADSHEET_NAME);
    if (files.hasNext()) {
      ss = SpreadsheetApp.openById(files.next().getId());
    } else {
      ss = SpreadsheetApp.create(SPREADSHEET_NAME);
      const f = DriveApp.getFileById(ss.getId());
      rootFolder.addFile(f);
      try { DriveApp.getRootFolder().removeFile(f); } catch (e) {}
    }
    props.setProperty('SPREADSHEET_ID', ss.getId());
  }

  // Ensure all sheets and header rows exist (and append any newly added columns automatically)
  Object.keys(TABLES).forEach(function (name) {
    let sh = ss.getSheetByName(name);
    const cols = TABLES[name];
    if (!sh) {
      sh = ss.insertSheet(name);
      sh.appendRow(cols);
    } else if (sh.getLastRow() === 0) {
      sh.appendRow(cols);
    } else if (sh.getLastColumn() < cols.length) {
      sh.getRange(1, 1, 1, cols.length).setValues([cols]);
    }
  });
  const defaultSheet = ss.getSheetByName('Sheet1') || ss.getSheetByName('ชีต1');
  if (defaultSheet && ss.getSheets().length > 1) {
    try { ss.deleteSheet(defaultSheet); } catch (e) {}
  }

  seedInitialDataIfNeeded(ss);

  return {
    ss: ss,
    rootFolder: rootFolder,
    receiptsFolder: receiptsFolder,
    attachmentsFolder: attachmentsFolder,
    logosFolder: logosFolder,
  };
}

function getOrCreateSubfolder(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function seedInitialDataIfNeeded(ss) {
  const settings = getSettingsMap(ss, true);
  const defaults = {
    org_logo: './logo.png',
    org_name: 'แผนกศิลปกรรม',
    org_subtitle: '(Art Department)',
    org_address: 'DMC Studio • โทร. 096-364-9655',
    org_tax_id: '',
    default_vat_rate: '0',
    default_preparer: 'กุณฑล สีสาม',
    default_approver: 'พระอนรรฆ สุขชโย',
  };
  Object.keys(defaults).forEach(function (k) {
    if (settings[k] === undefined) setSetting(ss, k, defaults[k]);
  });
  if (!settings.auth_secret) {
    setSetting(ss, 'auth_secret', Utilities.getUuid() + Utilities.getUuid());
  }
  if (!settings.auth_password_hash) {
    setSetting(ss, 'auth_password_hash', hashPassword(DEFAULT_PASSWORD));
  }

  const fys = readTable(ss, 'fiscal_years');
  if (fys.length === 0) {
    const curBe = new Date().getFullYear() + 543;
    [curBe, curBe + 1].forEach(function (yr, idx) {
      const ce = yr - 543;
      insertRow(ss, 'fiscal_years', {
        year_be: yr,
        label: 'ปีงบประมาณ ' + yr,
        start_date: ce + '-01-01',
        end_date: ce + '-12-31',
        allocated_budget: idx === 0 ? 1500000 : 1800000,
        notes: 'งบประมาณประจำปี ' + yr + ' (1 ม.ค. ' + yr + ' – 31 ธ.ค. ' + yr + ')',
      });
    });
  }

  const cat = readTable(ss, 'price_catalog');
  if (cat.length === 0) {
    const ts = nowIso();
    const seed = [
      ['101', 'ไม้อัดยางเกรด A หนา 15 มม.', 'ขนาด 122x244 ซม. สำหรับขึ้นโครงฉาก/โต๊ะ', 'แผ่น', 780, 'ร้านค้าไม้มาตรฐาน'],
      ['101', 'เหล็กกล่อง 1.5x1.5 นิ้ว หนา 1.8 มม.', 'ความยาว 6 เมตร สำหรับโครงสร้างฉาก', 'เส้น', 340, 'ร้านค้าเหล็ก'],
      ['101', 'แผ่นพลาสวูด (Plaswood) หนา 10 มม.', 'ขนาด 122x244 ซม. สำหรับงานตัด CNC/ตกแต่ง', 'แผ่น', 1250, 'ร้านวัสดุฉาก'],
      ['101', 'แผ่นอะคริลิกสีขาวนม หนา 5 มม.', 'ขนาด 122x244 ซม. สำหรับกล่องไฟหลังฉาก', 'แผ่น', 1850, 'ร้านอะคริลิก'],
      ['102', 'เทปผ้า Gaffer Tape สีดำด้าน 2 นิ้ว', 'ProGaff แท้ ไม่ทิ้งคราบกาวบนพื้นสตูดิโอ', 'ม้วน', 490, 'โปรเทป/อุปกรณ์สตูดิโอ'],
      ['102', 'แถบไฟ LED Strip 12V + หม้อแปลง', 'Warm/Cool White ยาว 5 เมตร สำหรับซ่อนไฟฉาก', 'ชุด', 850, 'ร้านอุปกรณ์ไฟ'],
      ['102', 'สีทาฉาก Chroma Key Green', 'ขนาดแกลลอน 3.78 ลิตร สูตรด้านไม่สะท้อนแสง', 'แกลลอน', 3200, 'โปรสตูดิโอซัพพลาย'],
      ['103', 'สีน้ำอะคริลิกกึ่งเงา / สีพ่นอุตสาหกรรม', 'สำหรับซ่อมเก็บสีและดัดแปลงฉากเดิม', 'แกลลอน', 690, 'ไทวัสดุ / โฮมโปร'],
      ['104', 'ชุดลูกรอกรางม่านสตูดิโอ Heavy Duty', '4 ล้อลูกปืน รองรับน้ำหนัก 40 กก./จุด', 'ชุด', 480, 'สเตจริกกิ้ง'],
      ['104', 'ล้อเลื่อนสตูดิโอ Heavy Duty มีเบรก 4 นิ้ว', 'ล้อยางนิ่มไม่ทำให้พื้นสตูดิโอเป็นรอย', 'ลูก', 450, 'ร้านฮาร์ดแวร์'],
    ];
    seed.forEach(function (s, i) {
      insertRow(ss, 'price_catalog', {
        id: i + 1,
        category: s[0],
        item_name: s[1],
        spec_notes: s[2],
        unit: s[3],
        reference_price: s[4],
        supplier: s[5],
        updated_at: ts,
      });
    });
  }
}

// -------------------- Auth & Crypto --------------------
function sha256Hex(text) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}

function hashPassword(pw) {
  const salt = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  return 'sha256$' + salt + '$' + sha256Hex(salt + ':' + pw);
}

function verifyPassword(pw, stored) {
  if (!pw || !stored) return false;
  const parts = String(stored).split('$');
  if (parts.length !== 3 || parts[0] !== 'sha256') return false;
  return sha256Hex(parts[1] + ':' + pw) === parts[2];
}

function createToken(secret) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
  const sig = sha256Hex(secret + '|' + exp);
  return exp + '.' + sig;
}

function verifyToken(secret, token) {
  if (!token || token.indexOf('.') === -1) return false;
  const parts = token.split('.');
  const exp = Number(parts[0]);
  if (!exp || exp < Math.floor(Date.now() / 1000)) return false;
  return sha256Hex(secret + '|' + exp) === parts[1];
}

function handleChangePassword(ss, payload, allSettings) {
  const cur = String(payload.current_password || '');
  const nw = String(payload.new_password || '').trim();
  if (nw.length < 4) return jsonOut({ error: 'รหัสผ่านใหม่ต้องมีอย่างน้อย 4 ตัวอักษร' }, 400);
  if (!verifyPassword(cur, allSettings.auth_password_hash)) {
    return jsonOut({ error: 'รหัสผ่านเดิมไม่ถูกต้อง' }, 400);
  }
  setSetting(ss, 'auth_password_hash', hashPassword(nw));
  const token = createToken(allSettings.auth_secret);
  return jsonOut({ ok: true, token: token });
}

// -------------------- Sheet CRUD Helpers --------------------
function nowIso() {
  return Utilities.formatDate(new Date(), 'Asia/Bangkok', "yyyy-MM-dd'T'HH:mm:ss");
}

function readTable(ss, name) {
  const sh = ss.getSheetByName(name);
  if (!sh || sh.getLastRow() <= 1) return [];
  const cols = TABLES[name];
  const values = sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).getValues();
  const numCols = {
    id: 1, year_be: 1, allocated_budget: 1, fiscal_year_be: 1, project_id: 1,
    sort_order: 1, quantity: 1, unit_price: 1, shipping_cost: 1, discount_amount: 1,
    vat_enabled: 1, vat_rate: 1, contingency_percent: 1, quotation_valid_days: 1,
    progress: 1, amount: 1, expense_id: 1, file_size: 1, reference_price: 1,
  };
  return values
    .filter(function (row) { return row.some(function (c) { return c !== '' && c !== null; }); })
    .map(function (row) {
      const obj = {};
      cols.forEach(function (c, i) {
        let v = row[i];
        if (v instanceof Date) {
          v = Utilities.formatDate(v, 'Asia/Bangkok', 'yyyy-MM-dd');
        }
        if (numCols[c]) {
          if (c === 'expense_id' && (v === '' || v === null)) obj[c] = null;
          else obj[c] = v === '' || v === null ? 0 : Number(v);
        } else {
          obj[c] = v === null || v === undefined ? '' : String(v);
        }
      });
      return obj;
    });
}

function nextId(ss, name) {
  const rows = readTable(ss, name);
  let maxId = 0;
  rows.forEach(function (r) { if (Number(r.id) > maxId) maxId = Number(r.id); });
  return maxId + 1;
}

function insertRow(ss, name, obj) {
  const sh = ss.getSheetByName(name);
  const cols = TABLES[name];
  const row = cols.map(function (c) {
    const v = obj[c];
    return v === null || v === undefined ? '' : v;
  });
  sh.appendRow(row);
  return obj;
}

function updateRowByKey(ss, name, keyCol, keyVal, updater) {
  const sh = ss.getSheetByName(name);
  const cols = TABLES[name];
  const keyIdx = cols.indexOf(keyCol);
  if (!sh || sh.getLastRow() <= 1 || keyIdx < 0) return null;
  const rows = readTable(ss, name);
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][keyCol]) === String(keyVal)) {
      const updated = updater(rows[i]);
      const arr = cols.map(function (c) {
        const v = updated[c];
        return v === null || v === undefined ? '' : v;
      });
      sh.getRange(i + 2, 1, 1, cols.length).setValues([arr]);
      return updated;
    }
  }
  return null;
}

function deleteRowsWhere(ss, name, predicate) {
  const sh = ss.getSheetByName(name);
  if (!sh || sh.getLastRow() <= 1) return [];
  const rows = readTable(ss, name);
  const deleted = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    if (predicate(rows[i])) {
      deleted.push(rows[i]);
      sh.deleteRow(i + 2);
    }
  }
  return deleted;
}

function handleDeleteRow(ss, tableName, id) {
  deleteRowsWhere(ss, tableName, function (r) { return Number(r.id) === id; });
  return { ok: true };
}

function getSettingsMap(ss, includePrivate) {
  const rows = readTable(ss, 'settings');
  const map = {};
  rows.forEach(function (r) {
    if (!includePrivate && PRIVATE_SETTINGS[r.key]) return;
    map[r.key] = r.value;
  });
  return map;
}

function setSetting(ss, key, value) {
  const updated = updateRowByKey(ss, 'settings', 'key', key, function (r) {
    r.value = String(value);
    return r;
  });
  if (!updated) insertRow(ss, 'settings', { key: String(key), value: String(value) });
}

// -------------------- Financials & Dashboard --------------------
function calcFinancials(project, budgetItems, expenses) {
  let subtotal = 0;
  let itemShipping = 0;
  const catProp = {};
  budgetItems.forEach(function (it) {
    const base = Number(it.quantity || 0) * Number(it.unit_price || 0);
    const ship = Number(it.shipping_cost || 0);
    subtotal += base;
    itemShipping += ship;
    const c = String(it.category || '101');
    catProp[c] = (catProp[c] || 0) + base + ship;
  });

  const projShip = Number(project.shipping_cost || 0);
  const shippingTotal = Math.round((itemShipping + projShip) * 100) / 100;
  const contPct = Number(project.contingency_percent || 0);
  const contAmt = Math.round((subtotal * contPct / 100) * 100) / 100;
  const discount = Number(project.discount_amount || 0);
  const grandTotal = Math.round(Math.max(0, subtotal + shippingTotal + contAmt - discount) * 100) / 100;

  let actualTotal = 0;
  const catAct = {};
  expenses.forEach(function (e) {
    const amt = Number(e.amount || 0);
    actualTotal += amt;
    const c = String(e.category || '101');
    catAct[c] = (catAct[c] || 0) + amt;
  });
  actualTotal = Math.round(actualTotal * 100) / 100;

  const remaining = Math.round((grandTotal - actualTotal) * 100) / 100;
  const utilPct = grandTotal > 0 ? Math.round((actualTotal / grandTotal) * 1000) / 10 : 0;

  const allCats = {};
  Object.keys(catProp).forEach(function (c) { allCats[c] = true; });
  Object.keys(catAct).forEach(function (c) { allCats[c] = true; });
  const catSummary = Object.keys(allCats).sort().map(function (c) {
    const p = Math.round((catProp[c] || 0) * 100) / 100;
    const a = Math.round((catAct[c] || 0) * 100) / 100;
    return { category: c, proposed: p, actual: a, variance: Math.round((p - a) * 100) / 100 };
  });

  return {
    subtotal: Math.round(subtotal * 100) / 100,
    item_shipping_total: Math.round(itemShipping * 100) / 100,
    project_shipping_cost: Math.round(projShip * 100) / 100,
    shipping_total: shippingTotal,
    contingency_percent: contPct,
    contingency_amount: contAmt,
    discount_amount: Math.round(discount * 100) / 100,
    before_vat: grandTotal,
    vat_enabled: false,
    vat_rate: 0,
    vat_amount: 0,
    proposed_total: grandTotal,
    actual_total: actualTotal,
    remaining: remaining,
    utilization_pct: utilPct,
    category_summary: catSummary,
  };
}

function calcTimeline(tasks) {
  if (!tasks.length) return { total_tasks: 0, done_tasks: 0, delayed_tasks: 0, avg_progress: 0 };
  const today = nowIso().slice(0, 10);
  let done = 0;
  let delayed = 0;
  let sumProg = 0;
  tasks.forEach(function (t) {
    const p = Number(t.progress || 0);
    sumProg += p;
    if (t.status === 'done' || p >= 100) done++;
    else if (t.status === 'delayed' || (t.end_date && t.end_date < today)) delayed++;
  });
  return {
    total_tasks: tasks.length,
    done_tasks: done,
    delayed_tasks: delayed,
    avg_progress: Math.round(sumProg / tasks.length),
  };
}

function handleBootstrap(ss, requestedFy) {
  const fys = readTable(ss, 'fiscal_years').sort(function (a, b) { return b.year_be - a.year_be; });
  const settings = getSettingsMap(ss, false);
  const catalog = readTable(ss, 'price_catalog').sort(function (a, b) {
    return (a.category + a.item_name).localeCompare(b.category + b.item_name);
  });

  if (!fys.length) {
    return { selected_fiscal_year: null, fiscal_years: [], projects: [], dashboard: {}, settings: settings, catalog: catalog, network: {} };
  }

  const avail = fys.map(function (f) { return f.year_be; });
  let selFy = requestedFy ? Number(requestedFy) : null;
  if (avail.indexOf(selFy) === -1) {
    const curBe = new Date().getFullYear() + 543;
    selFy = avail.indexOf(curBe) !== -1 ? curBe : avail[0];
  }
  const fyObj = fys.find(function (f) { return f.year_be === selFy; });

  const allProjects = readTable(ss, 'projects').filter(function (p) { return p.fiscal_year_be === selFy; });
  allProjects.sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id; });

  const allBi = readTable(ss, 'budget_items');
  const allTasks = readTable(ss, 'timeline_tasks');
  const allExp = readTable(ss, 'expenses');
  const allRec = readTable(ss, 'receipts');
  const allAtt = readTable(ss, 'quotation_attachments');

  const projects = allProjects.map(function (p) {
    const bi = allBi.filter(function (x) { return x.project_id === p.id; });
    const tl = allTasks.filter(function (x) { return x.project_id === p.id; });
    const ex = allExp.filter(function (x) { return x.project_id === p.id; });
    const rc = allRec.filter(function (x) { return x.project_id === p.id; });
    const at = allAtt.filter(function (x) { return x.project_id === p.id; });
    p.financials = calcFinancials(p, bi, ex);
    p.timeline_summary = calcTimeline(tl);
    p.receipt_count = rc.length;
    p.pending_receipt_count = ex.filter(function (x) { return x.receipt_status === 'pending'; }).length;
    p.attachment_count = at.length;
    p.budget_item_count = bi.length;
    p.expense_count = ex.length;
    return p;
  });

  const allocated = Number(fyObj.allocated_budget || 0);
  let totalProp = 0;
  let totalAct = 0;
  let totalPending = 0;
  const byWt = {};
  const bySt = {};
  const byCat = {};

  projects.forEach(function (p) {
    totalProp += p.financials.proposed_total;
    totalAct += p.financials.actual_total;
    totalPending += p.pending_receipt_count;
    bySt[p.status] = (bySt[p.status] || 0) + 1;

    if (!byWt[p.work_type]) byWt[p.work_type] = { work_type: p.work_type, count: 0, proposed: 0, actual: 0 };
    byWt[p.work_type].count += 1;
    byWt[p.work_type].proposed = Math.round((byWt[p.work_type].proposed + p.financials.proposed_total) * 100) / 100;
    byWt[p.work_type].actual = Math.round((byWt[p.work_type].actual + p.financials.actual_total) * 100) / 100;

    p.financials.category_summary.forEach(function (cs) {
      if (!byCat[cs.category]) byCat[cs.category] = { category: cs.category, proposed: 0, actual: 0 };
      byCat[cs.category].proposed = Math.round((byCat[cs.category].proposed + cs.proposed) * 100) / 100;
      byCat[cs.category].actual = Math.round((byCat[cs.category].actual + cs.actual) * 100) / 100;
    });
  });

  totalProp = Math.round(totalProp * 100) / 100;
  totalAct = Math.round(totalAct * 100) / 100;

  return {
    selected_fiscal_year: selFy,
    fiscal_years: fys,
    projects: projects,
    settings: settings,
    catalog: catalog,
    network: { mode: 'google_drive' },
    dashboard: {
      fiscal_year: fyObj,
      allocated_budget: allocated,
      total_proposed: totalProp,
      total_actual: totalAct,
      remaining_from_allocated: Math.round((allocated - totalAct) * 100) / 100,
      unallocated_ceiling: Math.round((allocated - totalProp) * 100) / 100,
      remaining_from_proposed: Math.round((totalProp - totalAct) * 100) / 100,
      proposed_pct_of_allocated: allocated > 0 ? Math.round((totalProp / allocated) * 1000) / 10 : 0,
      actual_pct_of_allocated: allocated > 0 ? Math.round((totalAct / allocated) * 1000) / 10 : 0,
      actual_pct_of_proposed: totalProp > 0 ? Math.round((totalAct / totalProp) * 1000) / 10 : 0,
      project_count: projects.length,
      total_pending_receipts: totalPending,
      by_status: bySt,
      by_work_type: Object.keys(byWt).map(function (k) { return byWt[k]; }),
      by_category: Object.keys(byCat).map(function (k) { return byCat[k]; }),
    },
  };
}

function handleGetProject(ss, pid) {
  const p = readTable(ss, 'projects').find(function (x) { return x.id === pid; });
  if (!p) throw new Error('ไม่พบโครงการที่ต้องการ');

  const bi = readTable(ss, 'budget_items')
    .filter(function (x) { return x.project_id === pid; })
    .sort(function (a, b) { return a.sort_order - b.sort_order || a.id - b.id; });
  const tl = readTable(ss, 'timeline_tasks')
    .filter(function (x) { return x.project_id === pid; })
    .sort(function (a, b) { return a.sort_order - b.sort_order || String(a.start_date).localeCompare(String(b.start_date)); });
  const ex = readTable(ss, 'expenses')
    .filter(function (x) { return x.project_id === pid; })
    .sort(function (a, b) { return String(b.expense_date).localeCompare(String(a.expense_date)) || b.id - a.id; });
  const rc = readTable(ss, 'receipts')
    .filter(function (x) { return x.project_id === pid; })
    .sort(function (a, b) { return String(b.uploaded_at).localeCompare(String(a.uploaded_at)); })
    .map(function (r) {
      r.url = r.drive_file_id ? 'gdrive://' + r.drive_file_id : '';
      r.drive_url = r.drive_file_id ? 'https://drive.google.com/file/d/' + r.drive_file_id + '/view' : '';
      return r;
    });
  const at = readTable(ss, 'quotation_attachments')
    .filter(function (x) { return x.project_id === pid; })
    .sort(function (a, b) { return (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0) || a.id - b.id; })
    .map(function (a) {
      a.attachment_type = a.attachment_type || 'item';
      a.budget_item_id = a.budget_item_id ? Number(a.budget_item_id) : null;
      a.sort_order = Number(a.sort_order) || 0;
      a.url = a.drive_file_id ? 'gdrive://' + a.drive_file_id : '';
      a.drive_url = a.drive_file_id ? 'https://drive.google.com/file/d/' + a.drive_file_id + '/view' : '';
      a.pages = [];
      return a;
    });

  const recByExp = {};
  rc.forEach(function (r) {
    if (r.expense_id) {
      if (!recByExp[r.expense_id]) recByExp[r.expense_id] = [];
      recByExp[r.expense_id].push(r);
    }
  });
  ex.forEach(function (e) { e.receipts = recByExp[e.id] || []; });

  p.budget_items = bi;
  p.timeline_tasks = tl;
  p.expenses = ex;
  p.receipts = rc;
  p.quotation_attachments = at;
  p.pending_receipt_count = ex.filter(function (x) { return x.receipt_status === 'pending'; }).length;
  p.financials = calcFinancials(p, bi, ex);
  p.timeline_summary = calcTimeline(tl);
  return p;
}

// -------------------- Settings & Fiscal Years --------------------
function handleUpdateSettings(ss, payload) {
  Object.keys(payload || {}).forEach(function (k) {
    if (PRIVATE_SETTINGS[k]) return;
    setSetting(ss, k, payload[k]);
  });
  return getSettingsMap(ss, false);
}

function handleUploadLogo(ctx, payload) {
  const bytes = Utilities.base64Decode(String(payload.base64_data || ''));
  const blob = Utilities.newBlob(bytes, payload.mime_type || 'image/png', payload.filename || 'logo.png');
  const file = ctx.logosFolder.createFile(blob);
  const logoRef = 'gdrive://' + file.getId();
  setSetting(ctx.ss, 'org_logo', logoRef);
  return { org_logo: logoRef, drive_file_id: file.getId() };
}

function handleCreateFiscalYear(ss, payload) {
  const yr = Number(payload.year_be);
  if (!yr || yr < 2500 || yr > 2700) throw new Error('กรุณาระบุปีงบประมาณ พ.ศ. ที่ถูกต้อง');
  const existing = readTable(ss, 'fiscal_years').find(function (f) { return f.year_be === yr; });
  if (existing) throw new Error('มีปีงบประมาณนี้อยู่แล้ว');
  const ce = yr - 543;
  const row = {
    year_be: yr,
    label: 'ปีงบประมาณ ' + yr,
    start_date: ce + '-01-01',
    end_date: ce + '-12-31',
    allocated_budget: Number(payload.allocated_budget || 0),
    notes: payload.notes || ('งบประมาณประจำปี ' + yr + ' (1 ม.ค. ' + yr + ' – 31 ธ.ค. ' + yr + ')'),
  };
  return insertRow(ss, 'fiscal_years', row);
}

function handleUpdateFiscalYear(ss, payload) {
  const yr = Number(payload.year_be);
  const updated = updateRowByKey(ss, 'fiscal_years', 'year_be', yr, function (r) {
    if (payload.allocated_budget !== undefined) r.allocated_budget = Number(payload.allocated_budget);
    if (payload.notes !== undefined) r.notes = String(payload.notes);
    return r;
  });
  if (!updated) throw new Error('ไม่พบปีงบประมาณนี้');
  return updated;
}

// -------------------- Projects, Budget, Tasks, Expenses --------------------
function handleCreateProject(ss, payload) {
  const name = String(payload.name || '').trim();
  if (!name) throw new Error('กรุณาระบุชื่อโครงการ');
  const fy = Number(payload.fiscal_year_be || (new Date().getFullYear() + 543));

  const fys = readTable(ss, 'fiscal_years');
  if (!fys.some(function (f) { return f.year_be === fy; })) {
    handleCreateFiscalYear(ss, { year_be: fy, allocated_budget: 0 });
  }

  const settings = getSettingsMap(ss, false);
  const existing = readTable(ss, 'projects').filter(function (p) {
    return String(p.code).indexOf('ART-' + fy + '-') === 0;
  });
  let maxN = 0;
  existing.forEach(function (p) {
    const m = String(p.code).match(/(\d+)$/);
    if (m) maxN = Math.max(maxN, Number(m[1]));
  });
  const seq = ('000' + (maxN + 1)).slice(-3);
  const ts = nowIso();
  const today = ts.slice(0, 10);

  const proj = {
    id: nextId(ss, 'projects'),
    code: payload.code || ('ART-' + fy + '-' + seq),
    fiscal_year_be: fy,
    name: name,
    work_type: payload.work_type || 'set_fabrication',
    studio_location: '',
    program_name: payload.program_name || '',
    owner_name: payload.owner_name || '',
    status: payload.status || 'draft',
    start_date: payload.start_date || today,
    end_date: payload.end_date || today,
    description: payload.description || '',
    objective: payload.objective || '',
    quotation_no: payload.quotation_no || ('QT-' + fy + '-' + seq),
    quotation_date: payload.quotation_date || today,
    quotation_valid_days: 30,
    quotation_client: '',
    quotation_preparer: payload.quotation_preparer || settings.default_preparer || 'กุณฑล สีสาม',
    quotation_reviewer: '',
    quotation_approver: payload.quotation_approver || settings.default_approver || 'พระอนรรฆ สุขชโย',
    quotation_notes: payload.quotation_notes || '',
    discount_amount: Number(payload.discount_amount || 0),
    shipping_cost: Number(payload.shipping_cost || 0),
    vat_enabled: 0,
    vat_rate: 0,
    contingency_percent: Number(payload.contingency_percent || 0),
    created_at: ts,
    updated_at: ts,
  };
  insertRow(ss, 'projects', proj);
  return handleGetProject(ss, proj.id);
}

function handleUpdateProject(ss, pid, data) {
  const updated = updateRowByKey(ss, 'projects', 'id', pid, function (r) {
    Object.keys(data || {}).forEach(function (k) {
      if (k !== 'id' && TABLES.projects.indexOf(k) !== -1) {
        r[k] = data[k];
      }
    });
    r.vat_enabled = 0;
    r.updated_at = nowIso();
    return r;
  });
  if (!updated) throw new Error('ไม่พบโครงการ');
  return handleGetProject(ss, pid);
}

function handleDeleteProject(ss, pid) {
  const recs = deleteRowsWhere(ss, 'receipts', function (r) { return r.project_id === pid; });
  const atts = deleteRowsWhere(ss, 'quotation_attachments', function (r) { return r.project_id === pid; });
  deleteRowsWhere(ss, 'budget_items', function (r) { return r.project_id === pid; });
  deleteRowsWhere(ss, 'timeline_tasks', function (r) { return r.project_id === pid; });
  deleteRowsWhere(ss, 'expenses', function (r) { return r.project_id === pid; });
  deleteRowsWhere(ss, 'projects', function (r) { return r.id === pid; });
  recs.concat(atts).forEach(function (f) {
    if (f.drive_file_id) {
      try { DriveApp.getFileById(f.drive_file_id).setTrashed(true); } catch (e) {}
    }
  });
  return { ok: true };
}

function handleAddBudgetItem(ss, pid, data) {
  const existing = readTable(ss, 'budget_items').filter(function (x) { return x.project_id === pid; });
  let maxSort = 0;
  existing.forEach(function (x) {
    maxSort = Math.max(maxSort, Number(x.sort_order) || 0);
  });
  const item = {
    id: nextId(ss, 'budget_items'),
    project_id: pid,
    sort_order: data.sort_order !== undefined ? Number(data.sort_order) : (maxSort + 1),
    category: data.category || '101',
    item_name: String(data.item_name || '').trim(),
    spec_notes: data.spec_notes || '',
    quantity: Number(data.quantity || 1),
    unit: data.unit || 'ชุด',
    unit_price: Number(data.unit_price || 0),
    shipping_cost: Number(data.shipping_cost || 0),
  };
  return insertRow(ss, 'budget_items', item);
}

function handleDeleteBudgetItem(ss, bid) {
  // Unlink any attachments referencing this deleted budget item
  const sh = ss.getSheetByName('quotation_attachments');
  const cols = TABLES.quotation_attachments;
  const rows = readTable(ss, 'quotation_attachments');
  let changed = false;
  rows.forEach(function (r) {
    if (Number(r.budget_item_id) === bid) {
      r.budget_item_id = '';
      changed = true;
    }
  });
  if (changed && sh && rows.length > 0) {
    const out = [cols].concat(rows.map(function (r) {
      return cols.map(function (c) { return r[c] === undefined || r[c] === null ? '' : r[c]; });
    }));
    sh.getRange(1, 1, out.length, cols.length).setValues(out);
  }
  return handleDeleteRow(ss, 'budget_items', bid);
}

function handleReorderRows(ss, tableName, pid, ids) {
  const sh = ss.getSheetByName(tableName);
  const cols = TABLES[tableName];
  if (!sh || !cols) return { ok: true };
  const orderMap = {};
  (ids || []).forEach(function (id, idx) {
    orderMap[Number(id)] = idx + 1;
  });
  const rows = readTable(ss, tableName);
  let changed = false;
  rows.forEach(function (r) {
    if (Number(r.project_id) === pid && orderMap[Number(r.id)] !== undefined) {
      r.sort_order = orderMap[Number(r.id)];
      changed = true;
    }
  });
  if (changed && rows.length > 0) {
    const out = [cols].concat(rows.map(function (r) {
      return cols.map(function (c) { return r[c] === undefined || r[c] === null ? '' : r[c]; });
    }));
    sh.getRange(1, 1, out.length, cols.length).setValues(out);
  }
  return { ok: true };
}

function handleUpdateBudgetItem(ss, id, data) {
  const updated = updateRowByKey(ss, 'budget_items', 'id', id, function (r) {
    ['category', 'item_name', 'spec_notes', 'unit'].forEach(function (k) {
      if (data[k] !== undefined) r[k] = String(data[k]);
    });
    ['quantity', 'unit_price', 'shipping_cost'].forEach(function (k) {
      if (data[k] !== undefined) r[k] = Number(data[k]);
    });
    return r;
  });
  if (!updated) throw new Error('ไม่พบรายการงบประมาณ');
  return updated;
}

function handleAddTask(ss, pid, data) {
  const prog = Math.max(0, Math.min(100, Number(data.progress || 0)));
  const st = data.status || (prog >= 100 ? 'done' : 'pending');
  const today = nowIso().slice(0, 10);
  const task = {
    id: nextId(ss, 'timeline_tasks'),
    project_id: pid,
    sort_order: Number(data.sort_order || 1),
    title: String(data.title || '').trim(),
    phase: data.phase || 'fabrication',
    assignee: data.assignee || '',
    start_date: data.start_date || today,
    end_date: data.end_date || data.start_date || today,
    progress: st === 'done' ? 100 : prog,
    status: st,
    notes: data.notes || '',
  };
  return insertRow(ss, 'timeline_tasks', task);
}

function handleUpdateTask(ss, id, data) {
  const updated = updateRowByKey(ss, 'timeline_tasks', 'id', id, function (r) {
    ['title', 'phase', 'assignee', 'start_date', 'end_date', 'notes'].forEach(function (k) {
      if (data[k] !== undefined) r[k] = String(data[k]);
    });
    if (data.progress !== undefined) {
      r.progress = Math.max(0, Math.min(100, Number(data.progress)));
      if (data.status === undefined) {
        if (r.progress >= 100) r.status = 'done';
        else if (r.progress > 0 && (r.status === 'pending' || r.status === 'done')) r.status = 'in_progress';
      }
    }
    if (data.status !== undefined) {
      r.status = String(data.status);
      if (r.status === 'done' && data.progress === undefined) r.progress = 100;
    }
    return r;
  });
  if (!updated) throw new Error('ไม่พบขั้นตอนงาน');
  return updated;
}

function handleAddExpense(ss, pid, data) {
  const ts = nowIso();
  const exp = {
    id: nextId(ss, 'expenses'),
    project_id: pid,
    expense_date: data.expense_date || ts.slice(0, 10),
    category: data.category || '101',
    description: String(data.description || '').trim(),
    vendor: data.vendor || '',
    receipt_no: data.receipt_no || '',
    amount: Number(data.amount || 0),
    payment_method: data.payment_method || 'transfer',
    payer_name: data.payer_name || '',
    receipt_status: data.receipt_status || 'pending',
    notes: data.notes || '',
    created_at: ts,
  };
  insertRow(ss, 'expenses', exp);
  exp.receipts = [];
  return exp;
}

function handleUpdateExpense(ss, id, data) {
  const updated = updateRowByKey(ss, 'expenses', 'id', id, function (r) {
    ['expense_date', 'category', 'description', 'vendor', 'receipt_no', 'payment_method', 'payer_name', 'receipt_status', 'notes'].forEach(function (k) {
      if (data[k] !== undefined) r[k] = String(data[k]);
    });
    if (data.amount !== undefined) r.amount = Number(data.amount);
    return r;
  });
  if (!updated) throw new Error('ไม่พบรายการเบิกจ่าย');
  return updated;
}

function handleDeleteExpense(ss, eid) {
  const recs = deleteRowsWhere(ss, 'receipts', function (r) { return Number(r.expense_id) === eid; });
  deleteRowsWhere(ss, 'expenses', function (r) { return Number(r.id) === eid; });
  recs.forEach(function (r) {
    if (r.drive_file_id) {
      try { DriveApp.getFileById(r.drive_file_id).setTrashed(true); } catch (e) {}
    }
  });
  return { ok: true };
}

// -------------------- Google Drive File Uploads & Downloads --------------------
function handleUploadReceipt(ctx, payload) {
  const pid = Number(payload.project_id);
  const eid = payload.expense_id ? Number(payload.expense_id) : null;
  const origName = String(payload.filename || 'receipt.jpg');
  const mime = String(payload.mime_type || 'application/octet-stream');
  const bytes = Utilities.base64Decode(String(payload.base64_data || ''));
  const blob = Utilities.newBlob(bytes, mime, 'P' + pid + '_' + origName);
  const file = ctx.receiptsFolder.createFile(blob);

  const rec = {
    id: nextId(ctx.ss, 'receipts'),
    project_id: pid,
    expense_id: eid,
    original_name: origName,
    stored_name: file.getName(),
    drive_file_id: file.getId(),
    mime_type: mime,
    file_size: bytes.length,
    uploaded_at: nowIso(),
  };
  insertRow(ctx.ss, 'receipts', rec);
  if (eid) {
    updateRowByKey(ctx.ss, 'expenses', 'id', eid, function (e) {
      if (e.receipt_status === 'pending') e.receipt_status = 'attached';
      return e;
    });
  }
  rec.url = 'gdrive://' + rec.drive_file_id;
  rec.drive_url = 'https://drive.google.com/file/d/' + rec.drive_file_id + '/view';
  return rec;
}

function handleDeleteReceipt(ss, rid) {
  const deleted = deleteRowsWhere(ss, 'receipts', function (r) { return Number(r.id) === rid; });
  deleted.forEach(function (r) {
    if (r.drive_file_id) {
      try { DriveApp.getFileById(r.drive_file_id).setTrashed(true); } catch (e) {}
    }
  });
  return { ok: true };
}

function handleUploadAttachment(ctx, payload) {
  const pid = Number(payload.project_id);
  const origName = String(payload.filename || 'document.pdf');
  const title = String(payload.title || origName).trim();
  const mime = String(payload.mime_type || 'application/pdf');
  const attType = payload.attachment_type === 'design' ? 'design' : 'item';
  const biId = (attType !== 'design' && payload.budget_item_id) ? Number(payload.budget_item_id) : '';
  const bytes = Utilities.base64Decode(String(payload.base64_data || ''));
  const blob = Utilities.newBlob(bytes, mime, 'P' + pid + '_' + origName);
  const file = ctx.attachmentsFolder.createFile(blob);

  const existing = readTable(ctx.ss, 'quotation_attachments').filter(function (x) { return x.project_id === pid; });
  let maxSort = 0;
  existing.forEach(function (x) {
    maxSort = Math.max(maxSort, Number(x.sort_order) || 0);
  });

  const att = {
    id: nextId(ctx.ss, 'quotation_attachments'),
    project_id: pid,
    title: title,
    original_name: origName,
    stored_name: file.getName(),
    drive_file_id: file.getId(),
    mime_type: mime,
    file_size: bytes.length,
    uploaded_at: nowIso(),
    attachment_type: attType,
    budget_item_id: biId,
    sort_order: maxSort + 1,
  };
  insertRow(ctx.ss, 'quotation_attachments', att);
  att.budget_item_id = biId ? Number(biId) : null;
  att.url = 'gdrive://' + att.drive_file_id;
  att.drive_url = 'https://drive.google.com/file/d/' + att.drive_file_id + '/view';
  att.pages = [];
  return att;
}

function handleUpdateAttachment(ss, id, data) {
  const updated = updateRowByKey(ss, 'quotation_attachments', 'id', id, function (r) {
    if (data.title !== undefined) r.title = String(data.title).trim() || r.original_name;
    if (data.attachment_type !== undefined) {
      r.attachment_type = data.attachment_type === 'design' ? 'design' : 'item';
    }
    if (data.budget_item_id !== undefined) {
      r.budget_item_id = (r.attachment_type !== 'design' && data.budget_item_id) ? Number(data.budget_item_id) : '';
    } else if (r.attachment_type === 'design') {
      r.budget_item_id = '';
    }
    if (data.sort_order !== undefined) r.sort_order = Number(data.sort_order);
    return r;
  });
  if (!updated) throw new Error('ไม่พบเอกสารแนบ');
  updated.budget_item_id = updated.budget_item_id ? Number(updated.budget_item_id) : null;
  return updated;
}

function handleDeleteAttachment(ss, aid) {
  const deleted = deleteRowsWhere(ss, 'quotation_attachments', function (r) { return Number(r.id) === aid; });
  deleted.forEach(function (a) {
    if (a.drive_file_id) {
      try { DriveApp.getFileById(a.drive_file_id).setTrashed(true); } catch (e) {}
    }
  });
  return { ok: true };
}

function handleGetFileData(fileId) {
  if (!fileId) throw new Error('ไม่พบรหัสไฟล์');
  const file = DriveApp.getFileById(fileId);
  const blob = file.getBlob();
  return {
    file_id: fileId,
    name: file.getName(),
    mime_type: blob.getContentType(),
    base64: Utilities.base64Encode(blob.getBytes()),
  };
}

// -------------------- Price Catalog --------------------
function handleCreateCatalogItem(ss, payload) {
  const item = {
    id: nextId(ss, 'price_catalog'),
    category: payload.category || '101',
    item_name: String(payload.item_name || '').trim(),
    spec_notes: payload.spec_notes || '',
    unit: payload.unit || 'ชุด',
    reference_price: Number(payload.reference_price || 0),
    supplier: payload.supplier || '',
    updated_at: nowIso(),
    reference_url: String(payload.reference_url || '').trim(),
    price_note: String(payload.price_note || '').trim(),
  };
  return insertRow(ss, 'price_catalog', item);
}

function handleUpdateCatalogItem(ss, id, data) {
  const updated = updateRowByKey(ss, 'price_catalog', 'id', id, function (r) {
    ['category', 'item_name', 'spec_notes', 'unit', 'supplier', 'reference_url', 'price_note'].forEach(function (k) {
      if (data[k] !== undefined) r[k] = String(data[k]).trim();
    });
    if (data.reference_price !== undefined) r.reference_price = Number(data.reference_price);
    r.updated_at = nowIso();
    return r;
  });
  if (!updated) throw new Error('ไม่พบรายการในคลังราคากลาง');
  return updated;
}

// -------------------- JSON Export & Import (Migrate from Mac) --------------------
function handleExportJson(ss) {
  const projects = readTable(ss, 'projects').map(function (p) { return handleGetProject(ss, p.id); });
  return {
    exported_at: nowIso(),
    settings: getSettingsMap(ss, false),
    fiscal_years: readTable(ss, 'fiscal_years'),
    catalog: readTable(ss, 'price_catalog'),
    projects: projects,
  };
}

function handleImportJson(ss, data) {
  if (!data || !Array.isArray(data.projects)) {
    throw new Error('ไฟล์ JSON ไม่ถูกต้อง');
  }
  // Merge settings (keeping org_logo as ./logo.png if local upload path)
  if (data.settings) {
    Object.keys(data.settings).forEach(function (k) {
      if (PRIVATE_SETTINGS[k]) return;
      let val = data.settings[k];
      if (k === 'org_logo' && String(val).indexOf('/uploads/') === 0) val = './logo.png';
      if (k === 'org_logo' && val === '/logo.png') val = './logo.png';
      setSetting(ss, k, val);
    });
  }
  // Replace fiscal years if provided
  if (Array.isArray(data.fiscal_years) && data.fiscal_years.length) {
    deleteRowsWhere(ss, 'fiscal_years', function () { return true; });
    data.fiscal_years.forEach(function (fy) { insertRow(ss, 'fiscal_years', fy); });
  }
  // Replace catalog if provided
  if (Array.isArray(data.catalog) && data.catalog.length) {
    deleteRowsWhere(ss, 'price_catalog', function () { return true; });
    data.catalog.forEach(function (c, i) {
      c.id = i + 1;
      insertRow(ss, 'price_catalog', c);
    });
  }
  // Import projects, budget_items, tasks, expenses
  deleteRowsWhere(ss, 'budget_items', function () { return true; });
  deleteRowsWhere(ss, 'timeline_tasks', function () { return true; });
  deleteRowsWhere(ss, 'expenses', function () { return true; });
  deleteRowsWhere(ss, 'projects', function () { return true; });

  let biId = 1, tlId = 1, exId = 1;
  data.projects.forEach(function (p, idx) {
    const newPid = idx + 1;
    const pRow = Object.assign({}, p, { id: newPid, vat_enabled: 0 });
    insertRow(ss, 'projects', pRow);
    (p.budget_items || []).forEach(function (b) {
      insertRow(ss, 'budget_items', Object.assign({}, b, { id: biId++, project_id: newPid }));
    });
    (p.timeline_tasks || []).forEach(function (t) {
      insertRow(ss, 'timeline_tasks', Object.assign({}, t, { id: tlId++, project_id: newPid }));
    });
    (p.expenses || []).forEach(function (e) {
      insertRow(ss, 'expenses', Object.assign({}, e, { id: exId++, project_id: newPid }));
    });
  });

  return { ok: true, imported_projects: data.projects.length };
}
