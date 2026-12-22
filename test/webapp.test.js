import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import worker, { Store } from "../src/index.js";
import { DeadlineStore } from "../src/store.js";
import { appDataForUser, deadlinesForUser, topicLink, validateInitData } from "../src/webapp.js";

const TOKEN = "123456:TEST-token";
const NOW = Date.parse("2026-11-25T10:00:00Z");

// Sign init data the way Telegram does.
function sign(fields, token = TOKEN) {
  const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  const hash = createHmac("sha256", secret).update(check).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}
const fields = (extra = {}) => ({
  auth_date: String(Math.floor(NOW / 1000) - 60),
  query_id: "AAE",
  user: JSON.stringify({ id: 42, first_name: "Ann" }),
  ...extra,
});

test("accepts Telegram-signed init data", async () => {
  const user = await validateInitData(sign(fields()), TOKEN, { now: NOW });
  assert.equal(user.id, 42);
});

test("rejects tampered, foreign, expired or missing init data", async () => {
  const forged = sign(fields()).replace("%22id%22%3A42", "%22id%22%3A43");
  assert.equal(await validateInitData(forged, TOKEN, { now: NOW }), null);
  assert.equal(await validateInitData(sign(fields(), "999:other-bot"), TOKEN, { now: NOW }), null);
  const old = sign(fields({ auth_date: String(Math.floor(NOW / 1000) - 2 * 86400) }));
  assert.equal(await validateInitData(old, TOKEN, { now: NOW }), null);
  assert.equal(await validateInitData("", TOKEN, { now: NOW }), null);
  assert.equal(await validateInitData("user=%7B%7D", TOKEN, { now: NOW }), null);
});

test("only deadlines from groups the user is in", async () => {
  const db = new DatabaseSync(":memory:");
  const store = new DeadlineStore({ exec: (q, ...p) => { const r = db.prepare(q).all(...p); return { toArray: () => r }; } });
  store.add({ chatId: -1001, threadId: 7, title: "Our HW", due: NOW + 86400e3, now: NOW });
  store.setTopic(-1001, 7, "Game Theory");
  store.add({ chatId: -1002, title: "Other group's exam", due: NOW + 86400e3, now: NOW });
  store.add({ chatId: -1001, title: "Past", due: NOW - 60e3, now: NOW - 86400e3 });
  const api = async (method, p) => ({ status: p.chat_id === -1001 ? "member" : "left" });
  const list = await deadlinesForUser(api, store, 42, NOW);
  assert.deepEqual(list.map((d) => d.title), ["Our HW"]);
  assert.equal(list[0].link, "https://t.me/c/1/7");
  assert.equal(list[0].topic, "Game Theory");
  assert.equal(topicLink(-1003803621408, null), "https://t.me/c/3803621408");
});

test("membership is asked only about groups, and the Hero tab is for everyone (no flag)", async () => {
  const db = new DatabaseSync(":memory:");
  const store = new DeadlineStore({ exec: (q, ...p) => { const r = db.prepare(q).all(...p); return { toArray: () => r }; } });
  store.setTopic(-1001, 7, "Game Theory"); // the bot knows the group only from a topic: no deadlines, no sheets
  store.setTopic(5005, 2, "Notes"); // a private chat: never asked about
  const statuses = { 101: "creator", 102: "administrator", 103: "member", 104: "left" };
  const asked = [];
  const api = async (method, p) => { asked.push(p.chat_id); return { status: statuses[p.user_id] }; };
  for (const userId of [101, 102, 103, 104]) assert.equal("hero" in await appDataForUser(api, store, userId, { now: NOW }), false);
  assert.ok(asked.every((id) => id === -1001));
});

test("another group's admins and deadlines don't reach the class", async (t) => {
  const CLASS = -1001, OTHER = -1002, STUDENT = 42, ADMIN = 7, STRANGER = 666;
  const members = { [CLASS]: { [STUDENT]: "member", [ADMIN]: "administrator" }, [OTHER]: { [STRANGER]: "creator" } };
  const db = new DatabaseSync(":memory:");
  const obj = new Store({ storage: { sql: { exec: (q, ...p) => { const r = db.prepare(q).all(...p); return { toArray: () => r }; } } } });
  const env = {
    BOT_TOKEN: TOKEN, TIMEZONE: "Asia/Tashkent",
    STORE: { idFromName: () => "main", get: () => ({ fetch: (url, init) => obj.fetch(new Request(url, init)) }) },
  };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { chat_id, user_id } = JSON.parse(init.body);
    const result = String(url).endsWith("/getChatMember") ? { status: members[chat_id][user_id] ?? "left" } : { username: "Econ315Bot" };
    return Response.json({ ok: true, result });
  });
  const call = (id, path, body) => worker.fetch(new Request(`https://x.workers.dev${path}`, {
    method: body ? "POST" : "GET", body: body && JSON.stringify(body),
    headers: { "X-Telegram-Init-Data": sign({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id }) }) },
  }), env);
  const app = async (id) => (await call(id, "/api/deadlines")).json();
  const label = (id, part) => call(id, "/api/mark-part", { course: "mgt", lesson: "Lecture № 27", part });

  const ours = obj.db.add({ chatId: CLASS, title: "Our HW", due: Date.now() + 5 * 86400e3 });
  for (let i = 0; i < 150; i++) obj.db.add({ chatId: OTHER, title: `Theirs ${i}`, due: Date.now() + 86400e3 });
  assert.equal((await label(ADMIN, "participation")).status, 200);
  assert.equal((await label(STRANGER, "midterm")).status, 200); // for their own group
  assert.equal((await label(STUDENT, "midterm")).status, 403);
  assert.equal((await call(STRANGER, "/api/item", { id: ours, remove: true })).status, 403);

  let data = await app(STUDENT);
  assert.deepEqual(data.deadlines.map((d) => d.title), ["Our HW"]);
  assert.deepEqual(data.markParts, [{ course: "mgt", lesson: "lecture № 27", part: "participation" }]);
  assert.equal(data.admin, false);
  data = await app(STRANGER);
  assert.ok(data.deadlines.length > 0 && data.deadlines.every((d) => d.title.startsWith("Theirs")));
  assert.deepEqual(data.markParts, [{ course: "mgt", lesson: "lecture № 27", part: "midterm" }]);

  // Someone in both groups: a very long list in one doesn't push out the other's.
  members[OTHER][STUDENT] = "member";
  assert.equal((await app(STUDENT)).deadlines.at(-1).title, "Our HW");
});

test("what Hero's marks count as is kept for each group", () => {
  const db = new DatabaseSync(":memory:");
  const s = new DeadlineStore({ exec: (q, ...p) => { const r = db.prepare(q).all(...p); return { toArray: () => r }; } });
  const lab = (part) => [{ course: "cp2", lesson: "lab 2", part }];
  s.setMarkPart([-1], "cp2", "lab 2", "quiz", 7, NOW);
  assert.deepEqual(s.markParts([-1]), lab("quiz"));
  assert.deepEqual([s.markParts([-2]), s.markParts([])], [[], []]);
  s.setMarkPart([-2], "cp2", "lab 2", "none", 8, NOW + 1);
  assert.deepEqual(s.markParts([-1]), lab("quiz"));
  assert.deepEqual(s.markParts([-1, -2]), lab("none")); // in both groups: the latest choice
  s.setMarkPart([-1], "cp2", "lab 2", null, 7, NOW + 2); // back to automatic
  assert.deepEqual(s.markParts([-1, -2]), []);
  assert.deepEqual(s.markParts([-2]), lab("none"));
});

test("choices made before they were kept by group carry over to each group, once", () => {
  const db = new DatabaseSync(":memory:");
  const sql = { exec: (q, ...p) => { const r = db.prepare(q).all(...p); return { toArray: () => r }; } };
  sql.exec("CREATE TABLE mark_parts (course TEXT NOT NULL, lesson TEXT NOT NULL, part TEXT NOT NULL, set_by INTEGER, set_at INTEGER, PRIMARY KEY (course, lesson))");
  sql.exec("INSERT INTO mark_parts VALUES ('mgt', 'lecture № 27', 'participation', 7, 1)");
  sql.exec("CREATE TABLE topics (chat_id INTEGER NOT NULL, thread_id INTEGER NOT NULL, name TEXT NOT NULL, PRIMARY KEY (chat_id, thread_id))");
  sql.exec("INSERT INTO topics VALUES (-1, 14, 'Management'), (-2, 3, 'Notes')");
  const s = new DeadlineStore(sql);
  for (const chat of [-1, -2]) assert.deepEqual(s.markParts([chat]), [{ course: "mgt", lesson: "lecture № 27", part: "participation" }]);
  s.setTopic(-3, 1, "A group added later");
  s.setMarkPart([-1], "mgt", "lecture № 27", null);
  const next = new DeadlineStore(sql); // the next start
  assert.deepEqual([next.markParts([-1]), next.markParts([-3])], [[], []]);
});

test("/api/deadlines refuses requests without valid init data", async () => {
  const res = await worker.fetch(new Request("https://x.workers.dev/api/deadlines"), { BOT_TOKEN: TOKEN });
  assert.equal(res.status, 401);
});

test("announcements come apart from deadlines, with allDay", async () => {
  const db = new DatabaseSync(":memory:");
  const store = new DeadlineStore({ exec: (q, ...p) => { const r = db.prepare(q).all(...p); return { toArray: () => r }; } });
  store.add({ chatId: -1001, threadId: 7, title: "HW", due: NOW + 2 * 86400e3, now: NOW });
  store.add({ chatId: -1001, threadId: 7, title: "Guest lecture", due: NOW + 86400e3, now: NOW, kind: "event" });
  store.add({ chatId: -1001, title: "No classes", due: NOW + 3 * 86400e3, now: NOW, kind: "event", allDay: true });
  store.add({ chatId: -1002, title: "Other group's class", due: NOW + 86400e3, now: NOW, kind: "event" });
  const api = async (method, p) => ({ status: p.chat_id === -1001 ? "member" : "left" });
  const data = await appDataForUser(api, store, 42, { now: NOW });
  assert.deepEqual(data.deadlines.map((d) => d.title), ["HW"]);
  assert.deepEqual(data.announcements.map((a) => [a.title, a.allDay, a.link]), [
    ["Guest lecture", false, "https://t.me/c/1/7"], ["No classes", true, "https://t.me/c/1"]]);
});
