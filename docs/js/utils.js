// Utility helpers: Thai dates, Baht formatting, Baht text, labels

export const WORK_TYPES = {
  set_fabrication: {
    label: 'จัดทำฉากและอุปกรณ์ประกอบฉาก',
    short: 'จัดทำฉากฯ',
    actionVerb: 'จัดทำ',
    color: '#dc2626',
    bg: '#fef2f2',
    border: '#fecaca',
  },
  set_repair: {
    label: 'จัดซ่อมฉากและอุปกรณ์ประกอบฉาก',
    short: 'จัดซ่อมฉากฯ',
    actionVerb: 'จัดซ่อม',
    color: '#d97706',
    bg: '#fffbeb',
    border: '#fde68a',
  },
  equip_procurement: {
    label: 'จัดซื้ออุปกรณ์งานฉาก',
    short: 'จัดซื้ออุปกรณ์',
    actionVerb: 'จัดซื้อ',
    color: '#7c3aed',
    bg: '#f5f3ff',
    border: '#ddd6fe',
  },
  equip_repair: {
    label: 'จัดซ่อมอุปกรณ์งานฉาก',
    short: 'จัดซ่อมอุปกรณ์',
    actionVerb: 'จัดซ่อม',
    color: '#0284c7',
    bg: '#f0f9ff',
    border: '#bae6fd',
  },
};

export const PROJECT_STATUSES = {
  draft: { label: 'เสนองบ / รออนุมัติ', color: '#64748b', bg: '#f1f5f9' },
  approved: { label: 'อนุมัติแล้ว', color: '#2563eb', bg: '#eff6ff' },
  in_progress: { label: 'กำลังดำเนินการ', color: '#d97706', bg: '#fffbeb' },
  completed: { label: 'เสร็จสิ้น', color: '#059669', bg: '#ecfdf5' },
  on_hold: { label: 'ชะลอ / ระงับ', color: '#dc2626', bg: '#fef2f2' },
};

export const CATEGORIES = {
  '101': { label: '101 ค่าฉาก', color: '#dc2626' },
  '102': { label: '102 ค่าอุปกรณ์ประกอบฉาก', color: '#7c3aed' },
  '103': { label: '103 ค่าซ่อมและดัดแปลงฉากเดิม', color: '#d97706' },
  '104': { label: '104 ค่าซ่อมอุปกรณ์สึกหรอ (อุปกรณ์เดิม)', color: '#0284c7' },
};

export const TASK_PHASES = {
  design: { label: 'ออกแบบ / Shop Drawing', color: '#8b5cf6' },
  procurement: { label: 'จัดซื้อวัสดุ', color: '#0284c7' },
  fabrication: { label: 'จัดทำ / ขึ้นโครง', color: '#ea580c' },
  repair: { label: 'ซ่อมบำรุง', color: '#d97706' },
  installation: { label: 'ติดตั้งในสตูดิโอ', color: '#0d9488' },
  inspection: { label: 'ตรวจรับ / ส่งมอบ', color: '#059669' },
};

export const TASK_STATUSES = {
  pending: { label: 'รอดำเนินการ', color: '#64748b', bg: '#f1f5f9' },
  in_progress: { label: 'กำลังทำ', color: '#d97706', bg: '#fffbeb' },
  done: { label: 'เสร็จสิ้น', color: '#059669', bg: '#ecfdf5' },
  delayed: { label: 'ล่าช้า', color: '#dc2626', bg: '#fef2f2' },
};

export const PAYMENT_METHODS = {
  transfer: 'โอนเงิน',
  cash: 'เงินสด',
  petty_cash: 'เงินสดย่อย',
  credit: 'เครดิต/วางบิล',
  po: 'ใบสั่งซื้อ (PO)',
};

export const RECEIPT_STATUSES = {
  attached: { label: 'มีสำเนาใบเสร็จ', color: '#059669', bg: '#ecfdf5' },
  pending: { label: 'รอใบเสร็จ', color: '#d97706', bg: '#fffbeb' },
  voucher: { label: 'ใบสำคัญรับเงิน', color: '#2563eb', bg: '#eff6ff' },
};

const THAI_MONTHS_SHORT = [
  'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
  'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.',
];

const THAI_MONTHS_FULL = [
  'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม',
];

export function esc(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function formatBaht(amount, decimals = 2) {
  const num = Number(amount || 0);
  return num.toLocaleString('th-TH', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatBahtCompact(amount) {
  const num = Number(amount || 0);
  if (Math.abs(num) >= 1_000_000) {
    return `${(num / 1_000_000).toLocaleString('th-TH', { maximumFractionDigits: 2 })} ล.`;
  }
  if (Math.abs(num) >= 100_000) {
    return `${(num / 1_000).toLocaleString('th-TH', { maximumFractionDigits: 0 })} พัน`;
  }
  return formatBaht(num, 0);
}

export function formatDateThai(isoDate, full = false) {
  if (!isoDate) return '-';
  const parts = isoDate.slice(0, 10).split('-');
  if (parts.length !== 3) return isoDate;
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10) - 1;
  const d = parseInt(parts[2], 10);
  if (Number.isNaN(y) || Number.isNaN(m) || Number.isNaN(d) || m < 0 || m > 11) return isoDate;
  const monthName = full ? THAI_MONTHS_FULL[m] : THAI_MONTHS_SHORT[m];
  return `${d} ${monthName} ${y + 543}`;
}

export function todayISO() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatFileSize(bytes) {
  const b = Number(bytes || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

export function isPdfReceipt(rec) {
  const mime = (rec.mime_type || '').toLowerCase();
  const name = (rec.original_name || rec.stored_name || '').toLowerCase();
  return mime.includes('pdf') || name.endsWith('.pdf');
}

// Convert number to Thai Baht text (e.g., 125400.50 -> หนึ่งแสนสองหมื่นห้าพันสี่ร้อยบาทห้าสิบสตางค์)
export function thaiBahtText(amount) {
  const num = Number(amount || 0);
  if (!Number.isFinite(num)) return '';
  if (num === 0) return 'ศูนย์บาทถ้วน';

  const digits = ['ศูนย์', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า'];
  const positions = ['', 'สิบ', 'ร้อย', 'พัน', 'หมื่น', 'แสน', 'ล้าน'];

  function readGroup(numStr) {
    let result = '';
    const len = numStr.length;
    for (let i = 0; i < len; i++) {
      const n = parseInt(numStr[i], 10);
      const pos = len - i - 1;
      if (n === 0) continue;
      if (pos === 0 && n === 1 && len > 1) {
        result += 'เอ็ด';
      } else if (pos === 1 && n === 2) {
        result += 'ยี่สิบ';
      } else if (pos === 1 && n === 1) {
        result += 'สิบ';
      } else {
        result += digits[n] + positions[pos];
      }
    }
    return result;
  }

  function readInteger(intStr) {
    if (intStr === '0') return '';
    let result = '';
    let remaining = intStr;
    while (remaining.length > 6) {
      const cut = remaining.length - 6;
      const head = remaining.slice(0, cut);
      remaining = remaining.slice(cut);
      result += readInteger(head) + 'ล้าน';
    }
    result += readGroup(remaining);
    return result;
  }

  const absNum = Math.abs(num);
  const fixed = absNum.toFixed(2);
  const [bahtPart, satangPart] = fixed.split('.');

  const prefix = num < 0 ? 'ลบ' : '';
  const bahtWords = readInteger(bahtPart);
  const satangNum = parseInt(satangPart, 10);

  if (satangNum === 0) {
    return `${prefix}${bahtWords || 'ศูนย์'}บาทถ้วน`;
  }
  const satangWords = readGroup(String(satangNum));
  return `${prefix}${bahtWords ? `${bahtWords}บาท` : ''}${satangWords}สตางค์`;
}

export function getUtilizationTone(pct) {
  if (pct > 100) return 'danger';
  if (pct >= 85) return 'warning';
  return 'ok';
}

/**
 * Organizes quotation attachments into:
 * 1) designs: set drawings / layouts (printed immediately after the quotation)
 * 2) itemAttachments: spec/price sheets sorted automatically by their linked budget item's order
 *    (unlinked general attachments follow at the end), numbered 1..N
 * 3) refsByItemId: Map<budgetItemId, number[]> for displaying "เอกสารแนบที่ N" under each item
 */
export function organizeQuotationAttachments(items = [], attachments = []) {
  const itemOrder = new Map();
  (items || []).forEach((it, idx) => itemOrder.set(Number(it.id), idx));

  const sortByOrder = (a, b) =>
    (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0) || Number(a.id) - Number(b.id);

  const designs = (attachments || [])
    .filter((a) => a.attachment_type === 'design')
    .sort(sortByOrder)
    .map((a, idx) => ({ ...a, designNo: idx + 1 }));

  const itemAttachments = (attachments || [])
    .filter((a) => a.attachment_type !== 'design')
    .sort((a, b) => {
      const aBid = a.budget_item_id ? Number(a.budget_item_id) : null;
      const bBid = b.budget_item_id ? Number(b.budget_item_id) : null;
      const aIdx = aBid !== null && itemOrder.has(aBid) ? itemOrder.get(aBid) : Number.MAX_SAFE_INTEGER;
      const bIdx = bBid !== null && itemOrder.has(bBid) ? itemOrder.get(bBid) : Number.MAX_SAFE_INTEGER;
      if (aIdx !== bIdx) return aIdx - bIdx;
      return sortByOrder(a, b);
    })
    .map((a, idx) => ({ ...a, attachmentNo: idx + 1 }));

  const refsByItemId = new Map();
  itemAttachments.forEach((a) => {
    const bid = a.budget_item_id ? Number(a.budget_item_id) : null;
    if (bid !== null && itemOrder.has(bid)) {
      if (!refsByItemId.has(bid)) refsByItemId.set(bid, []);
      refsByItemId.get(bid).push(a.attachmentNo);
    }
  });

  return { designs, itemAttachments, refsByItemId };
}

/**
 * Determines true receipt completeness based on actual uploaded files
 * (so expenses without files always show as missing unless explicitly marked as voucher).
 */
export function getExpenseReceiptState(exp) {
  const recs = exp?.receipts || [];
  if (recs.length > 0) {
    return {
      key: 'attached',
      missing: false,
      label: `✓ มีใบเสร็จแล้ว (${recs.length} ไฟล์)`,
      color: '#059669',
      bg: '#ecfdf5',
    };
  }
  if (exp?.receipt_status === 'voucher') {
    return {
      key: 'voucher',
      missing: false,
      label: 'ใบสำคัญรับเงิน',
      color: '#2563eb',
      bg: '#eff6ff',
    };
  }
  return {
    key: 'pending',
    missing: true,
    label: '⚠️ ยังไม่มีใบเสร็จ',
    color: '#d97706',
    bg: '#fffbeb',
  };
}

/**
 * Orders project receipts to match the order of expenses in the summary table,
 * assigns sequential receipt numbers (1..N), and maps each expense ID to its receipt numbers.
 */
export function organizeSummaryReceipts(expenses = [], receipts = []) {
  const expOrder = new Map();
  (expenses || []).forEach((e, idx) => expOrder.set(Number(e.id), { idx, exp: e }));

  const orderedReceipts = [...(receipts || [])]
    .sort((a, b) => {
      const aEid = a.expense_id ? Number(a.expense_id) : null;
      const bEid = b.expense_id ? Number(b.expense_id) : null;
      const aIdx = aEid !== null && expOrder.has(aEid) ? expOrder.get(aEid).idx : Number.MAX_SAFE_INTEGER;
      const bIdx = bEid !== null && expOrder.has(bEid) ? expOrder.get(bEid).idx : Number.MAX_SAFE_INTEGER;
      if (aIdx !== bIdx) return aIdx - bIdx;
      return Number(a.id) - Number(b.id);
    })
    .map((r, idx) => {
      const eid = r.expense_id ? Number(r.expense_id) : null;
      const linked = eid !== null && expOrder.has(eid) ? expOrder.get(eid) : null;
      return {
        ...r,
        receiptNo: idx + 1,
        linkedExpense: linked ? linked.exp : null,
        linkedExpenseIdx: linked ? linked.idx : null,
      };
    });

  const refsByExpenseId = new Map();
  orderedReceipts.forEach((r) => {
    const eid = r.expense_id ? Number(r.expense_id) : null;
    if (eid !== null && expOrder.has(eid)) {
      if (!refsByExpenseId.has(eid)) refsByExpenseId.set(eid, []);
      refsByExpenseId.get(eid).push(r.receiptNo);
    }
  });

  return { orderedReceipts, refsByExpenseId };
}
