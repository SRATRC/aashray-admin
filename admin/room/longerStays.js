const field = (id) => document.getElementById(id);
let members = [];
let editingId = null;

async function callApi(path, method = 'GET', body) {
  const response = await fetch(`${CONFIG.basePath}/stay/exemptions${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessionStorage.getItem('token')}`
    },
    body: body && JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message);
  return result.data;
}

async function loadList() {
  members = await callApi('');
  field('stayList').innerHTML = members.length
    ? members
        .map(
          (m) => `<tr>
            <td>${escapeHtml(m.CardDb?.issuedto)}</td>
            <td>${escapeHtml(m.CardDb?.mobno)}</td>
            <td>${escapeHtml(m.CardDb?.center)}</td>
            <td>${m.is_permanent ? 'Always' : `${formatDate(m.valid_from)} to ${formatDate(m.valid_to)}`}</td>
            <td>${escapeHtml(m.reason) || '-'}</td>
            <td>${escapeHtml(m.updatedBy)}</td>
            <td>
              <a href="#" data-edit="${m.id}">Edit</a> |
              <a href="#" data-remove="${m.id}">Remove</a>
            </td>
          </tr>`
        )
        .join('')
    : '<tr><td colspan="7" style="text-align: center;">No members yet</td></tr>';
}

function showDates() {
  const always = field('is_permanent').checked;
  document.querySelectorAll('[data-dates]').forEach((group) => {
    group.style.display = always ? 'none' : '';
    group.querySelector('input').required = !always;
  });
}

function fillForm(member) {
  editingId = member?.id ?? null;
  field('mobno').value = member?.CardDb?.mobno ?? '';
  field('mobno').disabled = Boolean(member);
  field('is_permanent').checked = Boolean(member?.is_permanent);
  field('valid_from').value = member?.valid_from ?? '';
  field('valid_to').value = member?.valid_to ?? '';
  field('reason').value = member?.reason ?? '';
  field('save').textContent = member ? 'Save' : 'Add';
  field('cancelEdit').style.display = member ? '' : 'none';
  showDates();
}

async function run(action) {
  field('save').disabled = true;
  try {
    await action();
    fillForm(null);
    await loadList();
  } catch (error) {
    alert(error.message);
  } finally {
    field('save').disabled = false;
  }
}

field('is_permanent').addEventListener('change', showDates);
field('cancelEdit').addEventListener('click', () => fillForm(null));

field('stayForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const always = field('is_permanent').checked;
  const body = {
    mobno: field('mobno').value.trim(),
    is_permanent: always,
    valid_from: always ? null : field('valid_from').value,
    valid_to: always ? null : field('valid_to').value,
    reason: field('reason').value
  };
  run(() => (editingId ? callApi(`/${editingId}`, 'PUT', body) : callApi('', 'POST', body)));
});

field('stayList').addEventListener('click', (event) => {
  const { edit, remove } = event.target.dataset;
  if (!edit && !remove) return;
  event.preventDefault();
  const member = members.find((m) => String(m.id) === (edit || remove));
  if (edit) {
    fillForm(member);
    field('stayForm').scrollIntoView({ behavior: 'smooth' });
  } else if (confirm(`Remove ${member.CardDb?.issuedto}?`)) {
    run(() => callApi(`/${remove}`, 'DELETE'));
  }
});

loadList().catch((error) => alert(error.message));
