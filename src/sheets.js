// Reading Google Sheets of exam rooms, and of other schedules that differ
// between students or groups.
//
// Admins link a sheet with /sheet. The bot reads it as CSV, finds the column
// of student IDs (or of group codes like JED3) and turns every row into
// entries: what, when and where, and for whom. Two layouts work:
//
//   one row per entry:    ID | Name | Course | Date | Time | Room | Seat
//   one row per student, with a pair of columns per exam slot (the
//   university's room distribution):
//                         ID | Name | Monday 9:45 AM | Course | 12:30 PM | Course | …
//
// Names are never kept: only the ID or group, the course, the time and the room.

import { InputError } from "../public/calc.js";
import { COURSES, courseFor } from "../public/courses.js";
import { zonedToUtc } from "./time.js";

const DAY = 24 * 3600e3;
const MAX_CHARS = 3_000_000; // per tab
const MAX_TABS = 6;
const MAX_ENTRIES = 5000;

export const SHEET_USAGE =
  "Usage: /sheet link [name] [first exam day]\n\n" +
  "Links a Google Sheet that lists student IDs (or groups) with rooms and times, such as the " +
  "exam room distribution. Students then find their own room in the class app.\n\n" +
  "Example: /sheet https://docs.google.com/spreadsheets/d/… Final exams 04.01\n\n" +
  "The date is the first exam day, for sheets that only show weekdays. " +
  'The sheet has to be shared as "Anyone with the link".';

const NOT_A_SHEET = "That isn't a Google Sheets link. Copy it from the address bar, or with Share → Copy link.";
export const NOT_SHARED =
  'I can\'t open that sheet. It has to be shared as "Anyone with the link" (Viewer): in Google Sheets, ' +
  "Share → General access. If the sheet isn't yours, ask its owner.";

// ---- links and downloads ------------------------------------------------------

// { id, gid, published } from a Google Sheets link. gid (the tab) is null when
// the link doesn't name one.
export function sheetRef(link) {
  let u;
  try {
    u = new URL(String(link ?? "").trim());
  } catch {
    throw new InputError(NOT_A_SHEET);
  }
  const m = u.hostname === "docs.google.com" && /^\/spreadsheets(?:\/u\/\d+)?\/d\/(e\/)?([\w-]{20,})/.exec(u.pathname);
  if (!m) throw new InputError(NOT_A_SHEET);
  const gid = u.searchParams.get("gid") ?? new URLSearchParams(u.hash.slice(1)).get("gid");
  return { id: m[2], published: !!m[1], gid: /^\d+$/.test(gid ?? "") ? gid : null };
}

const base = (ref) => `https://docs.google.com/spreadsheets/d/${ref.published ? "e/" : ""}${ref.id}`;

// The same link however it was copied (sharing options and other parameters dropped).
export const canonicalLink = (ref) =>
  ref.published
    ? `${base(ref)}/pubhtml${ref.gid ? `?gid=${ref.gid}` : ""}`
    : `${base(ref)}/edit${ref.gid ? `#gid=${ref.gid}` : ""}`;

// CSV addresses for one tab. "export" gives the cells exactly as shown; "gviz"
// still works when the owner has turned off downloading for viewers.
function csvUrls(ref, gid) {
  if (ref.published) return [`${base(ref)}/pub?output=csv${gid ? `&gid=${gid}&single=true` : ""}`];
  const tab = gid ? `&gid=${gid}` : "";
  return [`${base(ref)}/export?format=csv${tab}`, `${base(ref)}/gviz/tq?tqx=out:csv${tab}`];
}

async function fetchCsv(ref, gid, fetcher) {
  let status = 0;
  for (const url of csvUrls(ref, gid)) {
    const res = await fetcher(url, { redirect: "follow" });
    status = res.status;
    // Sheets that aren't shared answer with a sign-in page instead of CSV.
    if (res.ok && !(res.headers.get("content-type") ?? "").includes("text/html")) {
      const text = await res.text();
      if (text.length > MAX_CHARS) throw new InputError("That sheet is too big for me.");
      return text;
    }
  }
  throw new InputError(status === 404 ? "I can't find that sheet. Check the link." : NOT_SHARED);
}

// The spreadsheet's tabs ({ gid, name }), from its HTML view. Best effort: an
// empty list means only the first tab is read.
async function listTabs(ref, fetcher) {
  if (ref.published) return [];
  try {
    const res = await fetcher(`${base(ref)}/htmlview`, { redirect: "follow" });
    if (!res.ok) return [];
    const html = await res.text();
    const unjs = (s) => s.replace(/\\x([\da-f]{2})|\\u([\da-f]{4})|\\(.)/gi,
      (_, x, u, ch) => (x || u ? String.fromCharCode(parseInt(x || u, 16)) : ch));
    const seen = new Set();
    return [...html.matchAll(/\{name: "((?:[^"\\]|\\.)*)", pageUrl: "[^"]*", gid: "(\d+)"/g)]
      .map((m) => ({ gid: m[2], name: unjs(m[1]) }))
      .filter((t) => !seen.has(t.gid) && seen.add(t.gid));
  } catch {
    return [];
  }
}

// Downloads a sheet that is being linked: the tab its link names or, when it
// names none, every tab (the first one is often a summary without student
// IDs). Returns [{ gid, name, text }].
export async function downloadSheet(link, fetcher = fetch) {
  const ref = sheetRef(link);
  const tabs = ref.gid ? [] : await listTabs(ref, fetcher);
  if (!tabs.length) return [{ gid: ref.gid, name: null, text: await fetchCsv(ref, ref.gid, fetcher) }];
  const out = [];
  for (const t of tabs.slice(0, MAX_TABS)) out.push({ ...t, text: await fetchCsv(ref, t.gid, fetcher) });
  return out;
}

// Downloads again the tabs that a linked sheet was read from.
export async function downloadTabs(link, tabs, fetcher = fetch) {
  const ref = sheetRef(link);
  const out = [];
  for (const t of tabs?.length ? tabs : [{ gid: ref.gid, name: null }]) {
    out.push({ ...t, text: await fetchCsv(ref, t.gid, fetcher) });
  }
  return out;
}

// Quick fingerprint (FNV-1a) of downloaded text, to skip reading an unchanged sheet.
export function hashText(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${text.length}:${(h >>> 0).toString(16)}`;
}

// ---- CSV -------------------------------------------------------------------------

const isBreak = (c) => c === 44 || c === 10 || c === 13; // , \n \r

export function parseCsv(text) {
  const rows = [];
  const n = text.length;
  let row = [];
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; // byte order mark
  while (i < n) {
    let cell;
    if (text.charCodeAt(i) === 34) { // "quoted", with "" for a quote inside
      cell = "";
      let j = i + 1;
      for (;;) {
        const q = text.indexOf('"', j);
        if (q < 0) {
          cell += text.slice(j);
          i = n;
          break;
        }
        cell += text.slice(j, q);
        if (text.charCodeAt(q + 1) === 34) {
          cell += '"';
          j = q + 2;
          continue;
        }
        i = q + 1;
        break;
      }
      while (i < n && !isBreak(text.charCodeAt(i))) i++;
    } else {
      const start = i;
      while (i < n && !isBreak(text.charCodeAt(i))) i++;
      cell = text.slice(start, i);
    }
    row.push(cell.trim());
    if (text.charCodeAt(i) === 44) {
      i++;
      if (i === n) row.push("");
      continue;
    }
    if (text.charCodeAt(i) === 13) i++;
    if (text.charCodeAt(i) === 10) i++;
    rows.push(row);
    row = [];
  }
  if (row.length) rows.push(row);
  return rows;
}

// ---- dates and times ------------------------------------------------------------------

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH =
  "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function dateOf(y, m, d, match) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  // Without a year, check against a leap year so 29 February is allowed.
  if (new Date(Date.UTC(y ?? 2028, m - 1, d)).getUTCDate() !== d) return null;
  return { y, m, d, index: match.index, length: match[0].length };
}

// A date written in `text`: { y, m, d, index, length } (y is null when the year
// is left out), or null. `order` says how to read 1/5/2027: "dmy" (5 January,
// the default here) or "mdy" (May 1).
export function findDate(text, order = "dmy") {
  const t = String(text ?? "").toLowerCase();
  let m;
  if ((m = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(t))) return dateOf(+m[1], +m[2], +m[3], m);
  if ((m = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+of)?[\\s-]+${MONTH}(?![a-z])(?:[\\s,-]+(\\d{4}))?`).exec(t))) {
    return dateOf(m[3] ? +m[3] : null, MONTHS.indexOf(m[2].slice(0, 3)) + 1, +m[1], m);
  }
  if ((m = new RegExp(`\\b${MONTH}[\\s-]+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`).exec(t))) {
    return dateOf(m[3] ? +m[3] : null, MONTHS.indexOf(m[1].slice(0, 3)) + 1, +m[2], m);
  }
  // 05.01, 05.01.2027, 5/1/27. "9.45" is a time, not a date, so try every match.
  for (const n of t.matchAll(/\b(\d{1,2})([./])(\d{1,2})(?:\2(\d{4}|\d{2}))?(?![\d:])/g)) {
    const [a, b] = [+n[1], +n[3]];
    const [d, mo] = n[2] === "/" && order === "mdy" ? [b, a] : [a, b];
    const date = dateOf(n[4] ? +(n[4].length === 2 ? `20${n[4]}` : n[4]) : null, mo, d, n);
    if (date) return date;
  }
  return null;
}

// 0 (Sunday) to 6 (Saturday), or null.
export function findWeekday(text) {
  const m = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thur?s?|fri|sat|sun)\b/i.exec(String(text ?? ""));
  return m ? ["su", "mo", "tu", "we", "th", "fr", "sa"].indexOf(m[1].slice(0, 2).toLowerCase()) : null;
}

// Times in `text` ("9:45 AM", "13:00", "9.30", "2pm", or a range like
// "9:00-12:00"): { start: { h, mi }, end } with end null for a single time;
// null if there's no time.
export function findTimes(text) {
  const times = [];
  for (const m of String(text ?? "").matchAll(/(?<![\d.:])(\d{1,2})(?:[:.](\d{2}))?\s*(?:([ap])\.?\s?m\b\.?)?(?!\d)/gi)) {
    if (!m[2] && !m[3]) continue; // a bare number isn't a time
    let h = +m[1];
    const mi = m[2] ? +m[2] : 0;
    const ap = m[3]?.toLowerCase();
    if (ap === "p" && h < 12) h += 12;
    if (ap === "a" && h === 12) h = 0;
    if (h > 23 || mi > 59) continue;
    times.push({ h, mi, ap });
    if (times.length === 2) break;
  }
  if (!times.length) return null;
  const [start, end = null] = times;
  // "1:00-3:00 PM": the start is in the afternoon too.
  if (end && !start.ap && end.ap === "p" && start.h < 12 && start.h + 12 <= end.h) start.h += 12;
  return { start: { h: start.h, mi: start.mi }, end: end && { h: end.h, mi: end.mi } };
}

// Length in minutes from "(120 min)" or "2 hours", or null.
export function findDuration(text) {
  const t = String(text ?? "");
  let m = /(\d{1,3})\s*(?:min|mins|minutes|daqiqa|мин)\b/i.exec(t);
  if (m) return +m[1];
  m = /(\d(?:[.,]\d)?)\s*(?:h|hr|hrs|hours?|soat|час)\b/i.exec(t);
  return m ? Math.round(parseFloat(m[1].replace(",", ".")) * 60) : null;
}

const stripDuration = (text) =>
  String(text ?? "").replace(/\s*[([]?\s*\d{1,3}\s*(?:min|mins|minutes)\s*[)\]]?/i, "").replace(/\s+/g, " ").trim();
const withoutMatch = (text, m) => (m ? `${text.slice(0, m.index)} ${text.slice(m.index + m.length)}` : text);

// The year that puts day d of month m closest to `now`.
function nearestYear(m, d, now) {
  const y = new Date(now).getUTCFullYear();
  return [y - 1, y + 1].reduce((best, yy) =>
    (Math.abs(Date.UTC(yy, m - 1, d) - now) < Math.abs(Date.UTC(best, m - 1, d) - now) ? yy : best), y);
}
const withYear = (date, now) => ({ y: date.y ?? nearestYear(date.m, date.d, now), m: date.m, d: date.d });
export const isoDate = ({ y, m, d }) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const fromIso = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return { y, m, d };
};

// The first day on or after `from` that falls on `weekday` (0 = Sunday).
function onOrAfter(from, weekday) {
  const t = Date.UTC(from.y, from.m - 1, from.d);
  const r = new Date(t + ((weekday - new Date(t).getUTCDay() + 7) % 7) * DAY);
  return { y: r.getUTCFullYear(), m: r.getUTCMonth() + 1, d: r.getUTCDate() };
}

// Day first, unless the sheet has a date like 1/13/2027 that only works month first.
function dateOrder(texts) {
  let dmy = false, mdy = false;
  for (const t of texts) {
    for (const m of String(t).matchAll(/\b(\d{1,2})\/(\d{1,2})\//g)) {
      if (+m[1] > 12) dmy = true;
      else if (+m[2] > 12) mdy = true;
    }
  }
  return mdy && !dmy ? "mdy" : "dmy";
}

// "/sheet <link> Final exams 04.01" → { link, label: "Final exams", anchor: "2027-01-04" }.
// The anchor is the first exam day, for sheets that only show weekdays.
export function parseSheetArgs(args, now = Date.now()) {
  const text = String(args ?? "").trim();
  const space = text.search(/\s/);
  const link = space < 0 ? text : text.slice(0, space);
  let rest = space < 0 ? "" : text.slice(space + 1).trim();
  let anchor = null;
  const date = findDate(rest);
  if (date) {
    anchor = isoDate(withYear(date, now));
    rest = withoutMatch(rest, date).replace(/\s+/g, " ").trim();
  }
  return { link, label: rest.slice(0, 80) || "Exam rooms", anchor };
}

// ---- who a row is for ---------------------------------------------------------------------

const ID_RE = /^\d{5,10}$/;
const RANGE_RE = /^(\d{5,10})\s*[-–—]\s*(\d{5,10})$/;
const GROUP_RE = /^[a-z]{1,6}[- ]?\d{1,2}[a-z]?$/i;
export const normGroup = (g) => String(g ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);

// [{ lo, hi }] for student IDs and ID ranges, [{ grp }] for group codes, or
// null when the cell is something else (a name, a note, a heading).
export function whoOf(cell) {
  const text = String(cell ?? "").trim();
  if (!text || text.length > 300) return null;
  const out = [];
  for (const part of text.split(/\s*[,;/&]\s*|\s+and\s+/i)) {
    let m;
    if (ID_RE.test(part)) out.push({ lo: +part, hi: +part });
    else if ((m = RANGE_RE.exec(part)) && +m[1] <= +m[2]) out.push({ lo: +m[1], hi: +m[2] });
    else if (/^\d{5,10}(?:\s+\d{5,10})+$/.test(part)) for (const id of part.split(/\s+/)) out.push({ lo: +id, hi: +id });
    else if (GROUP_RE.test(part)) out.push({ grp: normGroup(part) });
    else return null;
  }
  return out.length ? out : null;
}

// Which of our courses a cell names. A cell with a course code ("MGT320
// Project Management") only matches by that code, so a different course with
// a similar name isn't taken for ours.
const OUR_CODES = new Map(COURSES.map((c) => [c.code.toUpperCase(), c]));
export function courseOf(text) {
  if (!text) return null;
  const code = /\b([A-Z]{2,6})\s?(\d{3,4})\b/.exec(text);
  return code ? OUR_CODES.get(code[1] + code[2]) ?? null : courseFor(text);
}

// ---- reading a sheet ------------------------------------------------------------------------

const HEAD = {
  who: /\bid\b|student|number|matric|group|section|guruh|групп|студент/i,
  room: /room|auditor|venue|location|hall|cabinet|xona|аудитор|кабинет/i,
  seat: /seat|desk|o['‘’`]?rin|место/i,
  date: /date|\bday\b|sana|дата|день/i,
  duration: /duration|length|davomiylig|длительн/i,
  time: /time|start|slot|vaqt|время/i,
  course: /course|subject|module|discipline|exam|\bfan\b|предмет/i,
  title: /title|task|assignment|activity|event|deadline|vazifa|задан/i,
};
const ROW_ROLES = ["room", "seat", "date", "duration", "time", "course", "title"];

const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n) || null;
const hhmm = (t) => (t ? `${String(t.h).padStart(2, "0")}:${String(t.mi).padStart(2, "0")}` : null);
const later = (t, minutes) => {
  const total = t.h * 60 + t.mi + minutes;
  return { h: Math.floor(total / 60) % 24, mi: total % 60 };
};

// Reads one tab (CSV text) into entries:
//   { lo, hi, grp, title, course, due, allDay, day, start, end, room, seat, ord }
// lo/hi: a student ID (or ID range); grp: a group code, for rows that name a
// group instead. due: when it starts (ms), or null when the sheet only gives a
// weekday (then `day` names it). `label` is the sheet's name, used as the title
// of rows that don't say what they are; `anchor` (YYYY-MM-DD) is the first exam
// day, for sheets that only give weekdays.
export function readSheet(text, { label = "", anchor = null, tz = "Asia/Tashkent", now = Date.now() } = {}) {
  const rows = parseCsv(text);
  const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
  const cell = (r, c) => (c === null || c === undefined ? "" : rows[r][c] ?? "");

  // 1. Who each row is for: the column with the most student IDs (or group
  //    codes) that isn't a room, seat, date or time column.
  //    Most of its filled cells (from the first one on) have to be IDs or
  //    groups, so a summary table with a room called "B14" doesn't count.
  let who = null;
  for (let c = 0; c < width; c++) {
    let ids = 0, groups = 0, filled = 0, first = -1;
    for (let r = 0; r < rows.length; r++) {
      const v = rows[r][c];
      if (!v) continue;
      const w = whoOf(v);
      if (w && first < 0) first = r;
      if (first < 0) continue;
      filled++;
      if (!w) continue;
      if (w[0].grp) groups++;
      else ids++;
    }
    if (ids + groups < 2 || ids + groups < filled / 2) continue;
    const head = rows.slice(Math.max(0, first - 3), first).map((r) => r[c] ?? "").join(" ");
    if (["room", "seat", "date", "time"].some((k) => HEAD[k].test(head))) continue;
    const score = ids + groups + (HEAD.who.test(head) ? 0.5 : 0) + (ids >= groups ? 0.25 : 0);
    if (!who || score > who.score) who = { c, first, score, kind: ids >= groups ? "id" : "group" };
  }
  if (!who) throw new InputError("I couldn't find a column of student IDs or groups in that sheet.");

  // 2. The header: up to three non-empty rows just above the first entry.
  const headRows = [];
  for (let r = who.first - 1; r >= 0 && headRows.length < 3; r--) if (rows[r].some(Boolean)) headRows.unshift(r);
  const headOf = (c) => headRows.map((r) => cell(r, c)).filter(Boolean).join(" ");

  // 3. Rows with someone in that column (blank lines, notes and repeated
  //    headers are skipped).
  const data = [];
  for (let r = who.first; r < rows.length; r++) {
    const w = whoOf(rows[r][who.c]);
    if (w) data.push({ r, who: w });
  }

  const start = anchor ? fromIso(anchor) : null;
  const dues = new Map(); // zonedToUtc is slow, and most rows share a few times
  const dueAt = (ymd, h, mi) => {
    const key = `${isoDate(ymd)} ${h}:${mi}`;
    if (!dues.has(key)) dues.set(key, zonedToUtc(tz, ymd.y, ymd.m, ymd.d, h, mi));
    return dues.get(key);
  };
  const entries = [];
  const add = (whoList, { what, courseText, room, seat, ymd, day, times, minutes, ord }) => {
    const title = clip(stripDuration(what), 120) ?? (clip(label, 120) || "Exam");
    const course = (courseText ? courseOf(courseText) : courseOf(label))?.id ?? null;
    const from = times?.start ?? null;
    const to = times?.end ?? (from && minutes ? later(from, minutes) : null);
    const due = ymd ? dueAt(ymd, from?.h ?? 23, from?.mi ?? 59) : null;
    for (const w of whoList) {
      entries.push({
        lo: w.lo ?? null, hi: w.hi ?? null, grp: w.grp ?? null, title, course, due, allDay: !!due && !from,
        day: due || day === null || day === undefined ? null : WEEKDAYS[day],
        start: hhmm(from), end: hhmm(to), room: clip(room, 60), seat: clip(seat, 20), ord,
      });
    }
  };

  // 4. Columns whose header is a time, a date or a weekday start an exam slot.
  //    Two or more of them: one row per student, a pair of columns per slot.
  const slotCols = [];
  for (let c = 0; c < width; c++) {
    const h = headOf(c);
    if (c === who.c || !h || HEAD.course.test(h) || HEAD.title.test(h)) continue;
    if (findTimes(h) || findDate(h) || findWeekday(h) !== null) slotCols.push(c);
  }

  if (slotCols.length >= 2) {
    const order = dateOrder(slotCols.map(headOf));
    let cursor = start, lastDate = null, lastDay = null;
    const slots = slotCols.map((c, i) => {
      const end = slotCols[i + 1] ?? width;
      let what = null, room = null, seat = null;
      for (let k = c + 1; k < end; k++) {
        const h = headOf(k);
        if (what === null && (HEAD.course.test(h) || HEAD.title.test(h))) what = k;
        else if (room === null && HEAD.room.test(h)) room = k;
        else if (seat === null && HEAD.seat.test(h)) seat = k;
      }
      // The slot's own column holds the room, unless another one is called "Room".
      if (room === null) room = c;
      else if (what === null) what = c;
      // Its day: a date in the header, a weekday (counted from the first exam
      // day, a later weekday being later that week or the next), or the day
      // of the slot before it ("Monday M-1 … M-2 …").
      const h = headOf(c);
      const date = findDate(h, order);
      const wd = date ? null : findWeekday(h);
      let ymd = lastDate;
      if (date) ymd = withYear(date, now);
      else if (wd !== null) ymd = cursor ? onOrAfter(cursor, wd) : null;
      if (ymd) cursor = lastDate = ymd;
      const day = date ? new Date(Date.UTC(ymd.y, ymd.m - 1, ymd.d)).getUTCDay() : wd ?? lastDay;
      lastDay = day;
      return { what, room, seat, ymd, day, times: findTimes(withoutMatch(h, date)) };
    });
    for (const { r, who: w } of data) {
      slots.forEach((s, i) => {
        const what = cell(r, s.what), room = cell(r, s.room);
        if (!what && !room) return;
        add(w, { what, courseText: what, room, seat: cell(r, s.seat), ymd: s.ymd, day: s.day, times: s.times, minutes: findDuration(what), ord: i });
      });
    }
  } else {
    // One row per entry: find each column's role from its header.
    const roles = {};
    for (let c = 0; c < width; c++) {
      if (c === who.c) continue;
      const h = headOf(c);
      const role = ROW_ROLES.find((k) => roles[k] === undefined && HEAD[k].test(h));
      if (role) roles[role] = c;
    }
    const taken = () => new Set([who.c, ...Object.values(roles)]);
    const mostly = (c, test) => {
      const v = data.map(({ r }) => cell(r, c)).filter(Boolean);
      return v.length > 0 && v.filter(test).length >= v.length * 0.6;
    };
    // A "Deadline" column full of dates is the date, not the title.
    if (roles.date === undefined && roles.title !== undefined && mostly(roles.title, (v) => findDate(v))) {
      roles.date = roles.title;
      delete roles.title;
    }
    // Unnamed columns that hold dates or times.
    for (const [role, test] of [["date", findDate], ["time", findTimes]]) {
      if (roles[role] !== undefined) continue;
      for (let c = 0; c < width; c++) {
        if (!taken().has(c) && mostly(c, (v) => test(v))) {
          roles[role] = c;
          break;
        }
      }
    }
    const order = dateOrder(data.map(({ r }) => cell(r, roles.date)));
    for (const { r, who: w } of data) {
      // The day may also be in the time column ("Monday 14:00-15:20").
      const dateText = cell(r, roles.date) || cell(r, roles.time);
      const date = findDate(dateText, order);
      const wd = date ? null : findWeekday(dateText);
      // No date in the row: a weekday counts from the first exam day, and
      // nothing at all means the first exam day itself.
      const ymd = date ? withYear(date, now) : wd !== null ? start && onOrAfter(start, wd) : start;
      const titleText = cell(r, roles.title), courseText = cell(r, roles.course);
      add(w, {
        what: titleText || courseText, courseText: courseText || titleText,
        room: cell(r, roles.room), seat: cell(r, roles.seat), ymd, day: wd,
        times: findTimes(cell(r, roles.time)) ?? findTimes(withoutMatch(dateText, date)),
        minutes: findDuration(cell(r, roles.duration)) ?? findDuration(titleText || courseText), ord: r,
      });
    }
  }

  // 5. Keep only the people who take at least one of our courses (when the
  //    sheet says which course each row is), so a university-wide sheet
  //    doesn't fill the bot with everyone else's exams.
  let out = entries;
  if (out.some((e) => e.course)) {
    const whoKey = (e) => e.grp ?? `${e.lo}-${e.hi}`;
    const ours = new Set(out.filter((e) => e.course).map(whoKey));
    out = out.filter((e) => ours.has(whoKey(e)));
  }
  if (out.length > MAX_ENTRIES) throw new InputError("That sheet has too many rows for me.");
  return { entries: out, who: who.kind };
}
