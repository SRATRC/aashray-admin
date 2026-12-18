const SENIOR_AGE = 60;

function ymd(value) {
  const parts = String(value || '').slice(0, 10).split('-').map(Number);
  return parts.length === 3 && parts.every((n) => !isNaN(n)) ? parts : null;
}

document.addEventListener('DOMContentLoaded', function () {
  const form = document.getElementById('bulkBookingForm');
  const tableBody = document.getElementById('bookingTableBody');
  const addRowBtn = document.getElementById('addRowBtn');

  let rowCounter = 0;
  const rowLookups = new Map();

  init();

  function init() {
    const today = new Date();
    document.getElementById('checkin_date').value = formatDate(today);

    const nextWeek = new Date(today);
    nextWeek.setDate(today.getDate() + 7);
    document.getElementById('checkout_date').value = formatDate(nextWeek);

    addRowBtn.addEventListener('click', addRow);
    form.addEventListener('submit', onSubmit);

    addRow();
  }

  function formatDate(date) {
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const dd = String(date.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  function addRow() {
    rowCounter += 1;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td style="text-align: center; vertical-align: middle;">${rowCounter}</td>
      <td><input type="text" class="form-control" data-field="mobno" placeholder="Mobile No" required /></td>
      <td><input type="text" class="form-control" data-field="cardno" placeholder="Card No" disabled /></td>
      <td><input type="text" class="form-control" data-field="name" placeholder="Name" disabled /></td>
      <td><input type="text" class="form-control" data-field="gender" placeholder="Gender" disabled /></td>
      <td><input type="text" class="form-control" data-field="center" placeholder="Center" disabled /></td>
      <td><input type="text" class="form-control" data-field="res_status" placeholder="Res Status" disabled /></td>
      <td>
        <select class="form-control" data-field="roomtype" required>
          <option value="nac" selected>Non A.C.</option>
          <option value="ac">A.C.</option>
        </select>
      </td>
      <td style="text-align: center; vertical-align: middle;">
        <button type="button" class="btn btn-danger" data-action="remove" style="margin-bottom: 0; padding: 4px 10px;">Remove</button>
      </td>
    `;
    tableBody.appendChild(tr);

    tr.querySelector('[data-action="remove"]').addEventListener('click', () => {
      rowLookups.delete(tr);
      tr.remove();
      renumberRows();
    });

    attachMobileAutoFill(tr);
  }

  function renumberRows() {
    let index = 0;
    tableBody.querySelectorAll('tr').forEach(tr => {
      index += 1;
      tr.firstElementChild.textContent = index;
    });
    rowCounter = index;
  }

  function genderWithAge(card) {
    const born = ymd(card.dob);
    const gender = card.gender || '';
    if (!born) return gender;
    const today = new Date();
    const [refYear, refMonth, refDay] =
      ymd(document.getElementById('checkin_date')?.value) || [today.getFullYear(), today.getMonth() + 1, today.getDate()];
    const [y, m, d] = born;
    let age = refYear - y;
    if (refMonth < m || (refMonth === m && refDay < d)) age--;
    return age >= SENIOR_AGE ? `${gender} (Senior - ${age})` : gender;
  }

  function attachMobileAutoFill(tr) {
    const mobInput = tr.querySelector('input[data-field="mobno"]');
    const cardInput = tr.querySelector('input[data-field="cardno"]');
    const nameInput = tr.querySelector('input[data-field="name"]');
    const genderInput = tr.querySelector('input[data-field="gender"]');
    const centerInput = tr.querySelector('input[data-field="center"]');
    const resStatusInput = tr.querySelector('input[data-field="res_status"]');

    const clearFields = () => {
      cardInput.value = '';
      nameInput.value = '';
      genderInput.value = '';
      centerInput.value = '';
      resStatusInput.value = '';
    };

    let latestLookupId = 0;
    let filledForMobile = null;
    let pendingFailAlert = null;
    let inFlight = null;
    let timer = null;

    const runLookup = async (mob) => {
      const lookupId = ++latestLookupId;
      filledForMobile = mob;
      pendingFailAlert = null;
      try {
        const res = await fetch(`${CONFIG.basePath}/card/by-mobile/${encodeURIComponent(mob)}`, {
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sessionStorage.getItem('token')}`
          }
        });
        const json = await res.json();
        if (lookupId !== latestLookupId) return;
        if (res.ok && json?.data) {
          const c = json.data;
          cardInput.value = c.cardno || '';
          nameInput.value = c.issuedto || '';
          const genderDisplay = genderWithAge(c);
          genderInput.value = genderDisplay;
          genderInput.title = genderDisplay;
          centerInput.value = c.center || '';
          resStatusInput.value = c.res_status || '';
        } else {
          clearFields();
          pendingFailAlert = `Mobile No lookup failed: ${json.message || 'Card not found'}`;
        }
      } catch (e) {
        console.error('Lookup failed for mobile', mob, e);
        if (lookupId === latestLookupId) {
          clearFields();
          filledForMobile = null;
          pendingFailAlert = `Mobile No lookup failed for ${mob}: network error`;
        }
      }
    };

    const lookup = (mob) => (inFlight = runLookup(mob));

    mobInput.addEventListener('input', () => {
      latestLookupId++;
      clearTimeout(timer);
      filledForMobile = null;
      pendingFailAlert = null;
      clearFields();
      const mob = mobInput.value.trim();
      if (mob.length >= 10) {
        timer = setTimeout(() => lookup(mob), 350);
      }
    });

    const lookupNowIfStale = () => {
      clearTimeout(timer);
      const mob = mobInput.value.trim();
      if (mob.length >= 10 && filledForMobile !== mob) return lookup(mob);
      return inFlight;
    };
    rowLookups.set(tr, lookupNowIfStale);

    mobInput.addEventListener('blur', async () => {
      const mob = mobInput.value.trim();
      if (!mob || mob.length < 10) {
        latestLookupId++;
        filledForMobile = null;
        clearFields();
        return;
      }
      await lookupNowIfStale();
      if (pendingFailAlert) { alert(pendingFailAlert); pendingFailAlert = null; }
    });
  }

  function collectRows() {
    const bookings = [];
    let isValid = true;
    let hasDuplicate = false;

    tableBody.querySelectorAll('tr').forEach(tr => {
      const getVal = (field) => tr.querySelector(`[data-field="${field}"]`)?.value?.trim() || '';
      const entry = {
        cardno: getVal('cardno'),
        mobno: getVal('mobno'),
        room_type: getVal('roomtype')
      };

      if (!entry.mobno) return;

      if (!entry.cardno) {
        isValid = false;
      }
      if (entry.cardno && bookings.some(b => b.cardno === entry.cardno)) {
        isValid = false;
        hasDuplicate = true;
      }
      bookings.push(entry);
    });

    return { bookings, isValid, hasDuplicate };
  }

  let isSubmitting = false;

  async function onSubmit(e) {
    e.preventDefault();

    if (isSubmitting) return;
    isSubmitting = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await runSubmit();
    } finally {
      isSubmitting = false;
      if (btn) btn.disabled = false;
    }
  }

  function warningText(warning) {
    if (!warning) return '';
    if (typeof warning === 'string') return warning;
    return typeof warning.message === 'string' ? warning.message : '';
  }

  function resultLine(r) {
    const who = r.name ? `${r.name}${r.cardno ? ` (${r.cardno})` : ''}` : r.cardno || 'Guest';
    const where = !r.roomno || r.roomno === 'NA' ? 'waitlisted' : `Room ${r.roomno}`;
    const warning = warningText(r.warning);
    return `${who}: ${where}${warning ? ` - ${warning}` : ''}`;
  }

  async function runSubmit() {
    const box = document.getElementById('alert');
    box.style.display = 'none';
    box.replaceChildren();

    await Promise.all([...rowLookups.values()].map((lookupNowIfStale) => lookupNowIfStale()));

    const checkin_date = document.getElementById('checkin_date').value;
    const checkout_date = document.getElementById('checkout_date').value;
    const floor_pref = document.getElementById('floor_pref').value;

    if (!checkin_date || !checkout_date) {
      alert('Please fill in both Check-in and Check-out dates.');
      return;
    }
    if (checkin_date >= checkout_date) {
      alert('Check-out date must be after Check-in date.');
      return;
    }

    const { bookings, isValid, hasDuplicate } = collectRows();

    if (bookings.length === 0) {
      alert('Please add at least one guest row with a valid Mobile No.');
      return;
    }

    if (!isValid) {
      if (hasDuplicate) {
        alert('Duplicate guest detected. Each guest/card can only be added once.');
      } else {
        alert('One or more rows have lookup errors. Please verify all Mobile Numbers.');
      }
      return;
    }

    try {
      const response = await fetch(`${CONFIG.basePath}/stay/bulk_book`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionStorage.getItem('token')}`
        },
        body: JSON.stringify({
          checkin_date,
          checkout_date,
          floor_pref,
          bookings
        })
      });

      const data = await response.json();
      if (response.ok) {
        const head = document.createElement('strong');
        head.textContent = data.message || 'Rooms booked';
        box.appendChild(head);
        const ul = document.createElement('ul');
        (Array.isArray(data.data) ? data.data : []).filter(Boolean).forEach((r) => {
          const li = document.createElement('li');
          li.textContent = resultLine(r);
          ul.appendChild(li);
        });
        box.appendChild(ul);
        box.className = 'alert alert-success';
        box.style.display = 'block';
        tableBody.replaceChildren();
        rowLookups.clear();
        rowCounter = 0;
        addRow();
        box.scrollIntoView({ block: 'center' });
      } else {
        alert(`Error booking rooms: ${data.message || 'Unknown error occurred.'}`);
      }
    } catch (err) {
      console.error('Error submitting bookings:', err);
      alert('An error occurred. Please try again.');
    }
  }
});
