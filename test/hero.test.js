// Hero client (public/hero.js) against a fake Hero API. The shapes follow
// Hero's own web app; all values are made up.
import { test } from "node:test";
import assert from "node:assert/strict";

import { HERO_API, HeroError, dataLayout, heroAttendance, heroLogin, pickSemester, readAttendance } from "../public/hero.js";

const NOW = Date.parse("2026-12-17T10:00:00Z");
const sec = (iso) => Date.parse(iso) / 1000;

// A fake fetch: `routes` maps a path (without ?lang=en) to [status, body].
function fakeHero(routes) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, ...init, body: init.body ? JSON.parse(init.body) : undefined });
    const u = new URL(url);
    assert.equal(u.searchParams.get("lang"), "en");
    u.searchParams.delete("lang");
    const key = u.pathname.replace("/v1", "") + (u.search || "");
    const route = routes[key];
    if (!route) return new Response("not found", { status: 404 });
    if (route instanceof Error) throw route;
    const [status, body] = route;
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };
  return { fetchFn, calls };
}

const SEMESTERS = [
  { id: 11, semester_id: 501, semesters_semester_id: 7, semester_name: "Spring 2026", status: 3, current: 0, begin_date: sec("2026-01-20"), end_date: sec("2026-06-01") },
  { id: 12, semester_id: 502, semesters_semester_id: 8, semester_name: "Fall 2026", status: 2, current: 1, begin_date: sec("2026-09-01"), end_date: sec("2027-01-20") },
  { id: 13, semester_id: 503, semesters_semester_id: 9, semester_name: "Hidden", status: 4, current: 0, begin_date: sec("2027-02-01"), end_date: sec("2027-06-01") },
];
const admit = (all, noReason, leftAll, leftNoReason, extra = {}) => ({
  absence_count_all: String(all), absence_count_no_reason: String(noReason),
  avaibale_count_all: String(leftAll), avaibale_count_no_reason: String(leftNoReason),
  lessons_count: "20", extend_absence: "1", subject_id: "1", ...extra,
});
const GRADEBOOK = {
  calendar_ratings: [], load_controls: [], settings: { extend_limit_absence: "0" },
  resultSubjects: {
    9001: { admit: admit(1, 0, 7, 8), subject: { name: "Physical Education" }, events: [] },
    9002: { admit: admit(2, 1, 6, 7), subject: { name: "Game Theory for Economics", code: "ECON315" }, events: [] },
    9003: { admit: admit(0, 0, 8, 8), subject: { name: "Game Theory", code: "MATH303" }, events: [] },
    9004: { admit: admit(5, 3, 0, 2), subject: { name: "Principles of Management" }, events: [] },
  },
};

test("login sends email and pass straight to Hero and returns the token", async () => {
  const { fetchFn, calls } = fakeHero({ "/users/login": [200, { token: "tok-123" }] });
  assert.equal(await heroLogin(" student@example.com ", "secret", fetchFn), "tok-123");
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith(`${HERO_API}/users/login?`));
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(calls[0].body, { email: "student@example.com", pass: "secret" });
  assert.equal(calls[0].headers.Authorization, undefined);
});

test("login errors say what went wrong", async () => {
  const kind = async (route) => {
    try {
      await heroLogin("a@example.com", "x", fakeHero({ "/users/login": route }).fetchFn);
    } catch (e) {
      assert.ok(e instanceof HeroError);
      return [e.kind, e.message];
    }
    return null;
  };
  // Hero's real answer to a wrong password (Russian, from its API).
  assert.deepEqual(await kind([400, [{ field: "email", message: "Введен неверный логин или пароль.  Повторите попытку." }]]),
    ["login", "Wrong email or password."]);
  assert.equal((await kind([400, [{ field: "clientToken", message: "Ошибка Recaptcha" }]]))[0], "captcha");
  assert.equal((await kind([400, [{ field: "clientToken", message: "Необходимо заполнить поле." }]]))[0], "captcha");
  assert.equal((await kind([200, { confirm_phone_token: "c", phone_number: "+998" }]))[0], "phone");
  assert.equal((await kind([503, "down"]))[0], "server");
  assert.equal((await kind(new TypeError("Failed to fetch")))[0], "network");
  assert.deepEqual(await kind([403, { message: "Your account is blocked." }]), ["error", "Your account is blocked."]);
});

test("pickSemester: current first, then the one going on, then the latest", () => {
  assert.equal(pickSemester(SEMESTERS, NOW).semester_id, 502);
  const noFlag = SEMESTERS.map((s) => ({ ...s, current: 0 }));
  assert.equal(pickSemester(noFlag, NOW).semester_id, 502);
  assert.equal(pickSemester(noFlag, Date.parse("2026-07-01")).semester_id, 502); // between: latest start
  assert.equal(pickSemester([], NOW), null);
  assert.throws(() => pickSemester({ items: [] }, NOW), (e) => e.kind === "format");
});

test("readAttendance counts absences the way Hero does and matches our courses", () => {
  const list = readAttendance(GRADEBOOK);
  assert.deepEqual(list.map((s) => [s.name, s.course, s.used, s.unexcused, s.left]), [
    ["Game Theory for Economics", "gt", 2, 1, 6],
    ["Principles of Management", "mgt", 5, 3, 0],
    ["Game Theory", null, 0, 0, 8], // MATH303 is not our ECON315
    ["Physical Education", null, 1, 0, 7],
  ]);
  // When the semester counts only unexcused absences (and the subject says so).
  const strict = structuredClone(GRADEBOOK);
  strict.settings.extend_limit_absence = "1";
  strict.resultSubjects[9004].admit.extend_absence = "0";
  assert.equal(readAttendance(strict).find((s) => s.course === "mgt").left, 2);
  assert.throws(() => readAttendance({ data: [] }), (e) => e.kind === "format");
});

test("heroAttendance asks for the current semester's gradebook with the token", async () => {
  const { fetchFn, calls } = fakeHero({
    "/gradebook/semesters-list": [200, SEMESTERS],
    "/gradebook/gradebook-data?semester_id=502": [200, GRADEBOOK],
  });
  const att = await heroAttendance("tok-123", { fetchFn, now: NOW });
  assert.equal(att.semester, "Fall 2026");
  assert.equal(att.subjects.length, 4);
  assert.equal(att.at, NOW);
  assert.ok(att.raw.semesters && att.raw.gradebook);
  assert.ok(calls.every((c) => c.headers.Authorization === "Bearer tok-123" && c.method === "GET"));
});

test("an expired login and an unknown format are reported", async () => {
  const expired = fakeHero({ "/gradebook/semesters-list": [401, { message: "Unauthorized" }] });
  await assert.rejects(heroAttendance("old", { fetchFn: expired.fetchFn, now: NOW }), (e) => e.kind === "expired");
  const odd = fakeHero({
    "/gradebook/semesters-list": [200, SEMESTERS],
    "/gradebook/gradebook-data?semester_id=502": [200, { subjects: [] }],
  });
  await assert.rejects(heroAttendance("tok", { fetchFn: odd.fetchFn, now: NOW }), (e) => e.kind === "format" && Array.isArray(e.raw.gradebook.subjects));
});

test("dataLayout keeps the shape and hides every value", () => {
  const layout = dataLayout({ semesters: SEMESTERS, gradebook: GRADEBOOK });
  const text = JSON.stringify(layout);
  for (const secret of ["Fall 2026", "Game Theory", "ECON315", "502", "tok"]) assert.ok(!text.includes(secret), secret);
  assert.equal(layout.semesters[0].semester_name, "text");
  assert.equal(layout.semesters[0].current, "number");
  assert.equal(layout.semesters[1], "…and 2 more");
  assert.deepEqual(Object.keys(layout.gradebook.resultSubjects), ["<id>", "…"]);
  assert.equal(layout.gradebook.resultSubjects["<id>"].admit.absence_count_all, "number as text");
  assert.equal(layout.gradebook.resultSubjects["<id>"].subject.name, "text");
  assert.deepEqual(layout.gradebook.calendar_ratings, []);
  assert.deepEqual(dataLayout({ a: true, b: null, c: "" }), { a: "boolean", b: null, c: "" });
  // Keys that aren't field names can hold data (dates, names): hidden too.
  const keyed = dataLayout({ total: 3, "2026-09-01": { mark: "A" }, "Jane Doe": { mark: "B" } });
  assert.deepEqual(keyed, { total: "number", "<key>": { mark: "text" }, "…": "2 entries" });
  assert.deepEqual(dataLayout({ 77: { x: 1 } }), { "<id>": { x: "number" } });
});
