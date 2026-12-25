// Helper to decode JWT payload safely in browser
function parseJwtPayload(token) {
  try {
    const base64Url = token.split('.')[1];
    if (!base64Url) return null;
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const jsonPayload = decodeURIComponent(
      atob(base64)
        .split('')
        .map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
    return JSON.parse(jsonPayload);
  } catch (e) {
    return null;
  }
}

function checkRoleAccess(allowedRoles) {
  // Check if token in URL query params
  try {
    const urlParams = new URLSearchParams(window.location.search);
    const urlToken = urlParams.get('token');
    if (urlToken) {
      const decoded = parseJwtPayload(urlToken);
      if (!decoded || (decoded.exp && decoded.exp * 1000 < Date.now())) {
        alert('This access link is invalid or has expired.');
        sessionStorage.clear();
        window.location.href = '/admin/index.html';
        return;
      }

      // If a full admin is already logged in this tab, do not downgrade their session
      const existingToken = sessionStorage.getItem('token');
      const isExistingShare = sessionStorage.getItem('isShareToken') === 'true';
      const existingRoles = JSON.parse(sessionStorage.getItem('roles') || '[]');
      const isAdminLoggedIn = existingToken && !isExistingShare && existingRoles.length > 0;

      if (!isAdminLoggedIn) {
        sessionStorage.setItem('token', urlToken);
        const roles = decoded.roles || (decoded.role ? [decoded.role] : []);
        sessionStorage.setItem('roles', JSON.stringify(roles));
        sessionStorage.setItem('username', decoded.notes || 'Coordinator');
        sessionStorage.setItem('isShareToken', 'true');
      }

      // Strip token from browser address bar immediately so it doesn't leak to Referer headers or CDN logs
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('token');
      window.history.replaceState({}, document.title, cleanUrl.toString());
    }
  } catch (e) {}

  // First check if user is logged in
  const currentPage = window.location.pathname.split('/').pop();
  const isScannerPage = [
    'issuePlate.html',
    'issuePlateScan.html',
    'gateInTap.html',
    'gateOutTap.html',
    'gateIn.html',
    'gateOut.html',
    'adhyayanAttendanceScanTap.html',
    'adhyayanAttendanceScanMob.html',
    'issuePlateScanUtsav.html',
    'utsavCheckin.html',
    'selfKiosk.html'
  ].includes(currentPage);

  const userToken =
    sessionStorage.getItem('token') || localStorage.getItem('token');

  if (!userToken) {
    if (!navigator.onLine && isScannerPage) {
      // Offline on scanner/kiosk page: bypass redirect so Station PIN / Kiosk auth can operate
      return;
    }
    window.location.href = '/admin/index.html'; // Login page
    return;
  }

  // Only persist token to localStorage on scanner/kiosk pages, and never for temporary share tokens
  const isShareToken = sessionStorage.getItem('isShareToken') === 'true';
  if (isScannerPage && !isShareToken && userToken) {
    if (!localStorage.getItem('token')) {
      localStorage.setItem('token', userToken);
    }
  }
  if (userToken && !sessionStorage.getItem('token')) {
    sessionStorage.setItem('token', userToken);
  }

  const roles = JSON.parse(sessionStorage.getItem('roles') || localStorage.getItem('roles') || '[]');

  const hasAccess = roles.some((role) => allowedRoles.includes(role));

  if (!hasAccess) {
    if (!navigator.onLine && isScannerPage) {
      // Allow offline scanner operation
      return;
    }
    if (roles.length > 0 && roles.every((role) => role === 'kioskAdmin')) {
      window.location.href = '/admin/room/selfKiosk.html';
      return;
    }

    // Check if user has any valid admin roles
    const validRoles = [
      'superAdmin',
      'accountsAdmin',
      'roomAdmin',
      'cardAdmin',
      'officeAdmin',
      'foodAdmin',
      'foodPlateAdmin',
      'gateAdmin',
      'adhyayanAdmin',
      'travelAdmin',
      'travelAdminDri',
      'maintenanceAdmin',
      'housekeepingAdmin',
      'electricalAdmin',
      'utsavAdmin',
      'adhyayanAdminKol',
      'adhyayanAdminRaj',
      'adhyayanAdminDhu',
      'avtAdmin',
      'wifiAdmin',
      'utsavAdminReadOnly',
      'smilesAdmin',
      'adhyayanAdminReadOnly',
      'utsavAdminRaj',
      'satshrutAdmin'
    ];

    const hasValidRole = roles.some((role) => validRoles.includes(role));

    if (hasValidRole && currentPage !== 'adminhome.html') {
      if (sessionStorage.getItem('isShareToken') === 'true') {
        if (document.body) document.body.innerHTML = '';
        alert('You do not have access to this section with your share link.');
        window.location.href = '/admin/index.html';
        return;
      }
      // User has valid roles but not for this specific page
      alert(
        'You are not authorized to access this page.\nRedirecting you to the admin home page...'
      );
      window.location.href = '/admin/adminhome.html';
      return;
    }

    // No valid admin roles found, force logout
    alert('You are not authorized to access any admin section. Logging out.');
    logout();
  }
}

function logout() {
  sessionStorage.clear();
  localStorage.removeItem('token');
  localStorage.removeItem('roles');
  localStorage.removeItem('station_unlocked');
  window.location.href = '/admin/index.html'; // Login page
}

function getHomePageForRole() {
  const roles = JSON.parse(sessionStorage.getItem('roles') || '[]');

  // Check if user has any valid roles
  const validRoles = [
    'superAdmin',
    'accountsAdmin',
    'roomAdmin',
    'cardAdmin',
    'officeAdmin',
    'foodAdmin',
    'foodPlateAdmin',
    'gateAdmin',
    'adhyayanAdmin',
    'travelAdmin',
    'travelAdminDri',
    'maintenanceAdmin',
    'housekeepingAdmin',
    'electricalAdmin',
    'utsavAdmin',
    'adhyayanAdminKol',
    'adhyayanAdminRaj',
    'adhyayanAdminDhu',
    'avtAdmin',
    'wifiAdmin',
    'utsavAdminReadOnly',
    'smilesAdmin',
    'adhyayanAdminReadOnly',
    'utsavAdminRaj',
    'satshrutAdmin'
  ];

  const hasValidRole = roles.some((role) => validRoles.includes(role));

  if (hasValidRole) {
    // Always return admin home for multi-role support
    return '/admin/adminhome.html';
  }

  return null; // ❌ No valid role found
}

function goToHome() {
  const homePage = getHomePageForRole();
  if (homePage) {
    window.location.href = homePage;
  } else {
    alert('No valid home page found for your roles. Logging out.');
    logout();
  }
}

function isAdhyayanReadOnly() {
  try {
    const roles = JSON.parse(sessionStorage.getItem('roles') || '[]');
    return (
      roles.includes('adhyayanAdminReadOnly') &&
      !roles.some((r) => ['adhyayanAdmin', 'officeAdmin', 'superAdmin'].includes(r))
    );
  } catch (e) {
    return false;
  }
}

document.addEventListener('click', (e) => {
  const link = e.target.closest && e.target.closest('[data-nav]');
  if (!link) return;
  e.preventDefault();
  if (link.dataset.nav === 'back') history.back();
  else if (link.dataset.nav === 'home') goToHome();
  else if (link.dataset.nav === 'logout') logout();
});
