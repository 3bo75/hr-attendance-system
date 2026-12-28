const CAIRO_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Cairo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function cairoParts(date = new Date()) {
  const map = {};
  for (const part of CAIRO_FMT.formatToParts(date)) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  const hour = map.hour === '24' ? '00' : map.hour;
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    y: map.year,
    m: map.month,
    d: map.day,
    hour,
    minute: map.minute,
    second: map.second,
  };
}

export function cairoToday() {
  const p = cairoParts();
  return `${p.y}-${p.m}-${p.d}`;
}

export function cairoCurrentYearMonth() {
  const p = cairoParts();
  return `${p.y}-${p.m}`;
}

export function cairoNowDateTime() {
  const p = cairoParts();
  return `${p.y}-${p.m}-${p.d}T${p.hour}:${p.minute}:${p.second}`;
}

export function firstDayOfCurrentMonth() {
  const p = cairoParts();
  return `${p.y}-${p.m}-01`;
}

export function daysInMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function monthStart(ym) {
  return `${ym}-01`;
}

export function monthEnd(ym) {
  const d = String(daysInMonth(ym)).padStart(2, '0');
  return `${ym}-${d}`;
}

export function nextYearMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

export function overlapDays(startDate, endDate, ym) {
  const mStart = monthStart(ym);
  const mEnd = monthEnd(ym);
  const from = startDate > mStart ? startDate : mStart;
  const to = endDate < mEnd ? endDate : mEnd;
  if (to < from) return 0;
  const fromMs = Date.parse(`${from}T00:00:00Z`);
  const toMs = Date.parse(`${to}T00:00:00Z`);
  return Math.floor((toMs - fromMs) / 86400000) + 1;
}

const DAYS_OFF_ORDER = [5, 6, 4, 3, 2, 1]; // FRIDAY=5, SATURDAY=6, THURSDAY=4, WEDNESDAY=3, TUESDAY=2, MONDAY=1

export function workingDaysInMonth(workDaysPerWeek, ym) {
  const offCount = Math.min(Math.max(7 - workDaysPerWeek, 0), DAYS_OFF_ORDER.length);
  const off = new Set(DAYS_OFF_ORDER.slice(0, offCount));
  const [y, m] = ym.split('-').map(Number);
  const total = daysInMonth(ym);
  let working = 0;
  for (let day = 1; day <= total; day++) {
    const dow = new Date(Date.UTC(y, m - 1, day)).getUTCDay();
    if (!off.has(dow)) working++;
  }
  return working;
}

export function roundHalfUp2(val) {
  return Math.round(Number((val * 100).toPrecision(12))) / 100;
}

export function dailyRate(baseSalary, workDaysPerWeek, ym) {
  const days = workingDaysInMonth(workDaysPerWeek, ym);
  return roundHalfUp2(Number(baseSalary) / days);
}

/** Normalize 'YYYY-MM-DD HH:mm:ss' or 'YYYY-MM-DDTHH:mm:ss' (with optional fractional seconds) -> 'YYYY-MM-DDTHH:mm:ss'. */
export function normalizeDateTime(input) {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim().replace(' ', 'T').replace(/(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/, '');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(trimmed)) return null;
  return trimmed.length === 16 ? `${trimmed}:00` : trimmed;
}

export function isValidDate(str) {
  if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidYearMonth(str) {
  if (typeof str !== 'string' || !/^\d{4}-\d{2}$/.test(str)) return false;
  const m = Number(str.slice(5));
  return m >= 1 && m <= 12;
}

export function minutesBetween(fromIso, toIso) {
  const fromMs = Date.parse(`${fromIso}Z`);
  const toMs = Date.parse(`${toIso}Z`);
  return Math.floor((toMs - fromMs) / 60000);
}
