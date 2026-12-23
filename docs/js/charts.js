import { CATEGORIES, WORK_TYPES, esc, formatBaht, formatBahtCompact } from './utils.js';

/**
 * Renders a horizontal grouped bar chart comparing Proposed vs Actual budget per project.
 */
export function renderProjectBudgetChart(projects) {
  if (!projects || projects.length === 0) {
    return `<div class="chart-empty">ยังไม่มีข้อมูลโครงการในปีงบประมาณนี้</div>`;
  }
  const maxVal = Math.max(
    1,
    ...projects.map((p) => Math.max(p.financials.proposed_total, p.financials.actual_total))
  );

  const rows = projects
    .slice(0, 8)
    .map((p) => {
      const prop = p.financials.proposed_total;
      const act = p.financials.actual_total;
      const propPct = Math.min(100, (prop / maxVal) * 100);
      const actPct = Math.min(100, (act / maxVal) * 100);
      const isOver = act > prop && prop > 0;
      return `
        <div class="bar-row" data-open-project="${p.id}" title="คลิกเพื่อเปิดโครงการ ${esc(p.name)}">
          <div class="bar-row-head">
            <span class="bar-row-title">${esc(p.code)} · ${esc(p.name)}</span>
            <span class="bar-row-vals">
              <span class="val-actual ${isOver ? 'text-danger' : ''}">ใช้จริง ฿${formatBaht(act, 0)}</span>
              <span class="val-sep">/</span>
              <span class="val-prop">เสนอ ฿${formatBaht(prop, 0)}</span>
            </span>
          </div>
          <div class="bar-tracks">
            <div class="bar-track">
              <div class="bar-fill bar-fill-proposed" style="width:${propPct.toFixed(1)}%"></div>
            </div>
            <div class="bar-track bar-track-actual">
              <div class="bar-fill ${isOver ? 'bar-fill-danger' : 'bar-fill-actual'}" style="width:${actPct.toFixed(1)}%"></div>
            </div>
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <div class="bar-chart">
      <div class="chart-legend-inline">
        <span><i class="legend-dot dot-proposed"></i> งบที่เสนอ</span>
        <span><i class="legend-dot dot-actual"></i> เบิกจ่ายจริง</span>
      </div>
      ${rows}
    </div>
  `;
}

/**
 * Renders a crisp SVG Donut Chart for Work Type or Category distribution.
 */
export function renderDonutChart(items, mode = 'work_type') {
  const mapped = (items || [])
    .map((it) => {
      if (mode === 'work_type') {
        const meta = WORK_TYPES[it.work_type] || { label: it.work_type, color: '#64748b' };
        return {
          label: meta.label,
          color: meta.color,
          value: Number(it.proposed || 0),
          actual: Number(it.actual || 0),
          count: it.count || 0,
        };
      }
      const meta = CATEGORIES[it.category] || { label: it.category, color: '#64748b' };
      return {
        label: meta.label,
        color: meta.color,
        value: Number(it.proposed || 0),
        actual: Number(it.actual || 0),
      };
    })
    .filter((x) => x.value > 0);

  const total = mapped.reduce((s, x) => s + x.value, 0);
  if (total <= 0) {
    return `<div class="chart-empty">ยังไม่มีรายการงบประมาณ</div>`;
  }

  const radius = 58;
  const stroke = 20;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;

  const slices = mapped
    .map((x) => {
      const frac = x.value / total;
      const dash = frac * circumference;
      const gap = circumference - dash;
      const el = `<circle cx="80" cy="80" r="${radius}" fill="none" stroke="${x.color}" stroke-width="${stroke}" stroke-dasharray="${dash.toFixed(2)} ${gap.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 80 80)" />`;
      offset += dash;
      return el;
    })
    .join('');

  const legend = mapped
    .map((x) => {
      const pct = ((x.value / total) * 100).toFixed(1);
      return `
        <div class="donut-legend-item">
          <span class="donut-swatch" style="background:${x.color}"></span>
          <div class="donut-legend-text">
            <div class="donut-legend-label">${esc(x.label)} ${x.count ? `<small>(${x.count})</small>` : ''}</div>
            <div class="donut-legend-val">฿${formatBaht(x.value, 0)} <span>(${pct}%)</span></div>
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <div class="donut-wrap">
      <div class="donut-svg-box">
        <svg viewBox="0 0 160 160" class="donut-svg">
          <circle cx="80" cy="80" r="${radius}" fill="none" stroke="#f1f5f9" stroke-width="${stroke}" />
          ${slices}
          <text x="80" y="75" text-anchor="middle" class="donut-center-label">งบเสนอรวม</text>
          <text x="80" y="96" text-anchor="middle" class="donut-center-val">฿${formatBahtCompact(total)}</text>
        </svg>
      </div>
      <div class="donut-legend">${legend}</div>
    </div>
  `;
}
