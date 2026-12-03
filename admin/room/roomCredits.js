let currentData = [];
let currentMemberCard = null;
let currentMemberTxns = [];
let currentTotalAdded = 0;
let currentTotalUsed = 0;
let activeBalanceFilter = 'all';
let lastSummary = null;

function getFilteredData(creditKey) {
  if (activeBalanceFilter === 'active') {
    return currentData.filter((item) => Number(item.creditBalance || item[creditKey] || 0) > 0);
  }
  if (activeBalanceFilter === 'zero') {
    return currentData.filter((item) => Number(item.creditBalance || item[creditKey] || 0) === 0);
  }
  return currentData;
}

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

document.addEventListener('DOMContentLoaded', () => {
  const tableBody = document.querySelector('#roomCreditsTable tbody');
  const searchInput = document.getElementById('searchInput');
  const searchBtn = document.getElementById('searchBtn');
  const clearBtn = document.getElementById('clearBtn');
  const summaryCards = document.getElementById('summaryCardsContainer');
  const metricActiveMembers = document.getElementById('metricActiveMembers');
  const metricTotalCredits = document.getElementById('metricTotalCredits');
  const resultCountLabel = document.getElementById('resultCountLabel');
  const exportMainBtn = document.getElementById('exportMainBtn');
  const exportLedgerBtn = document.getElementById('exportLedgerBtn');

  if (exportMainBtn) {
    exportMainBtn.addEventListener('click', () => exportMainToCSV('room'));
  }
  if (exportLedgerBtn) {
    exportLedgerBtn.addEventListener('click', () => exportLedgerToCSV('room'));
  }

  // Load Active Room Credits List
  async function loadCredits(search = '') {
    tableBody.innerHTML = '<tr><td colspan="8" style="text-align: center; padding: 25px;">Loading...</td></tr>';
    const cleanSearch = search.trim();

    try {
      const url = cleanSearch
        ? `${CONFIG.basePath}/stay/credits?search=${encodeURIComponent(cleanSearch)}`
        : `${CONFIG.basePath}/stay/credits`;

      const res = await fetch(url, {
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionStorage.getItem('token')}`
        }
      });

      if (!res.ok) {
        throw new Error(`Server returned ${res.status}`);
      }

      const { data, summary } = await res.json();
      currentData = data || [];
      lastSummary = summary || null;

      if (summary) {
        summaryCards.style.display = 'flex';
        metricActiveMembers.textContent = summary.totalMembers.toLocaleString();
        metricTotalCredits.textContent = `₹${summary.totalCreditsAmount.toLocaleString()}`;
      } else {
        summaryCards.style.display = 'none';
      }

      const filtered = getFilteredData('roomCredit');
      updateResultCount(filtered.length);
      renderTable(filtered);
    } catch (err) {
      console.error('Error fetching room credits:', err);
      tableBody.innerHTML = `<tr><td colspan="8" style="text-align: center; color: #dc2626; padding: 25px;">Failed to load room credits: ${err.message}</td></tr>`;
    }
  }

  function updateResultCount(visibleCount) {
    if (lastSummary) {
      resultCountLabel.textContent = `Showing ${visibleCount} members (${lastSummary.totalMembers.toLocaleString()} with active balance)`;
    } else {
      resultCountLabel.textContent = `Showing ${visibleCount} matching card(s)`;
    }
  }

  function renderTable(list) {
    const tableEl = document.getElementById('roomCreditsTable');
    if (tableEl) {
      tableEl._columnFilters = {};
    }
    if (!list || list.length === 0) {
      tableBody.innerHTML = '<tr><td colspan="8" style="text-align: center; padding: 25px; color: #64748b;">No members found.</td></tr>';
      return;
    }

    let html = '';
    list.forEach((item, idx) => {
      const balance = Number(item.creditBalance || item.roomCredit || 0);
      const balanceBadge = balance > 0
        ? `<span class="badge-balance-active">₹${balance.toLocaleString()}</span>`
        : `<span class="badge-balance-zero">₹0</span>`;

      html += `
        <tr data-idx="${idx}">
          <td style="text-align: center; color: #64748b;">${idx + 1}</td>
          <td><strong style="font-family: monospace;">${esc(item.cardno) || '-'}</strong></td>
          <td><span style="font-weight: 600; color: #0f172a;">${esc(item.issuedto) || '-'}</span></td>
          <td>${esc(item.mobno) || '-'}</td>
          <td>${esc(item.center) || '-'}</td>
          <td>${esc(item.res_status) || '-'}</td>
          <td style="text-align: right;">${balanceBadge}</td>
          <td style="text-align: center;">
            <button class="btn-view-ledger" data-cardno="${esc(item.cardno)}" onclick="openLedgerModal(this.dataset.cardno)">
              View Ledger
            </button>
          </td>
        </tr>
      `;
    });

    tableBody.innerHTML = html;
    if (typeof window.enhanceTable === 'function') {
      window.enhanceTable('roomCreditsTable', null, true);
    }
  }

  const roomTableEl = document.getElementById('roomCreditsTable');
  if (roomTableEl) {
    roomTableEl.addEventListener('tableFilterChanged', () => {
      const visible = Array.from(tableBody.querySelectorAll('tr')).filter((r) => r.style.display !== 'none').length;
      updateResultCount(visible);
    });
  }

  document.querySelectorAll('#balanceFilterGroup .btn-balance-filter').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeBalanceFilter = btn.dataset.filter || 'all';
      document.querySelectorAll('#balanceFilterGroup .btn-balance-filter').forEach((b) => {
        const isActive = b === btn;
        b.classList.toggle('active', isActive);
        b.style.background = isActive ? '#2563eb' : '#fff';
        b.style.color = isActive ? '#fff' : '#475569';
        b.style.borderColor = isActive ? '#2563eb' : '#cbd5e1';
      });
      const filtered = getFilteredData('roomCredit');
      updateResultCount(filtered.length);
      renderTable(filtered);
    });
  });

  // Event Listeners for Search
  searchBtn.addEventListener('click', () => {
    loadCredits(searchInput.value);
  });

  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      loadCredits(searchInput.value);
    }
  });

  clearBtn.addEventListener('click', () => {
    searchInput.value = '';
    loadCredits('');
  });

  // Initial load
  loadCredits('');
});

// Modal Logic
async function openLedgerModal(cardno) {
  const modal = document.getElementById('ledgerModal');
  const memberInfo = document.getElementById('modalMemberInfo');
  const ledgerTableBody = document.querySelector('#modalLedgerTable tbody');
  const ledgerNote = document.getElementById('modalLedgerNote');

  const reqId = (openLedgerModal._seq = (openLedgerModal._seq || 0) + 1);
  currentMemberCard = null;
  currentMemberTxns = [];
  currentTotalAdded = 0;
  currentTotalUsed = 0;

  modal.style.display = 'flex';
  memberInfo.innerHTML = '<div style="color: #64748b;">Loading member profile...</div>';
  ledgerTableBody.innerHTML = '<tr><td colspan="7" style="text-align: center; padding: 20px;">Loading transaction history...</td></tr>';
  ledgerNote.innerHTML = '';

  try {
    const res = await fetch(`${CONFIG.basePath}/stay/credits/history?cardno=${encodeURIComponent(cardno)}`, {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sessionStorage.getItem('token')}`
      }
    });

    if (!res.ok) {
      throw new Error(`Server returned ${res.status}`);
    }

    const { data } = await res.json();
    if (reqId !== openLedgerModal._seq) return;
    const card = data.card || {};
    const txns = data.transactions || [];

    currentMemberCard = card;
    currentMemberTxns = txns;

    // Render Member Card
    memberInfo.innerHTML = `
      <div class="member-info-item">
        <div class="info-label">Card Number</div>
        <div class="info-val" style="font-family: monospace;">${esc(card.cardno) || '-'}</div>
      </div>
      <div class="member-info-item">
        <div class="info-label">Member Name</div>
        <div class="info-val">${esc(card.issuedto) || '-'}</div>
      </div>
      <div class="member-info-item">
        <div class="info-label">Mobile Number</div>
        <div class="info-val">${esc(card.mobno) || '-'}</div>
      </div>
      <div class="member-info-item">
        <div class="info-label">Center</div>
        <div class="info-val">${esc(card.center) || '-'}</div>
      </div>
      <div class="member-info-item">
        <div class="info-label">Current Room Balance</div>
        <div class="info-val" style="color: #2563eb; font-size: 16px;">₹${(card.currentBalance || 0).toLocaleString()}</div>
      </div>
    `;

    // Filter out 0 credit entries (e.g. 0-charge day visit bookings)
    const activeTxns = (txns || []).filter((tx) => {
      const isCredit = tx.transaction_type === 'CREDITED';
      const creditAmt = Number(tx.credited_amount || 0);
      const usedCredits = Number(tx.credits_used ?? tx.discount_used ?? 0);
      return isCredit ? creditAmt > 0 : usedCredits > 0;
    });

    currentMemberTxns = activeTxns;

    // Render Ledger
    if (!activeTxns || activeTxns.length === 0) {
      ledgerTableBody.innerHTML = '<tr><td colspan="7" style="text-align: center; color: #64748b; padding: 20px;">No room credit transactions recorded for this card.</td></tr>';
      ledgerNote.innerHTML = 'This member has no recorded room credit additions or deductions.';
      return;
    }

    let rowsHtml = '';
    let totalAdded = 0;
    let totalUsed = 0;

    activeTxns.forEach((tx, idx) => {
      const isCredit = tx.transaction_type === 'CREDITED';
      const creditAmt = Number(tx.credited_amount || 0);
      const usedCredits = Number(tx.credits_used ?? tx.discount_used ?? 0);
      const paidAmt = Number(tx.amount_paid || 0);
      const unpaidAmt = Number(tx.amount_unpaid || 0);

      if (isCredit) {
        totalAdded += creditAmt;
      } else {
        totalUsed += usedCredits;
      }

      const typeBadge = isCredit
        ? '<span class="badge-added">+ Added</span>'
        : '<span class="badge-used">- Used</span>';

      let amountFormatted = '';
      if (isCredit) {
        amountFormatted = `<strong style="color: #16a34a;">+ ₹${creditAmt.toLocaleString()}</strong>`;
      } else {
        amountFormatted = `<strong style="color: #dc2626;">- ₹${usedCredits.toLocaleString()}</strong>`;
        if (paidAmt > 0) {
          const totalBooking = usedCredits + paidAmt;
          amountFormatted += `<div style="font-size: 11px; color: #64748b; margin-top: 2px; font-weight: 500;">(Paid ₹${paidAmt.toLocaleString()} • Total ₹${totalBooking.toLocaleString()})</div>`;
        } else if (unpaidAmt > 0) {
          const totalBooking = usedCredits + unpaidAmt;
          amountFormatted += `<div style="font-size: 11px; color: #dc2626; margin-top: 2px; font-weight: 500;">(Unpaid ₹${unpaidAmt.toLocaleString()} • Total ₹${totalBooking.toLocaleString()})</div>`;
        }
      }

      const bookingId = tx.bookingid;
      let bookingCell = '-';
      if (bookingId) {
        bookingCell = `
          <div style="display: inline-flex; align-items: center; gap: 4px; max-width: 100%;">
            <a href="javascript:void(0);" onclick="showBookingDetailsModal(${idx})" title="Click to view booking details" style="color: #2563eb; text-decoration: none; border-bottom: 1px dotted #93c5fd; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer;">${esc(bookingId)}</a>
            <button type="button" data-copy="${esc(bookingId)}" onclick="copyToClipboard(this.dataset.copy, this)" title="Copy Booking ID" style="background: none; border: none; cursor: pointer; padding: 0 2px; font-size: 11px; color: #94a3b8; line-height: 1;" onmouseover="this.style.color='#1e293b'" onmouseout="this.style.color='#94a3b8'">📋</button>
          </div>
        `;
      }

      const orderId = tx.razorpay_order_id;
      let orderCell = '-';
      if (orderId) {
        orderCell = `
          <div style="display: inline-flex; align-items: center; gap: 4px; max-width: 100%;">
            <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${esc(orderId)}</span>
            <button type="button" data-copy="${esc(orderId)}" onclick="copyToClipboard(this.dataset.copy, this)" title="Copy Order ID" style="background: none; border: none; cursor: pointer; padding: 0 2px; font-size: 11px; color: #94a3b8; line-height: 1;" onmouseover="this.style.color='#1e293b'" onmouseout="this.style.color='#94a3b8'">📋</button>
          </div>
        `;
      }

      rowsHtml += `
        <tr>
          <td style="text-align: center; color: #64748b; padding: 10px 4px;">${idx + 1}</td>
          <td style="padding: 10px 6px; font-size: 12px; white-space: nowrap;">${new Date(tx.date).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</td>
          <td style="font-family: monospace; font-size: 11px; padding: 10px 6px;">${bookingCell}</td>
          <td style="font-family: monospace; font-size: 11px; padding: 10px 6px;">${orderCell}</td>
          <td style="text-align: center; padding: 10px 4px;">${typeBadge}</td>
          <td style="text-align: right; padding: 10px 6px;">${amountFormatted}</td>
          <td style="text-align: right; font-weight: 700; color: #0f172a; padding: 10px 6px;">₹${(tx.remaining_credit || 0).toLocaleString()}</td>
        </tr>
      `;
    });

    currentTotalAdded = totalAdded;
    currentTotalUsed = totalUsed;

    ledgerTableBody.innerHTML = rowsHtml;
    ledgerNote.innerHTML = `<strong>Audit Summary:</strong> Total credits added: <strong>₹${totalAdded.toLocaleString()}</strong> | Total credits redeemed: <strong>₹${totalUsed.toLocaleString()}</strong> | Net remaining balance: <strong>₹${(card.currentBalance || 0).toLocaleString()}</strong>`;
  } catch (err) {
    if (reqId !== openLedgerModal._seq) return;
    console.error('Error fetching ledger:', err);
    memberInfo.innerHTML = '';
    ledgerTableBody.innerHTML = `<tr><td colspan="7" style="text-align: center; color: #dc2626; padding: 20px;">Failed to load transaction history: ${esc(err.message)}</td></tr>`;
  }
}

function closeLedgerModal() {
  const modal = document.getElementById('ledgerModal');
  if (modal) {
    modal.style.display = 'none';
  }
}

// 1-Click Copy Helper
window.copyToClipboard = function (text, btnElement) {
  if (!text || text === '-') return;
  navigator.clipboard.writeText(text).then(() => {
    const orig = btnElement.innerHTML;
    btnElement.innerHTML = '✓';
    btnElement.style.color = '#16a34a';
    setTimeout(() => {
      btnElement.innerHTML = orig;
      btnElement.style.color = '';
    }, 1200);
  }).catch((err) => {
    console.error('Copy failed:', err);
  });
};

// CSV Export Helpers
function exportMainToCSV(dept) {
  const filtered = getFilteredData(`${dept}Credit`);
  const renderedRows = Array.from(document.querySelectorAll('#roomCreditsTable tbody tr[data-idx]'));
  const exportList = renderedRows.length > 0
    ? renderedRows.filter((tr) => tr.style.display !== 'none').map((tr) => filtered[Number(tr.dataset.idx)]).filter(Boolean)
    : filtered;
  if (!exportList || exportList.length === 0) {
    alert('No data to export.');
    return;
  }
  const headers = ['Sr No', 'Card No', 'Mumukshu Name', 'Mobile No', 'Center', 'Status', `${dept.toUpperCase()} Credit Balance`];
  const rows = exportList.map((item, idx) => [
    idx + 1,
    `"${item.cardno || ''}"`,
    `"${(item.issuedto || '').replace(/"/g, '""')}"`,
    `"${item.mobno || ''}"`,
    `"${(item.center || '').replace(/"/g, '""')}"`,
    `"${(item.res_status || '').replace(/"/g, '""')}"`,
    Number(item.creditBalance || item.roomCredit || 0)
  ]);
  downloadCSV([headers, ...rows], `${dept}_credits_active_${new Date().toISOString().slice(0, 10)}.csv`);
}

function exportLedgerToCSV(dept) {
  if (!currentMemberTxns || currentMemberTxns.length === 0) {
    alert('No transactions to export.');
    return;
  }
  const card = currentMemberCard || {};
  const meta = [
    [`${dept.toUpperCase()} Credit Ledger Statement`],
    ['Card Number', `"${card.cardno || ''}"`],
    ['Member Name', `"${(card.issuedto || '').replace(/"/g, '""')}"`],
    ['Mobile Number', `"${card.mobno || ''}"`],
    ['Center', `"${(card.center || '').replace(/"/g, '""')}"`],
    ['Current Balance', Number(card.currentBalance || 0)],
    ['Generated On', `"${new Date().toLocaleString()}"`],
    []
  ];
  const headers = ['#', 'Date & Time', 'Booking ID', 'Order ID', 'Type', 'Credit (+/-)', 'Amount Paid Online', 'Total Booking Value', 'Balance'];
  const rows = currentMemberTxns.map((tx, idx) => {
    const isCredit = tx.transaction_type === 'CREDITED';
    const creditAmt = Number(tx.credited_amount || 0);
    const usedCredits = Number(tx.credits_used || tx.discount_used || 0);
    const paidAmt = Number(tx.amount_paid || 0);
    const totalVal = isCredit ? creditAmt : (usedCredits + paidAmt);
    return [
      idx + 1,
      `"${new Date(tx.date).toLocaleString()}"`,
      `"${tx.bookingid || '-'}"`,
      `"${tx.razorpay_order_id || '-'}"`,
      isCredit ? 'Added' : 'Used',
      isCredit ? creditAmt : -usedCredits,
      paidAmt,
      totalVal,
      Number(tx.remaining_credit || 0)
    ];
  });
  const summary = [
    [],
    ['Total Credits Added', currentTotalAdded],
    ['Total Credits Redeemed', currentTotalUsed],
    ['Net Remaining Balance', Number(card.currentBalance || 0)]
  ];
  downloadCSV([...meta, headers, ...rows, ...summary], `${dept}_ledger_${card.cardno || 'member'}_${new Date().toISOString().slice(0, 10)}.csv`);
}

function downloadCSV(rows, filename) {
  const csvContent = '\uFEFF' + rows.map((e) => Array.isArray(e) ? e.join(',') : '').join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.setAttribute('href', url);
  link.setAttribute('download', filename);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// In-Modal Booking Details
function closeBookingDetailModal() {
  const modal = document.getElementById('bookingDetailModal');
  if (modal) modal.style.display = 'none';
}
window.closeBookingDetailModal = closeBookingDetailModal;

window.showBookingDetailsModal = function (txIndex) {
  const modal = document.getElementById('bookingDetailModal');
  const body = document.getElementById('bookingDetailBody');
  if (!modal || !body) return;

  const tx = (currentMemberTxns || [])[txIndex];
  const bookingId = tx ? tx.bookingid : '';
  const bd = tx ? tx.booking_details : null;

  let statusBadge = '<span style="background: #e2e8f0; color: #475569; padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: 600;">RECORDED</span>';
  const statusStr = ((bd && bd.status) || (tx && tx.status) || '').toUpperCase();
  if (statusStr.includes('CONFIRM')) {
    statusBadge = '<span style="background: #dcfce7; color: #15803d; padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: 700;">CONFIRMED</span>';
  } else if (statusStr.includes('CANCEL')) {
    statusBadge = '<span style="background: #fee2e2; color: #b91c1c; padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: 700;">CANCELLED</span>';
  } else if (statusStr) {
    statusBadge = `<span style="background: #e0f2fe; color: #0369a1; padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: 700;">${esc(statusStr)}</span>`;
  }

  let specificDetailsHtml = '';
  if (bd) {
    if (bd.bookingType === 'Room' || bd.bookingType === 'Flat') {
      specificDetailsHtml = `
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 16px; background: #f8fafc; padding: 12px; border-radius: 8px; border: 1px solid #e2e8f0;">
          <div>
            <div style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Room / Flat No</div>
            <div style="font-size: 14px; font-weight: 700; color: #0f172a;">${esc(bd.roomno || '-')}</div>
          </div>
          <div>
            <div style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Type</div>
            <div style="font-size: 14px; font-weight: 600; color: #0f172a;">${esc(bd.roomtype || bd.bookingType)}</div>
          </div>
          <div>
            <div style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Check-In</div>
            <div style="font-size: 13px; font-weight: 600; color: #0f172a;">${bd.checkin ? esc(new Date(bd.checkin).toLocaleDateString()) : '-'}</div>
          </div>
          <div>
            <div style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Check-Out</div>
            <div style="font-size: 13px; font-weight: 600; color: #0f172a;">${bd.checkout ? esc(new Date(bd.checkout).toLocaleDateString()) : '-'}</div>
          </div>
          <div>
            <div style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Total Nights</div>
            <div style="font-size: 13px; font-weight: 700; color: #2563eb;">${bd.nights != null ? `${esc(bd.nights)} night(s)` : '-'}</div>
          </div>
          <div>
            <div style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Card No</div>
            <div style="font-size: 13px; font-family: monospace; font-weight: 600; color: #0f172a;">${esc(bd.cardno || '-')}</div>
          </div>
        </div>
      `;
    } else if (bd.bookingType === 'Travel') {
      specificDetailsHtml = `
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 16px; background: #f8fafc; padding: 12px; border-radius: 8px; border: 1px solid #e2e8f0;">
          <div style="grid-column: span 2;">
            <div style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Route</div>
            <div style="font-size: 14px; font-weight: 700; color: #0f172a;">${esc(bd.pickup_point || '-')} &rarr; ${esc(bd.drop_point || '-')}</div>
          </div>
          <div>
            <div style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Travel Date</div>
            <div style="font-size: 13px; font-weight: 600; color: #0f172a;">${esc(bd.date || '-')}</div>
          </div>
          <div>
            <div style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Travel Type</div>
            <div style="font-size: 13px; font-weight: 600; color: #0f172a;">${esc(bd.travel_type || '-')}</div>
          </div>
          <div>
            <div style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Passengers</div>
            <div style="font-size: 13px; font-weight: 700; color: #2563eb;">${esc(bd.total_people || 1)} person(s)</div>
          </div>
          <div>
            <div style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Card No</div>
            <div style="font-size: 13px; font-family: monospace; font-weight: 600; color: #0f172a;">${esc(bd.cardno || '-')}</div>
          </div>
        </div>
      `;
    } else if (bd.bookingType === 'Utsav') {
      specificDetailsHtml = `
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 16px; background: #f8fafc; padding: 12px; border-radius: 8px; border: 1px solid #e2e8f0;">
          <div>
            <div style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Utsav ID</div>
            <div style="font-size: 14px; font-weight: 700; color: #0f172a;">${esc(bd.utsavid || '-')}</div>
          </div>
          <div>
            <div style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Package ID</div>
            <div style="font-size: 14px; font-weight: 600; color: #0f172a;">${esc(bd.packageid || '-')}</div>
          </div>
          <div>
            <div style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Arrival Date</div>
            <div style="font-size: 13px; font-weight: 600; color: #0f172a;">${esc(bd.arrival || '-')}</div>
          </div>
          <div>
            <div style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Room Assigned</div>
            <div style="font-size: 13px; font-weight: 600; color: #0f172a;">${esc(bd.roomno || '-')}</div>
          </div>
        </div>
      `;
    }
  } else {
    specificDetailsHtml = `
      <div style="background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 8px; padding: 12px; margin-bottom: 16px; font-size: 12px; color: #64748b;">
        Detailed booking schedule record is not directly linked in table (e.g. manual adjustment or external order).
      </div>
    `;
  }

  // Payment Breakdown
  const usedCredits = tx ? Number(tx.credits_used || tx.discount_used || 0) : 0;
  const paidAmt = tx ? Number(tx.amount_paid || 0) : 0;
  const unpaidAmt = tx ? Number(tx.amount_unpaid || 0) : 0;
  const creditedAmt = tx ? Number(tx.credited_amount || 0) : 0;
  const isCredit = tx && tx.transaction_type === 'CREDITED';
  const totalAmt = usedCredits + paidAmt + unpaidAmt;

  body.innerHTML = `
    <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 16px; padding-bottom: 12px; border-bottom: 1px solid #e2e8f0;">
      <div>
        <div style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Booking ID</div>
        <div style="display: flex; align-items: center; gap: 6px; margin-top: 4px;">
          <span style="font-family: monospace; font-size: 13px; font-weight: 700; color: #0f172a; word-break: break-all;">${esc(bookingId)}</span>
          <button type="button" data-copy="${esc(bookingId)}" onclick="copyToClipboard(this.dataset.copy, this)" title="Copy ID" style="background: none; border: none; cursor: pointer; padding: 2px 4px; font-size: 12px; color: #94a3b8;">📋</button>
        </div>
      </div>
      <div style="margin-left: 12px;">
        ${statusBadge}
      </div>
    </div>

    ${specificDetailsHtml}

    <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 12px;">
      <div style="font-size: 11px; font-weight: 700; color: #1e40af; text-transform: uppercase; margin-bottom: 8px;">Payment & Ledger Breakdown</div>
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; font-size: 13px;">
        ${isCredit ? `
          <div><span style="color: #64748b;">Credits Added:</span> <strong style="color: #16a34a;">+ ₹${creditedAmt.toLocaleString()}</strong></div>
        ` : `
          <div><span style="color: #64748b;">Credits Redeemed:</span> <strong style="color: #dc2626;">₹${usedCredits.toLocaleString()}</strong></div>
          ${paidAmt > 0 ? `
            <div><span style="color: #64748b;">Paid Online:</span> <strong style="color: #0f172a;">₹${paidAmt.toLocaleString()}</strong></div>
          ` : (unpaidAmt > 0 ? `
            <div><span style="color: #64748b;">Online Status:</span> <strong style="color: #dc2626;">Unpaid (₹${unpaidAmt.toLocaleString()})</strong></div>
          ` : '')}
          <div style="grid-column: span 2; padding-top: 6px; border-top: 1px solid #dbeafe; display: flex; justify-content: space-between;">
            <span style="color: #64748b;">Total Booking Value:</span>
            <strong style="font-size: 14px; color: #1e3a8a;">₹${totalAmt.toLocaleString()}</strong>
          </div>
        `}
      </div>
      ${tx && tx.razorpay_order_id ? `
        <div style="margin-top: 8px; padding-top: 8px; border-top: 1px dotted #93c5fd; font-size: 11px; display: flex; align-items: center; gap: 4px;">
          <span style="color: #64748b;">Order ID:</span>
          <span style="font-family: monospace; color: #0f172a;">${esc(tx.razorpay_order_id)}</span>
          <button type="button" data-copy="${esc(tx.razorpay_order_id)}" onclick="copyToClipboard(this.dataset.copy, this)" title="Copy Order ID" style="background: none; border: none; cursor: pointer; padding: 0 2px; font-size: 11px; color: #94a3b8;">📋</button>
        </div>
      ` : ''}
    </div>

    <div style="display: flex; justify-content: flex-end; margin-top: 18px;">
      <button type="button" onclick="closeBookingDetailModal()" class="btn-secondary-action" style="padding: 6px 18px; font-size: 13px; border-radius: 6px;">Close</button>
    </div>
  `;

  modal.style.display = 'flex';
};

// Close modal on escape key or clicking outside
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeBookingDetailModal();
    closeLedgerModal();
  }
});
window.addEventListener('click', (e) => {
  const detailModal = document.getElementById('bookingDetailModal');
  if (e.target === detailModal) {
    closeBookingDetailModal();
    return;
  }
  const modal = document.getElementById('ledgerModal');
  if (e.target === modal) closeLedgerModal();
});
