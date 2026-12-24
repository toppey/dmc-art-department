import { api } from './api.js?v=20261224e';
import { renderDonutChart, renderProjectBudgetChart } from './charts.js';
import { buildBudgetSummaryPages, buildQuotationPages } from './print.js?v=20261225a';
import {
  CATEGORIES,
  PAYMENT_METHODS,
  PROJECT_STATUSES,
  RECEIPT_STATUSES,
  TASK_PHASES,
  TASK_STATUSES,
  WORK_TYPES,
  esc,
  formatBaht,
  formatDateThai,
  formatFileSize,
  getExpenseReceiptState,
  getUtilizationTone,
  isPdfReceipt,
  organizeQuotationAttachments,
  organizeSummaryReceipts,
  thaiBahtText,
  todayISO,
} from './utils.js?v=20261225a';

const state = {
  view: 'overview', // 'overview' | 'project'
  selectedFiscalYear: null,
  fiscalYears: [],
  settings: {},
  catalog: [],
  network: {},
  dashboard: null,
  projects: [],
  donutMode: 'work_type', // 'work_type' | 'category'
  filters: {
    search: '',
    workType: 'all',
    status: 'all',
    pendingOnly: false,
  },
  activeProject: null,
  activeTab: 'budget', // 'budget' | 'timeline' | 'expenses'
  timelineView: 'gantt', // 'gantt' | 'list'
  expenseCategoryFilter: 'all',
  expenseReceiptFilter: 'all', // 'all' | 'missing'
};

const appEl = document.getElementById('app');
const modalRoot = document.getElementById('modal-root');
const printRoot = document.getElementById('print-root');
const toastRoot = document.getElementById('toast-root');

// ------------------ Toast Notifications ------------------
function showToast(message, type = 'success') {
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  toastRoot.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 260);
  }, 3000);
}

// ------------------ Data Loading ------------------
async function loadOverview(fiscalYear = state.selectedFiscalYear) {
  const data = await api.getBootstrap(fiscalYear);
  state.selectedFiscalYear = data.selected_fiscal_year;
  state.fiscalYears = data.fiscal_years || [];
  state.dashboard = data.dashboard || {};
  state.projects = data.projects || [];
  state.settings = data.settings || {};
  state.catalog = data.catalog || [];
  state.network = data.network || {};
  render();
}

async function refreshCatalog() {
  state.catalog = await api.getCatalog();
}

async function openProject(projectId, tab = null) {
  try {
    const detail = await api.getProject(projectId);
    state.activeProject = detail;
    state.view = 'project';
    if (tab) state.activeTab = tab;
    state.expenseCategoryFilter = 'all';
    state.expenseReceiptFilter = 'all';
    window.scrollTo({ top: 0, behavior: 'smooth' });
    render();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function refreshActiveProject() {
  if (!state.activeProject) return;
  const detail = await api.getProject(state.activeProject.id);
  state.activeProject = detail;
  render();
}

async function goOverview() {
  state.view = 'overview';
  state.activeProject = null;
  await loadOverview(state.selectedFiscalYear);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function normalizeLogoSrc(url) {
  if (!url || url === '/logo.png') return './logo.png';
  return url;
}

function hydrateDriveImages(rootEl = document) {
  rootEl.querySelectorAll('img[data-gdrive-src]').forEach(async (img) => {
    const raw = img.getAttribute('data-gdrive-src');
    if (!raw || !raw.startsWith('gdrive://')) return;
    img.removeAttribute('data-gdrive-src');
    try {
      const blobUrl = await api.resolveMediaUrl(raw);
      img.src = blobUrl;
    } catch {
      img.alt = 'ไม่สามารถโหลดภาพจาก Google Drive ได้';
    }
  });
}

async function prepareProjectForPrint(project, settings, includeAttachments = true, includeReceipts = false) {
  const clonedSettings = { ...settings };
  const logoRaw = normalizeLogoSrc(clonedSettings.org_logo);
  if (logoRaw.startsWith('gdrive://')) {
    try {
      clonedSettings.org_logo = await api.resolveMediaUrl(logoRaw);
    } catch {
      clonedSettings.org_logo = './logo.png';
    }
  } else {
    clonedSettings.org_logo = logoRaw;
  }

  const clonedProject = {
    ...project,
    quotation_attachments: (project.quotation_attachments || []).map((a) => ({ ...a })),
    receipts: (project.receipts || []).map((r) => ({ ...r })),
  };

  if (includeAttachments && clonedProject.quotation_attachments.length > 0) {
    const hasGdrive = clonedProject.quotation_attachments.some((a) => String(a.url || '').startsWith('gdrive://'));
    if (hasGdrive) showToast('กำลังเตรียมหน้าเอกสารแนบจาก Google Drive...', 'info');
    for (const att of clonedProject.quotation_attachments) {
      if (String(att.url || '').startsWith('gdrive://')) {
        try {
          att.pages = await api.resolveAttachmentPages(att);
        } catch (err) {
          showToast(`ไม่สามารถแปลงหน้าไฟล์ ${att.original_name}: ${err.message}`, 'error');
        }
      }
    }
  }

  if (includeReceipts && clonedProject.receipts.length > 0) {
    const hasGdriveRec = clonedProject.receipts.some((r) => String(r.url || '').startsWith('gdrive://'));
    if (hasGdriveRec) showToast('กำลังโหลดสำเนาใบเสร็จจาก Google Drive...', 'info');
    for (const rec of clonedProject.receipts) {
      if (String(rec.url || '').startsWith('gdrive://')) {
        try {
          if (isPdfReceipt(rec)) {
            rec.pages = await api.resolveAttachmentPages(rec);
          } else {
            rec.url = await api.resolveMediaUrl(rec.url);
          }
        } catch (err) {
          showToast(`ไม่สามารถโหลดสำเนาใบเสร็จ ${rec.original_name}: ${err.message}`, 'error');
        }
      }
    }
  }

  return { project: clonedProject, settings: clonedSettings };
}

// ------------------ Main Render ------------------
function render() {
  appEl.innerHTML = `
    ${renderTopbar()}
    <main class="main-container">
      ${state.view === 'overview' ? renderOverview() : renderProjectWorkspace()}
    </main>
  `;
  bindEvents();
  hydrateDriveImages(appEl);
}

function renderTopbar() {
  const fyOptions = state.fiscalYears
    .map(
      (fy) =>
        `<option value="${fy.year_be}" ${fy.year_be === state.selectedFiscalYear ? 'selected' : ''}>ปีงบประมาณ ${fy.year_be}</option>`
    )
    .join('');
  const rawLogo = normalizeLogoSrc(state.settings?.org_logo);
  const logoAttr = rawLogo.startsWith('gdrive://')
    ? `src="./logo.png" data-gdrive-src="${esc(rawLogo)}"`
    : `src="${esc(rawLogo)}"`;

  return `
    <header class="topbar">
      <div class="topbar-inner">
        <div class="brand" id="btn-brand-home" role="button" tabindex="0">
          <div class="brand-logo">
            <img ${logoAttr} alt="DMC Studio" />
          </div>
          <div class="brand-text">
            <div class="brand-title">DMC Studio</div>
            <div class="brand-sub">แผนกศิลปกรรม (Art Department)</div>
          </div>
        </div>

        <div class="topbar-controls">
          <div class="fy-select-wrap">
            <label class="sr-only" for="fy-select">ปีงบประมาณ</label>
            <select id="fy-select" class="fy-select" title="เลือกปีงบประมาณ">
              ${fyOptions}
            </select>
          </div>
          <button class="btn btn-ghost btn-icon-mobile" id="btn-open-catalog" title="คลังวัสดุ / ราคากลาง">
            <span class="ico">📚</span>
            <span class="btn-lbl">ราคากลาง</span>
          </button>
          <button class="btn btn-ghost btn-icon-mobile" id="btn-open-settings" title="ตั้งค่า & เชื่อมต่อ iPhone">
            <span class="ico">⚙️</span>
            <span class="btn-lbl">ตั้งค่า / iPhone</span>
          </button>
          <button class="btn btn-primary" id="btn-new-project">
            <span>+ โครงการใหม่</span>
          </button>
        </div>
      </div>
    </header>
  `;
}

// ------------------ Overview & Annual Dashboard ------------------
function renderOverview() {
  const dash = state.dashboard || {};
  const fy = dash.fiscal_year || {};
  const allocated = dash.allocated_budget || 0;
  const proposed = dash.total_proposed || 0;
  const actual = dash.total_actual || 0;
  const remainingAnnual = dash.remaining_from_allocated || 0;
  const actualPctAlloc = dash.actual_pct_of_allocated || 0;
  const propPctAlloc = dash.proposed_pct_of_allocated || 0;
  const actualPctProp = dash.actual_pct_of_proposed || 0;

  const filteredProjects = state.projects.filter((p) => {
    if (state.filters.workType !== 'all' && p.work_type !== state.filters.workType) return false;
    if (state.filters.status !== 'all' && p.status !== state.filters.status) return false;
    if (state.filters.pendingOnly && !(p.pending_receipt_count > 0)) return false;
    if (state.filters.search.trim()) {
      const q = state.filters.search.trim().toLowerCase();
      const hay = `${p.code} ${p.name} ${p.objective || ''} ${p.owner_name}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const totalPendingReceipts = dash.total_pending_receipts || 0;

  const statusCounts = dash.by_status || {};
  const statusSummaryLine = [
    statusCounts.in_progress ? `กำลังทำ ${statusCounts.in_progress}` : '',
    statusCounts.draft ? `เสนองบ ${statusCounts.draft}` : '',
    statusCounts.approved ? `อนุมัติ ${statusCounts.approved}` : '',
    statusCounts.completed ? `เสร็จสิ้น ${statusCounts.completed}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const meterActualWidth = Math.min(100, actualPctAlloc);
  const meterPropWidth = Math.min(100, propPctAlloc);
  const meterTone = getUtilizationTone(actualPctAlloc);

  return `
    <section class="fy-hero">
      <div class="fy-hero-left">
        <div class="eyebrow">ภาพรวมงบประมาณและโครงการ</div>
        <h1 class="page-title">${esc(fy.label || `ปีงบประมาณ ${state.selectedFiscalYear}`)}</h1>
        <p class="fy-period">
          ระยะเวลา: ${formatDateThai(fy.start_date)} – ${formatDateThai(fy.end_date)}
          ${statusSummaryLine ? ` <span class="dot-sep">•</span> ${statusSummaryLine}` : ''}
        </p>
      </div>
      <div class="fy-hero-actions">
        <button class="btn btn-outline btn-sm" id="btn-edit-fy-budget">ปรับวงเงินปี ${state.selectedFiscalYear}</button>
        <button class="btn btn-outline btn-sm" id="btn-add-fy">+ เพิ่มปีงบประมาณ</button>
      </div>
    </section>

    ${
      totalPendingReceipts > 0
        ? `<div class="pending-alert-bar">
            <div class="pending-alert-text">
              <span>⚠️</span>
              <span><strong>แจ้งเตือนใบเสร็จค้างส่ง:</strong> มีรายการเบิกจ่ายที่ยังรอใบเสร็จทั้งหมด <strong>${totalPendingReceipts} รายการ</strong> ในปีงบประมาณ ${state.selectedFiscalYear}</span>
            </div>
            <button class="btn btn-sm ${state.filters.pendingOnly ? 'btn-dark' : 'btn-outline'}" id="btn-toggle-pending-only">
              ${state.filters.pendingOnly ? 'แสดงทุกโครงการ' : 'ดูเฉพาะโครงการที่รอใบเสร็จ'}
            </button>
          </div>`
        : ''
    }

    <section class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">วงเงินงบประมาณประจำปี</div>
        <div class="kpi-value">฿${formatBaht(allocated, 0)}</div>
        <div class="kpi-sub">จัดสรรให้ฝ่ายศิลปกรรม ปี ${state.selectedFiscalYear}</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">งบกันไว้ใช้ทั้งปี (${dash.project_count || 0} โครงการ)</div>
        <div class="kpi-value text-accent">฿${formatBaht(proposed, 0)}</div>
        <div class="kpi-sub">
          ${propPctAlloc}% ของวงเงินประจำปี
          ${dash.unallocated_ceiling >= 0 ? `· เหลือกันงบได้ ฿${formatBaht(dash.unallocated_ceiling, 0)}` : `· เกินวงเงิน ฿${formatBaht(Math.abs(dash.unallocated_ceiling), 0)}`}
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">เบิกจ่ายจริงสะสม</div>
        <div class="kpi-value text-primary">฿${formatBaht(actual, 0)}</div>
        <div class="kpi-sub">${actualPctAlloc}% ของวงเงินปี · ${actualPctProp}% ของงบกันไว้</div>
      </div>

      <div class="kpi-card">
        <div class="kpi-label">งบคงเหลือจากวงเงินประจำปี</div>
        <div class="kpi-value ${remainingAnnual < 0 ? 'text-danger' : 'text-ok'}">
          ${remainingAnnual < 0 ? '-' : ''}฿${formatBaht(Math.abs(remainingAnnual), 0)}
        </div>
        <div class="kpi-sub">คงเหลือเทียบงบกันไว้ ฿${formatBaht(dash.remaining_from_proposed || 0, 0)}</div>
      </div>
    </section>

    <section class="card annual-meter-card">
      <div class="annual-meter-head">
        <div>
          <strong>สัดส่วนการใช้งบประมาณประจำปี ${state.selectedFiscalYear}</strong>
          <span class="muted"> (ใช้จ่ายจริงเทียบวงเงินที่ได้รับจัดสรร)</span>
        </div>
        <div class="annual-meter-pct tone-${meterTone}">ใช้จริง ${actualPctAlloc}% / กันงบไว้ ${propPctAlloc}%</div>
      </div>
      <div class="dual-progress">
        <div class="dual-progress-proposed" style="width:${meterPropWidth}%"></div>
        <div class="dual-progress-actual tone-${meterTone}" style="width:${meterActualWidth}%"></div>
      </div>
      <div class="annual-meter-legend">
        <span><i class="legend-dot dot-actual"></i> เบิกจ่ายจริง ฿${formatBaht(actual, 0)}</span>
        <span><i class="legend-dot dot-proposed"></i> งบกันไว้ใช้ทั้งปี ฿${formatBaht(proposed, 0)}</span>
        <span><i class="legend-dot dot-ceiling"></i> วงเงินปี ฿${formatBaht(allocated, 0)}</span>
      </div>
    </section>

    <section class="charts-grid">
      <div class="card">
        <div class="card-head">
          <h2>เปรียบเทียบงบเสนอ vs ใช้จริง (รายโครงการ)</h2>
          <span class="muted-sm">คลิกแท่งเพื่อเปิดโครงการ</span>
        </div>
        ${renderProjectBudgetChart(state.projects)}
      </div>

      <div class="card">
        <div class="card-head">
          <h2>สัดส่วนงบประมาณ</h2>
          <div class="seg-control">
            <button class="seg-btn ${state.donutMode === 'work_type' ? 'active' : ''}" data-donut-mode="work_type">ประเภทงาน</button>
            <button class="seg-btn ${state.donutMode === 'category' ? 'active' : ''}" data-donut-mode="category">หมวดค่าใช้จ่าย</button>
          </div>
        </div>
        ${renderDonutChart(
          state.donutMode === 'work_type' ? dash.by_work_type : dash.by_category,
          state.donutMode
        )}
      </div>
    </section>

    <section class="projects-section">
      <div class="section-bar">
        <div class="section-bar-title">
          <h2>โครงการในปีงบประมาณ ${state.selectedFiscalYear}</h2>
          <span class="count-pill">${filteredProjects.length} โครงการ</span>
        </div>

        <div class="filter-controls">
          <input
            type="search"
            id="project-search"
            class="input input-search"
            placeholder="ค้นหาชื่อโครงการ, รหัส, สตูดิโอ..."
            value="${esc(state.filters.search)}"
          />
          <select id="filter-status" class="input input-sm">
            <option value="all">ทุกสถานะ</option>
            ${Object.entries(PROJECT_STATUSES)
              .map(
                ([k, v]) =>
                  `<option value="${k}" ${state.filters.status === k ? 'selected' : ''}>${v.label}</option>`
              )
              .join('')}
          </select>
        </div>
      </div>

      <div class="worktype-pills">
        <button class="pill-btn ${state.filters.workType === 'all' ? 'active' : ''}" data-filter-wt="all">ทั้งหมด</button>
        ${Object.entries(WORK_TYPES)
          .map(
            ([k, v]) =>
              `<button class="pill-btn ${state.filters.workType === k ? 'active' : ''}" data-filter-wt="${k}">${v.label}</button>`
          )
          .join('')}
      </div>

      ${
        filteredProjects.length
          ? `<div class="project-grid">${filteredProjects.map(renderProjectCard).join('')}</div>`
          : `<div class="empty-state card">
              <div class="empty-icon">🎬</div>
              <h3>ไม่พบโครงการที่ตรงกับเงื่อนไข</h3>
              <p>ลองเปลี่ยนตัวกรอง หรือกดสร้างโครงการใหม่สำหรับปีงบประมาณ ${state.selectedFiscalYear}</p>
              <button class="btn btn-primary" id="btn-empty-new-project">+ สร้างโครงการใหม่</button>
            </div>`
      }
    </section>
  `;
}

function renderProjectCard(p) {
  const wt = WORK_TYPES[p.work_type] || WORK_TYPES.set_fabrication;
  const st = PROJECT_STATUSES[p.status] || PROJECT_STATUSES.draft;
  const fin = p.financials;
  const tl = p.timeline_summary;
  const isOver = fin.remaining < 0;
  const tone = getUtilizationTone(fin.utilization_pct);
  const showProgress =
    p.status !== 'completed' &&
    p.status !== 'cancelled' &&
    (tl.total_tasks || 0) > 0;
  const cardStateClass =
    p.status === 'completed'
      ? 'pcard-completed'
      : p.status === 'cancelled'
        ? 'pcard-cancelled'
        : 'pcard-active';

  return `
    <article class="project-card ${cardStateClass}" data-open-project="${p.id}" role="button" tabindex="0">
      <div class="pcard-top">
        <span class="code-chip">${esc(p.code)}</span>
        <div class="pcard-badges">
          <span class="badge" style="color:${wt.color};background:${wt.bg};border:1px solid ${wt.border}">${wt.short}</span>
          <span class="badge" style="color:${st.color};background:${st.bg}">${st.label}</span>
        </div>
      </div>

      <h3 class="pcard-title">${esc(p.name)}</h3>

      <div class="pcard-meta">
        ${p.owner_name ? `<span>👤 ${esc(p.owner_name)}</span>` : ''}
        <span>📅 ${formatDateThai(p.start_date)} – ${formatDateThai(p.end_date)}</span>
      </div>

      ${
        showProgress
          ? `<div class="pcard-progress">
              <div class="pcard-prog-head">
                <span>ความคืบหน้าแผนงาน (${tl.done_tasks}/${tl.total_tasks} งาน)</span>
                <strong>${tl.avg_progress}% ${tl.delayed_tasks > 0 ? `<span class="text-danger">· ล่าช้า ${tl.delayed_tasks}</span>` : ''}</strong>
              </div>
              <div class="mini-bar">
                <div class="mini-bar-fill" style="width:${tl.avg_progress}%"></div>
              </div>
            </div>`
          : ''
      }

      <div class="pcard-finance">
        <div class="pcard-fin-grid">
          <div>
            <div class="fin-lbl">งบที่เสนอ</div>
            <div class="fin-val">฿${formatBaht(fin.proposed_total, 0)}</div>
          </div>
          <div>
            <div class="fin-lbl">ใช้จ่ายจริง</div>
            <div class="fin-val ${isOver ? 'text-danger' : ''}">฿${formatBaht(fin.actual_total, 0)}</div>
          </div>
          <div>
            <div class="fin-lbl">${isOver ? 'เกินงบ' : 'คงเหลือ'}</div>
            <div class="fin-val ${isOver ? 'text-danger' : 'text-ok'}">฿${formatBaht(Math.abs(fin.remaining), 0)}</div>
          </div>
        </div>
        <div class="mini-bar mini-bar-budget">
          <div class="mini-bar-fill tone-${tone}" style="width:${Math.min(100, fin.utilization_pct)}%"></div>
        </div>
        <div class="pcard-foot">
          <span>ใช้งบแล้ว ${fin.utilization_pct}%</span>
          <span class="pcard-foot-right">
            ${p.pending_receipt_count > 0 ? `<span class="badge-pending-sm">⚠️ รอใบเสร็จ ${p.pending_receipt_count}</span>` : ''}
            <span>🧾 ${p.receipt_count} ไฟล์ · เปิด →</span>
          </span>
        </div>
      </div>
    </article>
  `;
}

// ------------------ Project Workspace ------------------
function renderProjectWorkspace() {
  const p = state.activeProject;
  if (!p) return '';
  const wt = WORK_TYPES[p.work_type] || WORK_TYPES.set_fabrication;
  const fin = p.financials;
  const tl = p.timeline_summary;
  const isOver = fin.remaining < 0;
  const showProgress =
    p.status !== 'completed' &&
    p.status !== 'cancelled' &&
    (tl.total_tasks || 0) > 0;

  return `
    <div class="workspace-nav">
      <button class="btn btn-ghost btn-sm" id="btn-back-overview">← กลับหน้าภาพรวมปี ${p.fiscal_year_be}</button>
      <div class="ws-nav-actions">
        <button class="btn btn-outline btn-sm" id="btn-edit-project">แก้ไขข้อมูลโครงการ</button>
        <button class="btn btn-danger-ghost btn-sm" id="btn-delete-project">ลบโครงการ</button>
      </div>
    </div>

    <section class="card project-header-card">
      <div class="ph-main">
        <div class="ph-badges">
          <span class="code-chip">${esc(p.code)}</span>
          <span class="badge" style="color:${wt.color};background:${wt.bg};border:1px solid ${wt.border}">${wt.label}</span>
          <span class="badge badge-neutral">ปีงบประมาณ ${p.fiscal_year_be}</span>
        </div>
        <h1 class="ph-title">${esc(p.name)}</h1>
        ${p.objective ? `<p class="ph-desc"><strong>วัตถุประสงค์:</strong> ${esc(p.objective)}</p>` : ''}
        ${p.description && p.description !== p.objective ? `<p class="ph-desc">${esc(p.description)}</p>` : ''}
        <div class="ph-meta-row">
          ${p.program_name ? `<span>📺 <strong>รายการ/งาน:</strong> ${esc(p.program_name)}</span>` : ''}
          <span>👤 <strong>ผู้รับผิดชอบ:</strong> ${esc(p.owner_name || '-')}</span>
          <span>📅 <strong>กำหนดเวลา${esc(wt.actionVerb || 'ดำเนินการ')}:</strong> ${formatDateThai(p.start_date)} – ${formatDateThai(p.end_date)}</span>
        </div>
      </div>

      <div class="ph-side">
        <label class="field-lbl-sm" for="inline-status-select">สถานะโครงการ</label>
        <select id="inline-status-select" class="input status-select">
          ${Object.entries(PROJECT_STATUSES)
            .map(([k, v]) => `<option value="${k}" ${p.status === k ? 'selected' : ''}>${v.label}</option>`)
            .join('')}
        </select>

        <div class="ph-quick-nums">
          <div>
            <span>งบเสนอสุทธิ</span>
            <strong>฿${formatBaht(fin.proposed_total, 0)}</strong>
          </div>
          <div>
            <span>ใช้จ่ายจริง</span>
            <strong class="${isOver ? 'text-danger' : ''}">฿${formatBaht(fin.actual_total, 0)}</strong>
          </div>
          ${
            showProgress
              ? `<div>
                  <span>ความคืบหน้า</span>
                  <strong>${tl.avg_progress}%</strong>
                </div>`
              : `<div>
                  <span>${isOver ? 'เกินงบ' : 'คงเหลือ'}</span>
                  <strong class="${isOver ? 'text-danger' : 'text-ok'}">฿${formatBaht(Math.abs(fin.remaining), 0)}</strong>
                </div>`
          }
        </div>
      </div>
    </section>

    <nav class="tabs-bar" role="tablist">
      <button class="tab-btn ${state.activeTab === 'budget' ? 'active' : ''}" data-tab="budget">
        <span>📋 เสนองบ &amp; ใบเสนอราคา</span>
        <span class="tab-pill">${p.budget_items.length}</span>
      </button>
      <button class="tab-btn ${state.activeTab === 'timeline' ? 'active' : ''}" data-tab="timeline">
        <span>📅 แผนจัดทำ &amp; Timeline</span>
        ${showProgress ? `<span class="tab-pill">${tl.avg_progress}%</span>` : (tl.total_tasks > 0 ? `<span class="tab-pill">${tl.total_tasks}</span>` : '')}
      </button>
      <button class="tab-btn ${state.activeTab === 'expenses' ? 'active' : ''}" data-tab="expenses">
        <span>🧾 บัญชีใช้งบจริง &amp; ใบเสร็จ</span>
        <span class="tab-pill">${p.expenses.length}</span>
      </button>
    </nav>

    <div class="tab-content">
      ${state.activeTab === 'budget' ? renderBudgetTab(p) : ''}
      ${state.activeTab === 'timeline' ? renderTimelineTab(p) : ''}
      ${state.activeTab === 'expenses' ? renderExpensesTab(p) : ''}
    </div>
  `;
}

// ------------------ Tab 1: Budget Proposal & Quotation ------------------
function renderBudgetTab(p) {
  const fin = p.financials;
  const items = p.budget_items || [];
  const attachments = p.quotation_attachments || [];
  const wtObj = WORK_TYPES[p.work_type] || WORK_TYPES.set_fabrication;
  const actionVerb = wtObj.actionVerb || 'จัดทำ';
  const { designs, itemAttachments, refsByItemId } = organizeQuotationAttachments(items, attachments);
  const itemById = new Map(items.map((it, idx) => [Number(it.id), { item: it, idx }]));

  const rowsHtml = items.length
    ? items
        .map((it, idx) => {
          const cat = CATEGORIES[it.category] || { label: it.category, color: '#64748b' };
          const total = Number(it.quantity) * Number(it.unit_price);
          const ship = Number(it.shipping_cost || 0);
          const attRefs = refsByItemId.get(Number(it.id)) || [];
          return `
            <tr>
              <td class="c-center muted">${idx + 1}</td>
              <td>
                <div class="tbl-title">${esc(it.item_name)}</div>
                <div class="tbl-sub">
                  <span class="cat-dot" style="background:${cat.color}"></span>${esc(cat.label)}
                  ${it.spec_notes ? ` · ${esc(it.spec_notes)}` : ''}
                  ${ship > 0 ? ` · <span class="text-accent">ค่าขนส่ง/เพิ่มเติม +฿${formatBaht(ship)}</span>` : ''}
                  ${attRefs.length ? ` · <span class="tbl-attach-pill">📎 เอกสารแนบที่ ${attRefs.join(', ')}</span>` : ''}
                </div>
              </td>
              <td class="c-right">${formatBaht(it.quantity, Number.isInteger(Number(it.quantity)) ? 0 : 2)} ${esc(it.unit)}</td>
              <td class="c-right">฿${formatBaht(it.unit_price)}</td>
              <td class="c-right"><strong>฿${formatBaht(total)}</strong></td>
              <td class="c-right actions-cell">
                <button class="btn-ico btn-move" data-move-budget="${it.id}" data-dir="-1" title="เลื่อนขึ้น" ${idx === 0 ? 'disabled' : ''}>↑</button>
                <button class="btn-ico btn-move" data-move-budget="${it.id}" data-dir="1" title="เลื่อนลง" ${idx === items.length - 1 ? 'disabled' : ''}>↓</button>
                <button class="btn-ico" data-edit-budget="${it.id}" title="แก้ไข / แนบเอกสาร">✏️</button>
                <button class="btn-ico" data-del-budget="${it.id}" title="ลบ">🗑️</button>
              </td>
            </tr>
          `;
        })
        .join('')
    : `<tr><td colspan="6" class="empty-cell">ยังไม่มีรายการเสนองบประมาณ กด "+ เพิ่มรายการ" เพื่อเริ่มต้น</td></tr>`;

  function renderAttachmentRow(a, list, idx, groupKind) {
    const pdf = isPdfReceipt(a);
    const isDesign = groupKind === 'design';
    const linked = !isDesign && a.budget_item_id ? itemById.get(Number(a.budget_item_id)) : null;
    const tagHtml = isDesign
      ? `<span class="attach-order-tag is-design">${designs.length > 1 ? `แบบฉากที่ ${a.designNo}` : 'แบบฉาก'}</span>`
      : `<span class="attach-order-tag">เอกสารแนบที่ ${a.attachmentNo}</span>`;
    const linkChipHtml = isDesign
      ? ''
      : linked
        ? `<span class="attach-link-pill">🔗 ข้อ ${linked.idx + 1}: ${esc(linked.item.item_name)}</span>`
        : `<span class="attach-link-pill is-unlinked">ไม่ได้ผูกกับข้อรายการ (ต่อท้าย)</span>`;

    // Allow ↑/↓ within designs freely; within itemAttachments when neighbor shares same budget_item_id (or both unlinked)
    const prev = idx > 0 ? list[idx - 1] : null;
    const next = idx < list.length - 1 ? list[idx + 1] : null;
    const sameBucket = (x, y) => {
      if (!x || !y) return false;
      if (isDesign) return true;
      const xb = x.budget_item_id && itemById.has(Number(x.budget_item_id)) ? Number(x.budget_item_id) : null;
      const yb = y.budget_item_id && itemById.has(Number(y.budget_item_id)) ? Number(y.budget_item_id) : null;
      return xb === yb;
    };
    const canUp = sameBucket(a, prev);
    const canDown = sameBucket(a, next);
    const moveHint = !isDesign && linked
      ? 'เรียงอัตโนมัติตามลำดับข้อรายการ (เลื่อนข้อในตารางด้านบนเพื่อเปลี่ยนลำดับ)'
      : 'สลับลำดับเอกสาร';

    return `
      <div class="attach-row ${isDesign ? 'attach-row-design' : ''}">
        <div class="attach-main" data-view-attachment="${a.id}" role="button" tabindex="0">
          <span class="attach-icon ${pdf ? 'is-pdf' : 'is-img'}">${pdf ? 'PDF' : 'IMG'}</span>
          <div class="attach-info">
            <div class="attach-title-line">
              ${tagHtml}
              <span class="attach-title">${esc(a.title || a.original_name)}</span>
            </div>
            <div class="attach-meta">
              ${linkChipHtml}
              <span>${esc(a.original_name)} · ${formatFileSize(a.file_size)}</span>
            </div>
          </div>
        </div>
        <div class="attach-actions">
          <button class="btn-ico btn-move" data-move-attachment="${a.id}" data-group="${groupKind}" data-dir="-1" title="${canUp ? 'เลื่อนขึ้น' : moveHint}" ${canUp ? '' : 'disabled'}>↑</button>
          <button class="btn-ico btn-move" data-move-attachment="${a.id}" data-group="${groupKind}" data-dir="1" title="${canDown ? 'เลื่อนลง' : moveHint}" ${canDown ? '' : 'disabled'}>↓</button>
          <button class="btn-ico" data-edit-attachment="${a.id}" title="แก้ไขชื่อ / ผูกกับรายการ / เปลี่ยนประเภท">✏️</button>
          <button class="btn btn-outline btn-sm" data-view-attachment="${a.id}">เปิดดู</button>
          ${
            a.drive_url
              ? `<a class="btn btn-outline btn-sm" href="${esc(a.drive_url)}" target="_blank" rel="noopener" title="เปิดใน Google Drive">Drive</a>`
              : `<a class="btn btn-outline btn-sm" href="${esc(a.url)}" download="${esc(a.original_name)}">⬇️</a>`
          }
          <button class="btn-ico" data-del-attachment="${a.id}" title="ลบเอกสารแนบ">🗑️</button>
        </div>
      </div>
    `;
  }

  const attachmentsHtml =
    designs.length || itemAttachments.length
      ? `
        ${
          designs.length
            ? `<div class="attach-group">
                <div class="attach-group-head">🎨 แบบฉาก / แบบงาน (${designs.length} ไฟล์) <span class="muted-sm">— พิมพ์ต่อจากใบเสนอราคาทันที</span></div>
                <div class="attach-list">
                  ${designs.map((a, idx) => renderAttachmentRow(a, designs, idx, 'design')).join('')}
                </div>
              </div>`
            : ''
        }
        ${
          itemAttachments.length
            ? `<div class="attach-group">
                <div class="attach-group-head">📎 เอกสารแนบประกอบรายการ (${itemAttachments.length} ไฟล์) <span class="muted-sm">— เรียงเลขตามลำดับรายการในใบเสนอราคาอัตโนมัติ</span></div>
                <div class="attach-list">
                  ${itemAttachments.map((a, idx) => renderAttachmentRow(a, itemAttachments, idx, 'item')).join('')}
                </div>
              </div>`
            : ''
        }
      `
      : `<div class="muted-sm" style="padding:10px 0">ยังไม่มีแบบฉากหรือเอกสารแนบ — กด <strong>"+ แนบแบบฉาก"</strong> เพื่อแนบแบบต่อจากใบเสนอราคา หรือ <strong>"+ แนบเอกสาร"</strong> / แนบในแต่ละรายการเพื่อให้เรียงลำดับอัตโนมัติครับ</div>`;

  return `
    <div class="tab-toolbar">
      <div>
        <h2>รายการประมาณการงบประมาณ &amp; ใบเสนอราคา</h2>
        <p class="muted-sm">เลขที่ใบเสนอราคา: <strong>${esc(p.quotation_no || '-')}</strong> · วันที่ ${formatDateThai(p.quotation_date)}</p>
      </div>
      <div class="toolbar-btns">
        <button class="btn btn-outline" id="btn-edit-quotation-meta">ตั้งค่าใบเสนอราคา</button>
        <button class="btn btn-outline" id="btn-pick-from-catalog">📚 เลือกจากราคากลาง</button>
        <button class="btn btn-dark" id="btn-print-quotation">🖨️ ออกใบเสนอราคา / ชุดนำเสนอ (PDF)</button>
        <button class="btn btn-primary" id="btn-add-budget-item">+ เพิ่มรายการ</button>
      </div>
    </div>

    <div class="card table-card">
      ${
        items.length > 1
          ? `<div class="table-subbar">
              <span class="muted-sm">ใช้ปุ่ม ↑ ↓ เพื่อสลับลำดับรายการ (เลขเอกสารแนบจะเรียงตามให้อัตโนมัติ)</span>
              <button type="button" class="btn btn-outline btn-xs" id="btn-sort-budget-cat">⇅ เรียงตามหมวดหมู่ (101–104)</button>
            </div>`
          : ''
      }
      <div class="table-responsive">
        <table class="data-table">
          <thead>
            <tr>
              <th style="width:44px" class="c-center">#</th>
              <th>รายการ / สเปควัสดุ</th>
              <th style="width:120px" class="c-right">จำนวน</th>
              <th style="width:125px" class="c-right">ราคา/หน่วย</th>
              <th style="width:135px" class="c-right">รวมเป็นเงิน</th>
              <th style="width:136px" class="c-right">จัดลำดับ / แก้ไข</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </div>

    <div class="budget-summary-grid">
      <div class="card">
        <h3>ข้อมูลหัวเอกสารและผู้ลงนามใบเสนอราคา</h3>
        <div class="meta-kv-list">
          <div style="grid-column:1 / -1"><span>วัตถุประสงค์:</span><strong>${esc(p.objective || p.description || '-')}</strong></div>
          <div><span>ผู้เสนอ${esc(actionVerb)}:</span><strong>${esc(p.quotation_preparer || '-')}</strong></div>
          <div><span>ผู้อนุมัติ:</span><strong>${esc(p.quotation_approver || '-')}</strong></div>
        </div>
        ${
          p.quotation_notes
            ? `<div class="note-box"><strong>หมายเหตุ/เงื่อนไข:</strong><br>${esc(p.quotation_notes).replaceAll('\n', '<br>')}</div>`
            : `<div class="muted-sm" style="margin-top:10px">ยังไม่ได้ระบุหมายเหตุเพิ่มเติมในใบเสนอราคา</div>`
        }
      </div>

      <div class="card summary-totals-card">
        <div class="sum-row"><span>รวมค่าวัสดุและดำเนินงาน</span><strong>฿${formatBaht(fin.subtotal)}</strong></div>
        ${
          fin.shipping_total > 0
            ? `<div class="sum-row"><span>ค่าขนส่ง / ค่าใช้จ่ายเพิ่มเติม</span><strong>+฿${formatBaht(fin.shipping_total)}</strong></div>`
            : ''
        }
        ${
          fin.contingency_percent > 0
            ? `<div class="sum-row"><span>ค่าเผื่อฉุกเฉิน (${fin.contingency_percent}%)</span><strong>฿${formatBaht(fin.contingency_amount)}</strong></div>`
            : ''
        }
        ${
          fin.discount_amount > 0
            ? `<div class="sum-row"><span>ส่วนลด</span><strong class="text-ok">-฿${formatBaht(fin.discount_amount)}</strong></div>`
            : ''
        }
        <div class="sum-grand">
          <div>
            <div class="sum-grand-lbl">ยอดรวมสุทธิ</div>
            <div class="sum-grand-thai">(${esc(thaiBahtText(fin.proposed_total))})</div>
          </div>
          <div class="sum-grand-val">฿${formatBaht(fin.proposed_total)}</div>
        </div>
      </div>
    </div>

    <div class="card" style="margin-top:16px">
      <div class="card-head">
        <div>
          <h3>📎 แบบฉาก &amp; เอกสารแนบประกอบใบเสนอราคา (${attachments.length} ไฟล์)</h3>
          <p class="muted-sm">ลำดับชุดนำเสนอ: ใบเสนอราคา → แบบฉาก (ถ้ามี) → เอกสารแนบเรียงตามลำดับรายการ</p>
        </div>
        <div class="toolbar-btns">
          <button class="btn btn-outline btn-sm" id="btn-add-design">🎨 + แนบแบบฉาก</button>
          <button class="btn btn-outline btn-sm" id="btn-add-attachment">📎 + แนบเอกสาร (PDF / รูป)</button>
        </div>
      </div>
      ${attachmentsHtml}
    </div>
  `;
}

// ------------------ Tab 2: Production Plan & Timeline ------------------
function renderTimelineTab(p) {
  const tasks = p.timeline_tasks || [];
  const tl = p.timeline_summary;

  return `
    <div class="tab-toolbar">
      <div>
        <h2>แผนจัดทำ &amp; Timeline ติดตามงาน</h2>
        <p class="muted-sm">
          ความคืบหน้ารวม <strong>${tl.avg_progress}%</strong> · เสร็จแล้ว ${tl.done_tasks}/${tl.total_tasks} ขั้นตอน
          ${tl.delayed_tasks > 0 ? `· <span class="text-danger">เลยกำหนด ${tl.delayed_tasks} ขั้นตอน</span>` : ''}
        </p>
      </div>
      <div class="toolbar-btns">
        <div class="seg-control">
          <button class="seg-btn ${state.timelineView === 'gantt' ? 'active' : ''}" data-tl-view="gantt">Gantt Timeline</button>
          <button class="seg-btn ${state.timelineView === 'list' ? 'active' : ''}" data-tl-view="list">รายการงาน</button>
        </div>
        <button class="btn btn-primary" id="btn-add-task">+ เพิ่มขั้นตอนงาน</button>
      </div>
    </div>

    ${
      tasks.length === 0
        ? `<div class="card empty-state">
            <div class="empty-icon">🗓️</div>
            <h3>ยังไม่มีแผนงานและไทม์ไลน์</h3>
            <p>เพิ่มขั้นตอนงาน เช่น ออกแบบ, สั่งซื้อวัสดุ, ขึ้นโครงฉาก, ทำสี, ติดตั้งในสตูดิโอ เพื่อติดตามความคืบหน้า</p>
            <button class="btn btn-primary" id="btn-empty-add-task">+ เพิ่มขั้นตอนแรก</button>
          </div>`
        : state.timelineView === 'gantt'
          ? renderGanttChart(p, tasks)
          : renderTaskList(tasks)
    }
  `;
}

function renderGanttChart(p, tasks) {
  const dates = [];
  if (p.start_date) dates.push(new Date(p.start_date));
  if (p.end_date) dates.push(new Date(p.end_date));
  tasks.forEach((t) => {
    if (t.start_date) dates.push(new Date(t.start_date));
    if (t.end_date) dates.push(new Date(t.end_date));
  });

  const minMs = Math.min(...dates.map((d) => d.getTime())) - 86400000;
  const maxMs = Math.max(...dates.map((d) => d.getTime())) + 86400000 * 2;
  const totalDays = Math.max(7, Math.ceil((maxMs - minMs) / 86400000));

  // Build tick labels (up to 7 evenly spaced ticks)
  const tickCount = Math.min(7, totalDays);
  const ticks = [];
  for (let i = 0; i <= tickCount; i++) {
    const frac = i / tickCount;
    const ms = minMs + frac * (maxMs - minMs);
    const iso = new Date(ms).toISOString().slice(0, 10);
    ticks.push({ pct: frac * 100, label: formatDateThai(iso) });
  }

  const todayMs = new Date(todayISO()).getTime();
  const showToday = todayMs >= minMs && todayMs <= maxMs;
  const todayPct = ((todayMs - minMs) / (maxMs - minMs)) * 100;

  const rowsHtml = tasks
    .map((t) => {
      const sMs = new Date(t.start_date).getTime();
      const eMs = Math.max(sMs + 86400000, new Date(t.end_date).getTime() + 86400000);
      const leftPct = Math.max(0, ((sMs - minMs) / (maxMs - minMs)) * 100);
      const widthPct = Math.max(3, ((eMs - sMs) / (maxMs - minMs)) * 100);
      const phase = TASK_PHASES[t.phase] || { label: t.phase, color: '#ea580c' };
      const st = TASK_STATUSES[t.status] || TASK_STATUSES.pending;
      const isOverdue = t.status !== 'done' && t.progress < 100 && t.end_date < todayISO();
      const barColor = t.status === 'done' ? '#059669' : isOverdue || t.status === 'delayed' ? '#dc2626' : phase.color;

      return `
        <div class="gantt-row">
          <div class="gantt-label-col" data-edit-task="${t.id}" title="คลิกเพื่อแก้ไขขั้นตอน">
            <div class="gantt-task-title">
              <span class="cat-dot" style="background:${phase.color}"></span>
              <span>${esc(t.title)}</span>
            </div>
            <div class="gantt-task-sub">
              <span>${esc(t.assignee || phase.label)}</span>
              <span class="badge-xs" style="color:${st.color};background:${st.bg}">${isOverdue ? 'เลยกำหนด' : st.label}</span>
            </div>
          </div>
          <div class="gantt-track-col">
            ${showToday ? `<div class="gantt-today-line" style="left:${todayPct.toFixed(2)}%"></div>` : ''}
            <div
              class="gantt-bar"
              data-edit-task="${t.id}"
              style="left:${leftPct.toFixed(2)}%;width:${Math.min(100 - leftPct, widthPct).toFixed(2)}%;background:${barColor}22;border-color:${barColor}"
              title="${esc(t.title)} (${formatDateThai(t.start_date)} – ${formatDateThai(t.end_date)}) • ${t.progress}%"
            >
              <div class="gantt-bar-fill" style="width:${t.progress}%;background:${barColor}"></div>
              <span class="gantt-bar-text">${t.progress}%</span>
            </div>
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <div class="card gantt-card">
      <div class="gantt-scroll">
        <div class="gantt-inner">
          <div class="gantt-header">
            <div class="gantt-label-col">ขั้นตอน / ผู้รับผิดชอบ</div>
            <div class="gantt-track-col gantt-axis">
              ${ticks
                .map((tk) => `<span class="gantt-tick" style="left:${tk.pct.toFixed(1)}%">${tk.label}</span>`)
                .join('')}
              ${showToday ? `<span class="gantt-today-badge" style="left:${todayPct.toFixed(2)}%">วันนี้</span>` : ''}
            </div>
          </div>
          ${rowsHtml}
        </div>
      </div>
      <div class="gantt-footnote">คลิกที่แถบงานหรือชื่อขั้นตอนเพื่อแก้ไขวันที่/สถานะ · บน iPhone สามารถเลื่อนซ้าย-ขวาได้ หรือสลับไปมุมมอง "รายการงาน" เพื่อติ๊กอัปเดตได้เร็วขึ้น</div>
    </div>
  `;
}

function renderTaskList(tasks) {
  const today = todayISO();
  return `
    <div class="task-list">
      ${tasks
        .map((t) => {
          const phase = TASK_PHASES[t.phase] || { label: t.phase, color: '#64748b' };
          const st = TASK_STATUSES[t.status] || TASK_STATUSES.pending;
          const isDone = t.status === 'done' || t.progress >= 100;
          const isOverdue = !isDone && t.end_date < today;
          return `
            <div class="card task-item ${isDone ? 'task-done' : ''}">
              <div class="task-item-left">
                <button
                  class="task-check ${isDone ? 'checked' : ''}"
                  data-toggle-task="${t.id}"
                  data-is-done="${isDone ? '1' : '0'}"
                  title="${isDone ? 'เปลี่ยนเป็นกำลังทำ' : 'ทำเครื่องหมายเสร็จสิ้น'}"
                >${isDone ? '✓' : ''}</button>
                <div class="task-info">
                  <div class="task-title-row">
                    <span class="task-title">${esc(t.title)}</span>
                    <span class="badge-xs" style="color:${phase.color};background:${phase.color}18">${phase.label}</span>
                    <span class="badge-xs" style="color:${isOverdue ? '#dc2626' : st.color};background:${isOverdue ? '#fef2f2' : st.bg}">${isOverdue ? 'เลยกำหนด' : st.label}</span>
                  </div>
                  <div class="task-meta">
                    <span>📅 ${formatDateThai(t.start_date)} – ${formatDateThai(t.end_date)}</span>
                    ${t.assignee ? `<span>👤 ${esc(t.assignee)}</span>` : ''}
                    ${t.notes ? `<span>📝 ${esc(t.notes)}</span>` : ''}
                  </div>
                </div>
              </div>

              <div class="task-item-right">
                <div class="task-slider-wrap">
                  <input
                    type="range"
                    min="0"
                    max="100"
                    step="5"
                    value="${t.progress}"
                    class="task-slider"
                    data-task-slider="${t.id}"
                  />
                  <span class="task-pct-val" id="task-pct-${t.id}">${t.progress}%</span>
                </div>
                <div class="task-actions">
                  <button class="btn-ico" data-edit-task="${t.id}" title="แก้ไข">✏️</button>
                  <button class="btn-ico" data-del-task="${t.id}" title="ลบ">🗑️</button>
                </div>
              </div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

// ------------------ Tab 3: Actual Expenses, Receipts & Summary ------------------
function renderExpensesTab(p) {
  const fin = p.financials;
  const isOver = fin.remaining < 0;
  const tone = getUtilizationTone(fin.utilization_pct);
  const allExpenses = p.expenses || [];
  const { orderedReceipts, refsByExpenseId } = organizeSummaryReceipts(allExpenses, p.receipts || []);

  const missingCount = allExpenses.filter((e) => getExpenseReceiptState(e).missing).length;
  const completeCount = allExpenses.length - missingCount;

  const filteredExpenses = allExpenses.filter((e) => {
    if (state.expenseCategoryFilter !== 'all' && e.category !== state.expenseCategoryFilter) return false;
    if (state.expenseReceiptFilter === 'missing' && !getExpenseReceiptState(e).missing) return false;
    return true;
  });

  const catSummaryRows = (fin.category_summary || [])
    .map((c) => {
      const meta = CATEGORIES[c.category] || { label: c.category, color: '#64748b' };
      const pct = c.proposed > 0 ? Math.round((c.actual / c.proposed) * 100) : c.actual > 0 ? 100 : 0;
      const over = c.variance < 0;
      return `
        <div class="cat-comp-row">
          <div class="cat-comp-head">
            <span><span class="cat-dot" style="background:${meta.color}"></span><strong>${esc(meta.label)}</strong></span>
            <span class="cat-comp-vals">
              ใช้จริง <strong>฿${formatBaht(c.actual, 0)}</strong> / เสนอ ฿${formatBaht(c.proposed, 0)}
              <span class="${over ? 'text-danger' : 'text-ok'}">(${over ? '-' : '+'}฿${formatBaht(Math.abs(c.variance), 0)})</span>
            </span>
          </div>
          <div class="mini-bar">
            <div class="mini-bar-fill ${over ? 'tone-danger' : ''}" style="width:${Math.min(100, pct)}%;${!over ? `background:${meta.color}` : ''}"></div>
          </div>
        </div>
      `;
    })
    .join('');

  const expenseRows = filteredExpenses.length
    ? filteredExpenses
        .map((e) => {
          const cat = CATEGORIES[e.category] || { label: e.category, color: '#64748b' };
          const pm = PAYMENT_METHODS[e.payment_method] || e.payment_method;
          const rs = getExpenseReceiptState(e);
          const recs = e.receipts || [];
          const recRefs = refsByExpenseId.get(Number(e.id)) || [];
          return `
            <div class="expense-row ${rs.missing ? 'is-missing-receipt' : ''}">
              <div class="expense-main">
                <div class="expense-head">
                  <span class="expense-date">${formatDateThai(e.expense_date)}</span>
                  <span class="badge-xs" style="color:${cat.color};background:${cat.color}18">${cat.label}</span>
                  <span class="badge-xs" style="color:${rs.color};background:${rs.bg}">${rs.label}</span>
                  ${recRefs.length ? `<span class="tbl-attach-pill">ใบเสร็จที่ ${recRefs.join(', ')}</span>` : ''}
                  ${e.receipt_no ? `<span class="code-chip-xs">เลขที่ ${esc(e.receipt_no)}</span>` : ''}
                </div>
                <div class="expense-desc">${esc(e.description)}</div>
                <div class="expense-meta">
                  ${e.vendor ? `<span>🏪 ${esc(e.vendor)}</span>` : ''}
                  <span>💳 ${esc(pm)}</span>
                  ${e.payer_name ? `<span>👤 ${esc(e.payer_name)}</span>` : ''}
                  ${e.notes ? `<span>📝 ${esc(e.notes)}</span>` : ''}
                </div>
                <div class="expense-receipts-bar">
                  ${recs
                    .map(
                      (r) => `
                      <button class="receipt-chip" data-view-receipt="${r.id}">
                        ${isPdfReceipt(r) ? '📄' : '🖼️'} ${esc(r.original_name)}
                      </button>
                    `
                    )
                    .join('')}
                  <label class="receipt-upload-chip ${rs.missing ? 'is-missing' : ''}" title="ถ่ายรูปหรือเลือกไฟล์สำเนาใบเสร็จสำหรับรายการนี้">
                    ${rs.missing ? '📷 + แนบสำเนาใบเสร็จ' : '📷 เพิ่มใบเสร็จ'}
                    <input type="file" accept="image/*,.pdf" multiple class="sr-only js-exp-receipt-input" data-expense-id="${e.id}" />
                  </label>
                </div>
              </div>

              <div class="expense-right">
                <div class="expense-amount">฿${formatBaht(e.amount)}</div>
                <div class="expense-actions">
                  <button class="btn-ico" data-edit-expense="${e.id}" title="แก้ไข / แนบใบเสร็จ">✏️</button>
                  <button class="btn-ico" data-del-expense="${e.id}" title="ลบ">🗑️</button>
                </div>
              </div>
            </div>
          `;
        })
        .join('')
    : `<div class="empty-cell">${
        state.expenseReceiptFilter === 'missing'
          ? '✓ ไม่มีรายการที่ขาดใบเสร็จในหมวดนี้แล้ว'
          : 'ยังไม่มีรายการเบิกจ่ายจริงในหมวดนี้ กด "+ บันทึกรายจ่ายจริง" เพื่อเพิ่มข้อมูล'
      }</div>`;

  const receiptGalleryHtml = orderedReceipts.length
    ? `<div class="receipt-gallery">
        ${orderedReceipts
          .map((r) => {
            const pdf = isPdfReceipt(r);
            const linkLabel = r.linkedExpense
              ? `🔗 ข้อ ${r.linkedExpenseIdx + 1}: ${r.linkedExpense.description}`
              : 'ใบเสร็จทั่วไป (ยังไม่ผูกข้อ)';
            return `
              <div class="receipt-thumb-card">
                <div class="receipt-thumb-media" data-view-receipt="${r.id}">
                  <span class="receipt-num-badge">ใบเสร็จที่ ${r.receiptNo}</span>
                  ${
                    pdf
                      ? `<div class="pdf-placeholder"><span>PDF</span><small>คลิกเปิดดู</small></div>`
                      : String(r.url || '').startsWith('gdrive://')
                        ? `<img src="./logo.png" data-gdrive-src="${esc(r.url)}" alt="${esc(r.original_name)}" loading="lazy" />`
                        : `<img src="${esc(r.url)}" alt="${esc(r.original_name)}" loading="lazy" />`
                  }
                </div>
                <div class="receipt-thumb-foot">
                  <div class="receipt-thumb-link" title="${esc(linkLabel)}">${esc(linkLabel)}</div>
                  <div class="receipt-thumb-name" title="${esc(r.original_name)}">${esc(r.original_name)}</div>
                  <div class="receipt-thumb-meta">
                    <span>${formatFileSize(r.file_size)}</span>
                    <button class="btn-ico-sm" data-del-receipt="${r.id}" title="ลบไฟล์">🗑️</button>
                  </div>
                </div>
              </div>
            `;
          })
          .join('')}
      </div>`
    : `<div class="muted-sm" style="padding:14px 0">ยังไม่มีไฟล์สำเนาใบเสร็จแนบในโครงการนี้ (แนะนำให้กดปุ่ม "📷 แนบสำเนาใบเสร็จ" ที่แต่ละรายการเบิกจ่ายด้านบน เพื่อให้เชื่อมเลขใบเสร็จอัตโนมัติครับ)</div>`;

  const receiptStatusStripHtml =
    allExpenses.length > 0
      ? `
        <div class="receipt-check-strip">
          <div class="receipt-check-summary">
            <span>หลักฐานใบเสร็จ: <strong>ครบแล้ว ${completeCount}/${allExpenses.length} รายการ</strong></span>
            ${
              missingCount === 0
                ? `<span class="badge-xs" style="color:#059669;background:#ecfdf5">✓ แนบใบเสร็จครบทุกรายการแล้ว</span>`
                : `<button type="button" id="btn-filter-missing-receipts" class="receipt-missing-toggle ${state.expenseReceiptFilter === 'missing' ? 'active' : ''}">
                    ⚠️ ยังไม่มีใบเสร็จ (${missingCount} รายการ)${state.expenseReceiptFilter === 'missing' ? ' · กำลังกรอง ✕' : ' · กดเพื่อกรองดู'}
                  </button>`
            }
          </div>
        </div>
      `
      : '';

  return `
    <div class="tab-toolbar">
      <div>
        <h2>บัญชีการใช้งบจริง สำเนาใบเสร็จ &amp; สรุปงบประมาณ</h2>
        <p class="muted-sm">ติดตามค่าใช้จ่ายจริงเทียบงบประมาณที่เสนอ พร้อมตรวจสอบความครบถ้วนของสำเนาใบเสร็จทุกรายการ</p>
      </div>
      <div class="toolbar-btns">
        <button class="btn btn-dark" id="btn-print-summary">🖨️ ออกรายงานสรุปงบ (PDF)</button>
        <button class="btn btn-primary" id="btn-add-expense">+ บันทึกรายจ่ายจริง</button>
      </div>
    </div>

    <div class="kpi-grid kpi-grid-compact">
      <div class="kpi-card">
        <div class="kpi-label">งบที่เสนอ</div>
        <div class="kpi-value">฿${formatBaht(fin.proposed_total)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">ใช้จ่ายจริงสะสม</div>
        <div class="kpi-value text-primary">฿${formatBaht(fin.actual_total)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${isOver ? 'เกินงบประมาณ' : 'คงเหลือในโครงการ'}</div>
        <div class="kpi-value ${isOver ? 'text-danger' : 'text-ok'}">${isOver ? '-' : ''}฿${formatBaht(Math.abs(fin.remaining))}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">อัตราการใช้งบ</div>
        <div class="kpi-value tone-${tone}">${fin.utilization_pct}%</div>
        <div class="mini-bar" style="margin-top:8px"><div class="mini-bar-fill tone-${tone}" style="width:${Math.min(100, fin.utilization_pct)}%"></div></div>
      </div>
    </div>

    <div class="card" style="margin-bottom:16px">
      <div class="card-head">
        <h3>เปรียบเทียบงบเสนอ vs ใช้จริง แยกตามหมวดค่าใช้จ่าย</h3>
      </div>
      ${catSummaryRows || '<div class="muted-sm">ยังไม่มีข้อมูลเปรียบเทียบ</div>'}
    </div>

    <div class="card" style="margin-bottom:16px">
      <div class="card-head">
        <h3>รายการเบิกจ่ายจริง (${filteredExpenses.length}${filteredExpenses.length !== allExpenses.length ? ` / ${allExpenses.length}` : ''} รายการ)</h3>
        <select id="expense-cat-filter" class="input input-sm">
          <option value="all">ทุกหมวดหมู่</option>
          ${Object.entries(CATEGORIES)
            .map(
              ([k, v]) =>
                `<option value="${k}" ${state.expenseCategoryFilter === k ? 'selected' : ''}>${v.label}</option>`
            )
            .join('')}
        </select>
      </div>
      ${receiptStatusStripHtml}
      <div class="expense-list">${expenseRows}</div>
    </div>

    <div class="card">
      <div class="card-head">
        <h3>คลังสำเนาใบเสร็จโครงการ (${orderedReceipts.length} ไฟล์)</h3>
        <label class="btn btn-outline btn-sm" style="cursor:pointer">
          📷 อัปโหลดใบเสร็จทั่วไป
          <input type="file" accept="image/*,.pdf" multiple class="sr-only" id="project-receipt-upload" />
        </label>
      </div>
      ${receiptGalleryHtml}
    </div>
  `;
}

// ------------------ Event Binding ------------------
function bindEvents() {
  document.getElementById('btn-brand-home')?.addEventListener('click', () => {
    if (state.view !== 'overview') goOverview();
  });

  document.getElementById('fy-select')?.addEventListener('change', async (e) => {
    const yr = parseInt(e.target.value, 10);
    state.selectedFiscalYear = yr;
    state.view = 'overview';
    state.activeProject = null;
    await loadOverview(yr);
  });

  document.getElementById('btn-open-catalog')?.addEventListener('click', () => openCatalogModal(false));
  document.getElementById('btn-open-settings')?.addEventListener('click', openSettingsModal);
  document.getElementById('btn-new-project')?.addEventListener('click', () => openProjectModal(null));
  document.getElementById('btn-empty-new-project')?.addEventListener('click', () => openProjectModal(null));

  // Overview events
  document.getElementById('btn-edit-fy-budget')?.addEventListener('click', openEditFiscalYearModal);
  document.getElementById('btn-add-fy')?.addEventListener('click', openAddFiscalYearModal);
  document.getElementById('btn-toggle-pending-only')?.addEventListener('click', () => {
    state.filters.pendingOnly = !state.filters.pendingOnly;
    render();
  });

  document.querySelectorAll('[data-donut-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.donutMode = btn.dataset.donutMode;
      render();
    });
  });

  document.getElementById('project-search')?.addEventListener('input', (e) => {
    state.filters.search = e.target.value;
    render();
    const el = document.getElementById('project-search');
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  });

  document.getElementById('filter-status')?.addEventListener('change', (e) => {
    state.filters.status = e.target.value;
    render();
  });

  document.querySelectorAll('[data-filter-wt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filters.workType = btn.dataset.filterWt;
      render();
    });
  });

  document.querySelectorAll('[data-open-project]').forEach((el) => {
    el.addEventListener('click', () => openProject(parseInt(el.dataset.openProject, 10)));
  });

  // Project Workspace events
  document.getElementById('btn-back-overview')?.addEventListener('click', goOverview);
  document.getElementById('btn-edit-project')?.addEventListener('click', () => openProjectModal(state.activeProject));
  document.getElementById('btn-delete-project')?.addEventListener('click', async () => {
    const p = state.activeProject;
    if (!p) return;
    if (!confirm(`ยืนยันลบโครงการ "${p.name}" และข้อมูลรายการงบ/ไทม์ไลน์/ใบเสร็จทั้งหมด?`)) return;
    try {
      await api.deleteProject(p.id);
      showToast('ลบโครงการเรียบร้อยแล้ว');
      await goOverview();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('inline-status-select')?.addEventListener('change', async (e) => {
    try {
      const updated = await api.updateProject(state.activeProject.id, { status: e.target.value });
      state.activeProject = updated;
      showToast('อัปเดตสถานะโครงการแล้ว');
      render();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.tab;
      render();
    });
  });

  // Tab 1: Budget
  document.getElementById('btn-add-budget-item')?.addEventListener('click', () => openBudgetItemModal(null));
  document.getElementById('btn-pick-from-catalog')?.addEventListener('click', () => openCatalogModal(true));
  document.getElementById('btn-edit-quotation-meta')?.addEventListener('click', openQuotationMetaModal);
  document.getElementById('btn-print-quotation')?.addEventListener('click', async () => {
    try {
      const prepared = await prepareProjectForPrint(state.activeProject, state.settings, true, false);
      openPrintPreview('ใบเสนอ & เอกสารแนบประกอบการนำเสนอ', buildQuotationPages(prepared.project, prepared.settings));
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-sort-budget-cat')?.addEventListener('click', async () => {
    const items = [...(state.activeProject?.budget_items || [])];
    if (items.length < 2) return;
    items.sort((a, b) => String(a.category || '').localeCompare(String(b.category || '')));
    const ids = items.map((x) => x.id);
    try {
      await api.reorderBudgetItems(state.activeProject.id, ids);
      showToast('เรียงรายการตามหมวดหมู่ (101–104) เรียบร้อยแล้ว');
      await refreshActiveProject();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.querySelectorAll('[data-move-budget]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const bid = parseInt(btn.dataset.moveBudget, 10);
      const dir = parseInt(btn.dataset.dir, 10);
      const items = [...(state.activeProject?.budget_items || [])];
      const idx = items.findIndex((x) => x.id === bid);
      const targetIdx = idx + dir;
      if (idx < 0 || targetIdx < 0 || targetIdx >= items.length) return;
      [items[idx], items[targetIdx]] = [items[targetIdx], items[idx]];
      try {
        await api.reorderBudgetItems(state.activeProject.id, items.map((x) => x.id));
        await refreshActiveProject();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  document.querySelectorAll('[data-edit-budget]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = parseInt(btn.dataset.editBudget, 10);
      const item = state.activeProject.budget_items.find((x) => x.id === id);
      if (item) openBudgetItemModal(item);
    });
  });

  document.querySelectorAll('[data-del-budget]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = parseInt(btn.dataset.delBudget, 10);
      if (!confirm('ต้องการลบรายการงบประมาณนี้หรือไม่?')) return;
      try {
        await api.deleteBudgetItem(id);
        showToast('ลบรายการเรียบร้อย');
        await refreshActiveProject();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  document.getElementById('btn-add-design')?.addEventListener('click', () => openAttachmentUploadModal('design'));
  document.getElementById('btn-add-attachment')?.addEventListener('click', () => openAttachmentUploadModal('item'));

  document.querySelectorAll('[data-edit-attachment]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const aid = parseInt(btn.dataset.editAttachment, 10);
      const att = (state.activeProject.quotation_attachments || []).find((a) => a.id === aid);
      if (att) openAttachmentEditModal(att);
    });
  });

  document.querySelectorAll('[data-move-attachment]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const aid = parseInt(btn.dataset.moveAttachment, 10);
      const group = btn.dataset.group;
      const dir = parseInt(btn.dataset.dir, 10);
      const p = state.activeProject;
      if (!p) return;
      const { designs, itemAttachments } = organizeQuotationAttachments(p.budget_items, p.quotation_attachments);
      const list = group === 'design' ? [...designs] : [...itemAttachments];
      const idx = list.findIndex((a) => a.id === aid);
      const targetIdx = idx + dir;
      if (idx < 0 || targetIdx < 0 || targetIdx >= list.length) return;
      [list[idx], list[targetIdx]] = [list[targetIdx], list[idx]];
      const orderedIds =
        group === 'design'
          ? [...list.map((a) => a.id), ...itemAttachments.map((a) => a.id)]
          : [...designs.map((a) => a.id), ...list.map((a) => a.id)];
      try {
        await api.reorderAttachments(p.id, orderedIds);
        await refreshActiveProject();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  document.querySelectorAll('[data-view-attachment]').forEach((el) => {
    el.addEventListener('click', () => {
      const aid = parseInt(el.dataset.viewAttachment, 10);
      const att = (state.activeProject.quotation_attachments || []).find((a) => a.id === aid);
      if (att) openReceiptLightbox(att, att.title || 'เอกสารแนบประกอบใบเสนอราคา');
    });
  });

  document.querySelectorAll('[data-del-attachment]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const aid = parseInt(btn.dataset.delAttachment, 10);
      if (!confirm('ต้องการลบเอกสารแนบนี้หรือไม่?')) return;
      try {
        await api.deleteAttachment(aid);
        showToast('ลบเอกสารแนบเรียบร้อย');
        await refreshActiveProject();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  // Tab 2: Timeline
  document.querySelectorAll('[data-tl-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.timelineView = btn.dataset.tlView;
      render();
    });
  });

  document.getElementById('btn-add-task')?.addEventListener('click', () => openTaskModal(null));
  document.getElementById('btn-empty-add-task')?.addEventListener('click', () => openTaskModal(null));

  document.querySelectorAll('[data-edit-task]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = parseInt(el.dataset.editTask, 10);
      const task = state.activeProject.timeline_tasks.find((x) => x.id === id);
      if (task) openTaskModal(task);
    });
  });

  document.querySelectorAll('[data-del-task]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = parseInt(btn.dataset.delTask, 10);
      if (!confirm('ต้องการลบขั้นตอนงานนี้หรือไม่?')) return;
      try {
        await api.deleteTask(id);
        showToast('ลบขั้นตอนงานเรียบร้อย');
        await refreshActiveProject();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  document.querySelectorAll('[data-toggle-task]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = parseInt(btn.dataset.toggleTask, 10);
      const isDone = btn.dataset.isDone === '1';
      try {
        await api.updateTask(id, {
          status: isDone ? 'in_progress' : 'done',
          progress: isDone ? 50 : 100,
        });
        await refreshActiveProject();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  document.querySelectorAll('[data-task-slider]').forEach((slider) => {
    slider.addEventListener('input', (e) => {
      const id = slider.dataset.taskSlider;
      const lbl = document.getElementById(`task-pct-${id}`);
      if (lbl) lbl.textContent = `${e.target.value}%`;
    });
    slider.addEventListener('change', async (e) => {
      const id = parseInt(slider.dataset.taskSlider, 10);
      const val = parseInt(e.target.value, 10);
      try {
        await api.updateTask(id, { progress: val });
        await refreshActiveProject();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  // Tab 3: Expenses & Receipts
  document.getElementById('btn-add-expense')?.addEventListener('click', () => openExpenseModal(null));
  document.getElementById('btn-print-summary')?.addEventListener('click', async () => {
    try {
      const prepared = await prepareProjectForPrint(state.activeProject, state.settings, false, true);
      openPrintPreview('รายงานสรุปการใช้งบประมาณโครงการ', buildBudgetSummaryPages(prepared.project, prepared.settings));
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('expense-cat-filter')?.addEventListener('change', (e) => {
    state.expenseCategoryFilter = e.target.value;
    render();
  });

  document.getElementById('btn-filter-missing-receipts')?.addEventListener('click', () => {
    state.expenseReceiptFilter = state.expenseReceiptFilter === 'missing' ? 'all' : 'missing';
    render();
  });

  document.querySelectorAll('[data-edit-expense]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = parseInt(btn.dataset.editExpense, 10);
      const exp = state.activeProject.expenses.find((x) => x.id === id);
      if (exp) openExpenseModal(exp);
    });
  });

  document.querySelectorAll('[data-del-expense]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = parseInt(btn.dataset.delExpense, 10);
      if (!confirm('ต้องการลบรายการจ่ายนี้และไฟล์ใบเสร็จที่ผูกอยู่หรือไม่?')) return;
      try {
        await api.deleteExpense(id);
        showToast('ลบรายการจ่ายเรียบร้อย');
        await refreshActiveProject();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  document.querySelectorAll('.js-exp-receipt-input').forEach((input) => {
    input.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      const expId = parseInt(input.dataset.expenseId, 10);
      try {
        showToast(`กำลังอัปโหลดสำเนาใบเสร็จ ${files.length} ไฟล์...`, 'info');
        for (const f of files) {
          await api.uploadReceipt(state.activeProject.id, f, expId);
        }
        const expObj = (state.activeProject.expenses || []).find((x) => x.id === expId);
        if (expObj && expObj.receipt_status !== 'attached') {
          await api.updateExpense(expId, { receipt_status: 'attached' });
        }
        showToast('แนบสำเนาใบเสร็จเรียบร้อย');
        await refreshActiveProject();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  document.getElementById('project-receipt-upload')?.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    try {
      showToast(`กำลังอัปโหลด ${files.length} ไฟล์...`, 'info');
      for (const f of files) {
        await api.uploadReceipt(state.activeProject.id, f, null);
      }
      showToast('อัปโหลดสำเนาใบเสร็จเรียบร้อย');
      await refreshActiveProject();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.querySelectorAll('[data-view-receipt]').forEach((el) => {
    el.addEventListener('click', () => {
      const rid = parseInt(el.dataset.viewReceipt, 10);
      const rec = (state.activeProject.receipts || []).find((r) => r.id === rid);
      if (rec) openReceiptLightbox(rec);
    });
  });

  document.querySelectorAll('[data-del-receipt]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const rid = parseInt(btn.dataset.delReceipt, 10);
      if (!confirm('ต้องการลบสำเนาใบเสร็จนี้หรือไม่?')) return;
      try {
        const recObj = (state.activeProject.receipts || []).find((r) => r.id === rid);
        await api.deleteReceipt(rid);
        if (recObj?.expense_id) {
          const expObj = (state.activeProject.expenses || []).find((x) => x.id === recObj.expense_id);
          const remaining = (expObj?.receipts || []).filter((r) => r.id !== rid).length;
          if (expObj && remaining === 0 && expObj.receipt_status !== 'voucher') {
            await api.updateExpense(expObj.id, { receipt_status: 'pending' });
          }
        }
        showToast('ลบไฟล์ใบเสร็จเรียบร้อย');
        await refreshActiveProject();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

// ------------------ Modal Infrastructure ------------------
function openModal(title, bodyHtml, onMount, extraClass = '', allowBackdropClose = false) {
  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-dialog ${extraClass}" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3>${title}</h3>
          <button type="button" class="btn-ico" id="modal-close-btn" aria-label="ปิด">✕</button>
        </div>
        <div class="modal-body">${bodyHtml}</div>
      </div>
    </div>
  `;
  const close = () => {
    modalRoot.innerHTML = '';
  };
  document.getElementById('modal-close-btn')?.addEventListener('click', close);
  if (allowBackdropClose) {
    const backdrop = document.getElementById('modal-backdrop');
    let pointerDownOnBackdrop = false;
    backdrop?.addEventListener('mousedown', (e) => {
      pointerDownOnBackdrop = e.target === backdrop;
    });
    backdrop?.addEventListener('click', (e) => {
      if (pointerDownOnBackdrop && e.target === backdrop) close();
      pointerDownOnBackdrop = false;
    });
  }
  if (onMount) onMount(close);
}

// ------------------ Modals Implementation ------------------
function openProjectModal(project) {
  const isEdit = Boolean(project);
  const fyOpts = state.fiscalYears
    .map(
      (fy) =>
        `<option value="${fy.year_be}" ${(project?.fiscal_year_be || state.selectedFiscalYear) === fy.year_be ? 'selected' : ''}>ปีงบประมาณ ${fy.year_be}</option>`
    )
    .join('');

  const html = `
    <form id="project-form" class="form-grid">
      <div class="field field-full">
        <label>ชื่อโครงการ *</label>
        <input class="input" name="name" required placeholder="เช่น จัดทำฉากรายการข่าวค่ำโฉมใหม่" value="${esc(project?.name || '')}" />
      </div>

      <div class="field">
        <label>ปีงบประมาณ *</label>
        <select class="input" name="fiscal_year_be">${fyOpts}</select>
      </div>

      <div class="field">
        <label>ประเภทงาน *</label>
        <select class="input" name="work_type">
          ${Object.entries(WORK_TYPES)
            .map(([k, v]) => `<option value="${k}" ${(project?.work_type || 'set_fabrication') === k ? 'selected' : ''}>${v.label}</option>`)
            .join('')}
        </select>
      </div>

      <div class="field">
        <label>สถานะ</label>
        <select class="input" name="status">
          ${Object.entries(PROJECT_STATUSES)
            .map(([k, v]) => `<option value="${k}" ${(project?.status || 'draft') === k ? 'selected' : ''}>${v.label}</option>`)
            .join('')}
        </select>
      </div>

      <div class="field">
        <label>ผู้รับผิดชอบโครงการ</label>
        <input class="input" name="owner_name" placeholder="ชื่อผู้ดูแลโครงการ" value="${esc(project?.owner_name || '')}" />
      </div>

      <div class="field">
        <label>วันที่เริ่มดำเนินการ</label>
        <input type="date" class="input" name="start_date" value="${esc(project?.start_date || todayISO())}" />
      </div>

      <div class="field">
        <label>วันที่กำหนดแล้วเสร็จ</label>
        <input type="date" class="input" name="end_date" value="${esc(project?.end_date || todayISO())}" />
      </div>

      <div class="field field-full">
        <label>วัตถุประสงค์ (แสดงในใบเสนอราคา)</label>
        <textarea class="input" name="objective" rows="2" placeholder="เช่น เพื่อปรับปรุงฉากรายการข่าวให้ทันสมัยและรองรับการถ่ายทำ HD...">${esc(project?.objective || '')}</textarea>
      </div>

      <div class="field field-full">
        <label>รายละเอียดเพิ่มเติม (บันทึกภายใน)</label>
        <textarea class="input" name="description" rows="2" placeholder="ขอบเขตงานจัดทำ จัดซ่อม หรือจัดซื้อวัสดุอุปกรณ์...">${esc(project?.description || '')}</textarea>
      </div>

      <div class="form-actions field-full">
        <button type="button" class="btn btn-outline" id="btn-cancel-modal">ยกเลิก</button>
        <button type="submit" class="btn btn-primary">${isEdit ? 'บันทึกการแก้ไข' : 'สร้างโครงการ'}</button>
      </div>
    </form>
  `;

  openModal(isEdit ? 'แก้ไขข้อมูลโครงการ' : 'สร้างโครงการใหม่', html, (close) => {
    document.getElementById('btn-cancel-modal')?.addEventListener('click', close);
    document.getElementById('project-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const payload = Object.fromEntries(fd.entries());
      payload.fiscal_year_be = parseInt(payload.fiscal_year_be, 10);
      try {
        if (isEdit) {
          const updated = await api.updateProject(project.id, payload);
          state.activeProject = updated;
          showToast('อัปเดตข้อมูลโครงการเรียบร้อย');
          close();
          render();
        } else {
          const created = await api.createProject(payload);
          state.selectedFiscalYear = created.fiscal_year_be;
          showToast(`สร้างโครงการ ${created.code} เรียบร้อย`);
          close();
          await openProject(created.id, 'budget');
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

function openBudgetItemModal(item) {
  const isEdit = Boolean(item);
  const catalogOptions = (state.catalog || [])
    .map(
      (c) =>
        `<option value="${c.id}">[${esc(c.category)}] ${esc(c.item_name)} — ฿${formatBaht(c.reference_price, 0)}/${esc(c.unit)}</option>`
    )
    .join('');

  const html = `
    <form id="budget-item-form" class="form-grid">
      ${
        !isEdit && state.catalog.length
          ? `<div class="field field-full">
              <label>📚 เลือกเติมจากคลังราคากลาง (ไม่บังคับ)</label>
              <select class="input" id="budget-catalog-picker">
                <option value="">— พิมพ์รายการเอง หรือเลือกจากคลังราคากลาง —</option>
                ${catalogOptions}
              </select>
            </div>`
          : ''
      }

      <div class="field field-full">
        <label>ชื่อรายการวัสดุ / งาน *</label>
        <input class="input" name="item_name" required placeholder="เช่น ไม้อัดยาง 15 มม., ค่าแรงช่างขึ้นโครง" value="${esc(item?.item_name || '')}" />
      </div>

      <div class="field">
        <label>หมวดค่าใช้จ่าย</label>
        <select class="input" name="category">
          ${Object.entries(CATEGORIES)
            .map(([k, v]) => `<option value="${k}" ${(item?.category || '101') === k ? 'selected' : ''}>${v.label}</option>`)
            .join('')}
        </select>
      </div>

      <div class="field">
        <label>หน่วยนับ</label>
        <input class="input" name="unit" placeholder="แผ่น, เส้น, ชุด, งาน, เหมา" value="${esc(item?.unit || 'ชุด')}" />
      </div>

      <div class="field">
        <label>จำนวน *</label>
        <input type="number" step="any" min="0" class="input" name="quantity" required value="${item?.quantity ?? 1}" />
      </div>

      <div class="field">
        <label>ราคาต่อหน่วย (บาท) *</label>
        <input type="number" step="any" min="0" class="input" name="unit_price" required value="${item?.unit_price ?? 0}" />
      </div>

      <div class="field field-full">
        <label>ค่าขนส่ง / ค่าใช้จ่ายเพิ่มเติม (บาท)</label>
        <input type="number" step="any" min="0" class="input" name="shipping_cost" placeholder="0 (ถ้าไม่มีค่าขนส่ง)" value="${item?.shipping_cost ?? 0}" />
      </div>

      <div class="field field-full">
        <label>สเปค / ขนาด / หมายเหตุเพิ่มเติม</label>
        <input class="input" name="spec_notes" placeholder="เช่น ขนาด 122x244 ซม. เกรด A" value="${esc(item?.spec_notes || '')}" />
      </div>

      ${(() => {
        const linkedAtts = isEdit
          ? (state.activeProject?.quotation_attachments || []).filter(
              (a) => a.attachment_type !== 'design' && Number(a.budget_item_id) === Number(item.id)
            )
          : [];
        return `
          <div class="field field-full item-attach-box">
            <label>📎 แนบเอกสารอ้างอิงสำหรับรายการนี้ (PDF / รูปภาพ — ไม่บังคับ)</label>
            ${
              linkedAtts.length
                ? `<div class="item-linked-att-list">
                    ${linkedAtts
                      .map(
                        (a) =>
                          `<span class="item-linked-att-chip">📎 ${esc(a.title || a.original_name)}</span>`
                      )
                      .join('')}
                  </div>`
                : ''
            }
            <input type="file" accept=".pdf,image/*" multiple class="input" id="budget-item-attach-input" />
            <div class="muted-sm" style="margin-top:4px">เอกสารที่แนบในรายการนี้จะถูกผูกกับข้อนี้และเรียงลำดับหน้าอัตโนมัติในใบเสนอราคาครับ</div>
          </div>
        `;
      })()}

      ${
        !isEdit
          ? `<div class="field field-full">
              <label class="checkbox-row">
                <input type="checkbox" name="save_to_catalog" />
                <span>บันทึกรายการและราคานี้เก็บไว้ในคลังราคากลางด้วย</span>
              </label>
            </div>`
          : ''
      }

      <div class="form-actions field-full">
        <button type="button" class="btn btn-outline" id="btn-cancel-modal">ยกเลิก</button>
        <button type="submit" class="btn btn-primary">${isEdit ? 'บันทึกการแก้ไข' : 'เพิ่มรายการ'}</button>
      </div>
    </form>
  `;

  openModal(isEdit ? 'แก้ไขรายการงบประมาณ' : 'เพิ่มรายการเสนองบประมาณ', html, (close) => {
    document.getElementById('btn-cancel-modal')?.addEventListener('click', close);
    const formEl = document.getElementById('budget-item-form');
    document.getElementById('budget-catalog-picker')?.addEventListener('change', (e) => {
      const cid = parseInt(e.target.value, 10);
      const found = state.catalog.find((c) => c.id === cid);
      if (!found || !formEl) return;
      formEl.elements.item_name.value = found.item_name;
      formEl.elements.category.value = found.category;
      formEl.elements.unit.value = found.unit;
      formEl.elements.unit_price.value = found.reference_price;
      formEl.elements.spec_notes.value = found.spec_notes || '';
    });
    formEl?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const payload = {
        item_name: fd.get('item_name'),
        category: fd.get('category'),
        unit: fd.get('unit') || 'ชุด',
        quantity: parseFloat(fd.get('quantity') || '1'),
        unit_price: parseFloat(fd.get('unit_price') || '0'),
        shipping_cost: parseFloat(fd.get('shipping_cost') || '0'),
        spec_notes: fd.get('spec_notes') || '',
      };
      const files = Array.from(document.getElementById('budget-item-attach-input')?.files || []);
      try {
        let savedItemId = item?.id;
        if (isEdit) {
          await api.updateBudgetItem(item.id, payload);
        } else {
          const created = await api.addBudgetItem(state.activeProject.id, payload);
          savedItemId = created?.id;
          if (fd.get('save_to_catalog') === 'on') {
            await api.createCatalogItem({
              category: payload.category,
              item_name: payload.item_name,
              spec_notes: payload.spec_notes,
              unit: payload.unit,
              reference_price: payload.unit_price,
              supplier: '',
            });
            await refreshCatalog();
          }
        }
        if (files.length > 0 && savedItemId) {
          showToast(`กำลังอัปโหลดเอกสารแนบ ${files.length} ไฟล์...`, 'info');
          for (let i = 0; i < files.length; i += 1) {
            const f = files[i];
            const title = files.length === 1 ? payload.item_name : `${payload.item_name} (${i + 1})`;
            await api.uploadAttachment(state.activeProject.id, f, title, {
              attachment_type: 'item',
              budget_item_id: savedItemId,
            });
          }
        }
        showToast(isEdit ? 'บันทึกการแก้ไขเรียบร้อย' : 'เพิ่มรายการงบประมาณแล้ว');
        close();
        await refreshActiveProject();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

function openQuotationMetaModal() {
  const p = state.activeProject;
  const wtObj = WORK_TYPES[p.work_type] || WORK_TYPES.set_fabrication;
  const actionVerb = wtObj.actionVerb || 'จัดทำ';
  const html = `
    <form id="quotation-meta-form" class="form-grid">
      <div class="field">
        <label>เลขที่ใบเสนอราคา</label>
        <input class="input" name="quotation_no" value="${esc(p.quotation_no || '')}" />
      </div>
      <div class="field">
        <label>วันที่เอกสาร</label>
        <input type="date" class="input" name="quotation_date" value="${esc(p.quotation_date || todayISO())}" />
      </div>
      <div class="field field-full">
        <label>วัตถุประสงค์</label>
        <textarea class="input" name="objective" rows="2" placeholder="ระบุวัตถุประสงค์ของการจัดทำ/จัดซื้อ/จัดซ่อม...">${esc(p.objective || '')}</textarea>
      </div>
      <div class="field">
        <label>ชื่อผู้เสนอ${esc(actionVerb)}</label>
        <input class="input" name="quotation_preparer" value="${esc(p.quotation_preparer || state.settings.default_preparer || 'กุณฑล สีสาม')}" />
      </div>
      <div class="field">
        <label>ชื่อผู้อนุมัติ</label>
        <input class="input" name="quotation_approver" value="${esc(p.quotation_approver || state.settings.default_approver || 'พระอนรรฆ สุขชโย')}" />
      </div>
      <div class="field">
        <label>ค่าขนส่งเพิ่มเติมรวมโครงการ (บาท)</label>
        <input type="number" step="any" min="0" class="input" name="shipping_cost" value="${p.shipping_cost || 0}" />
      </div>
      <div class="field">
        <label>ส่วนลด (บาท)</label>
        <input type="number" step="any" min="0" class="input" name="discount_amount" value="${p.discount_amount || 0}" />
      </div>
      <div class="field">
        <label>ค่าเผื่อฉุกเฉิน (%)</label>
        <input type="number" step="0.5" min="0" max="50" class="input" name="contingency_percent" value="${p.contingency_percent || 0}" />
      </div>
      <div class="field field-full">
        <label>หมายเหตุ / เงื่อนไขเพิ่มเติม</label>
        <textarea class="input" name="quotation_notes" rows="3">${esc(p.quotation_notes || '')}</textarea>
      </div>
      <div class="form-actions field-full">
        <button type="button" class="btn btn-outline" id="btn-cancel-modal">ยกเลิก</button>
        <button type="submit" class="btn btn-primary">บันทึกข้อมูลใบเสนอราคา</button>
      </div>
    </form>
  `;

  openModal('ตั้งค่าใบเสนอราคา', html, (close) => {
    document.getElementById('btn-cancel-modal')?.addEventListener('click', close);
    document.getElementById('quotation-meta-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const payload = {
        quotation_no: fd.get('quotation_no'),
        quotation_date: fd.get('quotation_date'),
        objective: fd.get('objective'),
        quotation_preparer: fd.get('quotation_preparer'),
        quotation_approver: fd.get('quotation_approver'),
        shipping_cost: parseFloat(fd.get('shipping_cost') || '0'),
        contingency_percent: parseFloat(fd.get('contingency_percent') || '0'),
        discount_amount: parseFloat(fd.get('discount_amount') || '0'),
        vat_enabled: false,
        quotation_notes: fd.get('quotation_notes'),
      };
      try {
        state.activeProject = await api.updateProject(p.id, payload);
        showToast('บันทึกข้อมูลใบเสนอราคาแล้ว');
        close();
        render();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

function openAttachmentUploadModal(defaultType = 'item') {
  const isDesignDefault = defaultType === 'design';
  const items = state.activeProject?.budget_items || [];
  const itemOptions = items
    .map((it, idx) => `<option value="${it.id}">ข้อ ${idx + 1}: ${esc(it.item_name)}</option>`)
    .join('');

  const html = `
    <form id="attachment-upload-form" class="form-grid">
      <div class="field field-full">
        <label>ประเภทเอกสาร</label>
        <select class="input" name="attachment_type" id="att-upload-type">
          <option value="design" ${isDesignDefault ? 'selected' : ''}>🎨 แบบฉาก / แบบงาน (แสดงต่อจากใบเสนอราคาทันที)</option>
          <option value="item" ${!isDesignDefault ? 'selected' : ''}>📎 เอกสารแนบประกอบรายการ (สเปค / ราคาอ้างอิง)</option>
        </select>
      </div>
      <div class="field field-full" id="att-upload-item-wrap" style="${isDesignDefault ? 'display:none' : ''}">
        <label>ผูกกับรายการในใบเสนอราคา (เพื่อเรียงเลขเอกสารแนบตามข้ออัตโนมัติ)</label>
        <select class="input" name="budget_item_id" id="att-upload-item">
          <option value="">— ไม่ผูกกับข้อรายการ (ต่อท้ายเอกสารแนบอื่น) —</option>
          ${itemOptions}
        </select>
      </div>
      <div class="field field-full">
        <label>ชื่อเอกสาร / คำอธิบายเอกสารแนบ *</label>
        <input class="input" name="title" id="att-upload-title" required placeholder="${isDesignDefault ? 'เช่น แบบฉาก 3D รายการ..., แบบโครงสร้างโต๊ะ' : 'เช่น สเปคเครื่องวัดระดับเลเซอร์, ใบเสนอราคากาว'}" />
      </div>
      <div class="field field-full">
        <label>เลือกไฟล์แนบ (PDF หรือรูปภาพ) *</label>
        <input type="file" accept=".pdf,image/*" class="input" id="attachment-file-input" required />
      </div>
      <div class="form-actions field-full">
        <button type="button" class="btn btn-outline" id="btn-cancel-modal">ยกเลิก</button>
        <button type="submit" class="btn btn-primary">${isDesignDefault ? 'อัปโหลดแบบฉาก' : 'อัปโหลดเอกสารแนบ'}</button>
      </div>
    </form>
  `;
  openModal(isDesignDefault ? '🎨 แนบแบบฉาก / แบบงาน' : '📎 แนบเอกสารประกอบใบเสนอราคา', html, (close) => {
    document.getElementById('btn-cancel-modal')?.addEventListener('click', close);
    const typeSel = document.getElementById('att-upload-type');
    const itemWrap = document.getElementById('att-upload-item-wrap');
    const itemSel = document.getElementById('att-upload-item');
    const titleInput = document.getElementById('att-upload-title');

    typeSel?.addEventListener('change', () => {
      if (itemWrap) itemWrap.style.display = typeSel.value === 'design' ? 'none' : '';
    });
    itemSel?.addEventListener('change', () => {
      if (!titleInput || titleInput.value.trim()) return;
      const found = items.find((x) => String(x.id) === String(itemSel.value));
      if (found) titleInput.value = found.item_name;
    });

    document.getElementById('attachment-upload-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const title = (fd.get('title') || '').toString().trim();
      const attType = fd.get('attachment_type') === 'design' ? 'design' : 'item';
      const rawBid = (fd.get('budget_item_id') || '').toString().trim();
      const file = document.getElementById('attachment-file-input')?.files?.[0];
      if (!file) {
        showToast('กรุณาเลือกไฟล์ที่ต้องการแนบ', 'error');
        return;
      }
      try {
        showToast(attType === 'design' ? 'กำลังอัปโหลดแบบฉาก...' : 'กำลังอัปโหลดเอกสารแนบ...', 'info');
        await api.uploadAttachment(state.activeProject.id, file, title || file.name, {
          attachment_type: attType,
          budget_item_id: attType === 'design' || !rawBid ? null : parseInt(rawBid, 10),
        });
        showToast(attType === 'design' ? 'แนบแบบฉากเรียบร้อยแล้ว' : 'แนบเอกสารเรียบร้อยแล้ว');
        close();
        await refreshActiveProject();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

function openAttachmentEditModal(att) {
  const isDesign = att.attachment_type === 'design';
  const items = state.activeProject?.budget_items || [];
  const itemOptions = items
    .map(
      (it, idx) =>
        `<option value="${it.id}" ${Number(att.budget_item_id) === Number(it.id) ? 'selected' : ''}>ข้อ ${idx + 1}: ${esc(it.item_name)}</option>`
    )
    .join('');

  const html = `
    <form id="attachment-edit-form" class="form-grid">
      <div class="field field-full">
        <label>ชื่อเอกสาร *</label>
        <input class="input" name="title" required value="${esc(att.title || att.original_name)}" />
      </div>
      <div class="field field-full">
        <label>ประเภทเอกสาร</label>
        <select class="input" name="attachment_type" id="att-edit-type">
          <option value="design" ${isDesign ? 'selected' : ''}>🎨 แบบฉาก / แบบงาน (แสดงต่อจากใบเสนอราคาทันที)</option>
          <option value="item" ${!isDesign ? 'selected' : ''}>📎 เอกสารแนบประกอบรายการ</option>
        </select>
      </div>
      <div class="field field-full" id="att-edit-item-wrap" style="${isDesign ? 'display:none' : ''}">
        <label>ผูกกับรายการในใบเสนอราคา</label>
        <select class="input" name="budget_item_id">
          <option value="">— ไม่ผูกกับข้อรายการ (ต่อท้ายเอกสารแนบอื่น) —</option>
          ${itemOptions}
        </select>
      </div>
      <div class="form-actions field-full">
        <button type="button" class="btn btn-outline" id="btn-cancel-modal">ยกเลิก</button>
        <button type="submit" class="btn btn-primary">บันทึกการแก้ไข</button>
      </div>
    </form>
  `;
  openModal('แก้ไขรายละเอียดเอกสารแนบ', html, (close) => {
    document.getElementById('btn-cancel-modal')?.addEventListener('click', close);
    const typeSel = document.getElementById('att-edit-type');
    const itemWrap = document.getElementById('att-edit-item-wrap');
    typeSel?.addEventListener('change', () => {
      if (itemWrap) itemWrap.style.display = typeSel.value === 'design' ? 'none' : '';
    });
    document.getElementById('attachment-edit-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const attType = fd.get('attachment_type') === 'design' ? 'design' : 'item';
      const rawBid = (fd.get('budget_item_id') || '').toString().trim();
      try {
        await api.updateAttachment(att.id, {
          title: (fd.get('title') || '').toString().trim(),
          attachment_type: attType,
          budget_item_id: attType === 'design' || !rawBid ? null : parseInt(rawBid, 10),
        });
        showToast('อัปเดตข้อมูลเอกสารแนบเรียบร้อย');
        close();
        await refreshActiveProject();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

function openTaskModal(task) {
  const isEdit = Boolean(task);
  const p = state.activeProject;
  const html = `
    <form id="task-form" class="form-grid">
      <div class="field field-full">
        <label>ชื่อขั้นตอน / งาน *</label>
        <input class="input" name="title" required placeholder="เช่น ขึ้นโครงเหล็กและประกอบโต๊ะผู้ประกาศ" value="${esc(task?.title || '')}" />
      </div>

      <div class="field">
        <label>หมวดขั้นตอน</label>
        <select class="input" name="phase">
          ${Object.entries(TASK_PHASES)
            .map(([k, v]) => `<option value="${k}" ${(task?.phase || 'fabrication') === k ? 'selected' : ''}>${v.label}</option>`)
            .join('')}
        </select>
      </div>

      <div class="field">
        <label>ผู้รับผิดชอบ / ทีมช่าง</label>
        <input class="input" name="assignee" placeholder="เช่น ทีมช่างไม้, คุณนภา" value="${esc(task?.assignee || '')}" />
      </div>

      <div class="field">
        <label>วันเริ่ม *</label>
        <input type="date" class="input" name="start_date" required value="${esc(task?.start_date || p.start_date || todayISO())}" />
      </div>

      <div class="field">
        <label>วันกำหนดเสร็จ *</label>
        <input type="date" class="input" name="end_date" required value="${esc(task?.end_date || p.end_date || todayISO())}" />
      </div>

      <div class="field">
        <label>สถานะ</label>
        <select class="input" name="status">
          ${Object.entries(TASK_STATUSES)
            .map(([k, v]) => `<option value="${k}" ${(task?.status || 'pending') === k ? 'selected' : ''}>${v.label}</option>`)
            .join('')}
        </select>
      </div>

      <div class="field">
        <label>ความคืบหน้า (%)</label>
        <input type="number" min="0" max="100" class="input" name="progress" value="${task?.progress ?? 0}" />
      </div>

      <div class="field field-full">
        <label>หมายเหตุหน้างาน</label>
        <textarea class="input" name="notes" rows="2" placeholder="ปัญหาอุปสรรค หรือรายละเอียดเพิ่มเติม...">${esc(task?.notes || '')}</textarea>
      </div>

      <div class="form-actions field-full">
        <button type="button" class="btn btn-outline" id="btn-cancel-modal">ยกเลิก</button>
        <button type="submit" class="btn btn-primary">${isEdit ? 'บันทึกการแก้ไข' : 'เพิ่มขั้นตอนงาน'}</button>
      </div>
    </form>
  `;

  openModal(isEdit ? 'แก้ไขขั้นตอนงาน' : 'เพิ่มขั้นตอนในแผนจัดทำ', html, (close) => {
    document.getElementById('btn-cancel-modal')?.addEventListener('click', close);
    document.getElementById('task-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const payload = {
        title: fd.get('title'),
        phase: fd.get('phase'),
        assignee: fd.get('assignee'),
        start_date: fd.get('start_date'),
        end_date: fd.get('end_date'),
        status: fd.get('status'),
        progress: parseInt(fd.get('progress') || '0', 10),
        notes: fd.get('notes'),
      };
      try {
        if (isEdit) {
          await api.updateTask(task.id, payload);
          showToast('อัปเดตขั้นตอนงานแล้ว');
        } else {
          await api.addTask(p.id, payload);
          showToast('เพิ่มขั้นตอนงานแล้ว');
        }
        close();
        await refreshActiveProject();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

function openExpenseModal(exp) {
  const isEdit = Boolean(exp);
  const p = state.activeProject;
  const budgetItems = p.budget_items || [];
  const existingExpDescs = new Set((p.expenses || []).map((x) => (x.description || '').trim().toLowerCase()));
  const existingRecs = exp?.receipts || [];
  const initialStatus = isEdit
    ? existingRecs.length > 0
      ? 'attached'
      : exp?.receipt_status === 'voucher'
        ? 'voucher'
        : 'pending'
    : 'pending';

  const html = `
    <form id="expense-form" class="form-grid">
      ${
        !isEdit && budgetItems.length
          ? `<div class="field field-full">
              <label>📋 ดึงรายการจากใบเสนอราคา (ไม่บังคับ — ช่วยกรอกอัตโนมัติ)</label>
              <select class="input" id="expense-budget-picker">
                <option value="">— พิมพ์รายการเบิกจ่ายใหม่เอง —</option>
                ${budgetItems
                  .map((bi, idx) => {
                    const est = Number(bi.quantity) * Number(bi.unit_price) + Number(bi.shipping_cost || 0);
                    const logged = existingExpDescs.has((bi.item_name || '').trim().toLowerCase());
                    return `<option value="${bi.id}">ข้อ ${idx + 1}: ${esc(bi.item_name)} (เสนอ ฿${formatBaht(est, 0)})${logged ? ' ✓ ลงจ่ายแล้ว' : ''}</option>`;
                  })
                  .join('')}
              </select>
            </div>`
          : ''
      }

      <div class="field field-full">
        <label>รายละเอียดค่าใช้จ่าย *</label>
        <input class="input" name="description" required placeholder="เช่น ซื้อไม้อัดยาง 15 มม. และสีรองพื้น" value="${esc(exp?.description || '')}" />
      </div>

      <div class="field">
        <label>วันที่จ่าย *</label>
        <input type="date" class="input" name="expense_date" required value="${esc(exp?.expense_date || todayISO())}" />
      </div>

      <div class="field">
        <label>จำนวนเงินจ่ายจริง (บาท) *</label>
        <input type="number" step="any" min="0" class="input" name="amount" required value="${exp?.amount ?? ''}" />
      </div>

      <div class="field">
        <label>หมวดหมู่</label>
        <select class="input" name="category">
          ${Object.entries(CATEGORIES)
            .map(([k, v]) => `<option value="${k}" ${(exp?.category || '101') === k ? 'selected' : ''}>${v.label}</option>`)
            .join('')}
        </select>
      </div>

      <div class="field">
        <label>ร้านค้า / ผู้รับเงิน</label>
        <input class="input" name="vendor" placeholder="ชื่อร้านค้าหรือชื่อช่าง" value="${esc(exp?.vendor || '')}" />
      </div>

      <div class="field">
        <label>เลขที่ใบเสร็จ / ใบกำกับภาษี</label>
        <input class="input" name="receipt_no" placeholder="เช่น INV-6912-001" value="${esc(exp?.receipt_no || '')}" />
      </div>

      <div class="field">
        <label>วิธีชำระเงิน</label>
        <select class="input" name="payment_method">
          ${Object.entries(PAYMENT_METHODS)
            .map(([k, v]) => `<option value="${k}" ${(exp?.payment_method || 'transfer') === k ? 'selected' : ''}>${v}</option>`)
            .join('')}
        </select>
      </div>

      <div class="field">
        <label>ผู้เบิก / ผู้สำรองจ่าย</label>
        <input class="input" name="payer_name" placeholder="ชื่อผู้จ่าย" value="${esc(exp?.payer_name || p.owner_name || '')}" />
      </div>

      <div class="field">
        <label>สถานะหลักฐานใบเสร็จ</label>
        <select class="input" name="receipt_status">
          <option value="pending" ${initialStatus === 'pending' ? 'selected' : ''}>รอใบเสร็จ / ยังไม่มีใบเสร็จ</option>
          <option value="attached" ${initialStatus === 'attached' ? 'selected' : ''}>มีสำเนาใบเสร็จแล้ว (เมื่อแนบไฟล์)</option>
          <option value="voucher" ${initialStatus === 'voucher' ? 'selected' : ''}>ใบสำคัญรับเงิน (ไม่มีใบเสร็จร้าน)</option>
        </select>
      </div>

      <div class="field field-full item-attach-box">
        <label>📷 แนบสำเนาใบเสร็จ (รูปถ่ายจากกล้อง iPhone / รูปภาพ / PDF — เลือกได้หลายไฟล์)</label>
        ${
          existingRecs.length
            ? `<div class="item-linked-att-list">
                ${existingRecs
                  .map((r) => `<span class="item-linked-att-chip">🧾 ${esc(r.original_name)}</span>`)
                  .join('')}
              </div>`
            : ''
        }
        <input type="file" accept="image/*,.pdf" multiple class="input input-file" id="expense-receipt-file-input" />
        <div class="muted-sm" style="margin-top:4px">เมื่อแนบไฟล์ ระบบจะเปลี่ยนสถานะเป็น "มีใบเสร็จแล้ว" และเรียงหน้าในรายงานสรุปให้อัตโนมัติครับ</div>
      </div>

      <div class="field field-full">
        <label>หมายเหตุ</label>
        <input class="input" name="notes" placeholder="รายละเอียดเพิ่มเติม (ถ้ามี)" value="${esc(exp?.notes || '')}" />
      </div>

      <div class="form-actions field-full">
        <button type="button" class="btn btn-outline" id="btn-cancel-modal">ยกเลิก</button>
        <button type="submit" class="btn btn-primary">${isEdit ? 'บันทึกการแก้ไข' : 'บันทึกรายจ่าย'}</button>
      </div>
    </form>
  `;

  openModal(isEdit ? 'แก้ไขรายการเบิกจ่าย' : 'บันทึกรายจ่ายจริง', html, (close) => {
    document.getElementById('btn-cancel-modal')?.addEventListener('click', close);
    const formEl = document.getElementById('expense-form');
    document.getElementById('expense-budget-picker')?.addEventListener('change', (e) => {
      const bid = parseInt(e.target.value, 10);
      const found = budgetItems.find((b) => b.id === bid);
      if (!found || !formEl) return;
      const est = Number(found.quantity) * Number(found.unit_price) + Number(found.shipping_cost || 0);
      formEl.elements.description.value = found.item_name;
      formEl.elements.category.value = found.category || '101';
      formEl.elements.amount.value = est;
    });
    formEl?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const files = Array.from(document.getElementById('expense-receipt-file-input')?.files || []);
      let receiptStatus = String(fd.get('receipt_status') || 'pending');
      const hasAnyReceiptFile = files.length > 0 || existingRecs.length > 0;
      if (files.length > 0) {
        receiptStatus = 'attached';
      } else if (!hasAnyReceiptFile && receiptStatus === 'attached') {
        receiptStatus = 'pending';
      }

      const payload = {
        description: fd.get('description'),
        expense_date: fd.get('expense_date'),
        amount: parseFloat(fd.get('amount') || '0'),
        category: fd.get('category'),
        vendor: fd.get('vendor'),
        receipt_no: fd.get('receipt_no'),
        payment_method: fd.get('payment_method'),
        payer_name: fd.get('payer_name'),
        receipt_status: receiptStatus,
        notes: fd.get('notes'),
      };
      try {
        let targetExpId = exp?.id;
        if (isEdit) {
          await api.updateExpense(exp.id, payload);
        } else {
          const created = await api.addExpense(p.id, payload);
          targetExpId = created?.id;
        }
        if (files.length > 0 && targetExpId) {
          showToast(`กำลังอัปโหลดสำเนาใบเสร็จ ${files.length} ไฟล์...`, 'info');
          for (const f of files) {
            await api.uploadReceipt(p.id, f, targetExpId);
          }
        }
        showToast(
          files.length > 0
            ? isEdit
              ? 'แก้ไขรายการและแนบใบเสร็จเรียบร้อย'
              : 'บันทึกรายจ่ายพร้อมแนบใบเสร็จเรียบร้อย'
            : isEdit
              ? 'แก้ไขรายการจ่ายเรียบร้อย'
              : 'บันทึกรายจ่ายเรียบร้อย'
        );
        close();
        await refreshActiveProject();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

function openEditFiscalYearModal() {
  const fy = state.dashboard?.fiscal_year;
  if (!fy) return;
  const html = `
    <form id="fy-edit-form" class="form-grid">
      <div class="field field-full">
        <label>วงเงินงบประมาณประจำปี ${fy.year_be} (บาท) *</label>
        <input type="number" step="any" min="0" class="input" name="allocated_budget" required value="${fy.allocated_budget}" />
      </div>
      <div class="field field-full">
        <label>หมายเหตุ</label>
        <input class="input" name="notes" value="${esc(fy.notes || '')}" />
      </div>
      <div class="form-actions field-full">
        <button type="button" class="btn btn-outline" id="btn-cancel-modal">ยกเลิก</button>
        <button type="submit" class="btn btn-primary">บันทึกวงเงิน</button>
      </div>
    </form>
  `;
  openModal(`ปรับวงเงินปีงบประมาณ ${fy.year_be}`, html, (close) => {
    document.getElementById('btn-cancel-modal')?.addEventListener('click', close);
    document.getElementById('fy-edit-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api.updateFiscalYear(fy.year_be, {
          allocated_budget: parseFloat(fd.get('allocated_budget') || '0'),
          notes: fd.get('notes'),
        });
        showToast('บันทึกวงเงินงบประมาณประจำปีแล้ว');
        close();
        await loadOverview(fy.year_be);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

function openAddFiscalYearModal() {
  const maxYear = Math.max(...state.fiscalYears.map((f) => f.year_be), 2570);
  const html = `
    <form id="fy-add-form" class="form-grid">
      <div class="field">
        <label>ปีงบประมาณ (พ.ศ.) *</label>
        <input type="number" min="2550" max="2650" class="input" name="year_be" required value="${maxYear + 1}" />
      </div>
      <div class="field">
        <label>วงเงินงบประมาณประจำปี (บาท) *</label>
        <input type="number" step="any" min="0" class="input" name="allocated_budget" required value="2000000" />
      </div>
      <div class="field field-full">
        <label>หมายเหตุ</label>
        <input class="input" name="notes" placeholder="รอบปีงบประมาณ ม.ค. – ธ.ค." />
      </div>
      <div class="form-actions field-full">
        <button type="button" class="btn btn-outline" id="btn-cancel-modal">ยกเลิก</button>
        <button type="submit" class="btn btn-primary">สร้างปีงบประมาณ</button>
      </div>
    </form>
  `;
  openModal('เพิ่มปีงบประมาณใหม่ (ม.ค. – ธ.ค.)', html, (close) => {
    document.getElementById('btn-cancel-modal')?.addEventListener('click', close);
    document.getElementById('fy-add-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const yr = parseInt(fd.get('year_be'), 10);
      try {
        await api.createFiscalYear({
          year_be: yr,
          allocated_budget: parseFloat(fd.get('allocated_budget') || '0'),
          notes: fd.get('notes'),
        });
        showToast(`เพิ่มปีงบประมาณ ${yr} เรียบร้อย`);
        close();
        await loadOverview(yr);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

function openSettingsModal() {
  const s = state.settings || {};
  const net = state.network || {};
  const logoRaw = normalizeLogoSrc(s.org_logo);
  const logoPreviewAttr = logoRaw.startsWith('gdrive://')
    ? `src="./logo.png" data-gdrive-src="${esc(logoRaw)}"`
    : `src="${esc(logoRaw)}"`;
  const shareUrl = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
    ? (net.lan_url || window.location.origin)
    : window.location.origin;

  const html = `
    <div class="iphone-connect-box">
      <div class="iphone-connect-title">📱 วิธีเปิดใช้งานบน iPhone</div>
      <div class="lan-url-row" style="margin-top:6px">
        <code id="lan-url-text">${esc(shareUrl)}</code>
        <button type="button" class="btn btn-outline btn-sm" id="btn-copy-lan">คัดลอกลิงก์</button>
      </div>
      <p class="muted-sm" style="margin-top:8px">
        💡 แนะนำ: เปิดลิงก์นี้ใน Safari บน iPhone แล้วกด <strong>แชร์ (Share) → เพิ่มไปยังหน้าจอโฮม (Add to Home Screen)</strong> เพื่อใช้งานเต็มจอเหมือนแอป
      </p>
    </div>

    <div class="logo-settings-box">
      <img ${logoPreviewAttr} alt="Logo" class="settings-logo-preview" id="settings-logo-preview" />
      <div class="logo-settings-info">
        <div class="logo-settings-title">หัวโลโก้หน้าเว็บ &amp; เอกสาร</div>
        <div class="muted-sm">รองรับ PNG, JPG, WebP, SVG</div>
        <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap">
          <label class="btn btn-outline btn-sm" style="cursor:pointer">
            🖼️ เปลี่ยนรูปโลโก้
            <input type="file" accept="image/*" class="sr-only" id="settings-logo-input" />
          </label>
        </div>
      </div>
    </div>

    <form id="settings-form" class="form-grid" style="margin-top:14px">
      <div class="field field-full">
        <label>ชื่อฝ่าย / หน่วยงาน (แสดงหัวเอกสาร)</label>
        <input class="input" name="org_name" value="${esc(s.org_name || '')}" />
      </div>
      <div class="field field-full">
        <label>คำอธิบายหน่วยงาน (บรรทัดที่ 2)</label>
        <input class="input" name="org_subtitle" value="${esc(s.org_subtitle || '')}" />
      </div>
      <div class="field field-full">
        <label>ที่อยู่ / เบอร์โทรศัพท์ (คั่นด้วย • เพื่อแยกบรรทัด)</label>
        <input class="input" name="org_address" value="${esc(s.org_address || '')}" />
      </div>
      <div class="field">
        <label>ชื่อผู้เสนอเริ่มต้น</label>
        <input class="input" name="default_preparer" value="${esc(s.default_preparer || '')}" />
      </div>
      <div class="field">
        <label>ชื่อผู้อนุมัติเริ่มต้น</label>
        <input class="input" name="default_approver" value="${esc(s.default_approver || '')}" />
      </div>
      <div class="field field-full">
        <label>เลขผู้เสียภาษี (ถ้ามี)</label>
        <input class="input" name="org_tax_id" value="${esc(s.org_tax_id || '')}" />
      </div>
      <div class="field field-full" style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px">
        <button type="submit" class="btn btn-primary">บันทึกข้อมูลหน่วยงาน</button>
      </div>
    </form>

    <div class="settings-divider-box">
      <div class="settings-sec-title">🔐 ความปลอดภัย &amp; เปลี่ยนรหัสผ่านเข้าใช้งาน</div>
      <form id="change-password-form" class="form-grid" style="margin-top:8px">
        <div class="field">
          <label>รหัสผ่านเดิม</label>
          <input type="password" class="input" name="current_password" required placeholder="รหัสผ่านปัจจุบัน" />
        </div>
        <div class="field">
          <label>รหัสผ่านใหม่ (อย่างน้อย 4 ตัวอักษร)</label>
          <input type="password" class="input" name="new_password" required minlength="4" placeholder="ตั้งรหัสผ่านใหม่" />
        </div>
        <div class="field field-full" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
          <button type="button" class="btn btn-danger-ghost btn-sm" id="btn-logout-app">🔒 ออกจากระบบ</button>
          <button type="submit" class="btn btn-dark btn-sm">บันทึกรหัสผ่านใหม่</button>
        </div>
      </form>
    </div>

    <div class="settings-divider-box">
      <div class="settings-sec-title">💾 สำรอง &amp; ย้ายข้อมูล</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
        ${
          api.isGasMode()
            ? `<button type="button" class="btn btn-outline btn-sm" id="btn-export-json-gas">⬇️ สำรองข้อมูล (JSON)</button>
               <label class="btn btn-outline btn-sm" style="cursor:pointer">
                 ⬆️ นำเข้าข้อมูลจาก Mac (JSON)
                 <input type="file" accept=".json" class="sr-only" id="import-json-input" />
               </label>`
            : `<a class="btn btn-outline btn-sm" href="/api/backup-zip" download="dmc_art_department_full_backup.zip">⬇️ สำรองทั้งหมด (ZIP)</a>
               <label class="btn btn-outline btn-sm" style="cursor:pointer">
                 ⬆️ กู้คืน / นำเข้าข้อมูล (ZIP)
                 <input type="file" accept=".zip" class="sr-only" id="restore-zip-input" />
               </label>
               <a class="btn btn-outline btn-sm" href="/api/export" download="art_department_backup.json">📄 Export JSON (สำหรับย้ายไป Google Drive)</a>`
        }
      </div>
      <p class="muted-sm" style="margin-top:6px">
        ${
          api.isGasMode()
            ? 'ข้อมูลทั้งหมดถูกเก็บใน Google Sheets และไฟล์ใบเสร็จ/PDF อยู่ใน Google Drive ของคุณโดยตรง'
            : 'สามารถ Export JSON จากเครื่อง Mac แล้วนำไป Import เข้าเว็บ GitHub Pages + Google Drive ได้ในคลิกเดียว'
        }
      </p>
    </div>

    ${
      api.isGasMode()
        ? `<div class="settings-divider-box">
            <div class="settings-sec-title">☁️ การเชื่อมต่อ Google Apps Script (Google Drive)</div>
            <div class="lan-url-row" style="margin-top:8px">
              <code style="font-size:12px">${esc(api.getGasUrl())}</code>
              <button type="button" class="btn btn-outline btn-sm" id="btn-change-gas-url">เปลี่ยน URL</button>
            </div>
          </div>`
        : ''
    }

    <div class="form-actions" style="margin-top:14px">
      <button type="button" class="btn btn-outline" id="btn-cancel-modal">ปิดหน้าต่าง</button>
    </div>
  `;

  openModal('ตั้งค่าระบบ ความปลอดภัย & สำรองข้อมูล', html, (close) => {
    hydrateDriveImages(modalRoot);
    document.getElementById('btn-cancel-modal')?.addEventListener('click', close);
    document.getElementById('btn-copy-lan')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(shareUrl);
        showToast('คัดลอกลิงก์เรียบร้อย');
      } catch {
        showToast('คัดลอกลิงก์: ' + shareUrl, 'info');
      }
    });
    document.getElementById('settings-logo-input')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        showToast('กำลังอัปโหลดโลโก้...', 'info');
        const res = await api.uploadLogo(file);
        state.settings.org_logo = res.org_logo;
        const preview = document.getElementById('settings-logo-preview');
        if (preview) {
          preview.src = res.org_logo.startsWith('gdrive://') ? await api.resolveMediaUrl(res.org_logo) : res.org_logo;
        }
        render();
        showToast('เปลี่ยนรูปโลโก้เรียบร้อย');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    document.getElementById('settings-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const payload = Object.fromEntries(fd.entries());
      try {
        state.settings = await api.updateSettings(payload);
        showToast('บันทึกข้อมูลหน่วยงานเรียบร้อย');
        render();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    document.getElementById('change-password-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api.changePassword(fd.get('current_password'), fd.get('new_password'));
        e.target.reset();
        showToast('เปลี่ยนรหัสผ่านเข้าใช้งานเรียบร้อย');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    document.getElementById('btn-logout-app')?.addEventListener('click', async () => {
      try {
        await api.logout();
        close();
        showToast('ออกจากระบบเรียบร้อย');
        await bootApp();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    document.getElementById('btn-export-json-gas')?.addEventListener('click', async () => {
      try {
        showToast('กำลังเตรียมไฟล์สำรอง JSON...', 'info');
        const data = await api.exportJson();
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'art_department_backup.json';
        a.click();
        showToast('ดาวน์โหลดไฟล์สำรองเรียบร้อย');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    document.getElementById('import-json-input')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      if (!confirm('ยืนยันนำเข้าข้อมูลโครงการและรายการงบจากไฟล์ JSON นี้ลง Google Sheets?')) {
        e.target.value = '';
        return;
      }
      try {
        showToast('กำลังนำเข้าข้อมูลลง Google Sheets...', 'info');
        const txt = await file.text();
        const parsed = JSON.parse(txt);
        const res = await api.importJson(parsed);
        showToast(`นำเข้าข้อมูลสำเร็จ (${res.imported_projects || 0} โครงการ)`);
        close();
        await loadOverview();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    document.getElementById('btn-change-gas-url')?.addEventListener('click', () => {
      close();
      renderGasSetupScreen(api.getGasUrl());
    });
    document.getElementById('restore-zip-input')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      if (!confirm('ยืนยันนำเข้าข้อมูลจากไฟล์ ZIP นี้? (ข้อมูลโครงการและใบเสร็จปัจจุบันจะถูกแทนที่ด้วยข้อมูลในไฟล์สำรอง)')) {
        e.target.value = '';
        return;
      }
      try {
        showToast('กำลังนำเข้าข้อมูล...', 'info');
        await api.restoreBackupZip(file);
        showToast('นำเข้าข้อมูลเรียบร้อย กำลังโหลดใหม่...');
        close();
        await loadOverview();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }, 'modal-lg');
}

async function openReceiptLightbox(rec, modalTitle = 'สำเนาใบเสร็จรับเงิน') {
  const pdf = isPdfReceipt(rec);
  const isGdrive = String(rec.url || '').startsWith('gdrive://');
  const html = `
    <div class="lightbox-body" id="lightbox-body-container">
      <div class="chart-empty" id="lightbox-loading" style="${isGdrive ? '' : 'display:none'}">กำลังโหลดไฟล์จาก Google Drive...</div>
      <div id="lightbox-media-slot">
        ${
          !isGdrive
            ? pdf
              ? `<iframe src="${esc(rec.url)}" class="lightbox-pdf" title="${esc(rec.original_name)}"></iframe>`
              : `<img src="${esc(rec.url)}" alt="${esc(rec.original_name)}" class="lightbox-img" />`
            : ''
        }
      </div>
      <div class="lightbox-foot">
        <div class="muted-sm">${esc(rec.original_name)} · ${formatFileSize(rec.file_size)}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap" id="lightbox-foot-actions">
          ${
            rec.drive_url
              ? `<a href="${esc(rec.drive_url)}" target="_blank" rel="noopener" class="btn btn-outline btn-sm">📂 เปิดใน Google Drive</a>`
              : ''
          }
          <a id="lightbox-dl-link" href="${isGdrive ? '#' : esc(rec.url)}" download="${esc(rec.original_name)}" class="btn btn-outline btn-sm">⬇️ ดาวน์โหลด</a>
          <a id="lightbox-tab-link" href="${isGdrive ? esc(rec.drive_url || '#') : esc(rec.url)}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">เปิดแท็บใหม่</a>
        </div>
      </div>
    </div>
  `;
  openModal(modalTitle, html, async () => {
    if (!isGdrive) return;
    try {
      const blobUrl = await api.resolveMediaUrl(rec.url);
      const loading = document.getElementById('lightbox-loading');
      const slot = document.getElementById('lightbox-media-slot');
      const dl = document.getElementById('lightbox-dl-link');
      const tab = document.getElementById('lightbox-tab-link');
      if (loading) loading.style.display = 'none';
      if (slot) {
        slot.innerHTML = pdf
          ? `<iframe src="${esc(blobUrl)}" class="lightbox-pdf" title="${esc(rec.original_name)}"></iframe>`
          : `<img src="${esc(blobUrl)}" alt="${esc(rec.original_name)}" class="lightbox-img" />`;
      }
      if (dl) dl.href = blobUrl;
      if (tab) tab.href = blobUrl;
    } catch (err) {
      const loading = document.getElementById('lightbox-loading');
      if (loading) loading.textContent = 'ไม่สามารถโหลดไฟล์ได้: ' + err.message;
    }
  }, 'modal-xl', true);
}

// ------------------ Reference Price Catalog Modal ------------------
function normalizeReferenceUrl(raw) {
  const txt = String(raw || '').trim();
  if (!txt) return '';
  let candidate = txt;
  if (!/^https?:\/\//i.test(candidate)) {
    if (/^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(candidate)) {
      candidate = `https://${candidate}`;
    } else {
      return '';
    }
  }
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.href;
  } catch {
    return '';
  }
}

function getShortHostLabel(url) {
  try {
    const host = new URL(url).hostname.replace(/^www\./i, '');
    return host || 'ลิงก์อ้างอิง';
  } catch {
    return 'ลิงก์อ้างอิง';
  }
}

function isCatalogPriceStale(updatedAt, maxDays = 180) {
  const s = String(updatedAt || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const dt = new Date(`${s}T00:00:00`);
  if (Number.isNaN(dt.getTime())) return false;
  const diffDays = (Date.now() - dt.getTime()) / (1000 * 60 * 60 * 24);
  return diffDays >= maxDays;
}

function openCatalogModal(pickMode = false) {
  let searchQ = '';
  let catFilter = 'all';

  function renderCatalogBody() {
    const items = (state.catalog || []).filter((c) => {
      if (catFilter !== 'all' && c.category !== catFilter) return false;
      if (searchQ.trim()) {
        const q = searchQ.trim().toLowerCase();
        const hay = `${c.item_name} ${c.spec_notes || ''} ${c.supplier || ''} ${c.unit || ''} ${c.price_note || ''} ${c.reference_url || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const rows = items.length
      ? items
          .map((c) => {
            const cat = CATEGORIES[c.category] || { label: c.category, color: '#64748b' };
            const safeUrl = normalizeReferenceUrl(c.reference_url);
            const updatedStr = c.updated_at ? formatDateThai(String(c.updated_at)) : '';
            const stale = isCatalogPriceStale(c.updated_at);
            return `
              <div class="catalog-row">
                <div class="catalog-main">
                  <div class="catalog-title">
                    <span class="cat-dot" style="background:${cat.color}"></span>
                    <strong>${esc(c.item_name)}</strong>
                    <span class="badge-xs" style="color:${cat.color};background:${cat.color}18">${esc(cat.label)}</span>
                  </div>
                  ${
                    c.spec_notes || c.supplier
                      ? `<div class="catalog-sub">
                          ${c.spec_notes ? `${esc(c.spec_notes)}` : ''}
                          ${c.supplier ? `${c.spec_notes ? ' · ' : ''}ร้านอ้างอิง: ${esc(c.supplier)}` : ''}
                        </div>`
                      : ''
                  }
                  ${
                    c.price_note
                      ? `<div class="catalog-note">📝 ${esc(c.price_note)}</div>`
                      : ''
                  }
                  ${
                    updatedStr || safeUrl
                      ? `<div class="catalog-meta-row">
                          ${updatedStr ? `<span class="catalog-date">🕒 อัปเดตราคา: ${esc(updatedStr)}</span>` : ''}
                          ${stale ? `<span class="catalog-stale-pill" title="ราคานี้อัปเดตมานานกว่า 6 เดือน ควรตรวจสอบราคาปัจจุบัน">⚠️ นานกว่า 6 เดือน</span>` : ''}
                          ${
                            safeUrl
                              ? `<a href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer" class="catalog-link-chip" title="${esc(safeUrl)}">🔗 ${esc(getShortHostLabel(safeUrl))}</a>`
                              : ''
                          }
                        </div>`
                      : ''
                  }
                </div>
                <div class="catalog-right">
                  <div class="catalog-price">฿${formatBaht(c.reference_price, 0)} <span>/ ${esc(c.unit)}</span></div>
                  <div class="catalog-actions">
                    ${
                      pickMode
                        ? `<input type="number" min="0.1" step="any" value="1" class="input input-qty-mini" data-pick-qty="${c.id}" aria-label="จำนวน" />
                           <button type="button" class="btn btn-primary btn-sm" data-pick-cat="${c.id}">+ เพิ่ม</button>
                           <button type="button" class="btn-ico catalog-btn-ico" data-edit-cat="${c.id}" title="แก้ไขราคากลาง">✏️</button>
                           <button type="button" class="btn-ico catalog-btn-ico" data-del-cat="${c.id}" title="ลบออกจากคลัง">🗑️</button>`
                        : `<button type="button" class="btn btn-outline btn-xs" data-edit-cat="${c.id}" title="แก้ไขราคากลาง">✏️ แก้ไข</button>
                           <button type="button" class="btn btn-outline btn-xs btn-danger-outline" data-del-cat="${c.id}" title="ลบออกจากคลัง">🗑️ ลบ</button>`
                    }
                  </div>
                </div>
              </div>
            `;
          })
          .join('')
      : `<div class="empty-cell">ไม่พบรายการวัสดุในคลังราคากลาง</div>`;

    const listEl = document.getElementById('catalog-list-container');
    if (listEl) {
      listEl.innerHTML = rows;
      bindCatalogListEvents();
    }
  }

  function bindCatalogListEvents() {
    document.querySelectorAll('[data-pick-cat]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const cid = parseInt(btn.dataset.pickCat, 10);
        const item = state.catalog.find((c) => c.id === cid);
        if (!item || !state.activeProject) return;
        const qtyInput = document.querySelector(`[data-pick-qty="${cid}"]`);
        const qty = parseFloat(qtyInput?.value || '1') || 1;
        try {
          await api.addBudgetItem(state.activeProject.id, {
            category: item.category,
            item_name: item.item_name,
            spec_notes: item.spec_notes || '',
            quantity: qty,
            unit: item.unit,
            unit_price: item.reference_price,
          });
          showToast(`เพิ่ม "${item.item_name}" (${qty} ${item.unit}) เข้าใบเสนอราคาแล้ว`);
          await refreshActiveProject();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    document.querySelectorAll('[data-edit-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cid = parseInt(btn.dataset.editCat, 10);
        const item = state.catalog.find((c) => c.id === cid);
        if (item) openCatalogItemFormModal(item, () => openCatalogModal(pickMode));
      });
    });

    document.querySelectorAll('[data-del-cat]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const cid = parseInt(btn.dataset.delCat, 10);
        const target = state.catalog.find((c) => c.id === cid);
        const label = target ? `"${target.item_name}"` : 'รายการนี้';
        if (!confirm(`ต้องการลบ ${label} ออกจากคลังราคากลางหรือไม่?`)) return;
        try {
          await api.deleteCatalogItem(cid);
          await refreshCatalog();
          showToast('ลบรายการออกจากคลังราคากลางแล้ว');
          renderCatalogBody();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  const html = `
    <div class="catalog-toolbar">
      <input type="search" id="catalog-search-input" class="input" placeholder="ค้นหาวัสดุ, อุปกรณ์, สเปค, ร้านค้า, โน๊ตราคา..." />
      <select id="catalog-cat-select" class="input input-sm">
        <option value="all">ทุกหมวด (101–104)</option>
        ${Object.entries(CATEGORIES)
          .map(([k, v]) => `<option value="${k}">${v.label}</option>`)
          .join('')}
      </select>
      <button type="button" class="btn btn-primary btn-sm" id="btn-new-catalog-item">+ เพิ่มราคากลาง</button>
    </div>
    <div id="catalog-list-container" class="catalog-list"></div>
    <div class="form-actions" style="margin-top:14px">
      <button type="button" class="btn btn-outline" id="btn-close-catalog">ปิดหน้าต่าง</button>
    </div>
  `;

  openModal(
    pickMode ? '📚 เลือกวัสดุ/อุปกรณ์จากคลังราคากลางเข้าใบเสนอราคา' : '📚 คลังรายการวัสดุ / ราคากลางอ้างอิง',
    html,
    (close) => {
      document.getElementById('btn-close-catalog')?.addEventListener('click', close);
      document.getElementById('btn-new-catalog-item')?.addEventListener('click', () => {
        openCatalogItemFormModal(null, () => openCatalogModal(pickMode));
      });
      document.getElementById('catalog-search-input')?.addEventListener('input', (e) => {
        searchQ = e.target.value;
        renderCatalogBody();
      });
      document.getElementById('catalog-cat-select')?.addEventListener('change', (e) => {
        catFilter = e.target.value;
        renderCatalogBody();
      });
      renderCatalogBody();
    },
    'modal-lg'
  );
}

function openCatalogItemFormModal(item, onBack) {
  const isEdit = Boolean(item);
  const lastUpdatedText = item?.updated_at ? formatDateThai(String(item.updated_at)) : '';
  const html = `
    <form id="catalog-item-form" class="form-grid">
      ${
        isEdit && lastUpdatedText
          ? `<div class="field field-full">
              <div class="catalog-updated-banner">
                🕒 อัปเดตราคาล่าสุดเมื่อ <strong>${esc(lastUpdatedText)}</strong> · ระบบจะบันทึกวันที่วันนี้อัตโนมัติเมื่อกดบันทึกการแก้ไข
              </div>
            </div>`
          : ''
      }
      <div class="field field-full">
        <label>ชื่อวัสดุ / อุปกรณ์ / รายการงาน *</label>
        <input class="input" name="item_name" required placeholder="เช่น ไม้อัดยาง 15 มม., เทปผ้า Gaffer Tape" value="${esc(item?.item_name || '')}" />
      </div>
      <div class="field">
        <label>หมวดงบประมาณ</label>
        <select class="input" name="category">
          ${Object.entries(CATEGORIES)
            .map(([k, v]) => `<option value="${k}" ${(item?.category || '101') === k ? 'selected' : ''}>${v.label}</option>`)
            .join('')}
        </select>
      </div>
      <div class="field">
        <label>หน่วยนับ *</label>
        <input class="input" name="unit" required placeholder="แผ่น, เส้น, ม้วน, ชุด" value="${esc(item?.unit || 'ชุด')}" />
      </div>
      <div class="field">
        <label>ราคากลางอ้างอิงต่อหน่วย (บาท) *</label>
        <input type="number" step="any" min="0" class="input" name="reference_price" required value="${item?.reference_price ?? 0}" />
      </div>
      <div class="field">
        <label>ร้านค้า / แหล่งอ้างอิงราคา</label>
        <input class="input" name="supplier" placeholder="เช่น ไทวัสดุ, Shopee, ร้านแสงไทย" value="${esc(item?.supplier || '')}" />
      </div>
      <div class="field field-full">
        <label>สเปค / ขนาด / รายละเอียด</label>
        <input class="input" name="spec_notes" placeholder="เช่น ขนาด 122x244 ซม. เกรด A" value="${esc(item?.spec_notes || '')}" />
      </div>
      <div class="field field-full">
        <label>ลิงก์อ้างอิงสินค้า / ร้านค้า (URL)</label>
        <input type="text" inputmode="url" class="input" name="reference_url" placeholder="https://... (เช่น ลิงก์ Shopee, Lazada, HomePro หรือเว็บร้านค้า)" value="${esc(item?.reference_url || '')}" />
      </div>
      <div class="field field-full">
        <label>โน๊ต / หมายเหตุราคา</label>
        <input class="input" name="price_note" placeholder="เช่น ยังไม่รวมค่าส่ง, ราคาส่งเมื่อซื้อ 10 ชิ้นขึ้นไป, ใบเสนอราคาเดิม" value="${esc(item?.price_note || '')}" />
      </div>
      <div class="form-actions field-full">
        <button type="button" class="btn btn-outline" id="btn-cancel-cat-form">ย้อนกลับ</button>
        <button type="submit" class="btn btn-primary">${isEdit ? 'บันทึกการแก้ไข' : 'เพิ่มลงคลังราคากลาง'}</button>
      </div>
    </form>
  `;
  openModal(isEdit ? 'แก้ไขรายการราคากลาง' : 'เพิ่มรายการในคลังราคากลาง', html, (close) => {
    document.getElementById('btn-cancel-cat-form')?.addEventListener('click', () => {
      if (onBack) onBack();
      else close();
    });
    document.getElementById('catalog-item-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const rawUrl = String(fd.get('reference_url') || '').trim();
      const cleanUrl = rawUrl ? normalizeReferenceUrl(rawUrl) : '';
      if (rawUrl && !cleanUrl) {
        showToast('รูปแบบลิงก์ไม่ถูกต้อง กรุณากรอกขึ้นต้นด้วย https:// หรือชื่อเว็บไซต์', 'error');
        return;
      }
      const payload = {
        item_name: fd.get('item_name'),
        category: fd.get('category'),
        unit: fd.get('unit') || 'ชุด',
        reference_price: parseFloat(fd.get('reference_price') || '0'),
        supplier: fd.get('supplier') || '',
        spec_notes: fd.get('spec_notes') || '',
        reference_url: cleanUrl,
        price_note: String(fd.get('price_note') || '').trim(),
      };
      try {
        if (isEdit) {
          await api.updateCatalogItem(item.id, payload);
          showToast('อัปเดตราคากลางและวันที่ล่าสุดเรียบร้อย');
        } else {
          await api.createCatalogItem(payload);
          showToast('เพิ่มลงคลังราคากลางเรียบร้อย');
        }
        await refreshCatalog();
        if (onBack) onBack();
        else close();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

// ------------------ Print Preview Overlay (Multi-Page Selectable Pack) ------------------
function openPrintPreview(title, pages) {
  const pageList = Array.isArray(pages) ? pages : [{ id: 'p1', label: title, sublabel: '', html: pages }];
  const selectedIds = new Set(pageList.map((p) => p.id));

  function updatePrintState() {
    const count = selectedIds.size;
    const btn = document.getElementById('btn-trigger-print');
    if (btn) {
      btn.disabled = count === 0;
      btn.textContent =
        pageList.length > 1
          ? `🖨️ พิมพ์ / ส่งออก PDF ที่เลือก (${count}/${pageList.length} หน้า)`
          : '🖨️ พิมพ์ / บันทึกเป็น PDF';
    }
    pageList.forEach((p) => {
      const wrap = document.querySelector(`[data-print-page-wrap="${p.id}"]`);
      const cb = document.querySelector(`[data-print-page-cb="${p.id}"]`);
      const included = selectedIds.has(p.id);
      if (wrap) wrap.classList.toggle('page-excluded', !included);
      if (cb) cb.checked = included;
    });
  }

  const selectorBarHtml =
    pageList.length > 1
      ? `
        <div class="print-page-selector no-print">
          <div class="print-sel-head">
            <span><strong>เลือกหน้าสำหรับพิมพ์ / ส่งออก PDF ทั้งชุด:</strong></span>
            <div class="print-sel-quick">
              <button type="button" class="btn-link-light" id="btn-sel-all-pages">เลือกทุกหน้า (${pageList.length})</button>
              <button type="button" class="btn-link-light" id="btn-sel-main-only">เฉพาะหน้าใบเสนอราคา</button>
            </div>
          </div>
          <div class="print-sel-chips">
            ${pageList
              .map(
                (p) => `
                <label class="print-page-chip">
                  <input type="checkbox" checked data-print-page-cb="${esc(p.id)}" />
                  <span>${esc(p.label)}</span>
                </label>
              `
              )
              .join('')}
          </div>
        </div>
      `
      : '';

  const sheetsHtml = pageList
    .map(
      (p) => `
      <div class="print-page-wrap" data-print-page-wrap="${esc(p.id)}">
        ${p.html}
      </div>
    `
    )
    .join('');

  printRoot.innerHTML = `
    <div class="print-overlay">
      <div class="print-toolbar no-print">
        <div class="print-toolbar-title">${esc(title)}</div>
        <div class="print-toolbar-actions">
          <button class="btn btn-primary" id="btn-trigger-print">🖨️ พิมพ์ / ส่งออก PDF</button>
          <button class="btn btn-outline" id="btn-close-print">✕ ปิดหน้าต่าง</button>
        </div>
      </div>
      ${selectorBarHtml}
      <div class="print-canvas">
        ${sheetsHtml}
      </div>
    </div>
  `;

  document.body.classList.add('printing-preview-open');

  document.querySelectorAll('[data-print-page-cb]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const id = cb.dataset.printPageCb;
      if (cb.checked) selectedIds.add(id);
      else selectedIds.delete(id);
      updatePrintState();
    });
  });

  document.getElementById('btn-sel-all-pages')?.addEventListener('click', () => {
    pageList.forEach((p) => selectedIds.add(p.id));
    updatePrintState();
  });

  document.getElementById('btn-sel-main-only')?.addEventListener('click', () => {
    selectedIds.clear();
    const quotePages = pageList.filter((p) => p.id.startsWith('quotation-') || p.id === 'summary-main');
    if (quotePages.length) {
      quotePages.forEach((p) => selectedIds.add(p.id));
    } else if (pageList[0]) {
      selectedIds.add(pageList[0].id);
    }
    updatePrintState();
  });

  document.getElementById('btn-trigger-print')?.addEventListener('click', () => {
    if (selectedIds.size === 0) {
      showToast('กรุณาเลือกอย่างน้อย 1 หน้าก่อนพิมพ์', 'error');
      return;
    }
    window.print();
  });

  document.getElementById('btn-close-print')?.addEventListener('click', () => {
    printRoot.innerHTML = '';
    document.body.classList.remove('printing-preview-open');
  });

  updatePrintState();
}

// ------------------ Google Drive Setup Screen, Login Screen & Boot ------------------
function renderGasSetupScreen(existingUrl = '') {
  modalRoot.innerHTML = '';
  printRoot.innerHTML = '';
  appEl.innerHTML = `
    <div class="login-screen">
      <div class="login-card" style="max-width:480px">
        <div class="login-logo-wrap">
          <img src="./logo.png" alt="DMC Studio" class="login-logo" />
        </div>
        <h1 class="login-title">เชื่อมต่อ Google Drive</h1>
        <p class="login-sub">วางลิงก์ Google Apps Script Web App URL (ลงท้ายด้วย /exec) เพื่อเชื่อมฐานข้อมูล Google Sheets และ Google Drive ของคุณ</p>

        <form id="gas-setup-form" class="login-form">
          <div class="field">
            <label for="gas-url-input">Google Apps Script Web App URL *</label>
            <input
              type="url"
              id="gas-url-input"
              class="input"
              required
              placeholder="https://script.google.com/macros/s/...../exec"
              value="${esc(existingUrl)}"
            />
          </div>
          <div id="gas-setup-error" class="login-error" style="display:none"></div>
          <button type="submit" class="btn btn-primary login-submit-btn" id="gas-setup-btn">
            ☁️ เชื่อมต่อและเข้าสู่ระบบ
          </button>
        </form>
      </div>
    </div>
  `;

  document.getElementById('gas-setup-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = (document.getElementById('gas-url-input')?.value || '').trim();
    const errEl = document.getElementById('gas-setup-error');
    const btn = document.getElementById('gas-setup-btn');
    if (!url.startsWith('https://script.google.com/')) {
      if (errEl) {
        errEl.textContent = 'URL ต้องขึ้นต้นด้วย https://script.google.com/macros/s/.../exec';
        errEl.style.display = 'block';
      }
      return;
    }
    if (errEl) errEl.style.display = 'none';
    if (btn) btn.disabled = true;
    api.setGasUrl(url);
    try {
      await bootApp();
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || 'ไม่สามารถเชื่อมต่อได้ กรุณาตรวจสอบสิทธิ์ Deploy เป็น "ทุกคน (Anyone)"';
        errEl.style.display = 'block';
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}

function renderLoginScreen(meta = {}) {
  const logoUrl = normalizeLogoSrc(meta.org_logo);
  const orgName = meta.org_name || 'แผนกศิลปกรรม';
  const orgSub = meta.org_subtitle || '(Art Department)';
  modalRoot.innerHTML = '';
  printRoot.innerHTML = '';

  appEl.innerHTML = `
    <div class="login-screen">
      <div class="login-card">
        <div class="login-logo-wrap">
          <img src="${esc(logoUrl)}" alt="DMC Studio" class="login-logo" />
        </div>
        <h1 class="login-title">${esc(orgName)}</h1>
        <p class="login-sub">${esc(orgSub)} · ระบบบริหารงานฉากสตูดิโอ</p>

        <form id="login-form" class="login-form">
          <div class="field">
            <label for="login-password-input">รหัสผ่านเข้าใช้งาน</label>
            <input
              type="password"
              id="login-password-input"
              name="password"
              class="input"
              required
              autocomplete="current-password"
              placeholder="กรอกรหัสผ่านเพื่อเข้าสู่ระบบ"
              autofocus
            />
          </div>
          <div id="login-error" class="login-error" style="display:none"></div>
          <button type="submit" class="btn btn-primary login-submit-btn" id="login-submit-btn">
            🔓 เข้าสู่ระบบ
          </button>
          ${
            api.isGasMode()
              ? `<button type="button" class="btn btn-ghost btn-sm" id="btn-edit-gas-from-login" style="color:#6b7280;margin-top:2px">⚙️ ตั้งค่าลิงก์ Google Drive ใหม่</button>`
              : ''
          }
        </form>
      </div>
    </div>
  `;

  document.getElementById('btn-edit-gas-from-login')?.addEventListener('click', () => {
    renderGasSetupScreen(api.getGasUrl());
  });

  document.getElementById('login-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('login-password-input');
    const errEl = document.getElementById('login-error');
    const btn = document.getElementById('login-submit-btn');
    const pw = input?.value || '';
    if (errEl) errEl.style.display = 'none';
    if (btn) btn.disabled = true;

    try {
      await api.login(pw);
      showToast('เข้าสู่ระบบเรียบร้อย');
      await loadOverview();
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || 'รหัสผ่านไม่ถูกต้อง';
        errEl.style.display = 'block';
      }
      if (input) {
        input.focus();
        input.select();
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}

async function bootApp() {
  if (api.needsGasSetup()) {
    renderGasSetupScreen();
    return;
  }
  try {
    const auth = await api.getAuthStatus();
    if (!auth.authenticated) {
      renderLoginScreen(auth);
      return;
    }
    await loadOverview();
  } catch (err) {
    if (err.needsSetup) {
      renderGasSetupScreen();
      return;
    }
    if (err.authRequired || err.status === 401) {
      renderLoginScreen();
      return;
    }
    appEl.innerHTML = `<div class="main-container"><div class="card empty-state"><h3>ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้</h3><p>${esc(err.message)}</p>${api.isGasMode() ? '<button class="btn btn-outline" id="btn-retry-gas-setup" style="margin-top:10px">ตั้งค่าลิงก์ Google Drive ใหม่</button>' : ''}</div></div>`;
    document.getElementById('btn-retry-gas-setup')?.addEventListener('click', () => renderGasSetupScreen(api.getGasUrl()));
  }
}

bootApp();
