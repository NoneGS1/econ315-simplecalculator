import { test } from "node:test";
import assert from "node:assert/strict";

import { countdown, daysUntil, timeLeft } from "../public/countdown.js";

const TZ = "Asia/Tashkent"; // UTC+5
const at = (local) => Date.parse(`${local}+05:00`);
const H = 3600e3;

test("an exam's row and its big countdown say the same number of days", () => {
  // 14 calendar days, but only 13 times 24 hours.
  const now = at("2026-12-22T19:00"), exam = at("2027-01-05T12:30");
  assert.deepEqual(countdown(exam, TZ, now), { big: "14", small: "days" });
  assert.equal(timeLeft(exam, TZ, now).text, "14d");
  // At any hour, for the three weeks before exams at different times of day.
  for (const time of ["00:00", "09:45", "15:00", "23:59"]) {
    const due = at(`2027-01-05T${time}`);
    for (let t = due - 21 * 24 * H; t < due; t += H) {
      const days = /^(\d+)d$/.exec(timeLeft(due, TZ, t).text)?.[1];
      if (days) assert.equal(days, countdown(due, TZ, t).big, `${time}, ${new Date(t).toISOString()}`);
    }
  }
});

test("time left: whole days, then hours, then minutes", () => {
  const due = at("2026-12-28T23:59");
  const left = (local) => { const { text, urgency } = timeLeft(due, TZ, at(local)); return [text, urgency]; };
  assert.deepEqual(left("2026-12-20T08:00"), ["8d", ""]);
  assert.deepEqual(left("2026-12-25T23:00"), ["3d", ""]);
  assert.deepEqual(left("2026-12-26T10:00"), ["2d 13h", "near"]);
  assert.deepEqual(left("2026-12-28T12:00"), ["11h", "soon"]);
  assert.deepEqual(left("2026-12-28T21:30"), ["2h 29m", "soon"]);
  assert.deepEqual(left("2026-12-28T23:40"), ["19m", "soon"]);
  assert.deepEqual(left("2026-12-29T00:10"), ["0m", "soon"]);
});

test("days until: by the calendar, in the group's time zone", () => {
  const now = at("2026-12-22T23:30"); // 18:30 UTC, still the 22nd there
  assert.equal(daysUntil(at("2026-12-22T23:59"), TZ, now), 0);
  assert.equal(daysUntil(at("2026-12-23T00:10"), TZ, now), 1); // 40 minutes away, but tomorrow
  assert.equal(daysUntil(at("2027-01-01T09:00"), TZ, now), 10); // into the next year
  assert.equal(daysUntil(at("2026-12-22T22:00"), TZ, now), 0); // earlier today
  assert.deepEqual(countdown(at("2026-12-23T00:10"), TZ, now), { big: "Tomorrow", small: "" });
  assert.deepEqual(countdown(at("2026-12-22T23:59"), TZ, now), { big: "Today", small: "" });
  assert.deepEqual(countdown(at("2026-12-22T23:00"), TZ, now), { big: "Now", small: "started" });
});
