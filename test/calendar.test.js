// The calendar feed (iCalendar). All titles, rooms and links are made up.

import { test } from "node:test";
import assert from "node:assert/strict";

import { TOKEN_RE, calendarFeed, fold, icsText, newToken, utcStamp } from "../src/calendar.js";

const TZ = "Asia/Tashkent"; // UTC+5
const NOW = Date.parse("2026-12-16T10:00:00Z");

test("tokens are random and link-safe", () => {
  const a = newToken(), b = newToken();
  assert.match(a, TOKEN_RE);
  assert.notEqual(a, b);
});

test("text is escaped and long lines are folded", () => {
  assert.equal(icsText("a,b;c\\d\ne"), "a\\,b\\;c\\\\d\\ne");
  const long = `SUMMARY:${"é".repeat(60)}`;
  const lines = fold(long).split("\r\n");
  assert.ok(lines.every((l) => new TextEncoder().encode(l).length <= 75));
  assert.equal(lines.map((l, i) => (i ? l.slice(1) : l)).join(""), long);
  assert.equal(fold("short"), "short");
  assert.equal(utcStamp(NOW), "20261216T100000Z");
});

test("feed: deadlines and exam rows", () => {
  const ics = calendarFeed({
    deadlines: [{ id: 7, title: "Problem set 4", due: Date.parse("2026-12-20T18:59:00Z"), topic: "Game Theory", link: "https://t.me/c/1/2" }],
    personal: [
      { title: "Final exam", course: "cp2", due: Date.parse("2027-01-04T04:45:00Z"), allDay: false, end: "11:45", room: "UCA205", seat: "12", sheet: "Final exams", link: null },
      { title: "Final exam", course: "cp2", due: Date.parse("2027-01-06T04:45:00Z"), allDay: false, end: null, room: null, seat: null, sheet: "Final exams", link: null },
      { title: "Project day", course: null, due: Date.parse("2027-01-07T19:00:00Z"), allDay: true, sheet: "Schedule" },
      { title: "Weekly", course: null, due: null, day: "Monday", sheet: "Schedule" },
    ],
  }, { host: "example.com", tz: TZ, now: NOW });
  const lines = ics.trim().split("\r\n");
  assert.equal(lines[0], "BEGIN:VCALENDAR");
  assert.equal(lines.at(-1), "END:VCALENDAR");
  assert.ok(ics.endsWith("\r\n"));
  assert.equal(lines.filter((l) => l === "BEGIN:VEVENT").length, 4); // the undated row is left out
  assert.ok(lines.includes("SUMMARY:Game Theory · Problem set 4"));
  assert.ok(lines.includes("UID:deadline-7@example.com"));
  assert.ok(lines.includes("DTSTART:20261220T185900Z"));
  // 09:45–11:45 in Tashkent, room and seat.
  assert.ok(lines.includes("DTSTART:20270104T044500Z"));
  assert.ok(lines.includes("DTEND:20270104T064500Z"));
  assert.ok(lines.includes("LOCATION:UCA205\\, seat 12"));
  assert.ok(lines.includes("SUMMARY:Programming 2 · Final exam"));
  // All day: the local date (Tashkent is already on 8 January).
  assert.ok(lines.includes("DTSTART;VALUE=DATE:20270108"));
  assert.ok(lines.includes("DTEND;VALUE=DATE:20270109"));
  // The same title twice still gets two different UIDs.
  const uids = lines.filter((l) => l.startsWith("UID:"));
  assert.equal(new Set(uids).size, uids.length);
});

test("feed: announcements, timed and all day", () => {
  const ics = calendarFeed({
    announcements: [
      { id: 3, title: "Make-up class, room 204", due: Date.parse("2026-12-20T09:00:00Z"), allDay: false, topic: "Game Theory", link: "https://t.me/c/1/2" },
      { id: 4, title: "No classes", due: Date.parse("2026-12-22T18:59:00Z"), allDay: true, topic: null, link: "https://t.me/c/1" },
    ],
  }, { host: "example.com", tz: TZ, now: NOW });
  const lines = ics.trim().split("\r\n");
  assert.equal(lines.filter((l) => l === "BEGIN:VEVENT").length, 2);
  assert.ok(lines.includes("UID:event-3@example.com"));
  assert.ok(lines.includes("DTSTART:20261220T090000Z"));
  assert.ok(lines.includes("SUMMARY:Game Theory · Make-up class\\, room 204"));
  assert.ok(lines.includes("DTSTART;VALUE=DATE:20261222"));
  assert.ok(lines.includes("DTEND;VALUE=DATE:20261223"));
  assert.equal(lines.filter((l) => l === "CATEGORIES:Announcement").length, 2);
  assert.ok(!lines.some((l) => l.startsWith("BEGIN:VALARM")));
});
