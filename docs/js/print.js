import {
  CATEGORIES,
  PAYMENT_METHODS,
  WORK_TYPES,
  esc,
  formatBaht,
  formatDateThai,
  isPdfReceipt,
  organizeQuotationAttachments,
  organizeSummaryReceipts,
  thaiBahtText,
} from './utils.js?v=20261225a';

function renderOrgHeaderBlock(settings, compact = false) {
  const rawLogo = settings.org_logo || './logo.png';
  const logoUrl = rawLogo === '/logo.png' ? './logo.png' : rawLogo;
  const orgName = (settings.org_name || 'แผนกศิลปกรรม').trim();
  const orgSubtitle = (settings.org_subtitle || '(Art Department)').trim();
  const orgAddress = (settings.org_address || '').trim();
  const taxId = (settings.org_tax_id || '').trim();

  // Split address & phone onto clean separate lines (supports "•", "·", or newlines)
  const addrLines = orgAddress
    ? orgAddress
        .split(/\s*[•·\n]\s*/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  if (taxId) addrLines.push(`เลขประจำตัวผู้เสียภาษี ${taxId}`);

  if (compact) {
    return `
      <div class="doc-org-wrap doc-org-compact">
        <img src="${esc(logoUrl)}" alt="Logo" class="doc-logo doc-logo-sm" />
        <div class="doc-org">
          <div class="doc-org-name doc-org-name-sm">${esc(orgName)} ${orgSubtitle ? `<span class="doc-org-en-inline">${esc(orgSubtitle)}</span>` : ''}</div>
          ${addrLines.length ? `<div class="doc-org-addr">${addrLines.map((l) => esc(l)).join(' · ')}</div>` : ''}
        </div>
      </div>
    `;
  }

  return `
    <div class="doc-org-wrap">
      <img src="${esc(logoUrl)}" alt="Logo" class="doc-logo" />
      <div class="doc-org">
        <div class="doc-org-name">${esc(orgName)}</div>
        ${orgSubtitle ? `<div class="doc-org-en">${esc(orgSubtitle)}</div>` : ''}
        ${addrLines.map((line) => `<div class="doc-org-addr">${esc(line)}</div>`).join('')}
      </div>
    </div>
  `;
}

function renderSignaturePair(leftRole, leftName, rightRole, rightName) {
  return `
    <div class="doc-signatures-pair doc-signatures-bottom">
      <div class="sig-block">
        <div class="sig-role-col">${esc(leftRole)}</div>
        <div class="sig-line-col">
          <div class="sig-pen-space"></div>
          <div class="sig-line-bar"></div>
          <div class="sig-name">( ${esc(leftName)} )</div>
          <div class="sig-date">วันที่ ....... / ....... / .............</div>
        </div>
      </div>
      <div class="sig-block">
        <div class="sig-role-col">${esc(rightRole)}</div>
        <div class="sig-line-col">
          <div class="sig-pen-space"></div>
          <div class="sig-line-bar"></div>
          <div class="sig-name">( ${esc(rightName)} )</div>
          <div class="sig-date">วันที่ ....... / ....... / .............</div>
        </div>
      </div>
    </div>
  `;
}

function estimateItemRowHeight(item, hasAttachRef = false) {
  const nameLen = (item.item_name || '').length;
  const specLen = (item.spec_notes || '').length;
  const nameLines = Math.max(1, Math.ceil(nameLen / 38));
  const specLines = specLen > 0 ? Math.ceil(specLen / 46) : 0;
  const shipLines = Number(item.shipping_cost || 0) > 0 ? 1 : 0;
  const refLines = hasAttachRef ? 1 : 0;
  return 22 + nameLines * 22 + (specLines + shipLines + refLines) * 19;
}

/**
 * Paginate budget items cleanly across A4 sheets so rows never clip,
 * table headers repeat on every page, and total + signatures sit cleanly on the final page.
 */
function paginateQuotationItems(items, objectiveText, footerHeight, refsByItemId) {
  if (!items.length) return [[]];

  const objExtraLines = Math.max(0, Math.ceil((objectiveText || '').length / 72) - 2);
  const page1Capacity = Math.max(540, 745 - objExtraLines * 22);
  const contPageCapacity = 855;
  const continuedFooterReserve = 34;

  const rowHeights = items.map((it) => estimateItemRowHeight(it, Boolean(refsByItemId?.get(Number(it.id))?.length)));
  const totalRowsHeight = rowHeights.reduce((a, b) => a + b, 0);

  // Everything fits cleanly on Page 1 (with total + attachments notice + signatures)
  if (totalRowsHeight + footerHeight <= page1Capacity) {
    return [items.map((item, idx) => ({ item, idx }))];
  }

  // Multi-page split
  const chunks = [];
  let cursor = 0;

  while (cursor < items.length) {
    const isFirst = chunks.length === 0;
    const cap = isFirst ? page1Capacity : contPageCapacity;
    const maxBody = cap - continuedFooterReserve;
    const chunk = [];
    let used = 0;

    while (cursor < items.length) {
      const h = rowHeights[cursor];
      if (chunk.length > 0 && used + h > maxBody) break;
      chunk.push({ item: items[cursor], idx: cursor });
      used += h;
      cursor += 1;
    }
    chunks.push({ rows: chunk, used, cap });
  }

  // Ensure the final chunk also has enough room for the Grand Total + Signatures footer
  const last = chunks[chunks.length - 1];
  if (last.used + footerHeight > last.cap) {
    // Move last 1–2 rows onto a new final page so the footer never sits orphaned without items
    const moveCount = last.rows.length > 2 ? 2 : last.rows.length > 1 ? 1 : 0;
    const moved = moveCount > 0 ? last.rows.splice(last.rows.length - moveCount, moveCount) : [];
    chunks.push({ rows: moved, used: 0, cap: contPageCapacity });
  }

  return chunks.map((c) => c.rows);
}

/**
 * Generates multi-page A4 Presentation Pack for Quotation + all attached PDF/Image pages.
 * Automatically paginates long item lists (e.g. 20+ items) into crisp A4 pages.
 * Returns Array<{ id: string, label: string, sublabel: string, html: string }>
 */
export function buildQuotationPages(project, settings) {
  const fin = project.financials;
  const wtObj = WORK_TYPES[project.work_type] || WORK_TYPES.set_fabrication;
  const wt = wtObj.label;
  const actionVerb = wtObj.actionVerb || 'จัดทำ';
  const items = project.budget_items || [];
  const attachments = project.quotation_attachments || [];
  const { designs, itemAttachments, refsByItemId } = organizeQuotationAttachments(items, attachments);
  const hasAnyAttachment = designs.length > 0 || itemAttachments.length > 0;

  const hasAdjustments = fin.shipping_total > 0 || fin.contingency_amount > 0 || fin.discount_amount > 0;
  const adjustmentsHtml = hasAdjustments
    ? `
      <div class="doc-subtotals-box">
        <div class="doc-sub-row"><span>รวมเป็นเงิน</span><strong>${formatBaht(fin.subtotal)} บาท</strong></div>
        ${
          fin.shipping_total > 0
            ? `<div class="doc-sub-row"><span>ค่าขนส่ง / ค่าใช้จ่ายเพิ่มเติม</span><strong>+${formatBaht(fin.shipping_total)} บาท</strong></div>`
            : ''
        }
        ${
          fin.contingency_amount > 0
            ? `<div class="doc-sub-row"><span>ค่าเผื่อฉุกเฉิน (${fin.contingency_percent}%)</span><strong>+${formatBaht(fin.contingency_amount)} บาท</strong></div>`
            : ''
        }
        ${
          fin.discount_amount > 0
            ? `<div class="doc-sub-row"><span>หักส่วนลด</span><strong>-${formatBaht(fin.discount_amount)} บาท</strong></div>`
            : ''
        }
      </div>
    `
    : '';

  const notesHtml = project.quotation_notes
    ? `<div class="doc-notes"><strong>หมายเหตุและเงื่อนไข:</strong> ${esc(project.quotation_notes).replaceAll('\n', '<br>')}</div>`
    : '';

  const attachFlagHtml = hasAnyAttachment
    ? `<div class="doc-attach-flag">*** มีเอกสารแนบ ***</div>`
    : '';

  const objectiveText = (project.objective || project.description || '-').trim() || '-';
  const preparerName = (project.quotation_preparer || settings.default_preparer || 'กุณฑล สีสาม').trim();
  const approverName = (project.quotation_approver || settings.default_approver || 'พระอนรรฆ สุขชโย').trim();

  // Estimate footer height on the final quotation page
  const notesLines = project.quotation_notes ? project.quotation_notes.split('\n').length + Math.floor(project.quotation_notes.length / 80) : 0;
  const footerHeight =
    66 + // grand total bar
    (hasAdjustments ? 60 : 0) +
    (notesLines > 0 ? 22 + notesLines * 20 : 0) +
    (hasAnyAttachment ? 42 : 0) +
    185; // spacer + signatures block + pen space

  const itemChunks = paginateQuotationItems(items, objectiveText, footerHeight, refsByItemId);
  const totalQuotePages = itemChunks.length;
  const pages = [];

  function renderItemRows(chunk) {
    if (!chunk.length && items.length === 0) {
      return `<tr><td colspan="6" class="c-center" style="padding:24px;color:#64748b">ยังไม่มีรายการเสนองบประมาณ</td></tr>`;
    }
    return chunk
      .map(({ item: it, idx }) => {
        const lineTotal = Number(it.quantity) * Number(it.unit_price);
        const ship = Number(it.shipping_cost || 0);
        const attRefs = refsByItemId.get(Number(it.id)) || [];
        return `
          <tr>
            <td class="c-center">${idx + 1}</td>
            <td>
              <div class="doc-item-name">${esc(it.item_name)}</div>
              ${it.spec_notes ? `<div class="doc-item-sub">${esc(it.spec_notes)}</div>` : ''}
              ${ship > 0 ? `<div class="doc-item-sub">ค่าขนส่ง / ค่าใช้จ่ายเพิ่มเติม: ${formatBaht(ship)} บาท</div>` : ''}
              ${attRefs.length ? `<div class="doc-item-attach-ref">เอกสารแนบที่ ${attRefs.join(', ')}</div>` : ''}
            </td>
            <td class="c-right">${formatBaht(it.quantity, Number.isInteger(Number(it.quantity)) ? 0 : 2)}</td>
            <td class="c-center">${esc(it.unit)}</td>
            <td class="c-right">${formatBaht(it.unit_price)}</td>
            <td class="c-right"><strong>${formatBaht(lineTotal)}</strong></td>
          </tr>
        `;
      })
      .join('');
  }

  itemChunks.forEach((chunk, chunkIdx) => {
    const isFirst = chunkIdx === 0;
    const isLast = chunkIdx === totalQuotePages - 1;
    const pageNo = chunkIdx + 1;
    const pageBadge = totalQuotePages > 1 ? `<div><span>หน้า:</span> <strong>${pageNo} / ${totalQuotePages}</strong></div>` : '';

    const headerHtml = isFirst
      ? `
        <div class="doc-header">
          ${renderOrgHeaderBlock(settings, false)}
          <div class="doc-title-box">
            <div class="doc-title-th">ใบเสนอ${esc(wt)}</div>
            <div class="doc-title-en">BUDGET PROPOSAL</div>
            <div class="doc-meta-mini">
              <div><span>เลขที่เอกสาร:</span> <strong>${esc(project.quotation_no || project.code)}</strong></div>
              <div><span>วันที่เอกสาร:</span> <strong>${formatDateThai(project.quotation_date || project.start_date, true)}</strong></div>
              ${pageBadge}
            </div>
          </div>
        </div>
        <div class="doc-info-stack">
          <div class="doc-info-row"><span class="lbl">งาน :</span><span class="val"><strong>${esc(wt)}</strong></span></div>
          <div class="doc-info-row"><span class="lbl">โครงการ :</span><span class="val"><strong>${esc(project.name)}</strong></span></div>
          <div class="doc-info-row"><span class="lbl">วัตถุประสงค์ :</span><span class="val">${esc(objectiveText)}</span></div>
        </div>
      `
      : `
        <div class="doc-header doc-header-compact">
          ${renderOrgHeaderBlock(settings, true)}
          <div class="doc-title-box">
            <div class="doc-title-th doc-title-th-sm">ใบเสนอ${esc(wt)} (ต่อ)</div>
            <div class="doc-meta-mini">
              <div><span>โครงการ:</span> <strong>${esc(project.name)}</strong></div>
              <div><span>เลขที่เอกสาร:</span> <strong>${esc(project.quotation_no || project.code)}</strong> · <strong>หน้า ${pageNo} / ${totalQuotePages}</strong></div>
            </div>
          </div>
        </div>
      `;

    const tableHtml =
      chunk.length > 0 || items.length === 0
        ? `
          <table class="doc-table">
            <thead>
              <tr>
                <th style="width:46px" class="c-center">ลำดับ</th>
                <th>รายการและรายละเอียดงาน</th>
                <th style="width:72px" class="c-right">จำนวน</th>
                <th style="width:68px" class="c-center">หน่วย</th>
                <th style="width:112px" class="c-right">ราคา/หน่วย</th>
                <th style="width:124px" class="c-right">จำนวนเงิน (บาท)</th>
              </tr>
            </thead>
            <tbody>
              ${renderItemRows(chunk)}
            </tbody>
          </table>
        `
        : '';

    const bottomHtml = isLast
      ? `
        ${adjustmentsHtml}
        <div class="doc-grand-bar">
          <div class="doc-grand-bar-text">(${esc(thaiBahtText(fin.proposed_total))})</div>
          <div class="doc-grand-bar-amount">
            <span class="doc-grand-bar-lbl">ยอดรวมสุทธิ</span>
            <span class="doc-grand-bar-num">${formatBaht(fin.proposed_total)} บาท</span>
          </div>
        </div>
        ${notesHtml}
        ${attachFlagHtml}
      `
      : '';

    const footerHtml = isLast
      ? `
        <div class="doc-bottom-anchor">
          ${bottomHtml}
          <div class="doc-sig-spacer">
            ${renderSignaturePair(`ผู้เสนอ${actionVerb}`, preparerName, 'ผู้อนุมัติ', approverName)}
          </div>
        </div>
      `
      : `<div class="doc-continued-note">ยังมีรายการต่อหน้า ${pageNo + 1} / ${totalQuotePages} →</div>`;

    const sheetHtml = `
      <div class="a4-sheet a4-sheet-flex">
        <div class="doc-body-main">
          ${headerHtml}
          ${tableHtml}
        </div>
        ${footerHtml}
      </div>
    `;

    pages.push({
      id: `quotation-p${pageNo}`,
      label: totalQuotePages > 1 ? `หน้า ${pageNo}: ใบเสนองบประมาณ (${pageNo}/${totalQuotePages})` : 'หน้า 1: ใบเสนองบประมาณ',
      sublabel: project.quotation_no || project.code,
      html: sheetHtml,
    });
  });

  // 1) Append Set Design / Drawing pages immediately after Quotation pages
  let pageNum = totalQuotePages + 1;
  designs.forEach((att) => {
    const attPages = att.pages && att.pages.length ? att.pages : !isPdfReceipt(att) ? [att.url] : [];
    const title = att.title || att.original_name;
    const tagText = designs.length > 1 ? `แบบฉากที่ ${att.designNo}` : 'แบบฉาก';

    if (attPages.length > 0) {
      attPages.forEach((imgUrl, idxInAtt) => {
        const sub = attPages.length > 1 ? `หน้า ${idxInAtt + 1}/${attPages.length}` : tagText;
        pages.push({
          id: `design-${att.id}-p${idxInAtt + 1}`,
          label: `หน้า ${pageNum}: ${tagText} — ${title}${attPages.length > 1 ? ` (${idxInAtt + 1}/${attPages.length})` : ''}`,
          sublabel: sub,
          html: `
            <div class="a4-sheet a4-sheet-attach">
              <div class="attach-sheet-head">
                <div class="attach-sheet-title">
                  <span class="attach-sheet-tag attach-sheet-tag-design">${esc(tagText)}</span>
                  <strong>${esc(title)}</strong>
                  ${attPages.length > 1 ? `<span class="doc-item-sub">(${sub})</span>` : ''}
                </div>
                <div class="attach-sheet-meta">
                  ${esc(project.quotation_no || project.code)} · ${esc(project.name)}
                </div>
              </div>
              <div class="attach-sheet-body">
                <img src="${esc(imgUrl)}" alt="${esc(title)}" class="attach-sheet-img" />
              </div>
            </div>
          `,
        });
        pageNum += 1;
      });
    }
  });

  // 2) Append Item Attachments ordered automatically by their linked budget item
  itemAttachments.forEach((att) => {
    const attPages = att.pages && att.pages.length ? att.pages : !isPdfReceipt(att) ? [att.url] : [];
    const title = att.title || att.original_name;
    const tagText = `เอกสารแนบที่ ${att.attachmentNo}`;

    if (attPages.length > 0) {
      attPages.forEach((imgUrl, idxInAtt) => {
        const sub = attPages.length > 1 ? `หน้า ${idxInAtt + 1}/${attPages.length}` : tagText;
        pages.push({
          id: `att-${att.id}-p${idxInAtt + 1}`,
          label: `หน้า ${pageNum}: ${tagText} — ${title}${attPages.length > 1 ? ` (${idxInAtt + 1}/${attPages.length})` : ''}`,
          sublabel: sub,
          html: `
            <div class="a4-sheet a4-sheet-attach">
              <div class="attach-sheet-head">
                <div class="attach-sheet-title">
                  <span class="attach-sheet-tag">${esc(tagText)}</span>
                  <strong>${esc(title)}</strong>
                  ${attPages.length > 1 ? `<span class="doc-item-sub">(${sub})</span>` : ''}
                </div>
                <div class="attach-sheet-meta">
                  ${esc(project.quotation_no || project.code)} · ${esc(project.name)}
                </div>
              </div>
              <div class="attach-sheet-body">
                <img src="${esc(imgUrl)}" alt="${esc(title)}" class="attach-sheet-img" />
              </div>
            </div>
          `,
        });
        pageNum += 1;
      });
    }
  });

  return pages;
}

/**
 * Generates printable A4 Actual Budget Summary Report pages (รายงานสรุปการใช้งบประมาณโครงการ)
 */
export function buildBudgetSummaryPages(project, settings) {
  const fin = project.financials;
  const wtObj = WORK_TYPES[project.work_type] || WORK_TYPES.set_fabrication;
  const wt = wtObj.label;
  const expenses = project.expenses || [];
  const receipts = project.receipts || [];
  const { orderedReceipts, refsByExpenseId } = organizeSummaryReceipts(expenses, receipts);

  const catRows = (fin.category_summary || [])
    .map((c) => {
      const lbl = CATEGORIES[c.category]?.label || c.category;
      const diffCls = c.variance < 0 ? 'c-danger' : 'c-ok';
      return `
        <tr>
          <td>${esc(lbl)}</td>
          <td class="c-right">${formatBaht(c.proposed)}</td>
          <td class="c-right">${formatBaht(c.actual)}</td>
          <td class="c-right ${diffCls}">${c.variance >= 0 ? '+' : ''}${formatBaht(c.variance)}</td>
        </tr>
      `;
    })
    .join('');

  const expRows = expenses.length
    ? expenses
        .map((e, idx) => {
          const catLabel = CATEGORIES[e.category]?.label || e.category;
          const pm = PAYMENT_METHODS[e.payment_method] || e.payment_method;
          const recRefs = refsByExpenseId.get(Number(e.id)) || [];
          const refHtml = recRefs.length
            ? `<div class="doc-item-attach-ref">ใบเสร็จที่ ${recRefs.join(', ')}</div>`
            : e.receipt_status === 'voucher'
              ? `<div class="doc-item-sub">ใบสำคัญรับเงิน</div>`
              : `<div class="doc-item-missing-ref">ยังไม่มีสำเนาใบเสร็จแนบ</div>`;
          return `
            <tr>
              <td class="c-center">${idx + 1}</td>
              <td>${formatDateThai(e.expense_date)}</td>
              <td>
                <div>${esc(e.description)}</div>
                <div class="doc-item-sub">${esc(catLabel)}${e.vendor ? ` · ${esc(e.vendor)}` : ''}</div>
                ${refHtml}
              </td>
              <td>${esc(e.receipt_no || '-')}</td>
              <td>${esc(pm)}</td>
              <td class="c-right"><strong>${formatBaht(e.amount)}</strong></td>
            </tr>
          `;
        })
        .join('')
    : `<tr><td colspan="6" class="c-center" style="padding:18px;color:#64748b">ยังไม่มีรายการเบิกจ่ายจริง</td></tr>`;

  const isOver = fin.remaining < 0;
  const objectiveText = (project.objective || project.description || '-').trim() || '-';

  const summaryHtml = `
    <div class="a4-sheet">
      <div class="doc-body-main">
        <div class="doc-header">
          ${renderOrgHeaderBlock(settings, false)}
          <div class="doc-title-box">
            <div class="doc-title-th">รายงานสรุปการใช้งบประมาณโครงการ</div>
            <div class="doc-title-en">PROJECT BUDGET &amp; EXPENSE SUMMARY</div>
            <div class="doc-meta-mini">
              <div><span>ปีงบประมาณ:</span> <strong>${project.fiscal_year_be}</strong></div>
              <div><span>วันที่พิมพ์:</span> <strong>${formatDateThai(new Date().toISOString().slice(0, 10), true)}</strong></div>
            </div>
          </div>
        </div>

        <div class="doc-info-stack">
          <div class="doc-info-row"><span class="lbl">งาน :</span><span class="val"><strong>${esc(wt)}</strong></span></div>
          <div class="doc-info-row"><span class="lbl">โครงการ :</span><span class="val"><strong>${esc(project.name)}</strong></span></div>
          <div class="doc-info-row"><span class="lbl">วัตถุประสงค์ :</span><span class="val">${esc(objectiveText)}</span></div>
        </div>

        <div class="doc-kpi-strip">
          <div class="doc-kpi">
            <div class="doc-kpi-lbl">งบที่เสนอ</div>
            <div class="doc-kpi-val">฿${formatBaht(fin.proposed_total)}</div>
          </div>
          <div class="doc-kpi">
            <div class="doc-kpi-lbl">เบิกจ่ายจริงสะสม</div>
            <div class="doc-kpi-val">฿${formatBaht(fin.actual_total)}</div>
          </div>
          <div class="doc-kpi">
            <div class="doc-kpi-lbl">${isOver ? 'เกินงบประมาณ' : 'งบประมาณคงเหลือ'}</div>
            <div class="doc-kpi-val ${isOver ? 'c-danger' : 'c-ok'}">${isOver ? '-' : ''}฿${formatBaht(Math.abs(fin.remaining))}</div>
          </div>
          <div class="doc-kpi">
            <div class="doc-kpi-lbl">อัตราการใช้งบ</div>
            <div class="doc-kpi-val">${fin.utilization_pct}%</div>
          </div>
        </div>

        <div class="doc-section-title">สรุปเปรียบเทียบงบประมาณแยกตามหมวดหมู่</div>
        <table class="doc-table">
          <thead>
            <tr>
              <th>หมวดค่าใช้จ่าย</th>
              <th class="c-right" style="width:130px">งบที่เสนอ (บาท)</th>
              <th class="c-right" style="width:130px">ใช้จ่ายจริง (บาท)</th>
              <th class="c-right" style="width:130px">ผลต่าง (+/-)</th>
            </tr>
          </thead>
          <tbody>
            ${catRows || '<tr><td colspan="4" class="c-center">-</td></tr>'}
          </tbody>
        </table>

        <div class="doc-section-title" style="margin-top:18px">รายละเอียดรายการเบิกจ่ายจริง (${expenses.length} รายการ)</div>
        <table class="doc-table">
          <thead>
            <tr>
              <th style="width:36px" class="c-center">#</th>
              <th style="width:92px">วันที่</th>
              <th>รายการ / ร้านค้า</th>
              <th style="width:105px">เลขที่ใบเสร็จ</th>
              <th style="width:82px">ชำระโดย</th>
              <th style="width:105px" class="c-right">จำนวนเงิน</th>
            </tr>
          </thead>
          <tbody>
            ${expRows}
          </tbody>
        </table>

        <div class="doc-grand-bar">
          <div class="doc-grand-bar-text">(${esc(thaiBahtText(fin.actual_total))})</div>
          <div class="doc-grand-bar-amount">
            <span class="doc-grand-bar-lbl">รวมเบิกจ่ายจริงสุทธิ</span>
            <span class="doc-grand-bar-num">${formatBaht(fin.actual_total)} บาท</span>
          </div>
        </div>
      </div>
    </div>
  `;

  const pages = [
    {
      id: 'summary-main',
      label: 'หน้า 1: สรุปงบประมาณ',
      sublabel: project.code,
      html: summaryHtml,
    },
  ];

  // Append each receipt (image or rendered PDF pages) full-width on its own selectable A4 page, ordered by expense
  let pageNum = 2;
  orderedReceipts.forEach((rec) => {
    const recPages = rec.pages && rec.pages.length ? rec.pages : !isPdfReceipt(rec) && rec.url ? [rec.url] : [];
    const tagText = `ใบเสร็จที่ ${rec.receiptNo}`;
    const linkedTitle = rec.linkedExpense
      ? `ข้อ ${rec.linkedExpenseIdx + 1}: ${rec.linkedExpense.description}`
      : rec.original_name || tagText;
    const metaRight = rec.linkedExpense
      ? `${formatDateThai(rec.linkedExpense.expense_date)} · ฿${formatBaht(rec.linkedExpense.amount)} · ${project.name}`
      : `${project.code} · ${project.name}`;

    recPages.forEach((imgUrl, idxInRec) => {
      const sub = recPages.length > 1 ? `หน้า ${idxInRec + 1}/${recPages.length}` : tagText;
      pages.push({
        id: `receipt-${rec.id}-p${idxInRec + 1}`,
        label: `หน้า ${pageNum}: ${tagText} — ${linkedTitle}${recPages.length > 1 ? ` (${idxInRec + 1}/${recPages.length})` : ''}`,
        sublabel: sub,
        html: `
          <div class="a4-sheet a4-sheet-attach">
            <div class="attach-sheet-head">
              <div class="attach-sheet-title">
                <span class="attach-sheet-tag">${esc(tagText)}</span>
                <strong>${esc(linkedTitle)}</strong>
                ${recPages.length > 1 ? `<span class="doc-item-sub">(${sub})</span>` : ''}
              </div>
              <div class="attach-sheet-meta">${esc(metaRight)}</div>
            </div>
            <div class="attach-sheet-body">
              <img src="${esc(imgUrl)}" alt="${esc(linkedTitle)}" class="attach-sheet-img" />
            </div>
          </div>
        `,
      });
      pageNum += 1;
    });
  });

  return pages;
}
