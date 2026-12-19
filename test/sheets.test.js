// Linked Google Sheets: reading them, storing what changed, /sheet commands,
// and the app's data and Recheck. All IDs and names here are made up.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { InputError } from "../public/calc.js";
import { handleUpdate } from "../src/bot.js";
import worker, { Store } from "../src/index.js";
import { changeNotice, recheckSheets } from "../src/rooms.js";
import {
  canonicalLink, courseOf, downloadSheet, findDate, findTimes, findWeekday, parseCsv, parseSheetArgs, readSheet,
  sheetRef, whoOf,
} from "../src/sheets.js";
import { DeadlineStore, NOTICE_GAP, RECHECK_GAP } from "../src/store.js";
import { appDataForUser } from "../src/webapp.js";

const TZ = "Asia/Tashkent"; // UTC+5
const NOW = Date.parse("2026-12-16T10:00:00Z");
const H = 3600e3, D = 24 * H;
const ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
const LINK = `https://docs.google.com/spreadsheets/d/${ID}/edit?usp=sharing`;

function sqlite() {
  const db = new DatabaseSync(":memory:");
  return { exec: (q, ...p) => { const rows = db.prepare(q).all(...p); return { toArray: () => rows }; } };
}

// The university's layout: one row per student, a (room, course) pair of
// columns per exam slot, weekdays but no dates.
const wide = (rows) => [
  ',,Monday M-1,,M-2,,Tuesday T-1,',
  ',Name,9:45 AM,Course,12:30 PM,Course,3:00 PM,Course',
  ...rows,
].join("\r\n");
const WIDE = wide([
  '100001,Student One,MATH 106,ECON315 Game Theory for Economics (120 min),,,B14,MGT101 Principles of Management',
  '100002,Student Two,,,Conference Hall,MATH303 Game Theory,,',
  '100003,"Three, Student",UCA205,CS210 Computer Programming 2,,,MATH-B01,ECON301 Econometrics (120 min)',
  ',,,,,,,',
  'Total,,,,,,,',
]);
const SUMMARY = 'Slots,Exam Rooms,MATH 105,B14\nM-1,9:45 AM,40,12\nM-2,12:30 PM,38,12\n';
const GROUPS = "Group,Room,Time\nFED1,Math 104,Monday 14:00-15:20\nJED 3,Math 105,Tuesday 9:00\n";

test("Google Sheets links", () => {
  assert.deepEqual(sheetRef(LINK), { id: ID, published: false, gid: null });
  assert.equal(sheetRef(`https://docs.google.com/spreadsheets/u/1/d/${ID}/edit#gid=555`).gid, "555");
  assert.equal(sheetRef(`https://docs.google.com/spreadsheets/d/${ID}/edit?gid=7#gid=7`).gid, "7");
  assert.equal(sheetRef(`https://docs.google.com/spreadsheets/d/e/${ID}/pubhtml`).published, true);
  assert.equal(canonicalLink(sheetRef(`${LINK}#gid=9`)), `https://docs.google.com/spreadsheets/d/${ID}/edit#gid=9`);
  for (const bad of ["", "hello", "https://example.com/spreadsheets/d/x", `https://docs.google.com/document/d/${ID}/edit`]) {
    assert.throws(() => sheetRef(bad), InputError, bad);
  }
});

test("/sheet arguments: link, name and first exam day", () => {
  assert.deepEqual(parseSheetArgs(`${LINK} Final exams 04.01`, NOW), { link: LINK, label: "Final exams", anchor: "2027-01-04" });
  assert.deepEqual(parseSheetArgs(`${LINK} 4 January Midterm rooms`, NOW), { link: LINK, label: "Midterm rooms", anchor: "2027-01-04" });
  assert.deepEqual(parseSheetArgs(LINK, NOW), { link: LINK, label: "Exam rooms", anchor: null });
});

test("CSV, dates, times and who a row is for", () => {
  assert.deepEqual(parseCsv('﻿a,"b, ""c""",\r\n"x\ny",2'), [["a", 'b, "c"', ""], ["x\ny", "2"]]);
  assert.deepEqual(findTimes("9:45 AM"), { start: { h: 9, mi: 45 }, end: null });
  assert.deepEqual(findTimes("1:00-3:00 PM"), { start: { h: 13, mi: 0 }, end: { h: 15, mi: 0 } });
  assert.equal(findTimes("M-2"), null);
  assert.equal(findTimes("Room 12"), null);
  assert.equal(findWeekday("Thursday TH-1"), 4);
  assert.equal(findWeekday("M-2"), null);
  assert.deepEqual([findDate("12.01.2027"), findDate("9.45")].map((d) => d && [d.y, d.m, d.d]), [[2027, 1, 12], null]);
  assert.deepEqual(findDate("Jan 5").m, 1);
  assert.deepEqual(whoOf("100001"), [{ lo: 100001, hi: 100001 }]);
  assert.deepEqual(whoOf("100001-100005"), [{ lo: 100001, hi: 100005 }]);
  assert.deepEqual(whoOf("JED 3, FED1"), [{ grp: "JED3" }, { grp: "FED1" }]);
  assert.equal(whoOf("Student One"), null);
  // Course codes decide: another department's "Game Theory" is not ours.
  assert.equal(courseOf("ECON315 Game Theory for Economics (120 min)").id, "gt");
  assert.equal(courseOf("MATH303 Game Theory"), null);
  assert.equal(courseOf("Econometrics project").id, "em");
});

test("reads the university's room distribution", () => {
  const { entries, who } = readSheet(WIDE, { label: "Final exams", anchor: "2027-01-04", tz: TZ, now: NOW });
  assert.equal(who, "id");
  // Student 100002 takes none of our courses, so their row isn't kept; no names are kept.
  assert.deepEqual(entries.map((e) => [e.lo, e.title, e.course, new Date(e.due).toISOString(), e.start, e.end, e.room]), [
    [100001, "ECON315 Game Theory for Economics", "gt", "2027-01-04T04:45:00.000Z", "09:45", "11:45", "MATH 106"],
    [100001, "MGT101 Principles of Management", "mgt", "2027-01-05T10:00:00.000Z", "15:00", null, "B14"],
    [100003, "CS210 Computer Programming 2", "cp2", "2027-01-04T04:45:00.000Z", "09:45", null, "UCA205"],
    [100003, "ECON301 Econometrics", "em", "2027-01-05T10:00:00.000Z", "15:00", "17:00", "MATH-B01"],
  ]);
  assert.ok(!JSON.stringify(entries).includes("Student"));
  // Without the first exam day, only weekdays.
  const undated = readSheet(WIDE, { tz: TZ, now: NOW }).entries;
  assert.deepEqual(undated.map((e) => [e.due, e.day, e.start]).slice(0, 2), [[null, "Monday", "09:45"], [null, "Tuesday", "15:00"]]);
});

test("reads one row per entry, with IDs or groups", () => {
  const rows = readSheet(
    "Student ID,Full name,Course,Date,Time,Room,Seat\n" +
      "100001,Student One,ECON315 Game Theory,12.01.2027,09:00,MATH 106,14\n" +
      "100001,Student One,MGT101 Principles of Management,13.01.2027,14:00-16:00,B14,3\n" +
      "100004,Student Four,MATH303 Game Theory,12.01.2027,09:00,UCA205,1\n",
    { tz: TZ, now: NOW },
  ).entries;
  assert.deepEqual(rows.map((e) => [e.lo, e.course, new Date(e.due).toISOString(), e.end, e.room, e.seat]), [
    [100001, "gt", "2027-01-12T04:00:00.000Z", null, "MATH 106", "14"],
    [100001, "mgt", "2027-01-13T09:00:00.000Z", "16:00", "B14", "3"],
  ]);

  const tasks = readSheet("ID,Task,Deadline\n100001,Game Theory essay resubmission,20.12.2026 23:30\n100002,Econometrics project,22.12.2026\n", { tz: TZ, now: NOW }).entries;
  assert.deepEqual(tasks.map((e) => [e.title, e.course, e.allDay, new Date(e.due).toISOString()]), [
    ["Game Theory essay resubmission", "gt", false, "2026-12-20T18:30:00.000Z"],
    ["Econometrics project", "em", true, "2026-12-22T18:59:00.000Z"],
  ]);

  const { entries, who } = readSheet(GROUPS, { label: "Extra sessions", anchor: "2027-01-04", tz: TZ, now: NOW });
  assert.equal(who, "group");
  assert.deepEqual(entries.map((e) => [e.grp, e.room, new Date(e.due).toISOString(), e.end]), [
    ["FED1", "Math 104", "2027-01-04T09:00:00.000Z", "15:20"],
    ["JED3", "Math 105", "2027-01-05T04:00:00.000Z", null],
  ]);

  // A summary tab with room names that look like groups ("B14") has no one in it.
  assert.throws(() => readSheet(SUMMARY, { tz: TZ, now: NOW }), /couldn't find a column of student IDs/);
});

// Answers like docs.google.com does for a sheet shared as "Anyone with the
// link" whose owner turned off downloads: export is refused, gviz works.
function fakeGoogle(tabs, { shared = true } = {}) {
  const calls = [];
  const fetcher = async (url) => {
    calls.push(url);
    const html = (status, body = "<html>") => new Response(body, { status, headers: { "content-type": "text/html" } });
    if (!shared) return html(401);
    if (url.endsWith("/htmlview")) {
      return html(200, tabs.map((t) => `items.push({name: "${t.name}", pageUrl: "x", gid: "${t.gid}",initialSheet: false});`).join(""));
    }
    if (url.includes("/export?")) return html(401);
    const gid = new URL(url).searchParams.get("gid");
    const tab = tabs.find((t) => t.gid === gid);
    return tab ? new Response(tab.csv(), { headers: { "content-type": "text/csv" } }) : html(400);
  };
  return { fetcher, calls };
}

test("downloads every tab when the link names none", async () => {
  const { fetcher, calls } = fakeGoogle([{ gid: "0", name: "Summary", csv: () => SUMMARY }, { gid: "555", name: "Room Distribution", csv: () => WIDE }]);
  const tabs = await downloadSheet(LINK, fetcher);
  assert.deepEqual(tabs.map((t) => [t.gid, t.name, t.text.length > 0]), [["0", "Summary", true], ["555", "Room Distribution", true]]);
  assert.ok(calls.some((u) => u.includes("/gviz/tq?tqx=out:csv&gid=555")));
  await assert.rejects(downloadSheet(LINK, fakeGoogle([], { shared: false }).fetcher), /Anyone with the link/);
});

function linkWide(s, csv = WIDE, now = NOW) {
  return s.linkSheet({
    chatId: -100, threadId: 77, url: LINK, label: "Final exams", anchor: "2027-01-04", createdBy: 1, tz: TZ, now,
    tabs: [{ gid: "0", name: "Summary", text: SUMMARY }, { gid: "555", name: "Room Distribution", text: csv }],
  });
}

test("store: link, look up by ID or group, unlink", () => {
  const s = new DeadlineStore(sqlite());
  const r = linkWide(s);
  assert.deepEqual([r.entries, r.people, r.who, r.undated, r.tabs, r.updated], [4, 2, "id", 0, ["Room Distribution"], false]);
  const ids = [r.id];
  assert.deepEqual(s.entriesFor(ids, 100003, null, NOW).map((e) => [e.room, e.label]), [["UCA205", "Final exams"], ["MATH-B01", "Final exams"]]);
  assert.deepEqual(s.entriesFor(ids, 100002, null, NOW), []);
  assert.deepEqual(s.entriesFor(ids, null, null, NOW), []);
  // Exams that started over 3 hours ago are gone.
  assert.equal(s.entriesFor(ids, 100001, null, Date.parse("2027-01-04T08:00:00Z")).length, 1);

  const g = s.linkSheet({ chatId: -100, url: `${LINK}#gid=1`, label: "Extra sessions", anchor: "2027-01-04", tz: TZ, now: NOW, tabs: [{ gid: "1", name: null, text: GROUPS }] });
  assert.deepEqual(s.groupsIn([r.id, g.id]), ["FED1", "JED3"]);
  // In time order: Monday 9:45, Tuesday 9:00 (the group's), Tuesday 15:00.
  assert.deepEqual(s.entriesFor([r.id, g.id], 100001, "JED3", NOW).map((e) => e.room), ["MATH 106", "Math 105", "B14"]);

  assert.equal(s.removeSheet(-200, g.id), null); // another group's
  assert.equal(s.removeSheet(-100, g.id).label, "Extra sessions");
  assert.deepEqual(s.entriesFor([g.id], null, "JED3", NOW), []);
  assert.throws(() => s.linkSheet({ chatId: -100, url: LINK, label: "x", tz: TZ, now: NOW, tabs: [{ gid: "0", text: SUMMARY }] }), InputError);
});

test("store: rechecks mark what changed and announce it at most every 2 hours", () => {
  const s = new DeadlineStore(sqlite());
  const { id } = linkWide(s);
  const tab = (csv) => [{ gid: "555", name: "Room Distribution", text: csv }];

  // Downloads are claimed, so many taps make one download per 2 minutes.
  assert.equal(s.claimRecheck(id, NOW + 60e3), false);
  assert.equal(s.claimRecheck(id, NOW + RECHECK_GAP), true);
  assert.equal(s.claimRecheck(id, NOW + RECHECK_GAP + 1), false);

  // Only changed rows are written (storage is billed per row written).
  const writes = [];
  const sql = s.sql;
  s.sql = { exec: (q, ...p) => { if (/^\s*(INSERT|UPDATE|DELETE)\b[^;]*entries/.test(q)) writes.push(q.trim().split(/\s/)[0]); return sql.exec(q, ...p); } };
  const keyed = (csv) => readSheet(csv, { label: "Final exams", anchor: "2027-01-04", tz: TZ, now: NOW }).entries
    .map((e) => ({ ...e, k: `555|${e.lo}-${e.hi}|${e.title}` }));
  s.saveEntries(id, keyed(WIDE.replace("B14,", "B15,")), NOW, false);
  assert.deepEqual(writes, ["INSERT"]); // one room changed: one row
  s.saveEntries(id, keyed(WIDE), NOW, false);
  s.sql = sql;

  // Unchanged sheet: nothing to do.
  assert.deepEqual(s.recheckSheet(id, tab(WIDE), { tz: TZ, now: NOW + 5 * 60e3 }), { changed: 0, notice: null });

  // A room changes, and an exam moves to another slot.
  const moved = WIDE.replace("MATH 106,", "MATH 205,").replace("UCA205,CS210 Computer Programming 2,,", ",,UCA205,CS210 Computer Programming 2");
  const t1 = NOW + H;
  const r1 = s.recheckSheet(id, tab(moved), { tz: TZ, now: t1 });
  assert.equal(r1.changed, 2);
  assert.deepEqual(r1.notice, { chat_id: -100, thread_id: 77, label: "Final exams", count: 2 });
  const [gt] = s.entriesFor([id], 100001, null, t1);
  assert.deepEqual([gt.room, JSON.parse(gt.prev), gt.changed_at], ["MATH 205", { room: "MATH 106" }, t1]);
  const cp2 = s.entriesFor([id], 100003, null, t1).find((e) => e.course === "cp2");
  assert.deepEqual([cp2.t_start, JSON.parse(cp2.prev)], ["12:30", { due: Date.parse("2027-01-04T04:45:00Z"), start: "09:45" }]);

  // Another change an hour later is counted, but not announced yet.
  const t2 = t1 + H;
  const r2 = s.recheckSheet(id, tab(moved.replace("B14,", "B15,")), { tz: TZ, now: t2 });
  assert.deepEqual([r2.changed, r2.notice], [1, null]);
  assert.equal(s.entriesFor([id], 100001, null, t2)[0].prev, JSON.stringify({ room: "MATH 106" })); // kept
  // Two hours after the last notice, the next change is announced with the waiting one.
  const r3 = s.recheckSheet(id, tab(moved.replace("B14,", "B16,")), { tz: TZ, now: t1 + NOTICE_GAP });
  assert.equal(r3.notice.count, 2);

  // A recheck that fails keeps the old rows and says why.
  s.sheetFailed(id, "I can't open that sheet.", t2);
  assert.equal(s.sheetsAll()[0].error, "I can't open that sheet.");
  assert.equal(s.entriesFor([id], 100001, null, t2).length, 2);
});

const forumMsg = (text, extra = {}) => ({
  message_id: 5, message_thread_id: 77, is_topic_message: true,
  chat: { id: -100, type: "supergroup", is_forum: true },
  from: { id: 42, first_name: "Ann" },
  text,
  ...extra,
});

function fakeApi(status = "administrator") {
  const calls = [];
  const api = async (method, params = {}) => {
    calls.push([method, params]);
    if (method === "getChatMember") return { status };
    if (method === "sendMessage" && params.ephemeral_message_parameters) return { message_id: 0 };
    return { message_id: 99 };
  };
  return { api, calls };
}

test("/sheet links a sheet in the topic and announces it", async () => {
  const store = new DeadlineStore(sqlite());
  const { fetcher } = fakeGoogle([{ gid: "0", name: "Summary", csv: () => SUMMARY }, { gid: "555", name: "Room Distribution", csv: () => WIDE }]);
  const opts = { store, tz: TZ, now: NOW, fetch: fetcher };
  const { api, calls } = fakeApi();
  await handleUpdate(api, "Econ315Bot", { message: forumMsg(`/sheet ${LINK} Final exams 04.01`) }, opts);
  const [, post] = calls.find(([m, p]) => m === "sendMessage" && !p.ephemeral_message_parameters);
  assert.equal(post.message_thread_id, 77);
  assert.match(post.text, /Final exams<\/b> linked/);
  assert.match(post.text, /2 students · Mon 4 Jan – Tue 5 Jan/);
  assert.match(post.text, /Add your student ID in the class app/);
  assert.equal(post.reply_markup.inline_keyboard[0][0].url, "https://t.me/Econ315Bot?startapp=deadlines");
  assert.equal(store.sheetsIn(-100)[0].url, `https://docs.google.com/spreadsheets/d/${ID}/edit`);

  // Without a first exam day: linked, plus a private hint for the admin.
  const again = fakeApi();
  await handleUpdate(again.api, "Econ315Bot", { message: forumMsg(`/sheet ${LINK}#gid=555`, { ephemeral_message_id: 3 }) }, opts);
  const hint = again.calls.find(([, p]) => p.ephemeral_message_parameters)[1];
  assert.match(hint.text, /weekdays but no dates/);

  // Students can list sheets; only admins can link or unlink.
  const student = fakeApi("member");
  await handleUpdate(student.api, "Econ315Bot", { message: forumMsg("/sheets", { ephemeral_message_id: 3 }) }, opts);
  assert.match(student.calls.at(-1)[1].text, /Final exams<\/a><\/b> · <code>#1<\/code>\n2 students/);
  await handleUpdate(student.api, "Econ315Bot", { message: forumMsg(`/sheet ${LINK}`, { ephemeral_message_id: 3 }) }, opts);
  assert.match(student.calls.at(-1)[1].text, /Only group admins/);
  await handleUpdate(api, "Econ315Bot", { message: forumMsg("/sheet_delete 1", { ephemeral_message_id: 3 }) }, opts);
  assert.match(calls.at(-1)[1].text, /Unlinked: <b>Final exams<\/b>/);

  // Not shared: the admin is told how to share it.
  const closed = fakeApi();
  const shut = { ...opts, fetch: fakeGoogle([], { shared: false }).fetcher };
  await handleUpdate(closed.api, "Econ315Bot", { message: forumMsg(`/sheet ${LINK}`, { ephemeral_message_id: 3 }) }, shut);
  assert.match(closed.calls.at(-1)[1].text, /Anyone with the link/);
});

test("app data: only groups the student is in, and Recheck", async () => {
  const store = new DeadlineStore(sqlite());
  const { id } = linkWide(store);
  store.linkSheet({ chatId: -200, url: LINK, label: "Other group", anchor: "2027-01-04", tz: TZ, now: NOW, tabs: [{ gid: "555", text: WIDE }] });
  const api = async (method, p) => ({ status: p.chat_id === -100 ? "member" : "left" });

  const data = await appDataForUser(api, store, 42, { sid: 100001, now: NOW });
  assert.deepEqual(data.sheets.map((s) => s.label), ["Final exams"]);
  assert.deepEqual(data.personal.map((e) => [e.course, e.room, e.sheet, e.changed]), [["gt", "MATH 106", "Final exams", null], ["mgt", "B14", "Final exams", null]]);
  assert.deepEqual((await appDataForUser(api, store, 42, { now: NOW })).personal, []);

  // Recheck: downloads the sheet again, and posts one notice about the change.
  let csv = WIDE.replace("MATH 106,", "MATH 205,");
  const { fetcher } = fakeGoogle([{ gid: "555", name: "Room Distribution", csv: () => csv }]);
  const posted = [];
  const notify = async (method, p) => (method === "sendMessage" ? posted.push(p) : api(method, p));
  const recheck = (now) => (sheets) => recheckSheets(sheets, { api: notify, store, tz: TZ, now, username: "Econ315Bot", fetcher });
  const t1 = NOW + 5 * 60e3;
  const after = await appDataForUser(notify, store, 42, { sid: 100001, now: t1, recheck: recheck(t1) });
  assert.deepEqual(after.recheck, { checked: 1, changed: 1, waiting: 0, failed: 0 });
  assert.deepEqual([after.personal[0].room, after.personal[0].changed], ["MATH 205", { room: "MATH 106" }]);
  assert.equal(after.sheets[0].checkedAt, t1);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].message_thread_id, 77);
  assert.match(posted[0].text, /Final exams<\/b>: 1 room or time changed for our class/);

  // A second tap right away doesn't download again.
  const soon = await appDataForUser(notify, store, 42, { sid: 100001, now: t1 + 1000, recheck: recheck(t1 + 1000) });
  assert.deepEqual(soon.recheck, { checked: 0, changed: 0, waiting: 1, failed: 0 });

  // The owner stops sharing: the rows stay and the app says why.
  csv = null;
  const broken = (sheets) => recheckSheets(sheets, { api: notify, store, tz: TZ, now: t1 + RECHECK_GAP, fetcher: fakeGoogle([], { shared: false }).fetcher });
  const failed = await appDataForUser(notify, store, 42, { sid: 100001, now: t1 + RECHECK_GAP, recheck: broken });
  assert.equal(failed.recheck.failed, 1);
  assert.match(failed.sheets[0].error, /Anyone with the link/);
  assert.equal(failed.personal[0].room, "MATH 205");
  assert.equal(id, failed.sheets[0].id);
  assert.equal(changeNotice({ chat_id: -1, label: "X", count: 3 }, null).reply_markup, undefined);
});

// The Worker end to end, with Telegram and Google faked through global fetch.
const TOKEN = "123456:TEST-token";
function initData(userId = 42) {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000) - 60), user: JSON.stringify({ id: userId, first_name: "Ann" }) };
  const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(TOKEN).digest();
  return new URLSearchParams({ ...fields, hash: createHmac("sha256", secret).update(check).digest("hex") }).toString();
}

test("/api/deadlines and /api/recheck with a student ID", async () => {
  const obj = new Store({ storage: { sql: sqlite() } });
  const env = {
    BOT_TOKEN: TOKEN, TIMEZONE: TZ,
    STORE: { idFromName: () => "main", get: () => ({ fetch: (url, init) => obj.fetch(new Request(url, init)) }) },
  };
  obj.db.linkSheet({ chatId: -100, threadId: 77, url: LINK, label: "Final exams", anchor: "2027-01-04", tz: TZ, now: Date.now() - D, tabs: [{ gid: "555", text: WIDE }] });
  const google = fakeGoogle([{ gid: "555", name: "Room Distribution", csv: () => WIDE.replace("UCA205", "UCA206") }]);
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith("https://docs.google.com/")) return google.fetcher(u, init);
    const method = u.split("/").pop();
    const p = JSON.parse(init?.body ?? "{}");
    if (method === "sendMessage") sent.push(p);
    const result = method === "getChatMember" ? { status: "member" } : method === "getMe" ? { username: "Econ315Bot" } : { message_id: 1 };
    return Response.json({ ok: true, result });
  };
  try {
    const call = (path, headers = {}, method = "GET") =>
      worker.fetch(new Request(`https://x.workers.dev${path}`, { method, headers: { "X-Telegram-Init-Data": initData(), ...headers } }), env);

    const plain = await (await call("/api/deadlines")).json();
    assert.deepEqual([plain.tz, plain.personal, plain.sheets.map((s) => s.label)], [TZ, [], ["Final exams"]]);
    const mine = await (await call("/api/deadlines", { "X-Student-Id": "100003" })).json();
    assert.deepEqual(mine.personal.map((e) => e.room), ["UCA205", "MATH-B01"]);
    assert.equal((await call("/api/deadlines", { "X-Student-Id": "abc" }).then((r) => r.json())).personal.length, 0);

    assert.equal((await call("/api/recheck")).status, 405);
    const fresh = await (await call("/api/recheck", { "X-Student-Id": "100003" }, "POST")).json();
    assert.deepEqual(fresh.recheck, { checked: 1, changed: 1, waiting: 0, failed: 0 });
    assert.deepEqual(fresh.personal.map((e) => e.room), ["UCA206", "MATH-B01"]);
    assert.deepEqual(fresh.personal[0].changed, { room: "UCA205" });
    assert.equal(sent.length, 1); // the change notice in the topic
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("/api/mark-part: admins say what a Hero mark counts as, for everyone", async () => {
  const obj = new Store({ storage: { sql: sqlite() } });
  const env = {
    BOT_TOKEN: TOKEN, TIMEZONE: TZ,
    STORE: { idFromName: () => "main", get: () => ({ fetch: (url, init) => obj.fetch(new Request(url, init)) }) },
  };
  obj.db.add({ chatId: -100, threadId: 5, title: "Quiz", due: Date.now() + 2 * D });
  let status = "member";
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const method = String(url).split("/").pop();
    const result = method === "getChatMember" ? { status } : method === "getMe" ? { username: "Econ315Bot" } : true;
    return Response.json({ ok: true, result });
  };
  try {
    const call = (path, { method = "GET", body, init = true } = {}) => worker.fetch(new Request(`https://x.workers.dev${path}`, {
      method, body: body && JSON.stringify(body), headers: init ? { "X-Telegram-Init-Data": initData() } : {},
    }), env);
    const set = (body, init) => call("/api/mark-part", { method: "POST", body, init });
    assert.equal((await call("/api/mark-part")).status, 405);
    assert.equal((await set({ course: "mgt", lesson: "Lecture № 27", part: "participation" }, false)).status, 401);
    assert.equal((await set({ course: "mgt", lesson: "Lecture № 27", part: "participation" })).status, 403); // not an admin
    let data = await (await call("/api/deadlines")).json();
    assert.deepEqual([data.admin, data.markParts], [false, []]);

    status = "administrator";
    for (const bad of [{ course: "xx", lesson: "a", part: "participation" }, { course: "mgt", lesson: "a", part: "quiz" }, { course: "mgt", lesson: " ", part: "report" }, { course: "mgt", lesson: "x".repeat(81), part: "report" }]) {
      assert.equal((await set(bad)).status, 400, JSON.stringify(bad));
    }
    const saved = await (await set({ course: "mgt", lesson: "  Lecture   № 27", part: "participation" })).json();
    assert.deepEqual(saved.markParts, [{ course: "mgt", lesson: "lecture № 27", part: "participation" }]);
    await set({ course: "cp2", lesson: "Lab 2", part: "none" });
    await set({ course: "mgt", lesson: "lecture № 27", part: "report" }); // changed
    // Every member gets them with the deadlines.
    status = "member";
    data = await (await call("/api/deadlines")).json();
    assert.equal(data.admin, false);
    assert.deepEqual(data.markParts, [{ course: "cp2", lesson: "lab 2", part: "none" }, { course: "mgt", lesson: "lecture № 27", part: "report" }]);
    status = "creator";
    assert.equal((await (await call("/api/deadlines")).json()).admin, true);
    // null: back to automatic.
    const cleared = await (await set({ course: "cp2", lesson: "lab 2", part: null })).json();
    assert.deepEqual(cleared.markParts, [{ course: "mgt", lesson: "lecture № 27", part: "report" }]);
    // Someone outside the groups gets none.
    status = "left";
    assert.deepEqual((await (await call("/api/deadlines")).json()).markParts, []);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("/api/item: admins change or delete a deadline or announcement through the worker", async () => {
  const obj = new Store({ storage: { sql: sqlite() } });
  const env = {
    BOT_TOKEN: TOKEN, TIMEZONE: TZ,
    STORE: { idFromName: () => "main", get: () => ({ fetch: (url, init) => obj.fetch(new Request(url, init)) }) },
  };
  const id = obj.db.add({ chatId: -100, threadId: 5, title: "Guest lecture", due: Date.now() + 2 * D, kind: "event" });
  let status = "member";
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const method = String(url).split("/").pop();
    if (method === "sendMessage" || method === "editMessageText") sent.push(method);
    const result = method === "getChatMember" ? { status } : method === "getMe" ? { username: "Econ315Bot" } : { message_id: 1 };
    return Response.json({ ok: true, result });
  };
  try {
    const call = (body, { method = "POST", init = true } = {}) => worker.fetch(new Request("https://x.workers.dev/api/item", {
      method, body: body && JSON.stringify(body), headers: init ? { "X-Telegram-Init-Data": initData() } : {},
    }), env);
    assert.equal((await call(null, { method: "GET" })).status, 405);
    assert.equal((await call({ id, remove: true }, { init: false })).status, 401);
    assert.equal((await call({ id, remove: true })).status, 403);
    status = "administrator";
    const day = new Date(Date.now() + 3 * D).toISOString().slice(0, 10);
    assert.equal((await call({ id, title: "Guest lecture, hall B", date: day, time: "15:30" })).status, 200);
    assert.equal(obj.db.item(id).title, "Guest lecture, hall B");
    assert.deepEqual(sent, ["sendMessage"]); // the new time, told in the topic; no post to edit
    assert.equal((await call({ id, remove: true })).status, 200);
    assert.equal(obj.db.item(id), null);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("calendar feed: link, feed, student ID, new link and off", async () => {
  const obj = new Store({ storage: { sql: sqlite() } });
  const env = {
    BOT_TOKEN: TOKEN, TIMEZONE: TZ,
    STORE: { idFromName: () => "main", get: () => ({ fetch: (url, init) => obj.fetch(new Request(url, init)) }) },
  };
  obj.db.linkSheet({ chatId: -100, threadId: 77, url: LINK, label: "Final exams", anchor: "2027-01-04", tz: TZ, now: Date.now() - D, tabs: [{ gid: "555", text: WIDE }] });
  obj.db.add({ chatId: -100, threadId: 5, title: "Homework 3, part 2", due: Date.now() + 2 * D });
  obj.db.add({ chatId: -999, title: "Another group's deadline", due: Date.now() + 2 * D });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const method = String(url).split("/").pop();
    const p = JSON.parse(init?.body ?? "{}");
    const result = method === "getChatMember" ? { status: p.chat_id === -100 ? "member" : "left" } : method === "getMe" ? { username: "Econ315Bot" } : true;
    return Response.json({ ok: true, result });
  };
  try {
    const call = (path, { headers = {}, method = "GET", body, init = true } = {}) => worker.fetch(new Request(`https://x.workers.dev${path}`, {
      method, body: body && JSON.stringify(body), headers: { ...(init ? { "X-Telegram-Init-Data": initData() } : {}), ...headers },
    }), env);

    assert.equal((await call("/api/calendar")).status, 405);
    assert.equal((await call("/api/calendar", { method: "POST", body: { action: "link" }, init: false })).status, 401);
    assert.equal((await call("/api/calendar", { method: "POST", body: { action: "nope" } })).status, 400);
    const first = await (await call("/api/calendar", { method: "POST", body: { action: "link" }, headers: { "X-Student-Id": "100003" } })).json();
    const path = new URL(first.url).pathname;
    assert.match(path, /^\/cal\/[A-Za-z0-9_-]{32}\.ics$/);
    const again = await (await call("/api/calendar", { method: "POST", body: { action: "link" }, headers: { "X-Student-Id": "100003" } })).json();
    assert.equal(again.url, first.url); // the same link every time

    // The feed needs no Telegram login: the secret link is the key.
    const res = await call(path, { init: false });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("Content-Type"), /^text\/calendar/);
    const ics = await res.text();
    assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
    assert.match(ics, /SUMMARY:Homework 3\\, part 2/);
    assert.doesNotMatch(ics, /Another group/);
    assert.match(ics, /LOCATION:UCA205/);
    assert.match(ics, /LOCATION:MATH-B01/);
    assert.equal(ics.split("BEGIN:VEVENT").length - 1, 3);

    // The page for Apple Calendar hands over the webcal:// link.
    const page = await (await call(path.replace(/\.ics$/, ""), { init: false })).text();
    assert.ok(page.includes(`webcal://x.workers.dev${path}`));

    // The app's student ID changes: the feed follows it.
    await call("/api/deadlines", { headers: { "X-Student-Id": "100001" } });
    const other = await (await call(path, { init: false })).text();
    assert.match(other, /LOCATION:MATH 106/);
    assert.doesNotMatch(other, /UCA205/);

    // A new link: the old one stops working.
    const fresh = await (await call("/api/calendar", { method: "POST", body: { action: "reset" } })).json();
    assert.notEqual(fresh.url, first.url);
    assert.equal((await call(path, { init: false })).status, 404);
    assert.equal((await call(new URL(fresh.url).pathname, { init: false })).status, 200);

    // Off: no link works.
    assert.deepEqual(await (await call("/api/calendar", { method: "POST", body: { action: "off" } })).json(), { off: true });
    assert.equal((await call(new URL(fresh.url).pathname, { init: false })).status, 404);
    assert.equal((await call("/cal/not-a-token.ics", { init: false })).status, 404);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("commands and the menu button are registered again only after they change", async () => {
  const obj = new Store({ storage: { sql: sqlite() } });
  const env = {
    BOT_TOKEN: TOKEN, TIMEZONE: TZ,
    STORE: { idFromName: () => "main", get: () => ({ fetch: (url, init) => obj.fetch(new Request(url, init)) }) },
  };
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const method = String(url).split("/").pop();
    calls.push(method);
    const result = method === "getChatMember" ? { status: "member" } : method === "getMe" ? { username: "Econ315Bot" } : true;
    return Response.json({ ok: true, result });
  };
  try {
    // Each origin stands for a fresh Worker instance (the check runs once per instance and app URL).
    const call = (origin) => worker.fetch(new Request(`${origin}/api/deadlines`, { headers: { "X-Telegram-Init-Data": initData() } }), env);
    const registered = () => calls.filter((m) => m === "setMyCommands" || m === "setChatMenuButton").length;

    assert.equal((await call("https://first.workers.dev")).status, 200);
    assert.equal(registered(), 3); // commands for everyone, for admins, and the menu button
    assert.equal(obj.db.getMeta("setup")?.length > 0, true);
    await call("https://first.workers.dev");
    assert.equal(registered(), 3); // same instance: not checked again

    // A different app URL means a different menu button, so it registers again.
    const version = obj.db.getMeta("setup");
    await call("https://second.workers.dev");
    assert.equal(registered(), 6);
    assert.notEqual(obj.db.getMeta("setup"), version);

    // /setup stores the version too, so the next request finds it and skips.
    const setup = await worker.fetch(new Request("https://third.workers.dev/setup"), env);
    assert.equal((await setup.json()).ok, true);
    assert.equal(registered(), 9);
    await call("https://third.workers.dev");
    assert.equal(registered(), 9);
  } finally {
    globalThis.fetch = realFetch;
  }
});
