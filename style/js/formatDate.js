// The one place that turns a date into text for staff to read:
// "10 Mar 2027" and "10 Mar 2027, 2:05 PM", always in Indian time.
// Also the values for date boxes, in Indian time.

// Returns the Indian date and time in the UTC fields of a Date, or null.
function readDate(input) {
  if (!input) return null;
  const IST = 5.5 * 60 * 60 * 1000;
  if (typeof input !== 'string') {
    const d = new Date(input);
    return isNaN(d) ? null : { at: new Date(d.getTime() + IST), hasTime: true };
  }

  const text = input.trim();
  // A plain YYYY-MM-DD is a calendar day: no time zone applies.
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const day = new Date(`${text}T00:00:00Z`);
    if (isNaN(day) || day.toISOString().slice(0, 10) !== text) return null;
    return { at: day, hasTime: false };
  }
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(text)) return null;
  // A time with no zone is already Indian time.
  const zone = /(Z|[+-]\d{2}:?\d{2})$/i.test(text) ? '' : '+05:30';
  const d = new Date(text.replace(' ', 'T') + zone);
  return isNaN(d) ? null : { at: new Date(d.getTime() + IST), hasTime: true };
}

// fallback is shown when the input is empty or not a date.
function formatDate(input, fallback = '') {
  const date = readDate(input);
  if (!date) return fallback ?? '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${date.at.getUTCDate()} ${months[date.at.getUTCMonth()]} ${date.at.getUTCFullYear()}`;
}

function formatDateTime(input, fallback = '') {
  const date = readDate(input);
  if (!date || !date.hasTime) return formatDate(input, fallback);
  const hour = date.at.getUTCHours();
  const minute = String(date.at.getUTCMinutes()).padStart(2, '0');
  return `${formatDate(input)}, ${hour % 12 || 12}:${minute} ${hour < 12 ? 'AM' : 'PM'}`;
}

// YYYY-MM-DD for <input type="date">. toInputDate(new Date()) is today in India.
function toInputDate(input) {
  const date = readDate(input);
  return date ? date.at.toISOString().slice(0, 10) : '';
}

// YYYY-MM-DDTHH:MM for <input type="datetime-local">.
function toInputDateTime(input) {
  const date = readDate(input);
  return date ? date.at.toISOString().slice(0, 16) : '';
}
