// Every page of the panel, found from the files, so a new page is tested without anyone adding it to a list.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PANEL } from './backend.mjs';

/** What a page needs in its address to show anything. Add a line when a new page needs one. */
const EXAMPLES = {
  'adhyayan/adhyayanAttendanceReport.html': (w) => ({ shibir_id: w.events.adhyayanPast.id }),
  'adhyayan/adhyayanAttendanceScanMob.html': (w) => ({ shibir_id: w.events.adhyayanNow.id, session: 2 }),
  'adhyayan/adhyayanAttendanceScanTap.html': (w) => ({ shibir_id: w.events.adhyayanNow.id, session: 2 }),
  'adhyayan/adhyayanBookingslist.html': (w) => ({ shibir_id: w.events.adhyayan.id, status: 'confirmed' }),
  'adhyayan/adhyayanFeedback.html': (w) => ({ shibir_id: w.events.adhyayanPast.id }),
  'adhyayan/adhyayanRegistration.html': (w) => ({ shibir_id: w.events.adhyayan.id }),
  'adhyayan/adhyayanReport.html': () => ({ location: 'Research Centre' }),
  'adhyayan/adhyayanStatusUpdate.html': (w) => ({ bookingIdParam: w.bookings.hetalAdhyayan, shibirIdParam: w.events.adhyayan.id, statusParam: 'confirmed' }),
  'adhyayan/pgsReport.html': () => ({ location: 'Research Centre' }),
  'adhyayan/updateAdhyayan.html': (w) => ({ id: w.events.adhyayan.id }),
  'food/issuedGuestPlateReport.html': (w) => ({ date: w.today, meal: 'lunch', is_issued: 1 }),
  'food/issuedPlateReport.html': (w) => ({ date: w.today, meal: 'lunch', is_issued: 1 }),
  'food/updateMenu.html': (w) => ({ date: w.today }),
  'forms/create.html': () => ({ id: 1 }),
  'forms/responses.html': () => ({ id: 1 }),
  'forms/view.html': () => ({ id: 1 }),
  'maintenance/extraBedsReport.html': (w) => ({ utsavId: w.events.utsav.id }),
  'maintenance/maintenance.html': () => ({ department: 'electrical' }),
  'maintenance/updateRequest.html': (w) => ({ bookingid: w.bookings.electrical, department: 'electrical', issuedto: 'Vikram Savla', comments: '', status: 'open' }),
  'room/guestDetailReport.html': (w) => ({ date: w.today, roomtype: 'nac' }),
  'room/roomDetailReport.html': (w) => ({ date: w.today, roomtype: 'nac' }),
  'room/updateRoom.html': () => ({ roomno: '19A', roomtype: 'nac', gender: 'F' }),
  'room/updateRoomBooking.html': (w) => ({ bookingid: w.bookings.hetalStay }),
  'sudo/updateAdminRoles.html': () => ({ role: 'roomAdmin' }),
  'travel/travelBusDetails.html': () => ({ id: 'e2e00000-0000-4000-8000-000000000031' }),
  'travel/updateBookingStatus.html': (w) => ({ bookingIdParam: w.bookings.hetalTravel }),
  'utsav/createPackage.html': (w) => ({ utsavId: w.events.utsav.id, utsavName: w.events.utsav.name }),
  'utsav/fetchUtsavFeedbacks.html': (w) => ({ utsav_id: w.events.utsavPast.id }),
  'utsav/participantHistoryReport.html': (w) => ({ utsav_id: w.events.utsav.id }),
  'utsav/roomOccupancy.html': (w) => ({ utsav_id: w.events.utsav.id }),
  'utsav/systemRoomAllocation.html': (w) => ({ utsavId: w.events.utsav.id }),
  'utsav/updatePackage.html': (w) => ({ id: w.packages.utsavWhole.id, utsavId: w.events.utsav.id }),
  'utsav/updateUtsav.html': (w) => ({ id: w.events.utsav.id }),
  'utsav/utsavBookingslist.html': (w) => ({ utsavId: w.events.utsav.id, status: 'confirmed' }),
  'utsav/utsavCheckin.html': (w) => ({ utsavid: w.events.utsavNow.id }),
  'utsav/utsavCheckinReport.html': (w) => ({ utsavid: w.events.utsavNow.id, status: 'checkedin' }),
  'utsav/utsavRegistration.html': (w) => ({ utsavId: w.events.utsav.id }),
  'utsav/utsavReport.html': () => ({ location: 'Research Centre' }),
  'utsav/utsavStatusUpdate.html': (w) => ({ bookingIdParam: w.bookings.hetalUtsav, utsavIdParam: w.events.utsav.id, statusParam: 'confirmed' }),
  'utsav/utsavVolunteers.html': (w) => ({ utsavId: w.events.utsav.id })
};

/** What the page before it leaves in the browser, for pages that are only reached from another page. */
const STORED = {
  'card/personHistory.html': (w) => ({ history_cardno: w.people.vikram.cardno }),
  'card/updateCard.html': (w) => ({ cardno: w.people.hetal.cardno })
};

export const PAGES = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'admin'], { cwd: PANEL, encoding: 'utf8' })
  .split('\n')
  .filter((f) => f.endsWith('.html') && fs.existsSync(path.join(PANEL, f)))
  .map((file) => {
    const read = (f) => (fs.existsSync(path.join(PANEL, f)) ? fs.readFileSync(path.join(PANEL, f), 'utf8') : '');
    const roles = `${read(file)}${read(file.replace('.html', '.js'))}`.match(/checkRoleAccess\(\s*\[([^\]]*)\]/)?.[1].match(/['"](\w+)['"]/g)?.map((r) => r.slice(1, -1));
    const name = file.replace('admin/', '');
    return {
      file,
      path: `/${file}`,
      address: (world) => `/${file}${EXAMPLES[name] ? `?${new URLSearchParams(EXAMPLES[name](world))}` : ''}`,
      stored: (world) => STORED[name]?.(world) ?? {},
      roles: roles || null
    };
  });
