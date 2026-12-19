// A calendar feed (iCalendar, RFC 5545) for one student: the deadlines of
// their class groups and their own rows from the linked sheets (exam times
// and rooms). Calendar apps subscribe to /cal/<token>.ics and read it again
// every few hours. The token is random and secret, one per Telegram user; a
// new one makes the old link stop working.

import { COURSES, courseFor } from "../public/courses.js";
import { hashText } from "./sheets.js";
import { zonedToUtc } from "./time.js";

export const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;
export const CAL_NAME = "Class deadlines and exams";

// 24 random bytes, base64url: 32 characters.
export function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
}

// Text values: backslash, semicolon, comma and line breaks are escaped.
export const icsText = (t) => String(t ?? "")
  .replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

// Lines longer than 75 bytes continue on the next line after a space,
// without splitting a character.
export function fold(line) {
  const enc = new TextEncoder();
  const out = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (bytes + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = "";
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

const pad = (n) => String(n).padStart(2, "0");
export const utcStamp = (ms) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
};

// { y, mo, d } of a moment in `tz`.
function localDate(tz, ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric" })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month, d: +p.day };
}
const dateValue = ({ y, mo, d }) => `${y}${pad(mo)}${pad(d)}`;
function nextDay({ y, mo, d }) {
  const t = new Date(Date.UTC(y, mo - 1, d + 1));
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

const courseById = (id) => COURSES.find((c) => c.id === id) ?? null;
// "Game Theory · Homework 3", unless the title already names the course.
function withCourse(course, title) {
  if (!course || courseFor(title) === course || title.toLowerCase().includes(course.short.toLowerCase())) return title;
  return `${course.short} · ${title}`;
}

function deadlineEvent(d, { host, stamp }) {
  const course = courseFor(d.title, d.topic);
  return [
    `UID:deadline-${d.id}@${host}`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${utcStamp(d.due)}`, // no end: a moment, not a span
    `SUMMARY:${icsText(withCourse(course, d.title))}`,
    `DESCRIPTION:${icsText([d.topic ? `Posted in ${d.topic}` : "Posted in your class group", d.link].filter(Boolean).join("\n"))}`,
    ...(d.link ? [`URL:${d.link}`] : []),
    "CATEGORIES:Deadline",
  ];
}

function announcementEvent(a, { host, stamp, tz }) {
  const course = courseFor(a.title, a.topic);
  const day = localDate(tz, a.due);
  return [
    `UID:event-${a.id}@${host}`,
    `DTSTAMP:${stamp}`,
    ...(a.allDay ? [`DTSTART;VALUE=DATE:${dateValue(day)}`, `DTEND;VALUE=DATE:${dateValue(nextDay(day))}`] : [`DTSTART:${utcStamp(a.due)}`]),
    `SUMMARY:${icsText(withCourse(course, a.title))}`,
    `DESCRIPTION:${icsText([a.topic ? `Announced in ${a.topic}` : "Announced in your class group", a.link].filter(Boolean).join("\n"))}`,
    ...(a.link ? [`URL:${a.link}`] : []),
    "CATEGORIES:Announcement",
  ];
}

function entryEvent(e, uid, { host, stamp, tz }) {
  const course = courseById(e.course);
  let when;
  const day = localDate(tz, e.due);
  if (e.allDay) when = [`DTSTART;VALUE=DATE:${dateValue(day)}`, `DTEND;VALUE=DATE:${dateValue(nextDay(day))}`];
  else {
    when = [`DTSTART:${utcStamp(e.due)}`];
    const m = /^(\d{1,2}):(\d{2})$/.exec(e.end ?? "");
    const end = m ? zonedToUtc(tz, day.y, day.mo, day.d, +m[1], +m[2]) : null;
    if (end && end > e.due) when.push(`DTEND:${utcStamp(end)}`);
  }
  const where = [e.room, e.seat ? `seat ${e.seat}` : ""].filter(Boolean).join(", ");
  return [
    `UID:${uid}@${host}`,
    `DTSTAMP:${stamp}`,
    ...when,
    `SUMMARY:${icsText(withCourse(course, e.title))}`,
    ...(where ? [`LOCATION:${icsText(where)}`] : []),
    `DESCRIPTION:${icsText([`From ${e.sheet}`, e.link].filter(Boolean).join("\n"))}`,
    "CATEGORIES:Exam",
  ];
}

// The feed for the app's data (see appDataForUser): deadlines, announcements
// and the student's dated rows.
export function calendarFeed({ deadlines = [], announcements = [], personal = [] }, { host, tz, now = Date.now() }) {
  const stamp = utcStamp(now);
  const events = [
    ...deadlines.map((d) => deadlineEvent(d, { host, stamp })),
    ...announcements.map((a) => announcementEvent(a, { host, stamp, tz })),
  ];
  const seen = new Map();
  for (const e of personal) {
    if (!e.due) continue; // a weekday without a date can't go in a calendar
    const base = `row-${hashText(`${e.sheet}|${e.course ?? ""}|${e.title}`).replace(":", "-")}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    events.push(entryEvent(e, n > 1 ? `${base}-${n}` : base, { host, stamp, tz }));
  }
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:-//${host}//class calendar//EN`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${CAL_NAME}`,
    `X-WR-TIMEZONE:${tz}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT3H",
    "X-PUBLISHED-TTL:PT3H",
    ...events.flatMap((ev) => ["BEGIN:VEVENT", ...ev, "END:VEVENT"]),
    "END:VCALENDAR",
  ];
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

// The page behind "Apple Calendar": Telegram opens only https links, so this
// page hands the webcal:// link to the phone or Mac.
export function subscribePage(webcal) {
  const href = webcal.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Add to Calendar</title>
<style>body{font:17px/1.45 -apple-system,system-ui,sans-serif;margin:0;padding:48px 24px;text-align:center;background:#f2f2f7;color:#111}
a{display:inline-block;margin-top:18px;padding:13px 22px;border-radius:12px;background:#007aff;color:#fff;font-weight:600;text-decoration:none}
p{color:#666;font-size:15px}@media(prefers-color-scheme:dark){body{background:#000;color:#fff}p{color:#999}}</style></head>
<body><h1>📅 ${CAL_NAME}</h1><p>Your calendar app should ask to subscribe. If it doesn't, tap the button.</p>
<a href="${href}">Subscribe in Calendar</a>
<script>location.href=${JSON.stringify(webcal)}</script></body></html>`;
}
