// 本地日期时间工具：日期键一律使用本地时区 YYYY-MM-DD。
const pad = (n) => String(n).padStart(2, '0');

export function toDate(value = new Date()) {
  if (value instanceof Date) return value;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

export function localDateKey(value = new Date()) {
  const d = toDate(value);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function localMonthKey(value = new Date()) {
  const d = toDate(value);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

export function localTimeKey(value = new Date()) {
  const d = toDate(value);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function nowIso() {
  return new Date().toISOString();
}

export function isValidDateKey(key) {
  if (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

export function parseDateKey(key) {
  if (!isValidDateKey(key)) return null;
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDaysKey(key, days) {
  const d = parseDateKey(key) || new Date();
  d.setDate(d.getDate() + days);
  return localDateKey(d);
}

export function addDays(date, days) {
  const d = toDate(date);
  const c = new Date(d.getTime());
  c.setDate(c.getDate() + days);
  return c;
}

export function startOfDay(value = new Date()) {
  const d = toDate(value);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

export function startOfWeek(value = new Date(), weekStartsOn = 1) {
  const d = startOfDay(value);
  const day = d.getDay();
  const diff = (day - weekStartsOn + 7) % 7;
  d.setDate(d.getDate() - diff);
  return d;
}

export function startOfMonth(value = new Date()) {
  const d = toDate(value);
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

export function endOfMonth(value = new Date()) {
  const d = toDate(value);
  return new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999);
}

export function isValidTimeKey(key) {
  return typeof key === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(key);
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function weekdayName(value = new Date()) {
  return WEEKDAYS[toDate(value).getDay()];
}

export function humanDate(key) {
  const d = parseDateKey(key);
  if (!d) return String(key || '');
  return `${key} ${weekdayName(d)}`;
}

export function formatDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${localDateKey(d)} ${localTimeKey(d)}`;
}

export function dateRangeKeys(startKey, endKey) {
  const out = [];
  let cur = startKey;
  let guard = 0;
  while (cur <= endKey && guard < 4000) {
    out.push(cur);
    cur = addDaysKey(cur, 1);
    guard += 1;
  }
  return out;
}
