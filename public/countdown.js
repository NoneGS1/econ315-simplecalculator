// How long it is until a deadline or an exam. `tz` is the group's time zone.

const DAY = 864e5;

// The calendar day of a time: "2026-12-28".
export const dayKey = (tz, ms) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);

// Calendar days from now until `due`: 0 is today and 1 is tomorrow, whatever
// the hour.
export const daysUntil = (due, tz, now = Date.now()) =>
  Math.round((Date.parse(dayKey(tz, due)) - Date.parse(dayKey(tz, now))) / DAY);

// The time left, for a row in a list: "14d", then to the hour in the last 3
// days ("2d 5h", "5h") and to the minute in the last 3 hours ("2h 10m").
// Whole days are calendar days, so a row and countdown() say the same number.
export function timeLeft(due, tz, now = Date.now()) {
  const mins = Math.max(0, Math.round((due - now) / 6e4));
  const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
  const text = d >= 3 ? `${daysUntil(due, tz, now)}d` : d ? `${d}d ${h}h` : h >= 3 ? `${h}h` : h ? `${h}h ${m}m` : `${m}m`;
  return { text, urgency: mins < 1440 ? "soon" : mins < 3 * 1440 ? "near" : "" };
}

// The big countdown to an exam: "14 days", "Tomorrow", "Today", "Now".
export function countdown(due, tz, now = Date.now()) {
  if (due <= now) return { big: "Now", small: "started" };
  const days = daysUntil(due, tz, now);
  if (days === 0) return { big: "Today", small: "" };
  if (days === 1) return { big: "Tomorrow", small: "" };
  return { big: String(days), small: "days" };
}
