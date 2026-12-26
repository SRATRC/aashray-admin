document.addEventListener('DOMContentLoaded', async function () {
  const updateBookingForm = document.getElementById('updateBookingForm');

  const urlParams = new URLSearchParams(window.location.search);
  const bookingId = urlParams.get('bookingid') || "";
  document.getElementById('bookingId').value = bookingId;
  // The rooms below are loaded for this booking only, so the ID must not change.
  document.getElementById('bookingId').readOnly = true;

  resetAlert();

  const roomSelector = document.getElementById('roomNumber');
  const clashBox = document.getElementById('clash');
  let rooms = [];

  try {
    rooms = await fetchRooms(bookingId);
    if (rooms.length === 0) {
      showErrorMessage("No available rooms found matching the selected booking.");
      return;
    }
    showRooms();
  } catch (error) {
    console.error('Error fetching rooms:', error);
    showErrorMessage(error.message || "An error occurred while fetching available rooms.");
  }

  roomSelector.addEventListener('change', showClash);

  let saving = false;
  updateBookingForm.addEventListener('submit', async function (event) {
    event.preventDefault();
    // A second click would be refused, because the first one already moved the guests.
    if (saving) return;
    saving = true;

    const bookingId = document.getElementById('bookingId').value.trim();
    const roomNumber = document.getElementById('roomNumber').value.trim();

    try {
      const response = await fetch(
        `${CONFIG.basePath}/stay/update_room_booking`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sessionStorage.getItem('token')}`
          },
          body: JSON.stringify({
            bookingid: bookingId,
            roomno: roomNumber,
            moves: [...clashBox.querySelectorAll('select')].map((select) => ({
              bookingid: select.dataset.bookingid,
              roomno: select.value
            }))
          })
        }
      );

      const data = await response.json();

      if (response.ok) {
        showSuccessMessage(data.message);
      } else {
        showErrorMessage(data.message);
        // Someone else may have changed these rooms: show who is in them now.
        if (response.status === 409) {
          rooms = await fetchRooms(bookingId);
          showRooms(roomSelector.value);
        }
      }

    } catch (error) {
      console.error('Error updating booking:', error);
      showErrorMessage("An error occurred while updating the booking.");
    } finally {
      saving = false;
    }
  });

  function showRooms(chosen) {
    roomSelector.replaceChildren();
    addRoomOptions(roomSelector, 'Free', rooms.filter((room) => !isTaken(room)));
    addRoomOptions(roomSelector, 'Taken', rooms.filter(isTaken));
    // If the chosen room is gone, this leaves the list blank so staff must choose again.
    if (chosen) roomSelector.value = chosen;
    showClash();
  }

  async function fetchRooms(id) {
    const response = await fetch(`${CONFIG.basePath}/stay/available_rooms/${id}`, {
      headers: { Authorization: `Bearer ${sessionStorage.getItem('token')}` }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message);
    return data.data;
  }

  function isTaken(room) {
    return room.takenBy?.length > 0;
  }

  function addRoomOptions(select, label, list) {
    if (list.length === 0) return;
    const group = document.createElement('optgroup');
    group.label = label;
    list.forEach((room) => {
      const names = (room.takenBy || []).map((guest) => guest.name).join(', ');
      group.appendChild(new Option(names ? `${room.roomno} - ${names}` : room.roomno, room.roomno));
    });
    select.appendChild(group);
  }

  // A taken room can still be given: each guest in it gets a new room in the same step.
  async function showClash() {
    const roomno = roomSelector.value;
    const room = rooms.find((r) => r.roomno === roomno);
    const submit = updateBookingForm.querySelector('button[type="submit"]');
    clashBox.replaceChildren();
    clashBox.style.display = room && isTaken(room) ? 'block' : 'none';
    submit.disabled = false;
    if (!room || !isTaken(room)) return;

    submit.disabled = true;
    try {
      const rows = await Promise.all(room.takenBy.map((guest) => clashRow(guest, roomno)));
      if (roomSelector.value !== roomno) return;
      clashBox.replaceChildren(...rows);
      submit.disabled = clashBox.querySelectorAll('select').length < rows.length;
    } catch (error) {
      if (roomSelector.value !== roomno) return;
      clashBox.textContent = `Could not load rooms for the guest in ${roomno}. Reload the page to try again.`;
      showErrorMessage(error.message);
    }
  }

  async function clashRow(guest, roomno) {
    const row = document.createElement('div');
    row.className = 'form-group';
    const line = (tag, text) => row.appendChild(Object.assign(document.createElement(tag), { textContent: text }));
    const status = guest.status === 'checkedin' ? 'is checked in to' : 'is in';
    line('strong', `${guest.name} ${status} ${roomno}`);
    line('div', `${formatDate(guest.checkin)} to ${formatDate(guest.checkout)}`).style.marginBottom = '12px';

    const free = guest.status === 'checkedout'
      ? []
      : (await fetchRooms(guest.bookingid)).filter(
          (room) =>
            room.roomno !== roomno && (room.takenBy || []).every((b) => b.bookingid === bookingId)
        );
    if (free.length === 0) {
      line('div', 'Cannot be moved');
      return row;
    }
    const label = line('label', 'Move to');

    const select = document.createElement('select');
    select.className = 'form-control';
    select.required = true;
    select.dataset.bookingid = guest.bookingid;
    select.appendChild(new Option('-- Select --', ''));
    free.forEach((room) => select.appendChild(new Option(room.roomno, room.roomno)));
    label.appendChild(select);
    return row;
  }

  function showSuccessMessage(message) {
    if (confirm(`${message}\n\nClick OK to go back to Room Reports.`)) {
      window.location.href = '/admin/room/roomReports.html';
    }
  }

  function showErrorMessage(message) {
    alert(`Error: ${message}`);
  }

  function resetAlert() {
    // Optional: implement UI clearing logic if needed
  }
});
