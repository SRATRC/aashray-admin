// Faults that were already in the panel when these checks were added. They are listed so that they do not block other
// work; anything not listed here fails the run. Fixed one? Delete its line. Never add a line to get a new change through.
export const KNOWN = [
  ...['account/creditsReport', 'card/creditsReport', 'adhyayan/adhyayanAttendanceScanMob', 'adhyayan/adhyayanAttendanceScanTap', 'adhyayan/adhyayanFeedback',
    'maintenance/extraBedsReport', 'travel/travelBusDetails', 'travel/travelBusManagement', 'utsav/systemRoomAllocation', 'sudo/shareLinkGenerator'].map((page) => ({
    page, error: /(datepicker|clockpicker|matchHeight) is not a function/, why: 'loads the shared script without the date picker it needs'
  })),
  { page: 'travel/travelBusDetails', error: /reading 'addEventListener'/, why: 'listens to an upload button that is not on the page' },
  { page: 'room/fetchAllFlatBookings', error: /error occurred while fetching/, why: 'asks the backend for a list it does not have; no menu links to this page' },
  // Pages that let a role in while the backend refuses it the data, so that person sees an empty page.
  { page: 'account/creditsReport', error: /refused cardAdmin/, why: 'card staff can visit the credits report but get no data' },
  { page: 'card/creditsReport', error: /refused (cardAdmin|officeAdmin)/, why: 'card and office staff can visit the credits report but get no data' },
  { page: 'maintenance/extraBedsReport', error: /refused (electricalAdmin|maintenanceAdmin)/, why: 'only housekeeping can read this report' },
  { page: 'adhyayan/adhyayanBookingslist', error: /refused (utsavAdminRaj|utsavAdminReadOnly)/, why: 'Utsav staff cannot read Adhyayan bookings' },
  { page: 'adhyayan/pgsReport', error: /refused utsavAdminReadOnly/, why: 'Utsav staff cannot read Adhyayan reports' },
  { page: 'utsav/participantHistoryReport', error: /refused officeAdmin/, why: 'office staff can visit the report but get no data' },
  { page: 'utsav/roomOccupancy', error: /refused (officeAdmin|roomAdmin)/, why: 'office and room staff can visit the report but get no data' },
  { page: 'utsav/utsavCredits', error: /refused officeAdmin/, why: 'office staff can visit the credits page but get no data' },
  { page: 'sudo/deleteRole', error: /Missing file/, why: 'its style files point at the wrong folder' }
];

export const isKnown = (pathname, text) => KNOWN.some((k) => `/admin/${k.page}.html` === pathname && k.error.test(text));
