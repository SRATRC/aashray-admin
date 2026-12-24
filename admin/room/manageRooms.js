let currentRoomNo = null;
let allRooms = [];
let quickActionBusy = false;
const collapsedRooms = new Set();

// Date-only strings parse as UTC (ECMA-262); build the day in local time.
function parseCalendarDay(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(dateStr);
}

function formatDate(dateStr) {
  if (!dateStr) return '';
  const d = parseCalendarDay(dateStr);
  if (isNaN(d.getTime())) return escapeHtml(String(dateStr));
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function todayIST() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

async function api(path, method = 'GET', body) {
  const res = await fetch(`${CONFIG.basePath}/stay${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessionStorage.getItem('token')}`
    },
    body: body ? JSON.stringify(body) : undefined
  });
  return { ok: res.ok, data: await res.json() };
}

function decorateBlock(b) {
  const today = todayIST();
  const start = b.start_date ? String(b.start_date).slice(0, 10) : null;
  const end = b.end_date ? String(b.end_date).slice(0, 10) : null;
  return {
    ...b,
    start_date: start,
    end_date: end,
    isExpired: Boolean(end && end < today),
    isCurrent: Boolean(start && start <= today && (!end || end >= today)),
    isFuture: Boolean(start && start > today)
  };
}

function bedsOfRoom(baseRoomNo) {
  return allRooms.filter((r) => getBaseRoomNo(r.roomno) === baseRoomNo);
}

function isBlockedNow(bed) {
  return bed.blocks.some((b) => b.isCurrent);
}

function isPermanentlyBlocked(bed) {
  return bed.blocks.some((b) => b.isCurrent && !b.end_date);
}

function addBlocksLocally(created) {
  (created || []).forEach((blk) => {
    const room = allRooms.find((r) => r.roomno === blk.roomno);
    if (!room) return;
    room.blocks.push(decorateBlock({
      id: blk.id, start_date: blk.start_date, end_date: blk.end_date || null, reason: blk.reason || null
    }));
  });
}

function removeBlocksInForceLocally(beds) {
  const chosen = new Set(beds);
  allRooms.forEach((room) => {
    if (chosen.has(room.roomno)) room.blocks = room.blocks.filter((b) => !b.isCurrent);
  });
}

function renderBlocks(blocks) {
  if (blocks.length === 0) {
    return '<span style="color:#888;font-size:0.85em;">available</span>';
  }
  return blocks
    .map((b) => {
      const isPermanent = !b.end_date;
      const stateLabel = b.isExpired ? ' (expired)' : b.isFuture ? ' (future)' : '';
      const label = isPermanent
        ? `Permanent${stateLabel}`
        : b.end_date === b.start_date
          ? `${formatDate(b.start_date)} (1 day)${stateLabel}`
          : `${formatDate(b.start_date)} → ${formatDate(b.end_date)}${stateLabel}`;
      const cls = isPermanent ? 'permanent' : 'daterange';
      const reason = b.reason ? ` · ${escapeHtml(b.reason)}` : '';
      return `
        <div style="margin-bottom: 2px;">
          <span class="block-badge ${cls}">${label}${reason}</span>
          <span class="cancel-block-link" data-action="cancel-block" data-block-id="${escapeHtml(String(b.id))}">✕</span>
        </div>`;
    })
    .join('');
}

async function quickAction(run) {
  if (quickActionBusy) return;
  quickActionBusy = true;
  try {
    await run();
  } catch (e) {
    console.error(e);
    alert('An error occurred. Please try again.');
  } finally {
    quickActionBusy = false;
  }
}

function blockFromToday(beds) {
  return quickAction(async () => {
    const { ok, data } = await api('/room_block/bulk', 'POST', { roomnos: beds, start_date: todayIST() });
    if (!ok) { alert(`Error: ${data.message}`); return; }
    addBlocksLocally(data.data);
    renderTable();
    if (data.warning) alert(`Blocked. ${data.warning}`);
  });
}

function unblockNow(beds) {
  const hasDated = allRooms.some((r) => beds.includes(r.roomno) && r.blocks.some((b) => b.isCurrent && b.end_date));
  if (hasDated && !confirm(`Remove the dated block(s) on ${beds.join(', ')}?`)) return;
  return quickAction(async () => {
    const { ok, data } = await api('/room_block/bulk_cancel', 'POST', { roomnos: beds, includePermanent: true });
    if (!ok) { alert(`Error: ${data.message}`); return; }
    removeBlocksInForceLocally(beds);
    renderTable();
  });
}

function findBlock(id) {
  for (const room of allRooms) {
    const block = room.blocks.find((b) => String(b.id) === String(id));
    if (block) return { room, block };
  }
  return null;
}

function blockLabel(b) {
  if (!b.end_date) return 'Permanent';
  if (b.end_date === b.start_date) return formatDate(b.start_date);
  return `${formatDate(b.start_date)} → ${formatDate(b.end_date)}`;
}

function cancelOneBlock(id) {
  const found = findBlock(id);
  if (found && found.block.end_date && !confirm(`Remove block on bed ${found.room.roomno}, ${blockLabel(found.block)}?`)) return;
  return quickAction(async () => {
    const { ok, data } = await api(`/room_block/${encodeURIComponent(id)}?allBeds=false`, 'DELETE');
    if (!ok) { alert(`Error: ${data.message}`); return; }
    allRooms.forEach((room) => {
      room.blocks = room.blocks.filter((b) => String(b.id) !== String(id));
    });
    renderTable();
  });
}

function openBlockModal(roomno, forceAllBeds = false, isBulk = false) {
  currentRoomNo = roomno;

  let displayRoomNo = '';
  if (isBulk) {
    displayRoomNo = `${roomno.length} Selected Beds`;
  } else {
    displayRoomNo = forceAllBeds ? `Room ${getBaseRoomNo(roomno)}` : `Bed ${roomno}`;
  }
  document.getElementById('modalRoomNo').textContent = displayRoomNo;

  document.getElementById('modalStartDate').value = '';
  document.getElementById('modalEndDate').value = '';
  document.getElementById('modalEndDate').min = '';
  document.getElementById('modalReason').value = '';
  document.getElementById('modalWarning').style.display = 'none';
  document.getElementById('typeDateRange').checked = true;
  document.getElementById('endDateRow').style.display = 'block';

  const checkboxContainer = document.getElementById('blockAllBedsCheckboxContainer');
  const checkbox = document.getElementById('blockAllBedsCheckbox');
  if (forceAllBeds || isBulk) {
    checkbox.checked = !isBulk;
    checkboxContainer.style.display = 'none';
  } else {
    checkbox.checked = false;
    checkboxContainer.style.display = 'flex';
  }

  const confirmBtn = document.getElementById('blockConfirmBtn');
  confirmBtn.disabled = false;
  confirmBtn.style.display = '';
  document.getElementById('blockCancelBtn').textContent = 'Cancel';
  document.getElementById('blockModal').classList.add('open');
}

function closeBlockModal() {
  document.getElementById('blockModal').classList.remove('open');
  currentRoomNo = null;
}

let currentUpdateRoomNo = null;

function openUpdateRoomModal(roomno, currentType, currentGender) {
  currentUpdateRoomNo = roomno;
  document.getElementById('modalUpdateRoomNo').textContent = roomno;
  document.getElementById('modalUpdateRoomType').value = currentType;
  document.getElementById('modalUpdateGender').value = currentGender;
  document.getElementById('updateRoomModal').classList.add('open');
}

function closeUpdateRoomModal() {
  document.getElementById('updateRoomModal').classList.remove('open');
  currentUpdateRoomNo = null;
}

async function submitUpdateRoom() {
  const roomtype = document.getElementById('modalUpdateRoomType').value;
  const gender = document.getElementById('modalUpdateGender').value;

  const confirmBtn = document.getElementById('updateConfirmBtn');
  if (confirmBtn) confirmBtn.disabled = true;

  try {
    const base = getBaseRoomNo(currentUpdateRoomNo);
    const listed = bedsOfRoom(base).map((r) => r.roomno);
    const beds = listed.length ? listed : [currentUpdateRoomNo];
    const saved = [];
    let failedBed = null;
    let failMessage = '';
    let lastMessage = '';
    for (const bed of beds) {
      try {
        const result = await api(`/update_room/${encodeURIComponent(bed)}`, 'PUT', { roomtype, gender });
        if (!result.ok) {
          failedBed = bed;
          failMessage = result.data?.message || 'Unknown error';
          break;
        }
        lastMessage = result.data?.message || '';
        saved.push(bed);
      } catch (e) {
        console.error(e);
        failedBed = bed;
        failMessage = 'Network error';
        break;
      }
    }
    allRooms.forEach((room) => {
      if (saved.includes(room.roomno)) {
        room.roomtype = roomtype;
        room.gender = gender;
      }
    });
    if (!failedBed) {
      closeUpdateRoomModal();
      renderTable();
      alert(lastMessage || 'Room updated');
    } else if (saved.length === 0) {
      alert(`Error on bed ${failedBed}: ${failMessage}`);
    } else {
      closeUpdateRoomModal();
      renderTable();
      const notSaved = beds.filter((bed) => !saved.includes(bed));
      alert(`Bed ${failedBed} failed: ${failMessage}\nSaved: ${saved.join(', ')}\nNot saved: ${notSaved.join(', ')}`);
    }
  } catch (e) {
    console.error(e);
    alert('An error occurred. Please try again.');
  } finally {
    if (confirmBtn) confirmBtn.disabled = false;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('input[name="blockType"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      const isPermanent = document.getElementById('typePermanent').checked;
      document.getElementById('endDateRow').style.display = isPermanent ? 'none' : 'block';
    });
  });
});

async function submitBlock() {
  const isPermanent = document.getElementById('typePermanent').checked;
  const start_date = document.getElementById('modalStartDate').value;
  const end_date = isPermanent ? null : document.getElementById('modalEndDate').value;
  const reason = document.getElementById('modalReason').value.trim() || null;
  const blockAllBeds = document.getElementById('blockAllBedsCheckbox').checked;

  if (!start_date) { alert('Please select a start date.'); return; }
  if (!isPermanent && !end_date) { alert('Please select the last blocked day.'); return; }
  if (!isPermanent && end_date < start_date) { alert('The last blocked day cannot be before the start date.'); return; }

  const confirmBtn = document.getElementById('blockConfirmBtn');
  if (confirmBtn) confirmBtn.disabled = true;
  let keepDisabled = false;

  try {
    const isBulk = Array.isArray(currentRoomNo);
    const body = { start_date, reason, blockAllBeds };
    if (isBulk) {
      body.roomnos = currentRoomNo;
    } else {
      body.roomno = currentRoomNo;
    }
    if (!isPermanent) body.end_date = end_date;

    const { ok, data } = await api(isBulk ? '/room_block/bulk' : '/room_block', 'POST', body);

    if (!ok) {
      alert(`Error: ${data.message}`);
      return;
    }

    addBlocksLocally(data.data);
    renderTable();

    if (data.warning) {
      const warningEl = document.getElementById('modalWarning');
      warningEl.innerHTML = `⚠️ <strong>${escapeHtml(data.warning)}</strong>`;
      warningEl.style.display = 'block';
      keepDisabled = true;
      confirmBtn.style.display = 'none';
      document.getElementById('blockCancelBtn').textContent = 'Close';
    } else {
      closeBlockModal();
    }
  } catch (e) {
    console.error(e);
    alert('An error occurred. Please try again.');
  } finally {
    if (confirmBtn && !keepDisabled) confirmBtn.disabled = false;
  }
}

function isRoomVisible(baseRoomNo) {
  const row = document.querySelector(`tr.parent-row[data-room="${CSS.escape(baseRoomNo)}"]`);
  return !!row && row.style.display !== 'none';
}

function visibleBedCheckboxes() {
  return Array.from(document.querySelectorAll('.bed-checkbox')).filter((cb) => isRoomVisible(cb.dataset.room));
}

function getSelectedBeds() {
  return visibleBedCheckboxes().filter((cb) => cb.checked).map((cb) => cb.dataset.bed);
}

function updateBulkActionsBar() {
  const selected = getSelectedBeds();
  const bar = document.getElementById('bulkActionsBar');
  const countSpan = document.getElementById('bulkSelectedCount');

  if (selected.length > 0) {
    countSpan.textContent = `${selected.length} bed(s) selected`;
    bar.style.display = 'flex';
  } else {
    bar.style.display = 'none';
  }
}

function toggleSelectAll() {
  const masterChecked = document.getElementById('selectAllCheckbox').checked;

  document.querySelectorAll('.room-checkbox').forEach((cb) => {
    if (isRoomVisible(cb.dataset.room)) cb.checked = masterChecked;
  });
  visibleBedCheckboxes().forEach((cb) => {
    cb.checked = masterChecked;
  });

  updateSelectAllCheckboxState();
  updateBulkActionsBar();
}

function toggleRoomCheckbox(baseRoomNo) {
  const roomCheckbox = document.querySelector(`.room-checkbox[data-room="${CSS.escape(baseRoomNo)}"]`);
  const isChecked = roomCheckbox.checked;

  document.querySelectorAll(`.bed-checkbox[data-room="${CSS.escape(baseRoomNo)}"]`).forEach((cb) => {
    cb.checked = isChecked;
  });

  updateSelectAllCheckboxState();
  updateBulkActionsBar();
}

function onBedCheckboxChange(baseRoomNo) {
  const roomCheckbox = document.querySelector(`.room-checkbox[data-room="${CSS.escape(baseRoomNo)}"]`);
  if (roomCheckbox) {
    const beds = document.querySelectorAll(`.bed-checkbox[data-room="${CSS.escape(baseRoomNo)}"]`);
    const checkedBeds = document.querySelectorAll(`.bed-checkbox[data-room="${CSS.escape(baseRoomNo)}"]:checked`);
    roomCheckbox.checked = beds.length === checkedBeds.length;
  }

  updateSelectAllCheckboxState();
  updateBulkActionsBar();
}

function updateSelectAllCheckboxState() {
  const shown = visibleBedCheckboxes();
  document.getElementById('selectAllCheckbox').checked =
    shown.length > 0 && shown.every((cb) => cb.checked);
}

function openBulkBlockModal() {
  const selected = getSelectedBeds();
  if (selected.length === 0) {
    alert('Please select at least one bed to block.');
    return;
  }
  openBlockModal(selected, false, true);
}

async function submitBulkUnblock() {
  const selected = getSelectedBeds();
  if (selected.length === 0) {
    alert('Please select at least one bed to unblock.');
    return;
  }

  if (!confirm(`Unblock the ${selected.length} selected bed(s)? This removes the blocks in force today, including permanent blocks. Future dated blocks stay. This cannot be undone.`)) return;

  const unblockBtn = document.getElementById('bulkUnblockBtn');
  if (unblockBtn) unblockBtn.disabled = true;

  try {
    const { ok, data } = await api('/room_block/bulk_cancel', 'POST', { roomnos: selected, includePermanent: true });
    if (ok) {
      removeBlocksInForceLocally(selected);
      renderTable();
      alert(data.message);
    } else {
      alert(`Error: ${data.message}`);
    }
  } catch (e) {
    console.error(e);
    alert('An error occurred. Please try again.');
  } finally {
    if (unblockBtn) unblockBtn.disabled = false;
  }
}

function filterTable() {
  const query = document.getElementById('tableSearch').value.toLowerCase().trim();

  document.querySelectorAll('.parent-row').forEach((parentRow) => {
    const baseRoomNo = parentRow.dataset.room;
    const childRows = document.querySelectorAll(`.child-row[data-room="${CSS.escape(baseRoomNo)}"]`);
    const matches = [parentRow, ...childRows].some((row) =>
      row.textContent.toLowerCase().includes(query)
    );
    const showBeds = matches && parentRow.classList.contains('expanded');

    parentRow.style.display = matches ? 'table-row' : 'none';
    childRows.forEach((child) => {
      child.style.display = showBeds ? 'table-row' : 'none';
    });
    if (!matches) {
      [parentRow, ...childRows].forEach((row) =>
        row.querySelectorAll('input[type="checkbox"]').forEach((cb) => (cb.checked = false))
      );
    }
  });

  updateSelectAllCheckboxState();
  updateBulkActionsBar();
}

function quickLinks(beds, blockedNow, datesAction, datesAttr) {
  const bedList = escapeHtml(beds.map((b) => b.roomno).join(','));
  const toggle = blockedNow
    ? `<a href="#" data-action="unblock" data-beds="${bedList}">Unblock</a>`
    : `<a href="#" data-action="block" data-beds="${bedList}">Block</a>`;
  return `<span class="action-links">${toggle}<a href="#" data-action="${datesAction}" ${datesAttr}>Block dates</a></span>`;
}

function renderTable() {
  const tableBody = document.querySelector('#reportTableBody');
  tableBody.innerHTML = '';

  const filterVal = document.getElementById('blockFilter').value;
  const typeVal = document.getElementById('typeFilter').value;
  const genderVal = document.getElementById('genderFilter').value;

  document.getElementById('selectAllCheckbox').checked = false;
  updateBulkActionsBar();

  const groups = {};
  allRooms.forEach((room) => {
    const baseRoomNo = getBaseRoomNo(room.roomno);
    if (!groups[baseRoomNo]) {
      groups[baseRoomNo] = {
        baseRoomNo,
        roomtype: room.roomtype,
        gender: room.gender,
        beds: []
      };
    }
    groups[baseRoomNo].beds.push(room);
  });

  const filteredGroups = Object.values(groups).map((group) => {
    if (typeVal !== 'all' && !group.beds.some((b) => b.roomtype === typeVal)) return null;
    if (genderVal !== 'all' && !group.beds.some((b) => b.gender === genderVal)) return null;

    const shownBeds = group.beds.filter((bed) => {
      if (filterVal === 'available') return !isBlockedNow(bed);
      if (filterVal === 'permanent') return isPermanentlyBlocked(bed);
      if (filterVal === 'temp') return bed.blocks.some((b) => b.isCurrent && b.end_date);
      return true;
    });

    return { ...group, shownBeds, blockedBeds: group.beds.filter(isBlockedNow) };
  }).filter((group) => group && group.shownBeds.length > 0);

  filteredGroups.forEach((group, index) => {
    const { baseRoomNo, beds, blockedBeds } = group;
    const isExpanded = !collapsedRooms.has(baseRoomNo);

    let statusText = 'available';
    if (blockedBeds.length === beds.length) {
      statusText = '<span style="color:#c0392b; font-weight:bold;">blocked</span>';
    } else if (blockedBeds.length > 0) {
      statusText = `<span style="color:#856404; font-weight:bold;">partially blocked (${blockedBeds.length}/${beds.length})</span>`;
    }

    const safeBaseRoomNo = escapeHtml(baseRoomNo);
    const safeRoomType = escapeHtml(group.roomtype);
    const safeGender = escapeHtml(group.gender);
    const shownTypes = escapeHtml([...new Set(beds.map((b) => b.roomtype))].join(' / '));
    const shownGenders = escapeHtml([...new Set(beds.map((b) => b.gender))].join(' / '));
    const allBlocked = blockedBeds.length === beds.length;
    const roomActionHtml = quickLinks(
      allBlocked ? beds : beds.filter((bed) => !isBlockedNow(bed)),
      allBlocked,
      'block-dates-room',
      `data-room="${safeBaseRoomNo}"`
    );

    const parentRow = document.createElement('tr');
    parentRow.style.cursor = 'pointer';
    parentRow.className = isExpanded ? 'parent-row expanded' : 'parent-row';
    parentRow.dataset.room = baseRoomNo;
    parentRow.dataset.type = group.roomtype;
    parentRow.dataset.gender = group.gender;
    parentRow.innerHTML = `
      <td style="text-align: center;"><input type="checkbox" class="room-checkbox" data-room="${safeBaseRoomNo}" /></td>
      <td>
        <span class="toggle-icon" style="margin-right: 6px; font-size: 0.85em; color: #34495e; display: inline-block; width: 12px;">${isExpanded ? '▼' : '▶'}</span>
        ${index + 1}
      </td>
      <td style="font-weight:bold;">
        Room ${safeBaseRoomNo}
        <a href="#" data-action="edit-room" data-room="${safeBaseRoomNo}" data-type="${safeRoomType}" data-gender="${safeGender}" style="margin-left: 8px; font-size: 0.85em; text-decoration: none;" title="Update Room Details">✎</a>
      </td>
      <td>${shownTypes}</td>
      <td>${shownGenders}</td>
      <td>${statusText}</td>
      <td>${roomActionHtml}</td>
    `;

    tableBody.appendChild(parentRow);

    group.shownBeds.forEach((bed, subIndex) => {
      const safeBedNo = escapeHtml(bed.roomno);
      const childRow = document.createElement('tr');
      childRow.className = 'child-row';
      childRow.dataset.room = baseRoomNo;
      childRow.style.display = isExpanded ? 'table-row' : 'none';
      childRow.style.backgroundColor = '#fcfcfc';
      childRow.innerHTML = `
        <td style="text-align: center;"><input type="checkbox" class="bed-checkbox" data-room="${safeBaseRoomNo}" data-bed="${safeBedNo}" /></td>
        <td style="color:#777; font-size:0.85em; text-align:right; padding-right: 15px;">${index + 1}.${subIndex + 1}</td>
        <td style="padding-left: 20px; color: #555;">↳ Bed ${safeBedNo}</td>
        <td></td>
        <td></td>
        <td>${renderBlocks(bed.blocks)}</td>
        <td>${quickLinks([bed], isBlockedNow(bed), 'block-dates', `data-bed="${safeBedNo}"`)}</td>
      `;
      tableBody.appendChild(childRow);
    });
  });

  filterTable();
}

function onTableClick(e) {
  const tableBody = e.currentTarget;
  const actionEl = e.target.closest('[data-action]');
  if (actionEl && tableBody.contains(actionEl)) {
    e.preventDefault();
    const { action } = actionEl.dataset;
    if (action === 'block') blockFromToday(actionEl.dataset.beds.split(','));
    else if (action === 'unblock') unblockNow(actionEl.dataset.beds.split(','));
    else if (action === 'block-dates-room') openBlockModal(bedsOfRoom(actionEl.dataset.room)[0]?.roomno ?? actionEl.dataset.room, true);
    else if (action === 'block-dates') openBlockModal(actionEl.dataset.bed, false);
    else if (action === 'edit-room') openUpdateRoomModal(actionEl.dataset.room, actionEl.dataset.type, actionEl.dataset.gender);
    else if (action === 'cancel-block') cancelOneBlock(actionEl.dataset.blockId);
    return;
  }
  const checkbox = e.target.closest('input[type="checkbox"]');
  if (checkbox) {
    if (checkbox.classList.contains('room-checkbox')) toggleRoomCheckbox(checkbox.dataset.room);
    else if (checkbox.classList.contains('bed-checkbox')) onBedCheckboxChange(checkbox.dataset.room);
    return;
  }
  const parentRow = e.target.closest('tr.parent-row');
  if (!parentRow) return;
  const baseRoomNo = parentRow.dataset.room;
  const childRows = tableBody.querySelectorAll(`.child-row[data-room="${CSS.escape(baseRoomNo)}"]`);
  const toggleIcon = parentRow.querySelector('.toggle-icon');
  if (parentRow.classList.contains('expanded')) {
    parentRow.classList.remove('expanded');
    collapsedRooms.add(baseRoomNo);
    toggleIcon.textContent = '▶';
    childRows.forEach((row) => (row.style.display = 'none'));
  } else {
    parentRow.classList.add('expanded');
    collapsedRooms.delete(baseRoomNo);
    toggleIcon.textContent = '▼';
    childRows.forEach((row) => (row.style.display = 'table-row'));
  }
}

document.addEventListener('DOMContentLoaded', async function () {
  document.getElementById('reportTableBody').addEventListener('click', onTableClick);
  document.getElementById('selectAllCheckbox').addEventListener('click', toggleSelectAll);
  document.getElementById('bulkBlockBtn').addEventListener('click', openBulkBlockModal);
  document.getElementById('bulkUnblockBtn').addEventListener('click', submitBulkUnblock);
  document.getElementById('blockCancelBtn').addEventListener('click', closeBlockModal);
  document.getElementById('blockConfirmBtn').addEventListener('click', submitBlock);
  document.getElementById('updateCancelBtn').addEventListener('click', closeUpdateRoomModal);
  document.getElementById('updateConfirmBtn').addEventListener('click', submitUpdateRoom);
  document.getElementById('modalStartDate').addEventListener('change', (e) => {
    document.getElementById('modalEndDate').min = e.target.value;
  });

  document.getElementById('blockFilter').addEventListener('change', renderTable);
  document.getElementById('typeFilter').addEventListener('change', renderTable);
  document.getElementById('genderFilter').addEventListener('change', renderTable);
  document.getElementById('tableSearch').addEventListener('input', filterTable);

  try {
    const { ok, data } = await api('/room_list');
    if (!ok) {
      alert(`Error: ${data.message}`);
      return;
    }

    allRooms = (data.data || []).map((room) => ({
      ...room,
      blocks: (room.blocks || []).map(decorateBlock)
    }));
    renderTable();
  } catch (error) {
    console.error('Error fetching room list:', error);
    alert('Failed to load room list. Please try again.');
  }
});
