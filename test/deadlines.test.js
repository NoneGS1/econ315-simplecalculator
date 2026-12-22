import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

import { InputError } from "../public/calc.js";
import { handleUpdate } from "../src/bot.js";
import { editItem, reminderMessage } from "../src/deadlines.js";
import worker, { Store } from "../src/index.js";
import { DeadlineStore } from "../src/store.js";
import { parseDeadline } from "../src/time.js";

const TZ = "Asia/Tashkent"; // UTC+5
const NOW = Date.parse("2026-11-24T10:00:00Z");
const H = 3600e3, D = 24 * H;

// Same shape as Durable Object SQL storage: exec(query, ...params).toArray()
function sqlite() {
  const db = new DatabaseSync(":memory:");
  return { exec: (q, ...p) => { const rows = db.prepare(q).all(...p); return { toArray: () => rows }; } };
}

test("parsing deadlines in the group's time zone", () => {
  assert.deepEqual(parseDeadline("05.12 18:00 Game Theory HW3", TZ, NOW),
    { due: Date.parse("2026-12-05T13:00:00Z"), title: "Game Theory HW3", timed: true });
  assert.equal(parseDeadline("2026-12-05 Exam", TZ, NOW).timed, false);
  assert.equal(parseDeadline("2026-12-05 Exam", TZ, NOW).due, Date.parse("2026-12-05T18:59:00Z")); // 23:59 default
  assert.equal(parseDeadline("05/12/26 9:30 X", TZ, NOW).due, Date.parse("2026-12-05T04:30:00Z"));
  assert.equal(parseDeadline("10.01 Spring kickoff", TZ, NOW).due, Date.parse("2027-01-10T18:59:00Z")); // next year
  for (const bad of ["", "tomorrow HW", "05.12", "31.02 HW", "2026-01-01 Old", "05.12 25:00 HW"]) {
    assert.throws(() => parseDeadline(bad, TZ, NOW), InputError, bad);
  }
});

test("reminders: 3 days, 1 day, 3 hours, each once", () => {
  const s = new DeadlineStore(sqlite());
  const due = NOW + 5 * D;
  s.add({ chatId: -1, threadId: 7, title: "HW3", due, now: NOW });
  assert.equal(s.takeDue(NOW).length, 0);
  const r1 = s.takeDue(due - 3 * D + 60e3);
  assert.deepEqual(r1.map((r) => [r.title, r.label, r.thread_id]), [["HW3", "in 3 days", 7]]);
  assert.equal(s.takeDue(due - 3 * D + 120e3).length, 0); // not twice
  assert.deepEqual(s.takeDue(due - 2 * H).map((r) => r.label), ["in 2 hours"]); // an hour late; missed "tomorrow" is skipped
  assert.equal(s.takeDue(due - H).length, 0);
});

test("a deadline added 2 days ahead skips the 3-day reminder", () => {
  const s = new DeadlineStore(sqlite());
  s.add({ chatId: -1, title: "Quiz", due: NOW + 2 * D, now: NOW });
  assert.equal(s.takeDue(NOW + 60e3).length, 0);
  assert.deepEqual(s.takeDue(NOW + D + 60e3).map((r) => r.label), ["tomorrow"]);
});

// The reminders a deadline gets when they're checked every 15 minutes, as the
// cron trigger does: "25 Dec 20:00 in 3 days".
function remindersFor(due, tz = TZ, from = due - 6 * D) {
  const s = new DeadlineStore(sqlite(), tz);
  s.add({ chatId: -1, title: "HW", due, now: due - 9 * D });
  const local = new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const sent = [];
  for (let t = Math.ceil(from / (15 * 60e3)) * 15 * 60e3; t < due; t += 15 * 60e3) {
    for (const r of s.takeDue(t)) sent.push(`${local.format(t).replace(",", "")} ${r.label}`);
  }
  return sent;
}

test("\"tomorrow\" is said on the day before, also for a deadline just before midnight", () => {
  const { due } = parseDeadline("28.12 Game Theory HW4", TZ, NOW); // no time: 23:59
  assert.deepEqual(remindersFor(due), ["25 Dec 20:00 in 3 days", "27 Dec 20:00 tomorrow", "28 Dec 21:00 in 3 hours"]);
  // Any other time of day: at that time, but by 20:00.
  const at = (time) => remindersFor(Date.parse(`2026-12-28T${time}:00+05:00`));
  assert.deepEqual(at("18:00"), ["25 Dec 18:00 in 3 days", "27 Dec 18:00 tomorrow", "28 Dec 15:00 in 3 hours"]);
  assert.deepEqual(at("22:30"), ["25 Dec 20:00 in 3 days", "27 Dec 20:00 tomorrow", "28 Dec 19:30 in 3 hours"]);
  assert.deepEqual(at("00:00"), ["25 Dec 00:00 in 3 days", "27 Dec 00:00 tomorrow", "27 Dec 21:00 in 3 hours"]);
  // By the group's clock, across a clock change and a new year.
  assert.deepEqual(remindersFor(Date.parse("2026-10-26T23:59:00Z"), "Europe/London"),
    ["23 Oct 20:00 in 3 days", "25 Oct 20:00 tomorrow", "26 Oct 21:00 in 3 hours"]);
  assert.deepEqual(remindersFor(Date.parse("2027-01-01T23:59:00+05:00")), ["29 Dec 20:00 in 3 days", "31 Dec 20:00 tomorrow", "1 Jan 21:00 in 3 hours"]);
});

test("a late reminder says what is true when it's sent", () => {
  const due = Date.parse("2026-12-28T23:59:00+05:00");
  const first = (local) => remindersFor(due, TZ, Date.parse(`${local}:00+05:00`))[0];
  assert.equal(first("2026-12-26T00:00"), "26 Dec 00:00 in 2 days");
  assert.equal(first("2026-12-28T00:00"), "28 Dec 00:00 today");
  assert.equal(first("2026-12-28T22:45"), "28 Dec 22:45 in 1 hour");
  assert.equal(first("2026-12-28T23:15"), "28 Dec 23:15 in 44 minutes");
});

test("a reminder Telegram didn't take is sent on the next run, and only that one", async (t) => {
  const obj = new Store({ storage: { sql: sqlite() } });
  const env = {
    BOT_TOKEN: "123456:TEST-token", TIMEZONE: TZ,
    STORE: { idFromName: () => "main", get: () => ({ fetch: (url, init) => obj.fetch(new Request(url, init)) }) },
  };
  const due = Date.now() + 3 * H - 60e3; // the last reminder is due now
  for (const title of ["HW3", "Quiz 6"]) obj.db.add({ chatId: -100, title, due, now: due - 4 * H });
  const sent = [];
  let down = true;
  t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!String(url).endsWith("/sendMessage")) return Response.json({ ok: true, result: { username: "Econ315Bot" } });
    const { text } = JSON.parse(init.body);
    if (down && text.includes("HW3")) return Response.json({ ok: false, description: "Bad Gateway" }, { status: 502 });
    sent.push(/<b>(.+)<\/b> is due (.+)/.exec(text).slice(1));
    return Response.json({ ok: true, result: { message_id: 1 } });
  });
  await worker.scheduled({}, env);
  assert.deepEqual(sent, [["Quiz 6", "in 3 hours"]]);
  await worker.scheduled({}, env); // still down
  assert.equal(sent.length, 1);
  down = false;
  await worker.scheduled({}, env);
  await worker.scheduled({}, env);
  assert.deepEqual(sent, [["Quiz 6", "in 3 hours"], ["HW3", "in 3 hours"]]); // once each
});

test("a reminder that couldn't be sent isn't put back over an edit", () => {
  const s = new DeadlineStore(sqlite());
  const due = NOW + 5 * D;
  const id = s.add({ chatId: -1, title: "HW", due, now: NOW });
  const failed = s.takeDue(due - 3 * D);
  s.editItem(id, { title: "HW", due: due + 7 * D }, due - 3 * D); // an admin moved it meanwhile
  s.remindAgain(failed);
  assert.equal(s.takeDue(due - 3 * D + 60e3).length, 0); // nothing to say until 3 days before the new time
  assert.deepEqual(s.takeDue(due + 4 * D).map((r) => r.label), ["in 3 days"]);
});

test("list and remove are per group", () => {
  const s = new DeadlineStore(sqlite());
  const a = s.add({ chatId: -1, title: "A", due: NOW + 2 * D, now: NOW });
  s.add({ chatId: -1, title: "B", due: NOW + D, now: NOW });
  s.add({ chatId: -2, title: "Other group", due: NOW + D, now: NOW });
  assert.deepEqual(s.upcoming(-1, NOW).map((d) => d.title), ["B", "A"]);
  assert.equal(s.remove(-2, a), null);
  assert.equal(s.remove(-1, a).title, "A");
  assert.deepEqual(s.upcoming(-1, NOW).map((d) => d.title), ["B"]);
});

test("Durable Object wrapper runs store methods", async () => {
  const obj = new Store({ storage: { sql: sqlite() } });
  const call = async (method, ...args) =>
    (await obj.fetch(new Request("https://store/", { method: "POST", body: JSON.stringify({ method, args }) }))).json();
  const id = await call("add", { chatId: -1, title: "HW", due: NOW + D, now: NOW });
  assert.equal((await call("upcoming", -1, NOW))[0].id, id);
  const bad = await obj.fetch(new Request("https://store/", { method: "POST", body: JSON.stringify({ method: "constructor", args: [] }) }));
  assert.equal(bad.status, 400);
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

const forumMsg = (text, extra = {}) => ({
  message_id: 5, message_thread_id: 77, is_topic_message: true,
  chat: { id: -100, type: "supergroup", is_forum: true },
  from: { id: 42, first_name: "Ann" }, text, ...extra,
});

test("admin adds a deadline: announced in the topic, then listed privately", async () => {
  const store = new DeadlineStore(sqlite());
  const opts = { store, tz: TZ, now: NOW };
  const { api, calls } = fakeApi();
  await handleUpdate(api, "Econ315Bot", { message: forumMsg("/deadline 05.12 23:59 Game Theory HW3") }, opts);
  const [, post] = calls.at(-1);
  assert.equal(post.message_thread_id, 77);
  assert.equal(post.ephemeral_message_parameters, undefined); // public
  assert.match(post.text, /Game Theory HW3[\s\S]*Sat 5 Dec, 23:59 \(Tashkent time\)/);

  await handleUpdate(api, "Econ315Bot", { message: forumMsg("/deadlines", { ephemeral_message_id: 3 }) }, opts);
  const [, list] = calls.at(-1);
  assert.deepEqual(list.ephemeral_message_parameters, { receiver_user_id: 42 });
  assert.match(list.text, /Game Theory HW3/);
});

test("non-admins can't add deadlines", async () => {
  const store = new DeadlineStore(sqlite());
  const { api, calls } = fakeApi("member");
  await handleUpdate(api, "Econ315Bot", { message: forumMsg("/deadline 05.12 HW") }, { store, tz: TZ, now: NOW });
  assert.match(calls.find(([m, p]) => m === "sendMessage")[1].text, /Only group admins/);
  assert.equal(store.upcoming(-100, NOW).length, 0);
});

test("/app (and old /calc) link to the mini app", async () => {
  const { api, calls } = fakeApi();
  await handleUpdate(api, "Econ315Bot", { message: forumMsg("/app", { ephemeral_message_id: 3 }) }, { appUrl: "https://x/app/" });
  assert.equal(calls.at(-1)[1].reply_markup.inline_keyboard[0][0].url, "https://t.me/Econ315Bot?startapp");
  await handleUpdate(api, "Econ315Bot", { message: { ...forumMsg("/calc"), chat: { id: 42, type: "private" } } }, { appUrl: "https://x/app/" });
  assert.equal(calls.at(-1)[1].reply_markup.inline_keyboard[0][0].web_app.url, "https://x/app/");
});

test("/materials: a Drive and a syllabus button per course, answered privately", async () => {
  const { api, calls } = fakeApi();
  await handleUpdate(api, "Econ315Bot", { message: forumMsg("/materials", { ephemeral_message_id: 3 }) }, {});
  const [, p] = calls.at(-1);
  assert.deepEqual(p.ephemeral_message_parameters, { receiver_user_id: 42 });
  assert.equal(p.message_thread_id, 77);
  const rows = p.reply_markup.inline_keyboard;
  const courseRows = rows.filter((r) => r[0].text.startsWith("📁"));
  assert.equal(courseRows.length, 5);
  for (const [drive, syl] of courseRows) {
    assert.match(drive.url, /^https:\/\/drive\.google\.com\/drive\/folders\//);
    assert.match(syl.url, /^https:\/\/t\.me\/c\/3803621408\/5\/\d+$/);
  }
  // Game Theory's bonus sheets get their own row
  assert.ok(rows.some((r) => r.length === 2 && r.every((b) => b.text.startsWith("📊 GT bonus"))));
  assert.ok(rows.flat().every((b) => b.url && !/ouid=|authuser=/.test(b.url)));
  assert.equal(new Set(courseRows.map(([d]) => d.url)).size, 5); // no two courses share a folder
});

test("/pin_app: admins post and pin an Open app button in the topic", async () => {
  const { api, calls } = fakeApi();
  await handleUpdate(api, "Econ315Bot", { message: forumMsg("/pin_app") }, {});
  const post = calls.find(([m, p]) => m === "sendMessage" && p.reply_markup)[1];
  assert.equal(post.message_thread_id, 77);
  assert.equal(post.ephemeral_message_parameters, undefined); // visible to everyone
  assert.deepEqual(post.reply_markup.inline_keyboard.flat().map((b) => b.url), [
    "https://t.me/Econ315Bot?startapp",
    "https://t.me/Econ315Bot?startapp=deadlines",
    "https://t.me/Econ315Bot?startapp=materials",
  ]);
  assert.ok(calls.some(([m, p]) => m === "pinChatMessage" && p.message_id === 99));

  const member = fakeApi("member");
  await handleUpdate(member.api, "Econ315Bot", { message: forumMsg("/pin_app") }, {});
  assert.ok(!member.calls.some(([m]) => m === "pinChatMessage"));
  assert.match(member.calls.filter(([m]) => m === "sendMessage").at(-1)[1].text, /Only group admins/);
});

// A message in the "Game Theory" topic: Telegram attaches the topic's first
// message as reply_to_message.
const inTopic = (name, text, extra = {}) =>
  forumMsg(text, { reply_to_message: { message_id: 77, forum_topic_created: { name, icon_color: 0 } }, ...extra });

test("deadlines remember their topic and link to the app", async () => {
  const store = new DeadlineStore(sqlite());
  const opts = { store, tz: TZ, now: NOW };
  const { api, calls } = fakeApi();
  await handleUpdate(api, "Econ315Bot", { message: inTopic("Game Theory", "/deadline 05.12 HW3") }, opts);
  const [, post] = calls.at(-1);
  assert.match(post.text, /New deadline[\s\S]*HW3/);
  assert.deepEqual(post.reply_markup.inline_keyboard, [[{ text: "🗓 All deadlines", url: "https://t.me/Econ315Bot?startapp=deadlines" }]]);
  assert.equal(store.upcoming(-100, NOW)[0].topic, "Game Theory");

  // Renamed topics are picked up from the service message.
  await handleUpdate(api, "Econ315Bot", { message: { message_id: 9, message_thread_id: 77, chat: { id: -100, type: "supergroup", is_forum: true }, forum_topic_edited: { name: "Game Theory (ECON315)" } } }, opts);
  await handleUpdate(api, "Econ315Bot", { message: forumMsg("/deadlines", { ephemeral_message_id: 3 }) }, opts);
  const [, list] = calls.at(-1);
  assert.match(list.text, /<b>HW3<\/b> · Game Theory \(ECON315\)/);
  assert.equal(list.reply_markup.inline_keyboard[0][0].url, "https://t.me/Econ315Bot?startapp=deadlines");

  // A reply to someone else carries no topic name; the known one stays.
  await handleUpdate(api, "Econ315Bot", { message: forumMsg("/deadline 06.12 HW4", { reply_to_message: { message_id: 50, text: "hi" } }) }, opts);
  assert.deepEqual(store.upcoming(-100, NOW).map((d) => d.topic), ["Game Theory (ECON315)", "Game Theory (ECON315)"]);
  // New topics are remembered too.
  await handleUpdate(api, "Econ315Bot", { message: { message_id: 80, message_thread_id: 80, chat: { id: -100, type: "supergroup", is_forum: true }, forum_topic_created: { name: "Econometrics" } } }, opts);
  store.add({ chatId: -100, threadId: 80, title: "PS5", due: NOW + D, now: NOW });
  assert.equal(store.upcoming(-100, NOW)[0].topic, "Econometrics");
});

test("reminders link to the app's deadlines", () => {
  const d = { id: 1, chat_id: -100, thread_id: 7, title: "HW <3>", due: NOW + D, label: "tomorrow" };
  const m = reminderMessage(d, TZ, "Econ315Bot");
  assert.equal(m.message_thread_id, 7);
  assert.match(m.text, /HW &lt;3&gt;<\/b> is due tomorrow/);
  assert.equal(m.reply_markup.inline_keyboard[0][0].url, "https://t.me/Econ315Bot?startapp=deadlines");
  assert.equal(reminderMessage(d, TZ, null).reply_markup, undefined); // username unknown: no button
});

test("/app in a course's topic offers that course; /start and private /deadlines open the app", async () => {
  const { api, calls } = fakeApi();
  await handleUpdate(api, "Econ315Bot", { message: inTopic("💻 Programming 2", "/app", { ephemeral_message_id: 3 }) }, {});
  const rows = calls.at(-1)[1].reply_markup.inline_keyboard;
  assert.deepEqual(rows[0].map((b) => [b.text, b.url]), [
    ["📱 Open app", "https://t.me/Econ315Bot?startapp"],
    ["💻 Programming 2", "https://t.me/Econ315Bot?startapp=cp2"],
  ]);
  await handleUpdate(api, "Econ315Bot", { message: inTopic("Off-topic", "/app", { ephemeral_message_id: 3 }) }, {});
  assert.equal(calls.at(-1)[1].reply_markup.inline_keyboard[0].length, 1);

  const dm = { message_id: 1, chat: { id: 42, type: "private" }, from: { id: 42, first_name: "Ann" } };
  await handleUpdate(api, "Econ315Bot", { message: { ...dm, text: "/start" } }, { appUrl: "https://x/app/" });
  assert.match(calls.at(-1)[1].text, /helper bot/);
  assert.equal(calls.at(-1)[1].reply_markup.inline_keyboard[0][0].web_app.url, "https://x/app/");
  await handleUpdate(api, "Econ315Bot", { message: { ...dm, text: "/deadlines" } }, { appUrl: "https://x/app/" });
  assert.equal(calls.at(-1)[1].reply_markup.inline_keyboard[0][0].web_app.url, "https://x/app/?page=deadlines");
});

test("announcements: listed, never reminded, shown until 2 hours after they start", () => {
  const s = new DeadlineStore(sqlite());
  s.add({ chatId: -1, title: "HW", due: NOW + 4 * D, now: NOW });
  s.add({ chatId: -1, title: "Make-up class", due: NOW + 2 * D, now: NOW, kind: "event" });
  s.add({ chatId: -1, title: "Holiday", due: NOW + 3 * D, now: NOW, kind: "event", allDay: true });
  const list = s.upcoming(-1, NOW);
  assert.deepEqual(list.map((d) => [d.title, d.kind, d.all_day]), [
    ["Make-up class", "event", 0], ["Holiday", "event", 1], ["HW", "deadline", 0]]);
  // Only the deadline is reminded, all the way through.
  const sent = [];
  for (let t = NOW; t < NOW + 5 * D; t += H) sent.push(...s.takeDue(t).map((r) => r.title));
  assert.deepEqual(sent, ["HW", "HW", "HW"]);
  // Still shown while the class is on; the all-day one until its day ends.
  assert.deepEqual(s.upcomingIn([-1], NOW + 2 * D + H).map((d) => d.title), ["Make-up class", "Holiday", "HW"]);
  assert.deepEqual(s.upcomingIn([-1], NOW + 2 * D + 3 * H).map((d) => d.title), ["Holiday", "HW"]);
  assert.deepEqual(s.upcomingIn([-1], NOW + 3 * D + 60e3).map((d) => d.title), ["HW"]);
});

test("an older deadlines table gets the announcement columns", () => {
  const sql = sqlite();
  sql.exec(`CREATE TABLE deadlines (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, thread_id INTEGER,
    title TEXT NOT NULL, due INTEGER NOT NULL, stage INTEGER NOT NULL DEFAULT 0, created_by INTEGER)`);
  sql.exec("INSERT INTO deadlines (chat_id, title, due) VALUES (-1, 'Old HW', ?)", NOW + D);
  const s = new DeadlineStore(sql);
  new DeadlineStore(sql); // and again, on the next start
  assert.deepEqual(s.upcoming(-1, NOW).map((d) => [d.title, d.kind, d.all_day]), [["Old HW", "deadline", 0]]);
});

test("/announce: admins post it in the topic; /deadlines lists it apart; it can be removed", async () => {
  const store = new DeadlineStore(sqlite());
  const opts = { store, tz: TZ, now: NOW };
  const { api, calls } = fakeApi();
  await handleUpdate(api, "Econ315Bot", { message: forumMsg("/announce 05.12 14:00 Make-up class for Game Theory, room 204") }, opts);
  const [, post] = calls.at(-1);
  assert.equal(post.message_thread_id, 77);
  assert.equal(post.ephemeral_message_parameters, undefined); // public
  assert.match(post.text, /^📣 <b>Announcement<\/b>\n<b>Make-up class for Game Theory, room 204<\/b>\n🗓 Sat 5 Dec, 14:00 \(Tashkent time\)/);
  assert.doesNotMatch(post.text, /remind/i);
  await handleUpdate(api, "Econ315Bot", { message: forumMsg("/event 2026-12-07 No classes") }, opts);
  assert.match(calls.at(-1)[1].text, /🗓 Mon 7 Dec · all day/);
  await handleUpdate(api, "Econ315Bot", { message: forumMsg("/deadline 06.12 HW") }, opts);
  const all = store.upcoming(-100, NOW);
  assert.deepEqual(all.map((d) => [d.title, d.kind, d.all_day]), [
    ["Make-up class for Game Theory, room 204", "event", 0], ["HW", "deadline", 0], ["No classes", "event", 1]]);

  await handleUpdate(api, "Econ315Bot", { message: forumMsg("/deadlines", { ephemeral_message_id: 3 }) }, opts);
  const list = calls.at(-1)[1].text;
  assert.match(list, /Upcoming deadlines[\s\S]*HW[\s\S]*📣 <b>Announcements<\/b>[\s\S]*Make-up class[\s\S]*Mon 7 Dec · all day/);

  await handleUpdate(api, "Econ315Bot", { message: forumMsg(`/announce_delete ${all[0].id}`, { ephemeral_message_id: 4 }) }, opts);
  assert.match(calls.at(-1)[1].text, /Removed: <b>Make-up class/);
  assert.equal(store.upcoming(-100, NOW).length, 2);
});

test("/announce: admins only, a usage hint, and not in private chats", async () => {
  const store = new DeadlineStore(sqlite());
  const opts = { store, tz: TZ, now: NOW };
  const member = fakeApi("member");
  await handleUpdate(member.api, "Econ315Bot", { message: forumMsg("/announce 05.12 Class") }, opts);
  assert.match(member.calls.find(([m]) => m === "sendMessage")[1].text, /Only group admins can post announcements/);
  const admin = fakeApi();
  await handleUpdate(admin.api, "Econ315Bot", { message: forumMsg("/announce tomorrow class", { ephemeral_message_id: 3 }) }, opts);
  assert.match(admin.calls.at(-1)[1].text, /Usage: \/announce date \[time\] text/);
  await handleUpdate(admin.api, "Econ315Bot", { message: forumMsg("/announce 05.12", { ephemeral_message_id: 3 }) }, opts);
  assert.match(admin.calls.at(-1)[1].text, /Add the text after the date/);
  const dm = fakeApi();
  await handleUpdate(dm.api, "Econ315Bot", { message: { message_id: 1, chat: { id: 42, type: "private" }, from: { id: 42 }, text: "/announce 05.12 X" } }, opts);
  assert.match(dm.calls.at(-1)[1].text, /Post announcements in the group/);
  assert.equal(store.upcoming(-100, NOW).length, 0);
});

test("usage hints: examples and date formats in <code>, so they copy and aren't links", async () => {
  const store = new DeadlineStore(sqlite());
  const { api, calls } = fakeApi();
  await handleUpdate(api, "Econ315Bot", { message: forumMsg("/announce", { ephemeral_message_id: 3 }) }, { store, tz: TZ, now: NOW });
  const text = calls.at(-1)[1].text;
  assert.match(text, /^⚠️ Usage: \/announce date \[time\] text\n/);
  assert.match(text, /\n<code>\/announce 20\.12 14:00 Make-up class for Game Theory, room 204<\/code>\n/);
  assert.match(text, /Date: <code>DD\.MM<\/code>, <code>DD\.MM\.YYYY<\/code> or <code>YYYY-MM-DD<\/code>\./);
});

test("the bot remembers its post about a new announcement", async () => {
  const store = new DeadlineStore(sqlite());
  const { api } = fakeApi();
  await handleUpdate(api, "Econ315Bot", { message: forumMsg("/announce 05.12 14:00 Class") }, { store, tz: TZ, now: NOW });
  assert.equal(store.upcoming(-100, NOW)[0].post_id, 99);
});

test("admins edit an announcement in the app: post updated, topic told of the new time", async () => {
  const store = new DeadlineStore(sqlite());
  const id = store.add({ chatId: -100, threadId: 77, title: "Make-up class", due: Date.parse("2026-12-05T09:00:00Z"), now: NOW, kind: "event" });
  store.setPost(id, 55);
  const { api, calls } = fakeApi();
  const ctx = { api, store, tz: TZ, userId: 42, username: "Econ315Bot", now: NOW, isGroupAdmin: async (chat, user) => chat === -100 && user === 42 };

  // Only the text: the post changes, nobody is told.
  let out = await editItem({ id, title: "Make-up class, room 204", date: "2026-12-05", time: "14:00" }, ctx);
  assert.deepEqual(out, { status: 200, body: { ok: true } });
  assert.deepEqual(calls.map(([m]) => m), ["editMessageText"]);
  assert.equal(calls[0][1].message_id, 55);
  assert.match(calls[0][1].text, /Make-up class, room 204<\/b>\n🗓 Sat 5 Dec, 14:00/);

  // A new day, all day: the topic hears about it.
  calls.length = 0;
  out = await editItem({ id, title: "Make-up class, room 204", date: "2026-12-06", time: "" }, ctx);
  assert.equal(out.status, 200);
  const [, note] = calls.find(([m]) => m === "sendMessage");
  assert.equal(note.message_thread_id, 77);
  assert.match(note.text, /^✏️ <b>New time<\/b>\n<b>Make-up class, room 204<\/b>\n🗓 Sun 6 Dec · all day\n<i>was Sat 5 Dec, 14:00 \(Tashkent time\)<\/i>$/);
  const row = store.item(id);
  assert.deepEqual([row.title, row.all_day, row.due], ["Make-up class, room 204", 1, Date.parse("2026-12-06T18:59:00Z")]);

  // Deleted: the post is struck through and the topic told.
  calls.length = 0;
  out = await editItem({ id, remove: true }, ctx);
  assert.equal(out.status, 200);
  assert.equal(store.item(id), null);
  assert.match(calls.find(([m]) => m === "editMessageText")[1].text, /^🗑 <s>Make-up class, room 204<\/s>\n<i>Cancelled<\/i>$/);
  assert.match(calls.find(([m]) => m === "sendMessage")[1].text, /^🗑 <b>Cancelled<\/b>\n<b>Make-up class, room 204<\/b>\n<i>was Sun 6 Dec · all day<\/i>$/);
  assert.equal((await editItem({ id, remove: true }, ctx)).status, 404);
});

test("editing a deadline restarts its reminders; checks on who and what", async () => {
  const store = new DeadlineStore(sqlite());
  const id = store.add({ chatId: -100, title: "HW", due: NOW + 2 * D, now: NOW }); // the 3-day reminder is skipped
  const { api, calls } = fakeApi();
  const ctx = { api, store, tz: TZ, userId: 42, username: null, now: NOW, isGroupAdmin: async () => true };
  assert.equal((await editItem({ id, title: "HW", date: "2026-12-04", time: "" }, ctx)).status, 200); // 23:59, 10 days ahead
  assert.equal(store.item(id).due, Date.parse("2026-12-04T18:59:00Z"));
  assert.deepEqual(store.takeDue(Date.parse("2026-12-01T15:00:00Z")).map((r) => r.label), ["in 3 days"]); // 20:00, 3 days before
  assert.match(calls.find(([m]) => m === "sendMessage")[1].text, /^✏️ <b>New deadline time<\/b>/);
  assert.ok(!calls.some(([m]) => m === "editMessageText")); // no post known

  const bad = async (body, status, re) => {
    const out = await editItem(body, ctx);
    assert.equal(out.status, status, JSON.stringify(body));
    assert.match(out.body.error, re);
  };
  await bad({ id, title: "HW", date: "2026-11-20", time: "10:00" }, 400, /already in the past/);
  await bad({ id, title: "", date: "2026-12-04", time: "10:00" }, 400, /Add a title/);
  await bad({ id, title: "HW", date: "2026-02-31", time: "10:00" }, 400, /doesn't exist/);
  await bad({ id, title: "HW", date: "tomorrow", time: "10:00" }, 400, /Pick a date/);
  await bad({ id, title: "HW", date: "2026-12-04" }, 400, /Pick a date/);
  await bad({ id: 999, title: "HW", date: "2026-12-04", time: "" }, 404, /isn't there/);
  const notAdmin = await editItem({ id, remove: true }, { ...ctx, isGroupAdmin: async () => false });
  assert.equal(notAdmin.status, 403);
  assert.match(notAdmin.body.error, /Only admins of its group/);
  assert.ok(store.item(id));
});
