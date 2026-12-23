// Class app: predicted grades, the final you need, GPA, deadlines, your exam
// rooms and course materials. Scores are calculated on the student's device
// and saved there and, unless they turn it off, in their Telegram cloud storage
// (the same on their phone and computer; the bot's server can't read it). So is
// the student ID, which is sent only to look up their rows in the sheets linked
// in their class groups.

import { PASS, fmt, shortNeed, shortTotal } from "/calc.js";
import { countdown, dayKey, daysUntil, timeLeft } from "/countdown.js";
import { COURSES, GRADES, TERM, courseFor, courseTotal, finalNeeded, gpa, letterFor, planFinals } from "/courses.js";
import {
  ATTENDANCE, HeroError, absenceLevel, admissionOf, creditLookup, currentSemester, dataLayout, examNeeded, gpaItems, gpaMark, gpaOf, heroCredits,
  heroAttend, heroGradebook, isLabelled, overallWith, lessonKey, lessonPart, heroLogin, heroProfile, heroScores, heroSemesters, heroSubjectInfo, holdEarlyFinal, isAttendanceQr, isPassFail, SCAN_STATUS, passNeeded, passedOf, semesterOpen,
  termOf,
} from "/hero.js";
import { OFF_KEY, joinState, metaKey, partKeys, readMeta, splitState } from "/sync.js";

// ---- Telegram ---------------------------------------------------------------
const tg = window.Telegram?.WebApp;
const inTg = document.documentElement.hasAttribute("data-tg"); // set in index.html
const can = (version) => inTg && !!tg.isVersionAtLeast?.(version);
const attempt = (fn) => {
  try {
    return fn();
  } catch {
    return undefined; // not available in this Telegram version
  }
};
const haptic = {
  select: () => can("6.1") && attempt(() => tg.HapticFeedback.selectionChanged()),
  tap: () => can("6.1") && attempt(() => tg.HapticFeedback.impactOccurred("light")),
  done: () => can("6.1") && attempt(() => tg.HapticFeedback.notificationOccurred("success")),
  warn: () => can("6.1") && attempt(() => tg.HapticFeedback.notificationOccurred("error")),
};

// ---- saved scores (this device, and Telegram's cloud: see below) -----------------
const KEY = "grades-v2";
const blank = () => ({ values: {}, final: 70 });
let state;

const score = (v) => (typeof v === "number" && v >= 0 && v <= 100 ? v : null);
const SID_RE = /^\d{4,10}$/;
const PLAN_TARGETS = [4.5, 4.25, 4, 3.75, 3.5, 3.25, 3, 2.75, 2.5, 2];
const normGroup = (g) => String(g ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);

// Takes saved data (possibly from an older version) and keeps only valid scores.
function adopt(saved = {}) {
  state = { ungraded: 100, courses: {}, savedAt: 0, ...saved };
  delete state.tab; // older versions remembered the open tab
  if (state.ungraded !== 0) state.ungraded = 100;
  if (!state.courses || typeof state.courses !== "object") state.courses = {};
  // Student ID and group, for exam rooms (see "Just for you" on the Deadlines tab).
  state.sid = SID_RE.test(String(state.sid ?? "")) ? String(state.sid) : null;
  // The GPA picked in the finals planner.
  state.planTarget = PLAN_TARGETS.includes(state.planTarget) ? state.planTarget : null;
  // The ID Hero gave (see adoptHeroProfile): filled in once, so clearing it sticks.
  state.heroSid = SID_RE.test(String(state.heroSid ?? "")) ? String(state.heroSid) : null;
  state.group = typeof state.group === "string" && normGroup(state.group) === state.group && state.group ? state.group : null;
  // Courses opened on the Materials tab (all closed at first).
  state.open = Array.isArray(state.open) ? state.open.filter((id) => COURSES.some((c) => c.id === id)) : [];
  for (const c of COURSES) {
    const old = state.courses[c.id] ?? {};
    const values = {};
    for (const p of c.parts) {
      const v = old.values?.[p.key];
      if (p.count) values[p.key] = Array.from({ length: p.count }, (_, i) => score(Array.isArray(v) ? v[i] : null));
      else values[p.key] = score(v);
    }
    state.courses[c.id] = { values, final: score(old.final) ?? 70 };
  }
}

function loadLocal() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "null");
    if (saved) return saved;
    const old = JSON.parse(localStorage.getItem("scores") || "null"); // the first version of the app
    if (old) return { courses: { gt: { values: { midterm: old.midterm, bonus: old.bonus }, final: old.final } } };
  } catch {}
  return undefined;
}
adopt(loadLocal());

// Telegram's DeviceStorage (Bot API 9.0) keeps a copy on the device that
// survives Telegram clearing its web cache. It never leaves the device either.
const device = can("9.0") ? tg.DeviceStorage : null;
let backupTimer, pendingBackup;
const flushBackup = () => {
  clearTimeout(backupTimer);
  if (device && pendingBackup) attempt(() => device.setItem(KEY, pendingBackup));
  pendingBackup = null;
};

// Writes the state on this device: the browser's storage and DeviceStorage.
function keep() {
  const json = JSON.stringify(state);
  try {
    localStorage.setItem(KEY, json);
  } catch {}
  if (!device) return;
  pendingBackup = json;
  clearTimeout(backupTimer);
  backupTimer = setTimeout(flushBackup, 400);
}

function save() {
  state.savedAt = Date.now();
  keep();
  queueUpload();
}
addEventListener("pagehide", () => {
  flushBackup();
  if (sync.timer) pushCloud();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    flushBackup();
    if (sync.timer) pushCloud();
  } else if (sync.ready && Date.now() - sync.pulledAt > 10e3) pullCloud();
});

// Takes saved data that is newer than what's here (from DeviceStorage or the
// cloud) and shows it.
function adoptSaved(saved) {
  const who = `${state.sid}|${state.group}`;
  adopt(saved);
  keep();
  if (`${state.sid}|${state.group}` !== who) refreshData();
  else render({ animate: false });
}

// If the WebView's own storage was wiped, restore the newer copy.
function restoreFromDevice() {
  attempt(() => device.getItem(KEY, (err, value) => {
    if (err || !value) return;
    try {
      const saved = JSON.parse(value);
      if ((saved.savedAt ?? 0) > (state.savedAt ?? 0)) adoptSaved(saved);
    } catch {}
  }));
}

// ---- the same scores on the phone and computer ------------------------------------
// Telegram's CloudStorage (Bot API 6.9) keeps a copy for this Telegram user
// and this bot only, on Telegram's servers; the bot's server can't read it.
// The newest save wins. Hero's login and what's read from Hero stay on each
// device; only the scores that filled in the boxes are in the copy. Syncing can
// be turned off, which removes the copy (see sync.js).
const cloud = can("6.9") ? tg.CloudStorage ?? null : null;
const sync = { on: !!cloud, ready: false, read: null, timer: null, pulledAt: 0 }; // read: done once the copy was read

const cloudCall = (method, ...args) => new Promise((resolve) => {
  const timeout = setTimeout(() => resolve(null), 6000);
  try {
    cloud[method](...args, (err, value) => {
      clearTimeout(timeout);
      resolve(err ? null : value ?? true);
    });
  } catch {
    clearTimeout(timeout);
    resolve(null);
  }
});

// Reads the cloud copy: takes it when it's newer, or sends ours when ours is.
// True when ours is newer (before the first read is done, nothing is sent).
async function pullCloud() {
  if (!cloud) return;
  sync.pulledAt = Date.now();
  const got = await cloudCall("getItems", [OFF_KEY, metaKey(KEY)]);
  if (!got) return;
  const on = got[OFF_KEY] !== "off";
  if (on !== sync.on) {
    sync.on = on;
    paintSyncFoot();
  }
  if (!on) return;
  const meta = readMeta(got[metaKey(KEY)]);
  const mine = state.savedAt ?? 0;
  if (meta && meta.at > mine) {
    const parts = await cloudCall("getItems", partKeys(KEY, meta.n));
    const saved = parts && joinState(KEY, meta, parts);
    if (saved && saved.savedAt > (state.savedAt ?? 0)) return void adoptSaved(saved);
  }
  if (!mine || (meta && meta.at >= mine)) return false;
  queueUpload(0);
  return true;
}

function queueUpload(delay = 1500) {
  if (!cloud || !sync.on || !sync.ready) return;
  clearTimeout(sync.timer);
  sync.timer = setTimeout(pushCloud, delay);
}

// Sends the state: its parts first, then the part that says how many there are.
function pushCloud() {
  clearTimeout(sync.timer);
  sync.timer = null;
  if (!cloud || !sync.on) return Promise.resolve();
  const items = splitState(KEY, JSON.stringify(state), state.savedAt ?? 0);
  if (!items) return Promise.resolve();
  return Promise.all(items.map(([k, v]) => cloudCall("setItem", k, v)));
}

async function setSync(on) {
  haptic.select();
  sync.on = on;
  paintSyncFoot();
  if (on) {
    await cloudCall("removeItem", OFF_KEY);
    await pushCloud();
  } else {
    clearTimeout(sync.timer);
    sync.timer = null;
    await cloudCall("setItem", OFF_KEY, "off");
    const keys = await cloudCall("getKeys");
    const ours = Array.isArray(keys) ? keys.filter((k) => k.startsWith(`${KEY}-`)) : [metaKey(KEY), ...partKeys(KEY, 3)];
    if (ours.length) await cloudCall("removeItems", ours);
  }
}

const savedHere = () => (cloud && sync.on ? "Saved in your Telegram" : "Saved on this phone");
const syncFoot = () => !cloud
  ? `<p class="foot">${icon("lock")} Your scores are saved only on this device.</p>`
  : sync.on
    ? `<p class="foot sync-foot">${icon("lock")} Your scores are saved on this device and in your Telegram, so they're the same on your phone and computer.
        <button class="link-btn" data-action="sync-off">Keep them only on this device</button></p>`
    : `<p class="foot sync-foot">${icon("lock")} Your scores are saved only on this device.
        <button class="link-btn" data-action="sync-on">Sync with your phone and computer</button></p>`;
function paintSyncFoot() {
  const box = $("#sync-foot");
  if (box) box.innerHTML = syncFoot();
}

// ---- helpers ------------------------------------------------------------------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (t) => String(t).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const show = (v) => (v === null || v === undefined ? "" : v);
const filled = (v) => v !== null && v !== undefined;
const DAY = 864e5;
// Fills a box, unless it already shows the same: open lists in it stay open,
// and a tap on it isn't lost.
const painted = new WeakMap();
function put(box, html) {
  if (!box || painted.get(box) === html) return;
  painted.set(box, html);
  box.innerHTML = html;
}

const ICONS = {
  cap: '<path d="M22 9 12 4 2 9l10 5 10-5Z"/><path d="M6 11.2V16c1.8 1.5 3.8 2.2 6 2.2s4.2-.7 6-2.2v-4.8"/><path d="M22 9v5.5"/>',
  calendar: '<rect x="3" y="4.5" width="18" height="16.5" rx="3"/><path d="M8 2.5v4M16 2.5v4M3 10h18"/>',
  book: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>',
  folder: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.5h7.5A2.5 2.5 0 0 1 21 10v7.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z"/>',
  doc: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
  send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.4 2.6 3.6 5.6 3.6 9s-1.2 6.4-3.6 9c-2.4-2.6-3.6-5.6-3.6-9S9.6 5.6 12 3Z"/>',
  sheet: '<rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="M3 9h18M3 15h18M9 3v18"/>',
  phone: '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M12 8.5v6M9 11.5h6"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2.5"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/>',
  idcard: '<rect x="2.5" y="4.5" width="19" height="15" rx="2.5"/><circle cx="8.5" cy="11" r="2.3"/><path d="M5.3 16.3c.6-1.5 1.7-2.3 3.2-2.3s2.6.8 3.2 2.3M14.5 9.5h4M14.5 13h3"/>',
  refresh: '<path d="M20.5 12a8.5 8.5 0 1 1-2.5-6"/><path d="M20.5 3.5V8H16"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  pencil: '<path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/><path d="m14.5 5.5 3 3"/>',
  link: '<path d="M10 13.5a4.5 4.5 0 0 0 6.4.4l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.5 1.5"/><path d="M14 10.5a4.5 4.5 0 0 0-6.4-.4l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.5-1.5"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  qr: '<rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.2"/><rect x="14" y="3.5" width="6.5" height="6.5" rx="1.2"/><rect x="3.5" y="14" width="6.5" height="6.5" rx="1.2"/><path d="M14 14h2.5v2.5H14zM20.5 14v.01M14 20.5h.01M17.5 20.5h3v-3"/>',
  chart: '<path d="M3.5 3.5v15a2 2 0 0 0 2 2h15"/><path d="m7.5 14.5 4-4.5 3 2.5 5-6"/>',
};
const icon = (name, cls = "") =>
  `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
const chevron = icon("chevron", "chev");

// Grade colors: A green, B blue, C amber, D orange, F red. P (passed) is green too.
const family = (letter) => ({ "A+": "a", A: "a", P: "a", "B+": "b", B: "b", "C+": "c", C: "c", D: "d" })[letter] ?? "f";
const badge = (letter) => `<div class="badge g-${family(letter)}">${letter}</div>`;
const points = (p) => p.toFixed(2).replace(/0$/, ""); // 4.0, 3.5, 2.75

// Number typed by the student: { ok, v } (v is null when the field is empty).
function readNum(text) {
  const t = String(text).trim().replace(",", ".").replace(/%$/, "");
  if (!t) return { ok: true, v: null };
  const v = Number(t);
  return Number.isFinite(v) && v >= 0 && v <= 100 ? { ok: true, v } : { ok: false };
}

// ---- grade math for the saved scores ------------------------------------------
const scoresOf = (c) => state.courses[c.id];
const totalOf = (c, final = scoresOf(c).final) => courseTotal(c, scoresOf(c).values, final, state.ungraded);
const neededFor = (c, min) => finalNeeded(c, scoresOf(c).values, min, state.ungraded);
const hasScores = (c) =>
  c.parts.some((p) => !p.bonus && (p.count ? (scoresOf(c).values[p.key] ?? []).some(filled) : filled(scoresOf(c).values[p.key])));

// The grade just above the predicted one and the final it needs
// ({ next, need }, need null if out of reach), or null at the top grade.
function nextGrade(c, total = totalOf(c)) {
  const i = GRADES.indexOf(letterFor(total));
  return i > 0 ? { next: GRADES[i - 1], need: neededFor(c, GRADES[i - 1].min) } : null;
}

// Grade bands from F (0–40) up to A+ (93–100), for the scale under the result.
const BANDS = [...GRADES].reverse().map((g, i, all) => ({ ...g, to: all[i + 1]?.min ?? 100 }));

// ---- data from the bot (needs Telegram's signed init data) -----------------------
// Deadlines of the student's class groups and, with their student ID (or
// group), their own rows from the sheets linked there: exam rooms and times.
function request(path, method = "GET") {
  const headers = { "X-Telegram-Init-Data": tg.initData };
  if (state.sid) headers["X-Student-Id"] = state.sid;
  if (state.group) headers["X-Student-Group"] = state.group;
  return fetch(path, { method, headers })
    .then(async (res) => (res.ok ? res.json() : { error: (await res.json().catch(() => ({}))).error || "Couldn't load deadlines." }))
    .catch(() => ({ error: "Couldn't load deadlines. Check your connection." }));
}

let dataPromise;
function loadData() {
  if (!tg?.initData) return Promise.resolve({ error: "Open the app from Telegram to see your class deadlines." });
  dataPromise ??= request("/api/deadlines").then(takeShared);
  return dataPromise;
}

// What group admins said Hero's marked lessons count as ({ course: { lesson
// key: part } }, see lessonPart in hero.js), kept on the phone for the next
// start, and whether this user is an admin who can set it.
const MARK_PARTS_KEY = "mark-parts-v1";
let markLabels = {};
let isAdmin = false;
function adoptMarkParts(list) {
  const next = {};
  for (const x of Array.isArray(list) ? list : []) {
    if (x && typeof x.course === "string" && typeof x.lesson === "string" && typeof x.part === "string") (next[x.course] ??= {})[x.lesson] = x.part;
  }
  if (JSON.stringify(next) === JSON.stringify(markLabels)) return false;
  markLabels = next;
  writeJson(MARK_PARTS_KEY, next);
  return true;
}
function takeShared(r) {
  if (r.error) return r;
  isAdmin = !!r.admin;
  if (adoptMarkParts(r.markParts)) {
    if (!typingScores()) fillFromHero();
    queueMicrotask(refreshPage);
  }
  return r;
}

// Runs `fn` with the data, unless the page changed in the meantime.
let renderId = 0;
function whenData(fn) {
  const id = renderId;
  loadData().then((r) => id === renderId && fn(r));
}

// Loads the data again (after the student ID changed), or with `recheck`,
// asks the bot to read the linked sheets again first. The page keeps showing
// the old data until the new data is here.
let busy = null; // "load" or "recheck" while a request runs
let lastRecheck = null; // what the last Recheck found, shown under the list
function refreshData({ recheck = false } = {}) {
  if (busy) return;
  if (!tg?.initData) return void render({ animate: false });
  busy = recheck ? "recheck" : "load";
  render({ animate: false });
  request(recheck ? "/api/recheck" : "/api/deadlines", recheck ? "POST" : "GET").then((r) => {
    busy = null;
    if (recheck) lastRecheck = r.error ? { error: r.error } : { ...r.recheck, at: Date.now() };
    if (!(recheck && r.error)) dataPromise = Promise.resolve(takeShared(r));
    if (recheck) (r.error || r.recheck?.failed ? haptic.warn : haptic.done)();
    loadData().then((d) => {
      soonCount = dueSoon(d).length;
      render({ animate: false });
    });
  });
}

const tzName = (tz) => tz.split("/").pop().replace(/_/g, " ");
const fmtIn = (tz, opts) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, ...opts });

// "Today, 23:59", "Tomorrow, 18:00", "Fri, 23:59" within a week, else "Tue 5 Jan, 23:59".
function dueText(tz, due, now = Date.now()) {
  const time = fmtIn(tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(due);
  const key = dayKey(tz, due);
  if (key === dayKey(tz, now)) return `Today, ${time}`;
  if (key === dayKey(tz, now + DAY)) return `Tomorrow, ${time}`;
  if (due - now < 6 * DAY) return `${fmtIn(tz, { weekday: "short" }).format(due)}, ${time}`;
  return `${fmtIn(tz, { weekday: "short", day: "numeric", month: "short" }).format(due)}, ${time}`;
}

// One deadline: time left, title, course (or topic) and when it's due.
// `timeOnly` drops the day, for lists already grouped under Today/Tomorrow.
function deadlineRow(d, tz, { timeOnly = false, tag = true, editable = false } = {}) {
  const course = tag ? courseFor(d.title, d.topic) : null;
  const label = course ? `${course.emoji} ${course.short}` : tag && d.topic ? `# ${d.topic}` : "";
  const when = timeOnly ? dueText(tz, d.due).split(", ").pop() : dueText(tz, d.due);
  const left = timeLeft(d.due, tz);
  return itemRow(d, tz, editable, `<div class="due ${left.urgency}"><b>${left.text}</b><small>left</small></div>
      <div class="body"><div class="t">${esc(d.title)}</div>
        <div class="s">${label ? `<span class="tag">${esc(label)}</span> · ` : ""}<span class="nw">${when}</span></div></div>`);
}

// A deadline or announcement row: a link to its topic or, while an admin is
// editing the list, a button that opens its form (below the row).
function itemRow(d, tz, editable, inner) {
  if (!editable) return `<a class="row" href="${esc(d.link)}" data-link>${inner}${chevron}</a>`;
  const open = dlEdit.open === d.id;
  return `<button class="row${open ? " picking" : ""}" data-action="item-open" data-id="${d.id}" aria-expanded="${open}">${inner}
      <span class="row-edit">${icon("pencil")}</span></button>${open ? itemForm(d, tz) : ""}`;
}

// An announcement (a make-up class, a guest lecture…): its date instead of a
// countdown, as nothing is due. Tapping it opens its topic, like a deadline.
function announcementRow(a, tz, { tag = true, editable = false } = {}) {
  const course = tag ? courseFor(a.title, a.topic) : null;
  const label = course ? `${course.emoji} ${course.short}` : tag && a.topic ? `# ${a.topic}` : "";
  const on = !a.allDay && a.due <= Date.now();
  const when = a.allDay ? `${dueText(tz, a.due).split(", ")[0]} · all day` : on ? "On now" : dueText(tz, a.due);
  const tile = on ? "<b>Now</b><small>on</small>"
    : `<b>${fmtIn(tz, { day: "numeric" }).format(a.due)}</b><small>${fmtIn(tz, { month: "short" }).format(a.due)}</small>`;
  return itemRow({ ...a, kind: "event" }, tz, editable, `<div class="due ann${on ? " on" : ""}">${tile}</div>
      <div class="body"><div class="t">${esc(a.title)}</div>
        <div class="s">${label ? `<span class="tag">${esc(label)}</span> · ` : ""}<span class="nw">${when}</span></div></div>`);
}

// ---- Admins: change or delete a deadline or announcement -------------------------
// "Edit" on the Deadlines tab turns the rows into buttons; each opens a form.
// The bot updates its post about it, and tells the topic when the time changes
// or it's deleted. Only admins of the item's group may (the server checks).
const dlEdit = { editing: false, open: null, busy: false, error: null };
const timeIn = (tz, ms) => fmtIn(tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms);
function itemForm(d, tz) {
  const event = d.kind === "event";
  return `<form class="item-form" data-form="item" data-id="${d.id}" data-kind="${event ? "event" : "deadline"}" novalidate>
      <input class="num" name="title" value="${esc(d.title)}" maxlength="200" autocomplete="off" aria-label="${event ? "Announcement" : "Deadline"}">
      <div class="item-when">
        <input class="num" type="date" name="date" value="${dayKey(tz, d.due)}" aria-label="Date">
        <input class="num" type="time" name="time" value="${event && d.allDay ? "" : timeIn(tz, d.due)}" aria-label="Time">
      </div>
      <p class="me-note">${event ? "No time: it's for the whole day." : "No time: due at 23:59."} A new time or deleting it is posted in its topic.</p>
      ${dlEdit.error ? `<p class="item-error" role="alert">${esc(dlEdit.error)}</p>` : ""}
      <div class="item-btns">
        <button class="btn${dlEdit.busy ? " spin" : ""}" type="submit"${dlEdit.busy ? " disabled" : ""}>Save</button>
        <button class="link-btn" type="button" data-action="item-cancel">Cancel</button>
        <button class="link-btn danger" type="button" data-action="item-delete"${dlEdit.busy ? " disabled" : ""}>Delete</button>
      </div>
    </form>`;
}
async function saveItem(body) {
  dlEdit.busy = true;
  dlEdit.error = null;
  paintDeadlines();
  const r = await fetch("/api/item", {
    method: "POST",
    headers: { "X-Telegram-Init-Data": tg.initData, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).then(async (res) => (res.ok ? res.json() : { error: (await res.json().catch(() => ({}))).error || "Couldn't save that." }))
    .catch(() => ({ error: "Couldn't save that. Check your connection." }));
  dlEdit.busy = false;
  if (r.error) {
    dlEdit.error = r.error;
    haptic.warn();
    return void paintDeadlines();
  }
  haptic.done();
  dlEdit.open = null;
  refreshData();
}
document.addEventListener("submit", (e) => {
  const form = e.target.closest("[data-form=item]");
  if (!form) return;
  e.preventDefault();
  if (dlEdit.busy) return;
  const f = new FormData(form);
  saveItem({ id: Number(form.dataset.id), title: String(f.get("title")).trim(), date: f.get("date"), time: f.get("time") });
});
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-action^=item-]");
  if (!el || dlEdit.busy) return;
  const action = el.dataset.action;
  if (action === "item-mode") {
    haptic.select();
    dlEdit.editing = !dlEdit.editing;
    dlEdit.open = null;
    dlEdit.error = null;
  }
  if (action === "item-open") {
    haptic.select();
    const id = Number(el.dataset.id);
    dlEdit.open = dlEdit.open === id ? null : id;
    dlEdit.error = null;
  }
  if (action === "item-cancel") dlEdit.open = null;
  if (action === "item-delete") {
    const form = el.closest("[data-form=item]");
    const event = form.dataset.kind === "event";
    const title = form.querySelector("[name=title]").defaultValue;
    return void confirmThen(`Delete “${title}”? The bot will post in its topic that it's ${event ? "cancelled" : "removed"}.`,
      () => saveItem({ id: Number(form.dataset.id), remove: true }));
  }
  paintDeadlines();
  if (action === "item-open" && dlEdit.open) $("[data-form=item] [name=title]")?.focus({ preventScroll: true });
});

// Today, Tomorrow, Next 7 days, Later (dates in the group's time zone).
function groupDeadlines(list, tz, now = Date.now()) {
  const groups = [["Today", []], ["Tomorrow", []], ["Next 7 days", []], ["Later", []]];
  for (const d of list) {
    const days = daysUntil(d.due, tz, now);
    groups[days <= 0 ? 0 : days === 1 ? 1 : days <= 7 ? 2 : 3][1].push(d);
  }
  return groups.filter(([, items]) => items.length);
}

// ---- Hero: grades and attendance from the university's Hero ------------------------
// The app works without it. For students who connect it, their marks fill in the
// scores, and the Grades tab also shows their absences, new marks, other
// subjects and overall GPA. The app talks to Hero straight from this phone (see
// /hero.js). The password is never saved; Hero's login token and the grades last
// read stay on this phone only. (The student ID read from Hero is kept like one
// typed in, see adoptHeroProfile.)
const HERO_KEY = "hero-v1"; // { token, email }
// { semesters, listAt, credits: { ids, names, at }, books: { [semester id]: { subjects, columns, at } },
//   info: { "<subject id>:<load id>": { controls, credits, at }, or { failed, at } } }
const HERO_CACHE_KEY = "hero-cache-v5";
const HERO_SEEN_KEY = "hero-seen-v1";
const HERO_FRESH = 10 * 60e3; // the grades on the screen are read again after this long
const HERO_PAST_FRESH = 3 * DAY; // the other semesters' (for the GPA) after this long
const HERO_LIST_FRESH = 6 * 3600e3; // the lists of semesters and subjects rarely change
const HERO_BOOKS = 12; // semesters kept on the phone
const HERO_TZ = "Asia/Tashkent"; // lesson times are shown in the university's time

const readJson = (key) => {
  try {
    return JSON.parse(localStorage.getItem(key) || "null");
  } catch {
    return null;
  }
};
const writeJson = (key, value) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {}
};
{
  const saved = readJson(MARK_PARTS_KEY);
  if (saved && typeof saved === "object") markLabels = saved;
}
for (const old of ["hero-attendance-v1", "hero-cache-v2", "hero-cache-v3", "hero-cache-v4", "hero-tab-v1"]) writeJson(old, null); // left by earlier versions

const isMap = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const heroCache = (c) => ({
  semesters: Array.isArray(c?.semesters) ? c.semesters : [],
  listAt: Number(c?.listAt) || 0,
  credits: isMap(c?.credits) ? c.credits : null,
  books: isMap(c?.books) ? c.books : {},
  info: isMap(c?.info) ? c.info : {},
  profileAt: Number(c?.profileAt) || 0, // when the student ID was last read from Hero
});

const savedHeroLogin = readJson(HERO_KEY);
const hero = {
  login: savedHeroLogin?.token ? savedHeroLogin : null,
  email: savedHeroLogin?.email ?? "", // to fill in the form again after a logout
  expired: !!savedHeroLogin?.expired, // Hero ended the login by itself (see connectRow)
  cache: heroCache(readJson(HERO_CACHE_KEY)),
  openSems: new Set(), // the semesters opened on the GPA page
  loading: new Set(), // "list", "history" and the ids of semesters being read
  error: null, // { message, kind }
  historyError: false, // some semesters couldn't be read for the GPA
  gpaPick: null, // the semester picked in the GPA chart (its tooltip shows)
  infoFails: 0, // course pages that couldn't be read on this visit (see loadSubjectInfo)
  connecting: false, // logging in
  raw: null, // Hero's last answers, kept in memory for "Copy data layout"
  layout: null, // the layout text, when the clipboard isn't available
  copied: false,
  scan: null, // the last QR scan: { busy } or { result, at } or { error }
  sim: null, // the GPA tried for this semester (undefined: the slider is open at its GPA so far)
  simData: null,
  marksFor: null, // the marks on the page: { s, c } (c: one of our courses this term)
  labeling: null, // "<course>|<lesson key>": the mark an admin is labelling
  labelBusy: false,
  labelError: null,
  seen: isMap(readJson(HERO_SEEN_KEY)) ? readJson(HERO_SEEN_KEY) : {}, // see newMarks
  freshFor: null, // the course page showing what's new (see newCard)
  fresh: new Set(),
  freshList: [],
};

function saveHeroCache() {
  const books = Object.entries(hero.cache.books).sort(([, a], [, b]) => b.at - a.at).slice(0, HERO_BOOKS);
  hero.cache.books = Object.fromEntries(books);
  writeJson(HERO_CACHE_KEY, hero.cache);
}

const nowSemester = () => currentSemester(hero.cache.semesters);
// The semester our courses are for: the current one, until the next one starts.
const ourSemester = () => hero.cache.semesters.find(isOurTerm) ?? null;
// Those on the Grades tab.
const currentAndOurs = () => [...new Set([nowSemester(), ourSemester()])].filter(Boolean);

// Our courses are matched only in the term they're for: other terms have
// other courses with similar names ("Programming 1").
function isOurTerm(sem) {
  const term = termOf(sem.name);
  return term ? term === termOf(TERM) : sem.id === nowSemester()?.id;
}

// Each course's page in Hero says whether it's pass/fail (its final control)
// and its credits. Read once and kept (see loadSubjectInfo).
const infoKey = (s) => (s.id && s.loadId ? `${s.id}:${s.loadId}` : null);
const infoOf = (s) => {
  const info = hero.cache.info[infoKey(s) ?? ""];
  return info && !info.failed ? info : null;
};
// Pass/fail courses show P or F and stay out of the GPA.
const passFail = (s) => isPassFail(s.name, infoOf(s)?.controls);
// A course's credits: from its page, else from Hero's list of subjects.
function creditsFinder() {
  const listed = creditLookup(hero.cache.credits);
  return (s) => infoOf(s)?.credits ?? listed(s);
}
// The letter of a final grade, or P or F for a pass/fail course; null before it's in.
const finalMark = (g, pf) => (g.final === null ? null : pf ? (passedOf(g) ? "P" : "F") : gradeLetter(g.final)?.letter ?? null);

// A course's grades as they count: while its semester is going on, a final
// grade that Hero shows before the exam is in is only `early` (holdEarlyFinal).
const gradesOf = (s, sem) => holdEarlyFinal(s.grades, semesterOpen(sem, hero.cache.semesters));

// One of our courses in Hero, from this term's gradebook on the phone:
// { sem, book, s }. null when Hero isn't connected, wasn't read yet or doesn't
// have the course.
function heroCourse(c) {
  if (!hero.login || !c) return null;
  for (const sem of hero.cache.semesters) {
    const book = isOurTerm(sem) ? hero.cache.books[sem.id] : null;
    const s = book?.subjects?.find((x) => x.course === c.id);
    if (s) return { sem, book, s };
  }
  return null;
}
// Our course whose page a subject in Hero opens; null for the other subjects,
// which have a page of their own (renderHeroSubject).
const pageOf = (s) => {
  const c = s.course ? courseById(s.course) : null;
  return c && heroCourse(c)?.s === s ? c : null;
};

// The Grades tab's scores that Hero has for one of our courses (see
// heroScores): [{ key, i, v }].
function heroScoresOf(c) {
  const h = heroCourse(c);
  return h ? heroScores(c, h.s, markLabels[c.id] ?? {}) : [];
}
const storedOf = (c, { key, i }) => (i === undefined ? scoresOf(c).values[key] : scoresOf(c).values[key]?.[i]) ?? null;
function setScore(c, { key, i, v }) {
  const values = scoresOf(c).values;
  if (i === undefined) values[key] = v;
  else (values[key] ??= [])[i] = v;
}
const partOf = (c, key) => c.parts.find((p) => p.key === key);
const scoreLabel = (c, e) => `${partOf(c, e.key)?.label ?? e.key}${e.i === undefined ? "" : ` ${e.i + 1}`}`;
// Hero's scores that differ from what the student typed: [{ c, key, i, v }].
// With `empty`, those for boxes left empty as well.
const heroDiffs = (only = COURSES, { empty = false } = {}) => only.flatMap((c) => heroScoresOf(c)
  .filter((e) => { const x = storedOf(c, e); return x !== e.v && (empty || x !== null); }).map((e) => ({ c, ...e })));
// The student is typing scores on a course page, or changed some on this
// visit. Hero's don't go into empty boxes then; the page offers them instead
// (heroPull).
let edited = false;
const typingScores = () => edited || !!document.activeElement?.matches("input[data-part]");
// Empty boxes take Hero's scores on their own, once the cloud copy was read:
// it may hold newer scores, typed on another device, and the newest save wins.
// True when something was filled in.
function fillFromHero() {
  if (cloud && !sync.ready) return false;
  let filled = false;
  for (const c of COURSES) {
    for (const e of heroScoresOf(c)) {
      if (storedOf(c, e) !== null) continue;
      setScore(c, e);
      filled = true;
    }
  }
  if (filled) save();
  return filled;
}
// Puts Hero's scores in instead of the ones typed (every course's, or one's).
function useHeroScores(id) {
  const found = id ? heroDiffs([courseById(id)], { empty: true }) : heroDiffs();
  if (!found.length) return;
  for (const e of found) setScore(e.c, e);
  save();
  haptic.done();
  refreshPage();
}
// "Midterm, Quizzes 1–5": the boxes that hold Hero's scores.
function fromHeroLine(c) {
  const same = heroScoresOf(c).filter((e) => storedOf(c, e) === e.v);
  const byKey = new Map();
  for (const e of same) byKey.set(e.key, [...(byKey.get(e.key) ?? []), e.i]);
  return [...byKey].map(([key, is]) => {
    const p = partOf(c, key);
    if (is[0] === undefined) return p.label;
    const runs = [];
    for (const i of is.sort((a, b) => a - b)) {
      const last = runs.at(-1);
      if (last && i === last[1] + 1) last[1] = i;
      else runs.push([i, i]);
    }
    const nums = runs.map(([a, b]) => (a === b ? `${a + 1}` : `${a + 1}–${b + 1}`)).join(", ");
    return `${is.length === 1 ? p.label : plural(p.label)} ${nums}`;
  }).join(", ");
}
const diffList = (found) => found.map((e) => `${scoreLabel(e.c, e).toLowerCase()}: ${fmt(e.v)}`).join(", ");

// "Game Theory", "Game Theory and Management", "A, B and C".
const andList = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

// Brings what's on the screen up to date with Hero, in place (see put). The page
// of a subject that isn't one of our courses stays as it was opened.
function paintHero() {
  if (onCoursePage()) paintCourse();
  else if (nav.course === "hero") renderHero();
  else if (nav.course === "plan") paintPlan();
  else if (nav.tab === "grades" && !nav.subject) paintGrades();
}

// "Fall 2026" for Hero's "FALL 2026"; other names as Hero writes them.
function semName(sem) {
  const term = termOf(sem?.name);
  return term ? term.replace(/\b\w/g, (ch) => ch.toUpperCase()) : sem?.name ?? "";
}

const pluralize = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const gradeLetter = (mark) => (typeof mark === "number" && mark >= 0 && mark <= 100 ? letterFor(mark) : null);
const markPill = (mark) => {
  const l = gradeLetter(mark);
  return `<span class="pill ${l ? `g-${family(l.letter)}` : "empty"}"><b>${fmt(mark)}</b></span>`;
};

function leftBadge(s) {
  const label = s.left === null ? "–" : s.left < 0 ? `${-s.left} over` : s.left === 0 ? "None left" : `${s.left} left`;
  return `<span class="left ${absenceLevel(s.left)}">${esc(label)}</span>`;
}

// The grade that says most about a course so far: the final grade (passed or
// failed, for a pass/fail course), else the exam, the admission rating, or the
// latest rating or average.
function headline(g, columns, pf = false) {
  const mark = finalMark(g, pf);
  if (g.final !== null) {
    return { text: pf ? `${mark === "P" ? "Passed" : "Failed"} with ${fmt(g.final)}` : `Final grade ${fmt(g.final)}`, mark };
  }
  const tag = pf ? " · Pass/fail" : "";
  if (g.exam !== null) return { text: `Exam ${fmt(g.exam)}${tag}` };
  if (g.admission !== null) return { text: `Admission ${fmt(g.admission)}${tag}` };
  for (const p of [...g.periods].reverse()) {
    if (p.rating !== null && (!columns || columns.rating)) return { text: `Rating ${fmt(p.rating)}${tag}` };
    if (p.average !== null) return { text: `Average ${fmt(p.average)}${tag}` };
  }
  return { text: `No grades yet${tag}` };
}

// "4 absences · 6 left", what's left in amber or red when it's 2 or fewer.
// Finished courses leave out what's left.
function absenceLine(s, finished) {
  if (s.used === null) return "";
  const text = `<span class="nw">${esc(s.used === 0 ? "No absences" : pluralize(s.used, "absence"))}</span>`;
  if (finished || s.left === null) return text;
  const left = s.left < 0 ? `${-s.left} over the limit` : s.left === 0 ? "none left" : `${s.left} left`;
  return `${text} · <span class="lv nw ${absenceLevel(s.left)}">${esc(left)}</span>`;
}

// Before the exam: the grade above the one the admission rating is at, and
// the exam score it needs (like nextGrade for our courses). For a
// pass/fail course, the exam score it needs to pass.
function nextNeed(g, pf = false) {
  if (g.admission === null || g.exam !== null || g.retake !== null || g.final !== null) return null;
  if (pf) return { label: "Pass", need: passNeeded(g.admission) };
  const i = GRADES.indexOf(letterFor(g.admission));
  const next = GRADES[Math.max(0, i - 1)];
  return { label: next.letter, need: examNeeded(g.admission, next.min) };
}

const subjectKey = (sem, s) => `${sem.id}:${s.name}`;

// What a course's row says: its badge (a letter, or P or F; null for none), a
// line about its grade, and the grade above with the exam score it needs
// ({ label, need }, { top: true } at the top grade, or null). `c` is one of our
// courses and `h` the course in Hero ({ sem, book, s }); either can be missing.
// Until Hero has their final grade, our courses go by the scores in the app and
// their own formulas, which Hero's ratings don't follow. Other subjects go by Hero.
function summary(c, h) {
  const g = h ? gradesOf(h.s, h.sem) : null;
  if (c && (!g || g.final === null)) {
    if (!hasScores(c)) return { mark: null, text: "Add your scores", next: null };
    const total = totalOf(c);
    const n = nextGrade(c, total);
    return {
      mark: letterFor(total).letter,
      text: `${shortTotal(total)} if final is ${fmt(scoresOf(c).final)}`,
      next: n ? { label: n.next.letter, need: n.need } : { top: true },
    };
  }
  const pf = passFail(h.s);
  const { text, mark = null } = headline(g, h.book.columns, pf);
  return { mark, text, next: nextNeed(g, pf) };
}

// A course in a list, with its absences and new marks when it's in Hero. Tap it
// to open its page.
function courseRow(c, h) {
  const { mark, text, next: n } = summary(c, h);
  const lead = mark ? badge(mark) : c ? '<div class="badge empty">–</div>' : '<div class="badge emoji" aria-hidden="true">📘</div>';
  const next = !n ? ""
    : `<div class="next">${n.top ? '<span class="muted">Top grade</span>'
      : n.need === null ? `<small>${n.label}</small><span class="muted">out of reach</span>`
        : n.need === 0 ? `<small>${n.label}</small><span class="muted">any score</span>`
          : `<small>${n.label} needs</small><b>${shortNeed(n.need)}</b>`}</div>`;
  const absences = h ? absenceLine(h.s, gradesOf(h.s, h.sem).final !== null) : "";
  const fresh = h ? newList(newMarks(h.sem.id, h.s)) : [];
  const news = fresh.length ? `<div class="s new-line"><span class="new-tag">New</span>${esc(fresh.slice(0, 2).join(", "))}${fresh.length > 2 ? ` +${fresh.length - 2}` : ""}</div>` : "";
  return `<button class="row course" ${c ? `data-course="${c.id}"` : `data-subject="${esc(subjectKey(h.sem, h.s))}"`}>
      ${lead}
      <div class="body"><div class="t">${esc(c ? c.short : h.s.name)}</div><div class="s">${esc(text)}</div>${absences ? `<div class="s">${absences}</div>` : ""}${news}</div>
      ${next}${chevron}</button>`;
}

// ---- connecting Hero: a page of its own ---------------------------------------------
// The row that opens it, for students who haven't connected Hero, or whom Hero
// logged out by itself.
const connectRow = () => `<button class="row" data-action="hero-open">
    <div class="tile hero">${icon("cap")}</div>
    <div class="body"><div class="t">${hero.expired ? "Log in to Hero again" : "Connect Hero"}</div><div class="s">${hero.expired
      ? "Hero logged you out, so your absences and new marks aren't shown"
      : "Fills in most of your scores, and shows your absences and overall GPA"}</div></div>
    ${chevron}</button>`;

function connectPage() {
  const error = hero.error && ["expired", "login", "captcha", "phone"].includes(hero.error.kind) ? hero.error.message : null;
  return `
    <header class="topbar" id="topbar">
      ${backButton()}
      <div class="name"><b>${hero.expired ? "Log in to Hero again" : "Connect Hero"}</b><small>The university's learning platform</small></div>
    </header>
    <section class="card me-form">
      <div class="me-top"><div class="tile hero">${icon("cap")}</div>
        <div><b>Your Hero login</b><p>The email and password you use on Hero.</p></div></div>
      <form class="hero-fields" data-form="hero" novalidate>
        <input class="num" name="email" type="email" inputmode="email" autocomplete="username" autocapitalize="off"
          spellcheck="false" placeholder="Hero email" value="${esc(hero.email)}" aria-label="Hero email">
        <div class="pass-row">
          <input class="num" name="pass" type="password" autocomplete="current-password" placeholder="Password" aria-label="Hero password">
          <button class="btn" type="submit">Connect</button>
        </div>
      </form>
      <p class="me-note${error ? " bad" : ""}" id="hero-note">${esc(error ?? "Your password goes straight from this phone to Hero and isn't saved. Only Hero's login stays on this phone.")}</p>
      <button class="link-btn" data-action="hero-cancel">Cancel</button>
    </section>
    <p class="note">Most of your scores are then filled in for you, and you see your absences, new marks and overall GPA. The class bot never gets your grades. Your student ID is filled in too, to find your exam rooms (unless you typed one).</p>
    <p class="note">The app works without Hero too: type in your scores yourself.</p>`;
}

// ---- attendance QR codes -------------------------------------------------------
// Telegram's QR scanner (its phone apps only) reads the code shown in class;
// the app then opens it with the student's Hero login, as Hero's own scanner
// does (see isAttendanceQr). Nothing about it goes to the bot.
const canScan = () => can("6.4") && typeof tg.showScanQrPopup === "function"
  && !/^(tdesktop|macos|web|weba|webk|unigram)$/i.test(tg.platform ?? "");
function startScan() {
  haptic.tap();
  attempt(() => tg.showScanQrPopup({ text: "Point at the attendance QR code" }, (text) => {
    if (isAttendanceQr(text)) attend(text);
    else {
      hero.scan = { error: "That isn't a Hero attendance code. Scan the one shown in class." };
      haptic.warn();
      paintHero();
    }
    return true; // closes the scanner
  }));
}
async function attend(link) {
  const token = hero.login?.token;
  if (!token) return;
  hero.scan = { busy: true };
  paintHero();
  try {
    const { scan } = await heroAttend(token, link);
    if (hero.login?.token !== token) return;
    hero.scan = { result: scan, at: Date.now() };
    if (scan.status === 1 || scan.status === 2) {
      haptic.done();
      loadHero({ force: true }); // the attendance in the list
    } else haptic.warn();
  } catch (e) {
    if (hero.login?.token !== token) return;
    haptic.warn();
    if (e.kind === "expired") {
      hero.scan = null;
      heroFailed(e, token);
    } else hero.scan = { error: e instanceof HeroError ? e.message : "Couldn't reach Hero. Try again." };
  }
  paintHero();
}
const scanRow = () => `<button class="row" data-action="hero-scan"${hero.scan?.busy ? " disabled" : ""}>
    <div class="tile qr">${icon("qr")}</div>
    <div class="body"><div class="t">Scan attendance</div><div class="s">The QR code shown in class</div></div>
    <span class="val">${hero.scan?.busy ? "Checking…" : "Scan"}</span></button>`;
const SCAN_ICON = { ok: "✓", late: "⏱", wait: "⏳", excused: "ℹ", bad: "✕" };
// What Hero said to the last scan, until it's closed.
function scanResult() {
  const sc = hero.scan;
  if (!sc || sc.busy) return "";
  if (sc.error) return `<p class="note bad-note" role="status">⚠️ ${esc(sc.error)}</p>`;
  const r = sc.result;
  const info = SCAN_STATUS[r.status];
  const when = r.begin ? `${heroTime(r.begin)}${r.end ? `–${heroTime(r.end)}` : ""}` : r.time;
  const what = [r.subject, r.type, when].filter(Boolean).join(" · ");
  return `<section class="card scan-res ${info.kind}" role="status">
      <div class="scan-ic" aria-hidden="true">${SCAN_ICON[info.kind]}</div>
      <div class="body"><b>${esc(info.title)}</b><p>${esc(info.text)}</p>${what ? `<p class="scan-what">${esc(what)}</p>` : ""}
        <p class="scan-at">Scanned at ${heroTime(sc.at / 1000)}</p></div>
      <button class="scan-x" data-action="hero-scan-close" aria-label="Close">✕</button>
    </section>`;
}

// ---- what's new in Hero ------------------------------------------------------------
// Every mark of a course, each with a key that changes with its value. The
// keys seen are kept on the phone per semester and course (hero.seen); a
// semester read for the first time counts as seen, so connecting doesn't
// mark everything new. Opening a course marks it seen.
function markItems(s) {
  const out = [];
  const add = (key, label, v) => v !== null && v !== undefined && out.push({ key, label, v });
  for (const l of s.lessons ?? []) {
    const name = l.control ?? l.name ?? "Class";
    add(`l|${l.at}|${l.mark}`, name, l.mark);
    add(`s|${l.at}|${l.selfStudy}`, `${name}, self-study`, l.selfStudy);
    add(`h|${l.at}|${l.homework}`, `${name}, homework`, l.homework);
  }
  const g = s.grades;
  const many = g.periods.length > 1;
  g.periods.forEach((p, i) => COLUMNS.forEach(([k, label]) => add(`g|${i}|${k}|${p[k]}`, many ? `${label}, period ${i + 1}` : label, p[k])));
  add(`a|${g.admission}`, "Admission rating", g.admission);
  add(`e|${g.exam}`, "Exam", g.exam);
  add(`r|${g.retake}`, "Retake", g.retake);
  add(`f|${g.final}`, "Final grade", g.final);
  return out;
}
const saveSeen = () => writeJson(HERO_SEEN_KEY, hero.seen);
// A semester's courses read for the first time count as seen.
function baselineSeen(semId) {
  const book = hero.cache.books[semId];
  if (!book?.subjects) return;
  const seen = (hero.seen[semId] ??= {});
  let changed = false;
  for (const s of book.subjects) {
    if (seen[s.name]) continue;
    seen[s.name] = markItems(s).map((x) => x.key);
    changed = true;
  }
  for (const id of Object.keys(hero.seen)) if (!hero.cache.books[id]) { delete hero.seen[id]; changed = true; }
  if (changed) saveSeen();
}
function newMarks(semId, s) {
  const seen = hero.seen[semId]?.[s.name];
  if (!seen) return [];
  const known = new Set(seen);
  return markItems(s).filter((x) => !known.has(x.key));
}
function markSeen(semId, s) {
  (hero.seen[semId] ??= {})[s.name] = markItems(s).map((x) => x.key);
  saveSeen();
}
// Courses on the Grades tab with new marks (the dot on its icon).
const heroNewCount = () => (!hero.login ? 0 : currentAndOurs()
  .reduce((n, { id }) => n + (hero.cache.books[id]?.subjects ?? []).filter((s) => newMarks(id, s).length).length, 0));
const newList = (items) => items.map((x) => `${x.label}: ${fmt(x.v)}`);

// ---- GPA from Hero: every semester's final grades ---------------------------------------

// What the app predicts for one of our courses (`own`, see heroGpa), with the
// final exam score expected there. null without scores.
const predicted = (s) => (s.own && hasScores(s.own) ? totalOf(s.own) : null);

// The mark a course counts with while its semester is going on: its final
// grade; else for our courses, what the app predicts (without scores, they don't
// count: Hero's ratings don't follow their formulas); else Hero's estimate (gpaMark).
const markSoFar = (s) => s.grades.final ?? (s.own ? predicted(s) : gpaMark(s.grades, true));

// GPA by semester, oldest first, without pass/fail courses. Semesters that are
// over count their final grades; the current one (or one still going) counts
// "so far", with markSoFar, until all its final grades are in. `overall`: the
// semesters that are over, together; `withNow`: with those going on as well.
function heroGpa() {
  const creditsOf = creditsFinder();
  const points = [];
  const done = [];
  const going = new Set();
  for (const sem of [...hero.cache.semesters].reverse()) {
    const all = hero.cache.books[sem.id]?.subjects;
    if (!all?.length) continue;
    // `own`: which of our courses it is. Final grades Hero shows before the exam don't count (gradesOf).
    const subjects = all.filter((s) => !passFail(s)).map((s) => ({ ...s, own: pageOf(s), grades: gradesOf(s, sem) }));
    const finals = subjects.filter((s) => s.grades.final !== null).length;
    const soFar = semesterOpen(sem, hero.cache.semesters) && finals < subjects.length;
    const how = soFar ? { markOf: markSoFar } : {};
    const g = gpaOf(subjects, creditsOf, how);
    if (!g) continue;
    // What the courses without a final grade count with (see soFarNote).
    const open = soFar ? subjects.filter((s) => s.grades.final === null) : [];
    const ours = open.filter((s) => s.own);
    points.push({
      ...g, sem, soFar, finals, total: subjects.length, passFails: all.length - subjects.length,
      items: gpaItems(subjects, creditsOf, how).items,
      predictions: ours.filter((s) => predicted(s) !== null).length,
      estimates: open.filter((s) => !s.own && gpaMark(s.grades, true) !== null).length,
      unscored: ours.filter((s) => predicted(s) === null).map((s) => s.own.short),
    });
    if (soFar) subjects.forEach((s) => going.add(s));
    else done.push(...subjects);
  }
  const overall = gpaOf(done, creditsOf);
  const withNow = overall && going.size
    ? gpaOf([...done, ...going], creditsOf, { markOf: (s) => (going.has(s) ? markSoFar(s) : s.grades.final) })
    : null;
  return { points, overall, withNow };
}

const gpaText = (g) => g.toFixed(2);

// The semesters going on, by name (nearly always one).
const openNames = (points) => points.filter((p) => p.soFar).map((p) => semName(p.sem)).join(" and ");
// Semesters are still being read for the first time, so the overall GPA isn't complete.
const readingMore = () => hero.loading.has("list")
  || (hero.loading.has("history") && startedSemesters().some((s) => !hero.cache.books[s.id]));

// The page opened from the top of the Grades tab: the overall GPA, the GPA by
// semester, and every semester's courses. Without a login it's the form that
// connects Hero. Its parts are repainted in place, so a slider being dragged and
// the semesters opened stay as they are while Hero is read.
function renderHero() {
  if (!hero.login) {
    if (!$("[data-form=hero]")) view.innerHTML = connectPage(); // a login being typed stays
    return;
  }
  if (!$("#gpa")) view.innerHTML = `
    <header class="topbar" id="topbar">
      ${backButton()}
      <div class="name"><b>GPA</b><small>Every semester, from Hero</small></div>
    </header>
    <section class="card" id="gpa"><div id="gpa-head"></div><div id="gpa-try"></div><div id="gpa-plot"></div></section>
    <p class="note" id="gpa-note"></p>
    <div id="sems"></div>
    <div id="hero-status"></div>
    <div id="hero-links"></div>`;
  const all = heroGpa();
  gpaPoints = all.points;
  const focused = document.activeElement?.id === "gpa-chart";
  put($("#gpa-head"), gpaHead(all));
  paintSim(all);
  put($("#gpa-plot"), gpaPlot(all.points));
  drawGpaChart(focused);
  put($("#gpa-note"), esc(gpaNotes(all)));
  paintSemesters(all.points);
  put($("#hero-status"), heroStatus());
  put($("#hero-links"), heroLinks());
}

// The overall GPA and, below it, "With Fall 2026 so far: 3.27", which opens the
// slider (see paintSim). Before a semester is over, the GPA so far.
function gpaHead({ points, overall, withNow }) {
  const main = overall ?? points[points.length - 1];
  if (!main) return readingMore() ? "" : '<p class="hero-none">Hero has no final grades for you yet, so there\'s no GPA.</p>';
  const over = points.filter((p) => !p.soFar).length;
  const meta = overall
    ? [overall.weighted ? `${fmt(overall.credits)} credits` : pluralize(overall.courses, "course"), pluralize(over, "semester"),
      readingMore() ? "reading more…" : ""].filter(Boolean).join(" · ")
    : `An estimate · ${main.finals} of ${main.total} final grades in`;
  const now = !withNow ? "" : `With ${esc(openNames(points))} so far: <b>${gpaText(withNow.gpa)}</b>`;
  // Two semesters going on at once: no slider, just the line.
  const line = !now ? "" : over !== points.length - 1 ? `<div class="gpa-now">${now}</div>`
    : `<button class="gpa-now sim-open${hero.sim === null ? "" : " on"}" data-action="hero-sim" aria-expanded="${hero.sim !== null}">${now}<span class="sim-hint">${icon("chevron", "chev")}</span></button>`;
  return `<div class="gpa-label">${overall ? "Overall GPA" : "GPA so far"} · out of 4.5</div>
    <div class="gpa-big">${gpaText(main.gpa)}</div>
    <div class="gpa-meta">${esc(meta)}</div>${line}`;
}

// The slider that tries other GPAs for the semester going on, and the overall
// GPA they'd give. It's drawn without its value, so it stays in place (see put).
const SIM_MIN = 1, SIM_MAX = 4.5;
function paintSim({ points, overall, withNow }) {
  const open = points.filter((p) => p.soFar);
  const name = withNow && open.length === 1 ? semName(open[0].sem) : null;
  hero.simData = name && { overall, withNow, name: esc(name) };
  put($("#gpa-try"), !name || hero.sim === null ? "" : `<div class="gpa-sim">
      <input class="slider" id="gpa-sim" type="range" min="${SIM_MIN}" max="${SIM_MAX}" step="0.01" aria-label="${esc(name)} GPA to try">
      <div class="sim-ends"><span>${SIM_MIN.toFixed(2)}</span><span>${SIM_MAX.toFixed(2)}</span></div>
      <div class="sim-out" role="status" aria-live="polite"></div>
    </div>`);
  if ($("#gpa-sim")) showSim(Math.min(SIM_MAX, Math.max(SIM_MIN, hero.sim ?? open[0].gpa)));
}
function showSim(value) {
  const slider = $("#gpa-sim");
  if (+slider.value !== +value.toFixed(2)) slider.value = value.toFixed(2);
  slider.style.setProperty("--p", simFill(value));
  put($(".gpa-sim .sim-out"), simText(value));
}
// Where the slider's filled part ends (the middle of its 26px thumb).
const simFill = (v) => `calc(13px + (100% - 26px) * ${(v - SIM_MIN) / (SIM_MAX - SIM_MIN)})`;
function simText(value) {
  const { overall, withNow, name } = hero.simData;
  const next = overallWith(overall, withNow, value);
  const d = Math.round(next * 100) - Math.round(overall.gpa * 100);
  const change = d ? `<span class="sim-d ${d > 0 ? "up" : "down"}">${d > 0 ? "▲" : "▼"} ${(Math.abs(d) / 100).toFixed(2)}</span>` : '<span class="sim-d">same</span>';
  return `If ${name} ends at <b>${value.toFixed(2)}</b>, your overall GPA is <b>${gpaText(next)}</b> ${change}`;
}
document.addEventListener("input", (e) => {
  if (e.target.id !== "gpa-sim" || !hero.simData) return;
  const v = Number(e.target.value);
  // A tick at each quarter point.
  if (Math.floor(v * 4) !== Math.floor((hero.sim ?? v) * 4)) haptic.select();
  hero.sim = v;
  showSim(v);
});
let gpaPoints = []; // what the chart shows, for its tooltip

// The GPA's change from the semester before: an arrow and the difference
// between the two GPAs as shown (to two decimals).
function deltaTag(gpa, before) {
  const d = Math.round(gpa * 100) - Math.round(before * 100);
  if (!d) return '<small class="delta">same</small>';
  const up = d > 0;
  return `<small class="delta ${up ? "up" : "down"}"><i aria-hidden="true">${up ? "▲" : "▼"}</i><span class="sr">${up ? "up" : "down"} </span>${(Math.abs(d) / 100).toFixed(2)}</small>`;
}

// "30 credits · 6 courses", or for the semester going on now, how many final
// grades are in. The list adds "· 1 pass/fail" (the tooltip stays short), and
// keeps each part on one line.
const pointParts = (p) => (p.soFar
  ? ["So far", `${p.finals} of ${p.total} final grades in`]
  : [p.weighted ? `${fmt(p.credits)} credits` : null, pluralize(p.courses, "course")].filter(Boolean));
const pointMeta = (p) => pointParts(p).join(" · ");
const pointRow = (p) => [...pointParts(p), p.passFails && !p.soFar ? `${p.passFails} pass/fail` : null]
  .filter(Boolean).map((x) => `<span class="nw">${esc(x)}</span>`).join(" · ");

// Why the semester going on now is an estimate, and what it's made of: the
// grades the app predicts for our courses, Hero's admission ratings for the
// other subjects. Our courses without scores don't count.
function soFarNote(p) {
  const how = p.predictions && p.estimates
    ? ": your courses count with the grades predicted from your scores, other subjects as if each exam goes as well as your admission rating."
    : p.predictions ? ", from the grades predicted from your scores."
      : p.estimates ? ": each exam is taken to go as well as your admission rating."
        : ".";
  const add = p.unscored.length
    ? ` Add your scores for ${andList(p.unscored)} to count ${p.unscored.length === 1 ? "it" : "them"} too.`
    : "";
  return `${semName(p.sem)} is an estimate until its final grades are in${how}${add}`;
}

function gpaNotes({ points, overall }) {
  const soFar = points.filter((p) => p.soFar).pop();
  return [
    hero.historyError ? "Some semesters couldn't be read from Hero. Refresh to try again." : "",
    soFar ? soFarNote(soFar) : "",
    points.some((p) => p.passFails) ? "Pass/fail courses show P or F and don't count." : "",
    overall && !overall.weighted ? "Hero sent no credits, so every course counts the same." : "",
    overall?.skipped ? `${pluralize(overall.skipped, "course")} without credits in Hero ${overall.skipped === 1 ? "isn't" : "aren't"} counted.` : "",
  ].filter(Boolean).join(" ");
}

// The chart of the GPA by semester, from two semesters on.
function gpaPlot(points) {
  if (points.length < 2) return readingMore() ? '<div class="gpa-chart wait"><span>Reading your semesters from Hero…</span></div>' : "";
  const label = `GPA by semester: ${points.map((p) => `${semName(p.sem)} ${gpaText(p.gpa)}${p.soFar ? " so far" : ""}`).join(", ")}`;
  return `<figure class="gpa-chart" id="gpa-chart" tabindex="0" role="group" aria-label="${esc(label)}"><div class="gpa-tip" role="status" aria-live="polite" hidden></div></figure>`;
}

// Every semester that has started, newest first: its GPA (the chart's numbers)
// and, once it's opened, its courses.
const startedSemesters = () => hero.cache.semesters.filter((s) => s.start === null || s.start * 1000 <= Date.now() || s === nowSemester());
// One without courses (a summer, say) isn't shown. Whether it has any is known
// once it's read, so its row comes in then, or when semesters couldn't be read.
const isListed = (sem) => {
  const book = hero.cache.books[sem.id];
  return book ? book.subjects.length > 0 : !!hero.error || hero.historyError || hero.openSems.has(sem.id);
};
function paintSemesters(points) {
  const sems = startedSemesters();
  const box = $("#sems");
  put(box, !sems.length ? "" : `<h2 class="section-head">Semesters<span class="aside">Tap one to see its courses</span></h2>
    <section class="card list badges hsems">${sems.map((s) => `<details class="fold" data-sem="${esc(s.id)}"><summary class="row"></summary><div class="fold-body"></div></details>`).join("")}</section>`);
  box.hidden = !sems.some(isListed);
  for (const d of box.querySelectorAll("details")) {
    const sem = sems.find((s) => s.id === d.dataset.sem);
    const row = d.querySelector("summary");
    d.hidden = !isListed(sem);
    if (d.hidden) continue;
    if (!painted.has(row)) d.open = hero.openSems.has(sem.id); // just drawn: open as it was left
    put(row, semesterRow(sem, points));
    put(d.querySelector(".fold-body"), semesterCourses(sem));
  }
}
function semesterRow(sem, points) {
  const i = points.findIndex((p) => p.sem.id === sem.id);
  const p = points[i];
  const book = hero.cache.books[sem.id];
  const about = p ? pointRow(p)
    : hero.loading.has(sem.id) ? "Reading Hero…"
      : book ? `${pluralize(book.subjects.length, "course")} · no GPA yet` : "Not read yet";
  return `<div class="body"><div class="t">${esc(semName(sem))}</div><div class="s">${about}</div></div>
      ${p ? `<div class="gp"><b>${gpaText(p.gpa)}</b>${i ? deltaTag(p.gpa, points[i - 1].gpa) : ""}</div>` : ""}${chevron}`;
}
function semesterCourses(sem) {
  const book = hero.cache.books[sem.id];
  if (book?.subjects.length) return book.subjects.map((s) => courseRow(pageOf(s), { sem, book, s })).join("");
  return `<p class="hero-none">${hero.loading.has(sem.id) ? "Reading Hero…" : "Couldn't be read yet. Refresh to try again."}</p>`;
}
document.addEventListener("toggle", (e) => {
  const id = e.target.dataset?.sem;
  if (!id || hero.openSems.has(id) === e.target.open) return; // also fires when the page is drawn with it open
  haptic.select();
  if (!e.target.open) return void hero.openSems.delete(id);
  hero.openSems.add(id);
  loadHero(); // if it's old
}, true);

// When Hero was read, and the button to read it again.
function heroStatus() {
  const sem = nowSemester();
  const book = sem ? hero.cache.books[sem.id] : null;
  const busy = hero.loading.has("list") || semestersShown().some((s) => hero.loading.has(s.id));
  const text = busy ? "Reading Hero…"
    : hero.error ? `⚠️ ${esc(hero.error.message)}`
      : book ? `From Hero ${ago(book.at)}`
        : hero.cache.listAt && !sem ? "Hero has no semesters for you yet." : "";
  return `<div class="sync"><span>${text}</span>
    <button class="btn ghost${busy ? " spin" : ""}" data-action="hero-refresh"${busy ? " disabled" : ""}>${icon("refresh")}Refresh</button></div>`;
}
function heroLinks() {
  const layout = hero.layout === null ? ""
    : `<textarea class="layout" readonly aria-label="Data layout">${esc(hero.layout)}</textarea>
      <p class="note">Copy this and send it to whoever works on the bot. It has the layout of Hero's data, without your grades or name.</p>`;
  return `<div class="hero-links">
      <button class="link-btn" data-action="hero-layout">${hero.copied ? "Layout copied ✓" : "Copy data layout"}</button>
      <button class="link-btn danger" data-action="hero-disconnect">Disconnect Hero</button>
    </div>${layout}`;
}

// ---- the GPA chart: a line of the GPA by semester ----------------------------------------
// Drawn after the page is laid out, at the width it gets, so its text keeps its
// size. One series: no legend; the list of semesters has every number.
const GPA_MAX = 4.5;
const GPA_H = 176; // the chart's height, the semester names below it included

function gpaFrame(points, width) {
  const top = 26;
  const bottom = 40;
  const left = 32;
  const right = 14;
  const plot = GPA_H - top - bottom;
  // The scale starts low enough to leave room for a label under the lowest point.
  const min = Math.min(...points.map((p) => p.gpa));
  const lo = [3.5, 3, 2.5, 2].find((v) => ((min - v) / (GPA_MAX - v)) * plot >= 24) ?? 0;
  const ticks = lo === 0 ? [0, 1.5, 3, 4.5] : Array.from({ length: Math.round((GPA_MAX - lo) / 0.5) + 1 }, (_, i) => lo + i * 0.5);
  const step = (width - left - right) / points.length;
  return {
    width, top, bottom, left, right, ticks, step,
    x: (i) => left + step * (i + 0.5),
    y: (v) => top + (1 - (v - lo) / (GPA_MAX - lo)) * plot,
  };
}

// "Fall" over "2026"; a name without a term on one line.
function axisLabel(sem) {
  const term = termOf(sem.name);
  if (!term) return [sem.name.length > 9 ? `${sem.name.slice(0, 8)}…` : sem.name, ""];
  const [season, year] = term.split(" ");
  return [season[0].toUpperCase() + season.slice(1), year];
}

const r1 = (n) => Math.round(n * 10) / 10;

function gpaSvg(points, width, pick) {
  const f = gpaFrame(points, width);
  const at = points.map((p, i) => ({ p, x: r1(f.x(i)), y: r1(f.y(p.gpa)) }));
  const grid = f.ticks.map((t) => {
    const y = r1(f.y(t));
    return `<line class="grid" x1="${f.left}" x2="${width - f.right}" y1="${y}" y2="${y}"/><text class="tick" x="${f.left - 8}" y="${y + 4}">${t.toFixed(1)}</text>`;
  }).join("");
  const axis = at.map(({ p, x }) => {
    const [a, b] = axisLabel(p.sem);
    return `<text class="xl" x="${x}" y="${GPA_H - 21}">${esc(a)}</text>${b ? `<text class="xl" x="${x}" y="${GPA_H - 6}">${esc(b)}</text>` : ""}`;
  }).join("");
  // Solid between final GPAs, dashed to an estimate.
  let solid = "";
  let dashed = "";
  at.slice(1).forEach((b, i) => {
    const a = at[i];
    const seg = `M${a.x} ${a.y}L${b.x} ${b.y}`;
    if (a.p.soFar || b.p.soFar) dashed += seg;
    else solid += seg;
  });
  const picked = at.find((d) => d.p.sem.id === pick);
  const cross = picked ? `<line class="cross" x1="${picked.x}" x2="${picked.x}" y1="${f.top - 10}" y2="${GPA_H - f.bottom + 4}"/>` : "";
  const dots = at.map((d) => `<circle class="dot${d.p.soFar ? " est" : ""}" cx="${d.x}" cy="${d.y}" r="${d === picked ? 6 : 4.5}"/>`).join("");
  // Labels on the latest point, and on the latest final GPA if that's an estimate,
  // each in the first place clear of the line, the dots and the other label.
  const end = at[at.length - 1];
  const lastFinal = [...at].reverse().find((d) => !d.p.soFar);
  const labelled = [...new Set([end, end.p.soFar ? lastFinal : null])].filter((d) => d && d !== picked);
  const segs = at.slice(1).map((b, i) => [at[i], b]);
  const taken = at.map((d) => ({ x0: d.x - 6, x1: d.x + 6, y0: d.y - 6, y1: d.y + 6 }));
  const labels = labelled.map((d) => {
    const text = gpaText(d.p.gpa);
    const spot = labelSpot(d, (text.length + (d.p.soFar ? 7 : 0)) * 7, f, segs, taken);
    taken.push(spot.box);
    return `<text class="val" x="${r1(spot.x)}" y="${r1(spot.y)}" text-anchor="${spot.anchor}">${text}${d.p.soFar ? '<tspan class="so"> so far</tspan>' : ""}</text>`;
  }).join("");
  return `<svg width="${width}" height="${GPA_H}" viewBox="0 0 ${width} ${GPA_H}" aria-hidden="true">${grid}${axis}${cross}
    ${solid ? `<path class="ln" d="${solid}"/>` : ""}${dashed ? `<path class="ln est" d="${dashed}"/>` : ""}${dots}${labels}</svg>`;
}

// Where a value label `w` wide goes beside its point `d`: above it, else below,
// left or right, whichever is first inside the plot and clear of the line and
// of the boxes `taken` (the dots, labels placed already).
function labelSpot(d, w, f, segs, taken) {
  const bottom = GPA_H - f.bottom;
  const mid = (x) => Math.max(f.left + w / 2, Math.min(f.width - 1 - w / 2, x));
  const spots = [
    { x: mid(d.x), y: d.y - 11, anchor: "middle" },
    { x: mid(d.x), y: d.y + 20, anchor: "middle" },
    { x: d.x - 11, y: d.y + 4, anchor: "end" },
    { x: d.x + 11, y: d.y + 4, anchor: "start" },
  ].map((s) => {
    const x0 = s.anchor === "middle" ? s.x - w / 2 : s.anchor === "end" ? s.x - w : s.x;
    return { ...s, box: { x0, x1: x0 + w, y0: s.y - 11, y1: s.y + 3 } };
  });
  const inside = ({ box: b }) => b.x0 >= f.left - 0.5 && b.x1 <= f.width - 0.5 && b.y0 >= 0 && b.y1 <= bottom;
  const near = (b, x, y, gap) => x > b.x0 - gap && x < b.x1 + gap && y > b.y0 - gap && y < b.y1 + gap;
  const clear = ({ box: b }) => !taken.some((t) => t.x0 < b.x1 + 2 && b.x0 < t.x1 + 2 && t.y0 < b.y1 + 2 && b.y0 < t.y1 + 2)
    && !segs.some(([a, z]) => Array.from({ length: 21 }, (_, k) => k / 20).some((t) => near(b, a.x + (z.x - a.x) * t, a.y + (z.y - a.y) * t, 3)));
  return spots.find((s) => inside(s) && clear(s)) ?? spots.find(inside) ?? spots[0];
}

// The tooltip of the picked semester: its GPA first, then its name.
function showGpaTip(fig, f) {
  const tip = fig.querySelector(".gpa-tip");
  if (!tip) return;
  const i = gpaPoints.findIndex((p) => p.sem.id === hero.gpaPick);
  if (i < 0) {
    tip.hidden = true;
    return;
  }
  const p = gpaPoints[i];
  tip.innerHTML = `<b>${gpaText(p.gpa)}</b><span>${esc(semName(p.sem))}</span><small>${esc(pointMeta(p))}</small>`;
  tip.hidden = false;
  // Above the point; if there's no room, beside it; else below.
  const x = f.x(i);
  const y = f.y(p.gpa);
  const w = tip.offsetWidth;
  const h = tip.offsetHeight;
  let left = Math.max(0, Math.min(f.width - w, x - w / 2));
  let top = y - h - 12;
  if (top < 0) {
    top = Math.max(0, Math.min(GPA_H - f.bottom - h, y - h / 2));
    if (x + 14 + w <= f.width) left = x + 14;
    else if (x - 14 - w >= 0) left = x - 14 - w;
    else top = y + 14;
  }
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
  // A value label half under the tooltip hides while it shows.
  for (const t of fig.querySelectorAll(".val")) {
    const b = t.getBBox();
    const under = b.x < left + w && left < b.x + b.width && b.y < top + h && top < b.y + b.height;
    t.style.visibility = under ? "hidden" : "";
  }
}

function drawGpaChart(focus = false) {
  const fig = $("#gpa-chart");
  if (!fig || gpaPoints.length < 2) return;
  const width = Math.floor(fig.clientWidth);
  if (!width) return;
  if (!gpaPoints.some((p) => p.sem.id === hero.gpaPick)) hero.gpaPick = null;
  fig.querySelector("svg")?.remove();
  fig.insertAdjacentHTML("afterbegin", gpaSvg(gpaPoints, width, hero.gpaPick));
  showGpaTip(fig, gpaFrame(gpaPoints, width));
  if (focus) fig.focus({ preventScroll: true });
}
addEventListener("resize", () => requestAnimationFrame(() => drawGpaChart()));

// Pointing at the chart (or dragging along it) picks the nearest semester.
function gpaAt(e) {
  const fig = e.target.closest?.("#gpa-chart");
  if (!fig || gpaPoints.length < 2) return undefined;
  const box = fig.getBoundingClientRect();
  const f = gpaFrame(gpaPoints, box.width);
  const i = Math.floor((e.clientX - box.left - f.left) / f.step);
  return gpaPoints[Math.max(0, Math.min(gpaPoints.length - 1, i))].sem.id;
}
function pickGpa(id) {
  if (id === hero.gpaPick) return;
  hero.gpaPick = id;
  if (id) haptic.select();
  drawGpaChart();
}
document.addEventListener("pointerdown", (e) => {
  const id = gpaAt(e);
  if (id !== undefined) pickGpa(id);
  else if (hero.gpaPick) pickGpa(null);
});
document.addEventListener("pointermove", (e) => {
  if (e.pointerType !== "mouse" && !e.buttons) return;
  const id = gpaAt(e);
  if (id !== undefined) pickGpa(id);
  else if (e.pointerType === "mouse" && hero.gpaPick) pickGpa(null);
});
document.addEventListener("keydown", (e) => {
  if (!e.target.closest?.("#gpa-chart") || gpaPoints.length < 2) return;
  const i = gpaPoints.findIndex((p) => p.sem.id === hero.gpaPick);
  const last = gpaPoints.length - 1;
  const to = { ArrowRight: i < 0 ? 0 : Math.min(last, i + 1), ArrowLeft: i < 0 ? last : Math.max(0, i - 1), Home: 0, End: last }[e.key];
  if (to !== undefined) pickGpa(gpaPoints[to].sem.id);
  else if (e.key === "Escape" && i >= 0) pickGpa(null);
  else return;
  e.preventDefault();
});

// ---- a subject in Hero that isn't one of our courses: its own page ------------------------
function findHeroSubject(key) {
  const at = String(key ?? "").indexOf(":");
  if (at < 0) return null;
  const id = key.slice(0, at);
  const book = hero.cache.books[id];
  const s = book?.subjects?.find((x) => x.name === key.slice(at + 1));
  return s ? { sem: hero.cache.semesters.find((x) => x.id === id) ?? { id, name: "" }, book, s } : null;
}

const heroTime = (at) => fmtIn(HERO_TZ, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at * 1000);
const heroWeekday = (at) => fmtIn(HERO_TZ, { weekday: "short" }).format(at * 1000);
const dayCol = (at) => `<div class="day">${at
  ? `<b>${fmtIn(HERO_TZ, { day: "numeric" }).format(at * 1000)}</b><small>${fmtIn(HERO_TZ, { month: "short" }).format(at * 1000)}</small>`
  : "<b>–</b>"}</div>`;

// Long lists show their first rows, and the rest behind "Show N more".
function rowsWithMore(rows, shown) {
  if (rows.length <= shown + 1) return rows.join("");
  return `${rows.slice(0, shown).join("")}<details class="more"><summary>Show ${rows.length - shown} more</summary>${rows.slice(shown).join("")}</details>`;
}

// Admission rating + exam = final grade, in three tiles.
function equation(g, pf = false) {
  if (g.admission === null && g.exam === null && g.retake === null && g.final === null) return "";
  const mark = finalMark(g, pf);
  const term = (label, value, note, cls = "") =>
    `<div class="term${value === null ? " unknown" : ""}${cls}"><small>${label}</small><b>${value === null ? "?" : fmt(value)}</b><i>${note}</i></div>`;
  return `<div class="eq" role="group" aria-label="Final grade: 60% admission rating and 40% exam">
      ${term("Admission", g.admission, "60%")}<span class="op">+</span>
      ${term(g.retake !== null ? "Retake" : "Exam", g.retake ?? g.exam, "40%")}<span class="op">=</span>
      ${term("Final", g.final, mark ?? "&nbsp;", mark ? ` total g-${family(mark)}` : "")}
    </div>`;
}

// Hero's other columns, those with a mark: the average of the lesson marks,
// self-study, the midterm and the rating of each rating period.
const COLUMNS = [["average", "Average"], ["selfStudy", "Self-study"], ["midterm", "Midterm"], ["rating", "Rating"]];
function periodRows(g, { midterm = null } = {}) { // midterm: one that's shown already
  const many = g.periods.length > 1;
  return g.periods.flatMap((p, i) => COLUMNS.filter(([key]) => p[key] !== null && !(key === "midterm" && p[key] === midterm))
    .map(([key, label]) => [many ? `${label}, period ${i + 1}` : label, p[key]]));
}
const kvList = (rows) => (rows.length ? `<div class="kv">${rows.map(([k, v]) => `<div><span>${esc(k)}</span><b>${fmt(v)}</b></div>`).join("")}</div>` : "");
function breakdown(g) {
  const rows = periodRows(g);
  if (g.retake !== null && g.exam !== null) rows.push(["Exam, first try", g.exam]);
  return kvList(rows);
}

// A grade and the exam score it needs: ✓ when any score will do, ✕ when even
// 100 won't.
const needText = (need) => (need === null ? ["✕", " off", "out of reach"]
  : need === 0 ? ["✓", " ok", "any score"] : [fmt(need), "", `${fmt(need)} or more`]);
function needChip(label, need, fam = family(label)) {
  const [value, cls, says] = needText(need);
  return `<div class="nchip g-${fam}${cls}" role="listitem" aria-label="${label}: ${says}"><span>${label}</span><b>${value}</b></div>`;
}

// Whether Hero lets the student take the exam (once it has set the admission rating).
const admittedLine = (g) => (g.admission === null || g.admitted === null ? ""
  : g.admitted ? '<p class="adm ok">✓ Admitted to the exam</p>'
    : '<p class="adm bad">Hero shows you as not admitted to this exam.</p>');

// Before the exam: the lowest exam score for each grade (for a pass/fail
// course, to pass).
function examCard(g, columns, pf = false) {
  if (g.exam !== null || g.retake !== null || g.final !== null) return "";
  const basis = admissionOf(g, columns);
  if (!basis) return "";
  const chips = pf ? needChip("Pass", passNeeded(basis.value), "a")
    : GRADES.filter((x) => x.letter !== "F").map((x) => needChip(x.letter, examNeeded(basis.value, x.min))).join("");
  const from = basis.estimated ? `Hero hasn't set your admission rating yet, so this uses your rating so far, ${fmt(basis.value)}. ` : "";
  return `<h2 class="section-head">Exam needed<span class="aside">${pf ? "To pass" : "For each grade"}</span></h2>
    <section class="card">${admittedLine(g)}<div class="needs-grid${pf ? " one" : ""}" role="list">${chips}</div></section>
    <p class="note">${esc(from)}Final grade = 60% admission rating + 40% exam. ✓: any score will do. ✕: out of reach, even with 100.</p>`;
}

// Hero's grade for a course: admission rating + exam = final grade, then its
// other columns.
function gradeCard(title, g, { pf = false, credits = null } = {}) {
  const about = [pf ? "Pass/fail" : null, credits ? pluralize(credits, "credit") : null].filter(Boolean).join(" · ");
  const notes = [
    g.early === undefined ? "" : `Hero shows a final grade of ${fmt(g.early)} before the exam. It counts once the exam is in.`,
    pf ? `A pass/fail course: a final grade of ${PASS} or more passes. It shows P or F and doesn't count toward your GPA.` : "",
  ].filter(Boolean).join(" ");
  return `<h2 class="section-head">${title}${about ? `<span class="aside">${esc(about)}</span>` : ""}</h2>
    <section class="card hgrade">${equation(g, pf) + breakdown(g) || '<p class="hero-none">No grades in Hero yet.</p>'}</section>
    ${notes ? `<p class="note">${esc(notes)}</p>` : ""}`;
}

// Hero's own numbers for one of our courses before its final grade, but for the
// midterm, which goes in its box. They don't follow the course's formula, so
// the app doesn't work anything out from them.
function inHeroNumbers(c, g) {
  const rows = [
    ...periodRows(g, { midterm: heroScoresOf(c).find((e) => e.key === "midterm")?.v }),
    ["Admission rating", g.admission],
    ["Exam", g.exam],
    ["Retake", g.retake],
    ["Final grade, before the exam", g.early ?? null],
  ].filter(([, v]) => v !== null);
  return !rows.length ? "" : `<div class="in-hero">${rows.map(([k, v]) => `<span class="nw">${esc(k)} <b>${fmt(v)}</b></span>`).join("")}</div>
    <p class="note">Hero works out its ratings its own way, not with this course's formula, so they aren't used here.${g.early === undefined ? "" : " Its final grade counts once the exam is in."}</p>`;
}

const MISSED = {
  [ATTENDANCE.late]: ["Late", "warn"],
  [ATTENDANCE.absent]: ["Absent", "bad"],
  [ATTENDANCE.excused]: ["Excused", "none"],
};

// "Lecture № 27" and "Lecture № 28" → "Lecture № 27, 28".
function joinLessons(names) {
  const parts = names.map((n) => /^(.*?\S)\s*(№|#|No\.)?\s*(\d+)$/i.exec(n ?? ""));
  if (parts.length > 1 && parts.every((m) => m && m[1] === parts[0][1] && m[2] === parts[0][2])) {
    return `${parts[0][1]}${parts[0][2] ? ` ${parts[0][2]}` : ""} ${parts.map((m) => m[3]).join(", ")}`;
  }
  return [...new Set(names.filter(Boolean))].join(", ") || "Class";
}

// Classes the student was late for or missed: one row per day (and kind), newest first.
function missedDays(lessons) {
  const days = new Map();
  for (const l of lessons) {
    if (!MISSED[l.status]) continue;
    const key = `${l.at ? dayKey(HERO_TZ, l.at * 1000) : "?"}:${l.status}`;
    if (!days.has(key)) days.set(key, { at: l.at, status: l.status, lessons: [] });
    days.get(key).lessons.push(l);
  }
  return [...days.values()];
}

function missedRow(d) {
  const lessons = [...d.lessons].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  const [label, level] = MISSED[d.status];
  const times = lessons.filter((l) => l.at).map((l) => heroTime(l.at)).join(", ");
  const sub = [d.at ? heroWeekday(d.at) : "", times].filter(Boolean).join(" · ");
  return `<div class="row static">${dayCol(d.at)}
      <div class="body"><div class="t">${esc(joinLessons(lessons.map((l) => l.control ?? l.name)))}</div>${sub ? `<div class="s">${esc(sub)}</div>` : ""}</div>
      <span class="st ${level}">${label}</span></div>`;
}

// Absences against the limit, then the days with missed classes.
function attendanceCard(s) {
  const days = missedDays(s.lessons);
  if (s.used === null && !days.length) return '<section class="card"><p class="hero-none">No attendance in Hero yet.</p></section>';
  const used = s.used ?? 0;
  const limit = s.limit ?? null;
  const counted = s.counted ?? used;
  const fill = limit === null ? null : limit === 0 ? 1 : Math.min(1, counted / limit);
  const late = s.lessons.filter((l) => l.status === ATTENDANCE.late).length;
  const sub = [
    s.unexcused ? `${s.unexcused} unexcused` : null,
    late ? `${late} late` : null,
    limit === null ? null : `${limit}${s.onlyUnexcused ? " unexcused" : ""} allowed`,
  ].filter(Boolean).join(" · ");
  return `<section class="card list hlist">
      <div class="att">
        <div class="att-top"><div class="att-n"><b>${used}</b><span>${used === 1 ? "absence" : "absences"}</span></div>${s.left === null ? "" : leftBadge(s)}</div>
        ${fill === null ? "" : `<div class="meter ${absenceLevel(s.left)}" role="img" aria-label="${counted} of ${limit} allowed absences"><i style="width:${(fill * 100).toFixed(1)}%"></i></div>`}
        ${sub ? `<div class="att-sub">${esc(sub)}</div>` : ""}
      </div>${rowsWithMore(days.map(missedRow), 4)}</section>`;
}

// A lesson with a mark (or only a self-study or homework mark). For one of
// our courses (`c`) this term, it says what the mark counts as in the Grades
// tab, and group admins can tap it to change that for everyone in their group.
const isFresh = (l) => hero.fresh.has(`l|${l.at}|${l.mark}`) || hero.fresh.has(`s|${l.at}|${l.selfStudy}`) || hero.fresh.has(`h|${l.at}|${l.homework}`);
function markRow(l, c = null, slot = null) {
  const fresh = isFresh(l);
  const [mark, kind] = l.mark !== null ? [l.mark, null] : l.selfStudy !== null ? [l.selfStudy, "Self-study"] : [l.homework, "Homework"];
  const sub = [
    kind,
    l.control && l.name && l.name !== l.control ? l.name : null,
    l.at ? `${heroWeekday(l.at)} · ${heroTime(l.at)}` : null,
    l.mark !== null && l.selfStudy !== null ? `Self-study ${fmt(l.selfStudy)}` : null,
    kind !== "Homework" && l.homework !== null ? `Homework ${fmt(l.homework)}` : null,
    MISSED[l.status]?.[0] ?? null,
  ].filter(Boolean).join(" · ");
  const key = c && l.mark !== null ? lessonKey(l) : null;
  const labels = (c && markLabels[c.id]) ?? {};
  const part = key ? lessonPart(c, l, labels) : null;
  const p = part ? partOf(c, part) : null;
  // The part's name, as in the Grades tab: "Quiz 1", "Participation & activities".
  const what = !p ? "Not counted"
    : p.count && !slot ? `Not counted: only ${p.count} ${plural(p.label).toLowerCase()}`
      : `${p.label}${p.count ? ` ${slot}` : ""}`;
  const counts = !key ? "" : `<div class="s counts">${esc(what)}${isLabelled(l, labels) ? " · set by an admin" : ""}</div>`;
  const body = `${dayCol(l.at)}
      <div class="body"><div class="t">${esc(l.control ?? l.name ?? "Class")}${fresh ? '<span class="new-tag">New</span>' : ""}</div>${sub ? `<div class="s">${esc(sub)}</div>` : ""}${counts}</div>
      ${markPill(mark)}`;
  if (!key || !isAdmin) return `<div class="row static">${body}</div>`;
  const open = hero.labeling === `${c.id}|${key}`;
  return `<button class="row${open ? " picking" : ""}" data-action="hero-label" data-lesson="${esc(key)}">${body}</button>${open ? labelPicker(l, c, part, isLabelled(l, labels)) : ""}`;
}

// The admin's choice of what a marked lesson counts as.
function labelPicker(l, c, part, labelled) {
  const name = l.name ?? l.control ?? "this lesson";
  const chip = (value, text, on) => `<button class="plan-chip${on ? " on" : ""}" data-action="hero-label-set" data-part="${esc(value)}"${hero.labelBusy ? " disabled" : ""}>${esc(text)}</button>`;
  return `<div class="label-pick">
      <p>What is “${esc(name)}” in ${esc(c.short)}? Its marks will count this way for everyone in your group.</p>
      <div class="label-chips">
        ${c.parts.map((p) => chip(p.key, p.label, labelled && part === p.key)).join("")}
        ${chip("none", "Not counted", labelled && part === null)}
        ${labelled ? chip("auto", "Automatic", false) : ""}
      </div>
      ${hero.labelError ? `<p class="note bad-note">${esc(hero.labelError)}</p>` : ""}
      <button class="link-btn" data-action="hero-label-cancel">Cancel</button>
    </div>`;
}

function paintMarks() {
  const box = $("#marks");
  if (!box || !hero.marksFor) return;
  const open = box.querySelector("details")?.open;
  const { s, c } = hero.marksFor;
  put(box, c ? marksList(s, c) : `<h2 class="section-head">Marks${markedLessons(s).length ? `<span class="aside">${pluralize(markedLessons(s).length, "mark")}</span>` : ""}</h2>
    <section class="card list hlist">${marksList(s)}</section>`);
  const more = box.querySelector("details");
  if (more && (open || more.querySelector(".picking"))) more.open = true;
}

// The line that opens the marks on one of our courses' pages: how many there
// are and the latest one. There's nothing to open while Hero has no numbers yet.
function paintMarksLine(s) {
  const marked = markedLessons(s);
  const [l] = marked;
  const name = l && (l.control ?? l.name);
  const none = !marked.length && !$("#in-hero").innerHTML;
  const fold = $("#marks-fold");
  fold.hidden = false;
  fold.classList.toggle("none", none);
  if (none) fold.open = false;
  fold.firstElementChild.tabIndex = none ? -1 : 0;
  put($("#marks-title"), `Marks${marked.some(isFresh) ? '<span class="new-tag">New</span>' : ""}`);
  put($("#marks-sub"), !l ? "No marks in Hero yet"
    : esc(`${pluralize(marked.length, "mark")}, latest ${fmt(l.mark ?? l.selfStudy ?? l.homework)}${name ? ` in ${name}` : ""}`));
}

async function setLabel(part) {
  const { c } = hero.marksFor ?? {};
  const lesson = hero.labeling?.split("|").slice(1).join("|");
  if (!c || !lesson || hero.labelBusy) return;
  hero.labelBusy = true;
  hero.labelError = null;
  paintMarks();
  const r = await fetch("/api/mark-part", {
    method: "POST",
    headers: { "X-Telegram-Init-Data": tg.initData, "Content-Type": "application/json" },
    body: JSON.stringify({ course: c.id, lesson, part: part === "auto" ? null : part }),
  }).then(async (res) => (res.ok ? res.json() : { error: (await res.json().catch(() => ({}))).error || "Couldn't save that." }))
    .catch(() => ({ error: "Couldn't save that. Check your connection." }));
  hero.labelBusy = false;
  if (r.error) {
    hero.labelError = r.error;
    haptic.warn();
    return void paintMarks();
  }
  hero.labeling = null;
  adoptMarkParts(r.markParts);
  dataPromise = loadData().then((d) => ({ ...d, markParts: r.markParts }));
  fillFromHero();
  haptic.done();
  paintCourse();
}

// The lessons with a mark, newest first, a row each.
const markedLessons = (s) => s.lessons.filter((l) => l.mark !== null || l.selfStudy !== null || l.homework !== null);
function marksList(s, c = null) {
  const marked = markedLessons(s);
  // Which quiz or project each mark is: the Nth of its part, oldest first (see heroScores).
  const slots = new Map();
  if (c) {
    const seen = {};
    for (const l of [...marked].filter((x) => x.mark !== null).sort((a, b) => (a.at ?? 0) - (b.at ?? 0))) {
      const part = lessonPart(c, l, markLabels[c.id] ?? {});
      const count = part && partOf(c, part).count;
      if (!count) continue;
      seen[part] = (seen[part] ?? 0) + 1;
      slots.set(l, seen[part] <= count ? seen[part] : null);
    }
  }
  const hint = c && isAdmin && marked.some((l) => l.mark !== null)
    ? '<p class="note">You\'re a group admin: tap a mark to say what it counts as. It changes for everyone in your group.</p>' : "";
  return (marked.length ? rowsWithMore(marked.map((l) => markRow(l, c, slots.get(l) ?? null)), 5) : '<p class="hero-none">No marks in Hero yet.</p>') + hint;
}

// What's new in a course since the student last looked, as a card for the top
// of its page. It stays there while the page is open; the marks count as seen.
function newCard(sem, s) {
  const page = subjectKey(sem, s);
  if (hero.freshFor !== page) {
    hero.freshFor = page;
    hero.fresh = new Set();
    hero.freshList = [];
  }
  const fresh = newMarks(sem.id, s);
  if (fresh.length) {
    for (const x of fresh) hero.fresh.add(x.key);
    hero.freshList.push(...newList(fresh));
    markSeen(sem.id, s);
    renderTabbar();
  }
  return hero.freshList.length
    ? `<section class="card new-card"><span class="new-tag">New</span>${esc(hero.freshList.join(", "))}</section>` : "";
}

const backButton = () => (inTg ? "" : `<button class="back" data-action="back" aria-label="Back">${icon("back")}</button>`);
const gradePill = (letter, mark) => `<span class="pill g-${family(letter)}"><b>${letter}</b>${fmt(mark)}</span>`;

// A subject from Hero that isn't one of our courses this term: its grade, the
// exam score each grade needs, its attendance and its marks. (Our courses:
// renderCourse.)
function renderHeroSubject({ sem, book, s }) {
  const g = gradesOf(s, sem);
  const pf = passFail(s);
  const mark = finalMark(g, pf);
  hero.marksFor = { s, c: null };
  view.innerHTML = `
    <header class="topbar" id="topbar">
      ${backButton()}
      <div class="name"><b>${esc(s.name)}</b><small>${esc(semName(sem))}</small></div>
      ${mark ? gradePill(mark, g.final) : ""}
    </header>
    ${newCard(sem, s)}
    ${gradeCard("Grade", g, { pf, credits: creditsFinder()(s) })}
    ${examCard(g, book.columns, pf)}
    <h2 class="section-head">Attendance</h2>
    ${attendanceCard(s)}
    <div id="marks"></div>
    <p class="foot">From Hero ${ago(book.at)}</p>`;
  paintMarks();
}

const old = (at, fresh) => !at || Date.now() - at >= fresh;

// The semesters on the screen: our courses' on a course page, the current one
// and those opened on the GPA page, else those on the Grades tab.
function semestersShown() {
  if (onCoursePage()) return [ourSemester()].filter(Boolean);
  if (nav.course !== "hero") return currentAndOurs();
  const now = nowSemester();
  return hero.cache.semesters.filter((s) => s === now || hero.openSems.has(s.id));
}

// Reads the list of semesters (if it's old) and the gradebooks of those on the
// screen (if they're old, or with `force`), then the rest for the GPA (see
// loadHeroHistory).
async function loadHero({ force = false } = {}) {
  if (!hero.login) return;
  const token = hero.login.token;
  if (force) hero.infoFails = 0;
  try {
    if (!hero.cache.semesters.length || old(hero.cache.listAt, HERO_LIST_FRESH)) {
      if (hero.loading.has("list")) return;
      hero.loading.add("list");
      hero.error = null;
      paintHero();
      try {
        const got = await heroSemesters(token);
        if (hero.login?.token !== token) return; // disconnected meanwhile
        hero.raw = { ...hero.raw, semesters: got.raw };
        hero.cache.semesters = got.semesters;
        hero.cache.listAt = Date.now();
        saveHeroCache();
      } finally {
        hero.loading.delete("list");
      }
    }
    const due = semestersShown().filter((sem) => !hero.loading.has(sem.id) && (force || old(hero.cache.books[sem.id]?.at, HERO_FRESH)));
    if (due.length) {
      hero.error = null;
      const reading = due.map((sem) => readBook(token, sem));
      paintHero();
      const [raw] = await Promise.all(reading);
      if (hero.login?.token !== token) return;
      hero.raw = { ...hero.raw, ...raw };
    }
  } catch (e) {
    heroFailed(e, token);
    return;
  } finally {
    paintHero();
    renderTabbar(); // new marks
  }
  loadHeroProfile(token);
  loadHeroHistory({ credits: force });
}
// Back in the app: what's on the screen is read again if it's old.
document.addEventListener("visibilitychange", () => !document.hidden && loadHero());

// Reads a semester's gradebook and shows it: our courses' marks fill in empty
// boxes. Returns Hero's answer (for "Copy data layout"), or null when Hero was
// disconnected meanwhile.
async function readBook(token, sem) {
  hero.loading.add(sem.id);
  try {
    const ours = isOurTerm(sem);
    const { subjects, columns, raw } = await heroGradebook(token, sem, { ours });
    if (hero.login?.token !== token) return null;
    hero.cache.books[sem.id] = { subjects, columns, at: Date.now() };
    saveHeroCache();
    baselineSeen(sem.id);
    if (ours && !typingScores()) fillFromHero();
    return raw;
  } finally {
    hero.loading.delete(sem.id);
    paintHero();
  }
}

// Reads the student ID from Hero's profile (every HERO_LIST_FRESH) to fill in
// the one for exam rooms. Not reading it is fine: it can be typed in.
async function loadHeroProfile(token) {
  if (hero.loading.has("profile") || !old(hero.cache.profileAt, HERO_LIST_FRESH)) return;
  hero.loading.add("profile");
  try {
    const { profile, raw } = await heroProfile(token);
    await sync.read; // as in fillFromHero
    if (hero.login?.token !== token) return;
    hero.raw = { ...hero.raw, profile: raw };
    hero.cache.profileAt = Date.now();
    saveHeroCache();
    adoptHeroProfile(profile);
  } catch (e) {
    if (hero.login?.token !== token) return;
    if (e.raw) hero.raw = { ...hero.raw, ...e.raw };
    if (!(e instanceof HeroError)) console.error(e);
    else if (e.kind !== "network") { // tried again with the lists, not on every visit
      hero.cache.profileAt = Date.now();
      saveHeroCache();
    }
  } finally {
    hero.loading.delete("profile");
  }
}

// Fills in the student ID from Hero when none is saved. Only once per ID: if
// the student clears it or types another one, that's kept.
function adoptHeroProfile({ sid }) {
  if (!sid || state.sid || state.heroSid === sid) return;
  state.sid = sid;
  state.heroSid = sid;
  save();
  refreshData();
}

// Reads the pages of these courses that aren't on the phone yet (see infoOf),
// three at a time. Logged out or offline: throws. After three that can't be
// read, the rest wait for the next visit (or Refresh); one that couldn't be
// read is tried again after HERO_PAST_FRESH. True when something came in.
async function loadSubjectInfo(token, subjects) {
  const due = (s) => {
    const key = infoKey(s);
    const info = key ? hero.cache.info[key] : null;
    return !!key && (!info || (!!info.failed && old(info.at, HERO_PAST_FRESH)));
  };
  const todo = subjects.filter(due);
  let changed = false;
  while (todo.length && hero.infoFails < 3) {
    const got = await Promise.all(todo.splice(0, 3).map((s) => heroSubjectInfo(token, s).then(({ info, raw }) => {
      if (!hero.raw?.subject) hero.raw = { ...hero.raw, subject: raw }; // one is enough for "Copy data layout"
      return [s, { ...info, at: Date.now() }];
    }, (e) => {
      if (e.kind === "expired" || e.kind === "network") throw e;
      if (!(e instanceof HeroError)) console.error(e);
      if (e.raw) hero.raw = { ...hero.raw, ...e.raw };
      hero.infoFails += 1;
      return [s, { failed: true, at: Date.now() }];
    })));
    if (hero.login?.token !== token) return false;
    for (const [s, info] of got) hero.cache.info[infoKey(s)] = info;
    saveHeroCache();
    changed = true;
  }
  return changed;
}

// The GPA needs every semester's final grades, each course's page (whether
// it's pass/fail, and its credits), and Hero's list of subjects (the credits
// of courses whose page has none). The pages of the courses on the screen come
// first; then the semesters not read yet (or not for HERO_PAST_FRESH) are read
// in the background, one at a time, the latest first, each with its courses'
// pages. `credits` reads the list of subjects again as well. What can't be
// read is tried again on the next visit.
async function loadHeroHistory({ credits = false } = {}) {
  if (!hero.login || hero.loading.has("history")) return;
  const token = hero.login.token;
  hero.loading.add("history");
  hero.historyError = false;
  paintHero();
  const pages = async (sem) => {
    if (await loadSubjectInfo(token, hero.cache.books[sem?.id]?.subjects ?? [])) paintHero();
  };
  try {
    await pages(semestersShown()[0]);
    if (hero.login?.token !== token) return;
    if (credits || old(hero.cache.credits?.at, HERO_LIST_FRESH)) {
      const got = await heroCredits(token).catch((e) => {
        if (e.kind === "expired" || e.kind === "network") throw e;
        if (e.raw) hero.raw = { ...hero.raw, ...e.raw };
        return { credits: null }; // the GPA then counts every course the same; tried again later
      });
      if (hero.login?.token !== token) return;
      if (got.raw) hero.raw = { ...hero.raw, subjects: got.raw };
      hero.cache.credits = { ...got.credits, at: Date.now() };
      saveHeroCache();
      paintHero();
    }
    const t = Date.now() / 1000;
    for (const sem of hero.cache.semesters) {
      if (sem.start !== null && sem.start > t) continue; // hasn't started
      if (!hero.loading.has(sem.id) && old(hero.cache.books[sem.id]?.at, HERO_PAST_FRESH)) {
        try {
          await readBook(token, sem);
        } catch (e) {
          // Logged out or offline: stop. Anything else: on to the next semester.
          if (e.kind === "expired" || e.kind === "network") throw e;
          if (!(e instanceof HeroError)) console.error(e);
          if (hero.login?.token === token) hero.historyError = true;
        }
      }
      if (hero.login?.token !== token) return;
      await pages(sem);
    }
  } catch (e) {
    if (e.kind === "expired") heroFailed(e, token);
    else if (hero.login?.token === token) {
      if (!(e instanceof HeroError)) console.error(e);
      hero.historyError = true;
    }
  } finally {
    hero.loading.delete("history");
    paintHero();
  }
}

// Shows what went wrong. With an expired login there are no absences or new
// marks to show: the Grades tab and the course pages offer to log in again
// (connectRow), and the GPA page turns into the login form.
function heroFailed(e, token) {
  if (hero.login?.token !== token) return;
  if (e.raw) hero.raw = { ...hero.raw, ...e.raw };
  if (!(e instanceof HeroError)) console.error(e);
  hero.error = { message: e instanceof HeroError ? e.message : "Something went wrong while reading Hero.", kind: e.kind ?? "error" };
  if (e.kind === "expired") forgetHero({ expired: true });
}

// Removes Hero's login and everything read from Hero from this phone (the
// email stays, to fill in the form). `expired`: Hero ended the login.
function forgetHero({ expired = false } = {}) {
  hero.login = null;
  hero.expired = expired;
  hero.cache = heroCache(null);
  hero.openSems.clear();
  hero.gpaPick = null;
  hero.historyError = false;
  hero.infoFails = 0;
  hero.raw = null;
  hero.scan = null;
  hero.sim = null;
  hero.seen = {};
  hero.freshFor = null;
  writeJson(HERO_SEEN_KEY, null);
  hero.layout = null;
  hero.copied = false;
  keepHeroEmail();
  writeJson(HERO_CACHE_KEY, null);
}
const keepHeroEmail = () => writeJson(HERO_KEY, hero.email || hero.expired ? { email: hero.email, expired: hero.expired } : null);

async function copyHeroLayout() {
  if (!hero.raw) await loadHero({ force: true });
  if (!hero.raw) return;
  // A course's page too, when none was read on this visit (they're kept on the phone).
  const s = hero.raw.subject ? null : hero.cache.books[nowSemester()?.id]?.subjects?.find(infoKey);
  if (s && hero.login) {
    await heroSubjectInfo(hero.login.token, s).then(({ raw }) => {
      hero.raw = { ...hero.raw, subject: raw };
    }, (e) => {
      if (e.raw) hero.raw = { ...hero.raw, ...e.raw };
    });
  }
  const text = JSON.stringify(dataLayout(hero.raw), null, 1);
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch {
    // no clipboard access here: show the text to copy by hand
  }
  hero.copied = copied;
  hero.layout = copied ? null : text;
  (copied ? haptic.done : haptic.tap)();
  paintHero();
  if (!copied) $("#hero-links textarea.layout")?.select();
}

document.addEventListener("click", (e) => {
  const action = e.target.closest("[data-action^=hero-]")?.dataset.action;
  if (!action) return;
  if (action === "hero-open") {
    haptic.select();
    hero.error = null;
    openPage({ course: "hero" });
    $("[data-form=hero] input[name=email]")?.focus();
  }
  if (action === "hero-cancel") {
    haptic.select();
    if (hero.expired) { // not now: stop asking
      hero.expired = false;
      keepHeroEmail();
    }
    back();
  }
  if (action === "hero-scan") startScan();
  if (action === "hero-sim") {
    haptic.select();
    hero.sim = hero.sim === null ? undefined : null; // undefined: open, at this semester's GPA so far
    paintHero();
  }
  if (action === "hero-label") {
    haptic.select();
    const key = `${hero.marksFor?.c?.id}|${e.target.closest("[data-lesson]").dataset.lesson}`;
    hero.labeling = hero.labeling === key ? null : key;
    hero.labelError = null;
    paintMarks();
  }
  if (action === "hero-label-cancel") {
    hero.labeling = null;
    paintMarks();
  }
  if (action === "hero-label-set") setLabel(e.target.closest("[data-part]").dataset.part);
  if (action === "hero-scan-close") {
    hero.scan = null;
    paintHero();
  }
  if (action === "hero-refresh") {
    haptic.tap();
    loadHero({ force: true });
  }
  if (action === "hero-layout") copyHeroLayout();
  if (action === "hero-disconnect") {
    confirmThen("Disconnect Hero on this phone? The scores in the app stay.", () => {
      forgetHero();
      hero.error = null;
      haptic.done();
      back();
    });
  }
});

document.addEventListener("submit", async (e) => {
  const form = e.target.closest("[data-form=hero]");
  if (!form) return;
  e.preventDefault();
  if (hero.connecting) return;
  const email = form.elements.email.value.trim();
  const pass = form.elements.pass.value;
  const note = $("#hero-note");
  const button = form.querySelector("button[type=submit]");
  const say = (text, bad = false) => {
    if (!note) return;
    note.textContent = text;
    note.classList.toggle("bad", bad);
  };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    form.elements.email.classList.add("bad");
    haptic.warn();
    return say("Type the email you use for Hero.", true);
  }
  if (!pass) {
    form.elements.pass.classList.add("bad");
    haptic.warn();
    return say("Type your Hero password.", true);
  }
  hero.connecting = true;
  button.disabled = true;
  say("Connecting to Hero…");
  try {
    const token = await heroLogin(email, pass);
    hero.email = email;
    hero.login = { token, email }; // never the password
    writeJson(HERO_KEY, hero.login);
    hero.cache = heroCache(null);
    saveHeroCache();
    hero.connecting = false;
    hero.expired = false;
    hero.error = null;
    haptic.done();
    if (nav.course === "hero") back(); // to the page it was opened from
    loadHero({ force: true });
  } catch (err) {
    hero.connecting = false;
    button.disabled = false;
    haptic.warn();
    say(err instanceof HeroError ? err.message : "Couldn't connect to Hero.", true);
  }
});
document.addEventListener("input", (e) => {
  if (e.target.closest("[data-form=hero]")) e.target.classList.remove("bad");
});

// ---- your rows from linked sheets (exam rooms and the like) ----------------------
const courseById = (id) => COURSES.find((c) => c.id === id) ?? null;

function ago(ms, now = Date.now()) {
  const min = Math.round((now - ms) / 6e4);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

// "Mon 4 Jan, 09:45–11:45", "Tomorrow" (no time given) or, for sheets
// without dates, "Monday, 09:45–11:45".
function whenText(e, tz, { timeOnly = false } = {}) {
  const end = e.end ? `–${e.end}` : "";
  if (e.due) {
    const text = dueText(tz, e.due);
    if (e.allDay) return text.split(", ")[0];
    return `${timeOnly ? text.split(", ").pop() : text}${end}`;
  }
  return [e.day, e.start ? `${e.start}${end}` : ""].filter(Boolean).join(", ");
}

// "New", or "Moved from MATH 106" from the values a recheck replaced.
function changeText(c, tz) {
  if (c.new) return "New";
  const was = [];
  if ("room" in c) was.push(c.room || "no room");
  else if ("seat" in c) was.push(c.seat ? `seat ${c.seat}` : "no seat");
  if ("due" in c || "day" in c || "start" in c) {
    const day = c.due ? fmtIn(tz, { weekday: "short", day: "numeric", month: "short" }).format(c.due) : c.day;
    was.push([day, c.start].filter(Boolean).join(", ") || "no time");
  }
  return was.length ? `Moved from ${was.join(" · ")}` : "Changed";
}

// One of the student's rows: when it starts, what it is, and where.
// `tag` adds the sheet's name; on a course page the sheet's name is the title.
// `open` makes it a button that opens its course's page, with only the start
// time and the room under it, as in "Coming up".
function entryRow(e, tz, { tag = false, inCourse = false, timeOnly = false, open = false } = {}) {
  const course = courseById(e.course);
  const title = inCourse ? e.sheet : course ? `${course.emoji} ${course.short}` : e.title;
  let tile;
  if (!e.due) tile = `<div class="due"><b>${esc((e.day ?? "").slice(0, 3)) || "–"}</b><small>${esc(e.start ?? "")}</small></div>`;
  else if (e.due <= Date.now()) tile = '<div class="due soon"><b>Now</b><small>started</small></div>';
  else {
    const left = timeLeft(e.due, tz);
    tile = `<div class="due ${left.urgency}"><b>${left.text}</b><small>left</small></div>`;
  }
  if (open && course) {
    const start = whenText({ ...e, end: null }, tz);
    return `<button class="row" data-course="${course.id}">${tile}
      <div class="body"><div class="t">${esc(title)}</div>
        <div class="s"><span class="tag">${esc(e.sheet)}</span> · <span class="nw">${esc(start)}</span></div>${examWhere(e) ? `<div class="s"><span class="tag">${esc(examWhere(e))}</span></div>` : ""}
        ${e.changed ? `<span class="changed">${esc(changeText(e.changed, tz))}</span>` : ""}</div>${chevron}</button>`;
  }
  // The time range stays on one line: "Tomorrow, 09:45–11:45".
  const full = whenText(e, tz, { timeOnly });
  const cut = full.lastIndexOf(", ");
  const when = cut < 0 ? esc(full) : `${esc(full.slice(0, cut + 1))} <span class="nw">${esc(full.slice(cut + 2))}</span>`;
  const sub = [tag && !inCourse ? `<span class="tag">${esc(e.sheet)}</span>` : "", when].filter(Boolean).join(" · ");
  const where = e.room || e.seat
    ? `<div class="where">${e.room ? `<b>${esc(e.room)}</b>` : ""}<small>${e.seat ? `seat ${esc(e.seat)}` : "room"}</small></div>`
    : "";
  return `<div class="row static">
      ${tile}
      <div class="body"><div class="t">${esc(title)}</div>${sub ? `<div class="s">${sub}</div>` : ""}
        ${e.changed ? `<span class="changed">${esc(changeText(e.changed, tz))}</span>` : ""}</div>
      ${where}</div>`;
}

// Deadlines and your rows (exams…) within the next 3 days, soonest first.
const dueSoon = (r) => [
  ...(r.deadlines ?? []).map((d) => ({ due: d.due, deadline: d })),
  ...(r.personal ?? []).filter((e) => e.due).map((e) => ({ due: e.due, entry: e })),
].filter((x) => x.due - Date.now() < 3 * DAY).sort((a, b) => a.due - b.due);

// "Coming up" on the Grades tab: the first three of those, and the next exam,
// however far off it is. It's above the courses but comes from the bot, so it's
// there a moment later: until then its place is kept, with as many rows as last
// time, and the courses don't move.
const SOON_KEY = "soon-rows-v1";
const soonSection = (rows) => (!rows ? ""
  : `<h2 class="section-head">Coming up<button data-go-tab="deadlines">See all</button></h2>${rows}`);
function comingUp(r) {
  const list = dueSoon(r).slice(0, 3);
  const exam = examsOf(r)[0];
  if (exam && !list.some((x) => (x.entry ?? x.deadline) === (exam.entry ?? exam.deadline))) list.push(exam);
  return list.map((x) => (x.entry ? entryRow(x.entry, r.tz, { tag: true, open: true }) : deadlineRow(x.deadline, r.tz)));
}

// ---- materials ----------------------------------------------------------------
const LINK_KINDS = {
  channel: { tile: "channel", icon: "send", sub: (l) => `@${l.url.split("/").pop()} on Telegram`, title: (l) => l.label.split(" · ")[0] },
  sheet: { tile: "sheet", icon: "sheet", sub: () => "Google Sheets", title: (l) => l.label },
  site: { tile: "site", icon: "globe", sub: (l) => new URL(l.url).hostname, title: (l) => l.label },
};
const kindOf = (url) =>
  url.startsWith("https://t.me/") ? "channel" : url.startsWith("https://docs.google.com/spreadsheets/") ? "sheet" : "site";

function materialRows(c) {
  const row = (tile, ic, title, sub, url) => `<a class="row" href="${esc(url)}" data-link>
      <div class="tile ${tile}">${icon(ic)}</div>
      <div class="body"><div class="t">${esc(title)}</div><div class="s">${esc(sub)}</div></div>
      ${chevron}</a>`;
  return materialLinks(c).map(([...args]) => row(...args)).join("");
}

// [tile, icon, title, subtitle, url] for each of a course's links.
function materialLinks(c) {
  return [
    c.materialsByProfessor
      ? ["drive", "folder", "Professor's Drive", "Course files from the professor", c.materials]
      : ["drive", "folder", "Class Drive", "Kept up to date by classmates", c.materials],
    ["doc", "doc", "Syllabus", "Post in the class group", c.syllabus],
    ...(c.links ?? []).map((l) => {
      const k = LINK_KINDS[kindOf(l.url)];
      return [k.tile, k.icon, k.title(l), k.sub(l), l.url];
    }),
  ];
}

// ---- navigation ---------------------------------------------------------------
const view = $("#view");
const tabbar = $("#tabbar");
const TABS = [
  ["grades", "Grades", "cap"],
  ["deadlines", "Deadlines", "calendar"],
  ["materials", "Materials", "book"],
];
// The page that's open: a tab, or on top of it `course` (one of ours, "plan" for
// the finals planner, "hero" for the GPA from Hero or its login form) or
// `subject` (another one in Hero, "<semester id>:<name>").
const nav = { tab: "grades", course: null, subject: null };
const trail = []; // the pages Back returns to, the last one first to go: { tab, course, subject, y }
let soonCount = 0;
// A page on top of a tab: no tab bar, and a back button.
const inDetail = () => !!(nav.course || nav.subject);
const onCoursePage = () => !!nav.course && !!courseById(nav.course);

// Shows a page, scrolled down by `y`.
function go({ tab = nav.tab, course = null, subject = null }, y = 0) {
  Object.assign(nav, { tab, course, subject });
  edited = false;
  render();
  if (nav.tab === "grades" || inDetail()) loadHero(); // what it shows from Hero, if that's old
  // On the next frame again, once the deadlines on the page are back in place.
  scrollTo(0, y);
  if (y) requestAnimationFrame(() => scrollTo(0, y));
}
// Opens a page on top of this one. Back returns here, to the same place.
function openPage(page) {
  trail.push({ ...nav, y: scrollY });
  go(page);
}
function back() {
  const { y, ...page } = trail.pop() ?? {};
  go(page, y);
}

// Shows new scores or labels: a course page is updated in place.
const refreshPage = () => (onCoursePage() ? paintCourse() : render({ animate: false }));

function render({ animate = true } = {}) {
  renderId++;
  const subject = nav.subject ? findHeroSubject(nav.subject) : null;
  if (!subject) nav.subject = null; // Hero was disconnected meanwhile
  if (!inDetail()) trail.length = 0;
  if (!subject && !onCoursePage()) {
    hero.freshFor = null; // what was new on a course page counts as seen now
    hero.freshList = [];
  }
  view.className = `view ${inDetail() ? "detail" : nav.tab}`;
  if (subject) renderHeroSubject(subject);
  else if (onCoursePage()) renderCourse(courseById(nav.course));
  else if (nav.course === "plan") renderPlan();
  else if (nav.course === "hero") renderHero();
  else if (nav.tab === "deadlines") renderDeadlines();
  else if (nav.tab === "materials") renderMaterials();
  else renderGrades();
  if (animate) {
    void view.offsetWidth; // restart the entrance animation
    view.classList.add("enter");
  }
  renderTabbar();
  applyChrome();
}

function renderTabbar() {
  tabbar.hidden = inDetail();
  put(tabbar, TABS.map(([id, label, ic]) => `
    <button class="tab" data-tab="${id}"${nav.tab === id ? ' aria-current="page"' : ""}>
      ${icon(ic)}<span>${label}</span>
      ${id === "deadlines" && soonCount ? `<i class="dot" title="Due within 3 days">${soonCount}</i>` : ""}
      ${id === "grades" && heroNewCount() ? `<i class="dot info" title="Courses with new marks">${heroNewCount()}</i>` : ""}
    </button>`).join(""));
}

tabbar.addEventListener("click", (e) => {
  const id = e.target.closest("[data-tab]")?.dataset.tab;
  if (!id) return;
  if (id === nav.tab && !inDetail()) return scrollTo({ top: 0, behavior: "smooth" });
  haptic.select();
  go({ tab: id });
});

// Telegram's back button (top left) leaves a course page; Android's back key too.
function applyChrome() {
  if (!inTg) return;
  if (can("6.1")) attempt(() => (inDetail() ? tg.BackButton.show() : tg.BackButton.hide()));
  if (can("7.10")) {
    const bar = tg.themeParams?.section_bg_color || tg.themeParams?.bg_color;
    attempt(() => tg.setBottomBarColor(inDetail() ? "secondary_bg_color" : bar || "bg_color"));
  }
}

// Links: t.me links stay inside Telegram, others open in the browser.
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-link]");
  if (a) {
    e.preventDefault();
    haptic.tap();
    if (!inTg) return void window.open(a.href, "_blank", "noopener");
    return void attempt(() => (a.href.startsWith("https://t.me/") ? tg.openTelegramLink(a.href) : tg.openLink(a.href)));
  }
  const action = e.target.closest("[data-action]")?.dataset.action;
  if (action === "back") back();
  if (action === "use-hero") useHeroScores(e.target.closest("[data-action]").dataset.id);
  if (action === "home") attempt(() => tg.addToHomeScreen());
  if (action === "sync-on" || action === "sync-off") setSync(action === "sync-on");
  if (action === "recheck") {
    haptic.tap();
    refreshData({ recheck: true });
  }
  if (action === "edit-me" || action === "cancel-me") {
    haptic.select();
    editingMe = action === "edit-me";
    render({ animate: false });
    if (editingMe) $("[data-form=me] input, [data-form=me] select")?.focus();
  }
  const goTab = e.target.closest("[data-go-tab]")?.dataset.goTab;
  if (goTab) {
    haptic.select();
    go({ tab: goTab });
  }
  const course = e.target.closest("[data-course]")?.dataset.course;
  if (course) {
    haptic.tap();
    openPage({ course });
  }
  const subject = e.target.closest("[data-subject]")?.dataset.subject;
  if (subject) {
    haptic.tap();
    openPage({ subject });
  }
});

addEventListener("scroll", () => $("#topbar")?.classList.toggle("stuck", scrollY > 2), { passive: true });

// ---- Grades tab -----------------------------------------------------------------
// The calculator: scores typed in, the grades they predict, and the GPA. For
// students who connected Hero it also has their absences, new marks, other
// subjects and overall GPA. The page is drawn once; its parts are repainted in
// place (see put), so a tap isn't lost while Hero is read.
function renderGrades() {
  const name = inTg ? tg.initDataUnsafe?.user?.first_name : null;
  if (!$("#courses")) view.innerHTML = `
    <header class="page-head">
      <h1 class="title">${name ? `Hi, ${esc(name)} 👋` : "Grades"}</h1>
      <p class="subtitle">Economics &amp; Data Science ’28 · ${TERM}</p>
    </header>
    <div id="top"></div>
    <div id="tools"></div>
    <div id="scan"></div>
    <div id="soon"></div>
    <div id="courses"></div>
    <div id="hero-diff"></div>
    <div id="hero-status"></div>
    <p class="note" id="grades-note"></p>
    <div id="hero-row"></div>
    <div id="find-room"></div>
    <div id="home-screen">${homeScreenRow()}</div>
    <div id="sync-foot">${syncFoot()}</div>`;
  paintGrades();
  const before = Math.min(4, readJson(SOON_KEY) || 0);
  if (before && tg?.initData && !painted.has($("#soon"))) put($("#soon"), soonSection(skeleton(before)));
  whenData((r) => {
    const soon = comingUp(r);
    put($("#soon"), soonSection(soon.length && `<section class="card list deadlines">${soon.join("")}</section>`));
    if (!r.error) writeJson(SOON_KEY, soon.length);
    // Sheets of rooms are linked, but the student hasn't said who they are yet.
    const ask = r.sheets?.length && !state.sid && !state.group
      ? `<section class="card list icons"><button class="row" data-go-tab="deadlines">
          <div class="tile idc">${icon("idcard")}</div>
          <div class="body"><div class="t">Find your exam room</div><div class="s">${esc(sheetNames(r.sheets))} · add your student ID</div></div>
          ${chevron}</button></section>`
      : "";
    put($("#find-room"), ask && `<div class="gap"></div>${ask}`);
  });
}

function paintGrades() {
  if (!$("#courses")) return;
  const all = hero.login ? heroGpa() : null;
  const term = termGpa(all);
  put($("#top"), topCard(term, all));
  put($("#tools"), toolButtons(hero.login && canScan(), !!term?.plan.length));
  put($("#scan"), scanResult());
  put($("#courses"), courseLists());
  put($("#hero-diff"), heroDiffRow());
  put($("#hero-status"), hero.login ? heroStatus() : "");
  put($("#grades-note"), esc(gradesNote()));
  // Without Hero: offered here once there are scores, and in the top card before.
  put($("#hero-row"), !hero.login && !hero.expired && term ? `<section class="card list icons">${connectRow()}</section>` : "");
}

// This term's GPA: the grades predicted from the scores of our courses and, for
// students with Hero (`all`, from heroGpa), the final grades that are in and
// their other subjects. `plan`: the courses whose final is still ahead, and
// `rest`: what else counts (both for planFinals), with `kept`, its subjects.
// `unscored`: how many of our courses don't count yet, without scores. null
// before one of our courses counts.
function termGpa(all) {
  const p = all?.points.find((x) => isOurTerm(x.sem));
  if (p?.items.some((x) => x.s.own)) {
    const plan = p.items.filter((x) => x.s.own && x.s.grades.final === null);
    const rest = p.items.filter((x) => !plan.includes(x));
    return {
      gpa: p.gpa, courses: p.courses, of: p.total, credits: p.credits, finals: p.finals, soFar: p.soFar, unscored: p.unscored.length,
      plan: plan.map((x) => ({ ...x.s.own, credits: x.weight })),
      rest: { points: rest.reduce((sum, x) => sum + letterFor(x.mark).points * x.weight, 0), credits: rest.reduce((sum, x) => sum + x.weight, 0) },
      kept: rest.map((x) => x.s),
    };
  }
  const plan = COURSES.filter(hasScores);
  return !plan.length ? null : {
    gpa: gpa(Object.fromEntries(plan.map((c) => [c.id, totalOf(c)]))),
    courses: plan.length, of: COURSES.length, credits: plan.reduce((sum, c) => sum + c.credits, 0), finals: 0, soFar: true,
    unscored: COURSES.length - plan.length, plan, rest: { points: 0, credits: 0 }, kept: [],
  };
}

// Scan attendance and the Finals planner: side by side, or a row when there's
// only one of them.
function toolButtons(scan, plan) {
  if (scan && plan) {
    return `<div class="quick">
      <button data-action="hero-scan"${hero.scan?.busy ? " disabled" : ""}><span class="tile qr">${icon("qr")}</span>${hero.scan?.busy ? "Checking…" : "Scan attendance"}</button>
      <button data-course="plan"><span class="tile plan" aria-hidden="true">🎯</span>Finals planner</button></div>`;
  }
  const row = scan ? scanRow() : plan ? `<button class="row" data-course="plan">
      <div class="tile plan">🎯</div>
      <div class="body"><div class="t">Finals planner</div><div class="s">The finals for the GPA you want</div></div>
      ${chevron}</button>` : "";
  return row && `<section class="card list icons">${row}</section>`;
}

const RING = 2 * Math.PI * 32;
// Where the student stands: this term's GPA (or how to start), then the overall
// GPA from Hero, or the way to connect Hero.
function topCard(term, all) {
  const now = !term ? `<div class="welcome">
        <div class="big-emoji">🎓</div>
        <div><b>See where you stand</b>
          <p>Add your scores in a course to see your predicted grade, the final you need for each grade, and your GPA.</p></div>
      </div>`
    : `<div class="gpa">
        <div class="ring"><svg viewBox="0 0 76 76" aria-hidden="true"><circle class="bg" cx="38" cy="38" r="32"/>
          <circle class="fg" cx="38" cy="38" r="32" stroke-dasharray="${((term.gpa / 4.5) * RING).toFixed(1)} ${RING.toFixed(1)}"/></svg>
          <b>${gpaText(term.gpa)}</b></div>
        <div><div class="label">${term.soFar ? "Predicted GPA" : `${TERM} GPA`}</div>
          <div class="meta">${term.courses} of ${term.of} courses${term.credits ? ` · ${fmt(term.credits)} credits` : ""}</div>
          <div class="meta">${!term.soFar ? "Out of 4.5, from your final grades"
    : term.finals ? `Out of 4.5 · ${term.finals} of ${term.of} final grades in` : "Out of 4.5, with your expected finals"}</div></div>
      </div>`;
  return `<section class="card list icons">${now}${all ? overallRow(all) : hero.expired || !term ? connectRow() : ""}</section>`;
}
// The overall GPA, with and without this semester. Opens the GPA page.
function overallRow({ points, overall, withNow }) {
  const about = readingMore() ? "Reading your semesters from Hero…"
    : withNow ? `${gpaText(withNow.gpa)} with ${openNames(points)} so far`
      : overall ? pluralize(points.length, "semester") : "Every semester's grades, from Hero";
  return `<button class="row" data-course="hero">
      <div class="tile hero">${icon("chart")}</div>
      <div class="body"><div class="t">${overall ? "Overall GPA" : "GPA by semester"}</div><div class="s">${esc(about)}</div></div>
      ${overall && !readingMore() ? `<div class="gp"><b>${gpaText(overall.gpa)}</b></div>` : ""}${chevron}</button>`;
}

// Our courses and, with Hero, the student's other subjects this semester.
function courseLists() {
  const group = (title, list) => (!list.length ? ""
    : `<h2 class="section-head">${esc(title)}${list.some(([c, h]) => summary(c, h).next?.label) ? '<span class="aside">On the final</span>' : ""}</h2>
      <section class="card list badges courses">${list.map(([c, h]) => courseRow(c, h)).join("")}</section>`);
  const sem = hero.login ? nowSemester() : null;
  const book = sem ? hero.cache.books[sem.id] : null;
  const ours = COURSES.map((c) => [c, heroCourse(c)]);
  const others = (book?.subjects ?? []).filter((s) => !pageOf(s)).map((s) => [null, { sem, book, s }]);
  // After our courses' term, the new semester's come first.
  return sem && !isOurTerm(sem) ? group(semName(sem), others) + group(TERM, ours)
    : group("Courses", ours) + group("Other subjects", others);
}

function gradesNote() {
  const sem = hero.login ? nowSemester() : null;
  const early = (hero.cache.books[sem?.id]?.subjects ?? []).filter((s) => gradesOf(s, sem).early !== undefined).map((s) => pageOf(s)?.short ?? s.name);
  return [
    `Not graded yet counts as ${state.ungraded ? "full marks" : "zero"}. You can change this in any course.`,
    // Why a final grade that's in Hero isn't shown.
    early.length === 1 ? `Hero shows a final grade for ${early[0]} before the exam, so it doesn't count until the exam is in.`
      : early.length ? `Hero shows final grades for ${andList(early)} before their exams, so they don't count until the exams are in.` : "",
  ].filter(Boolean).join(" ");
}

// Hero's scores that differ from the ones typed, and one tap to use them.
function heroDiffRow() {
  const found = heroDiffs();
  if (!found.length) return "";
  const byCourse = COURSES.map((c) => [c, found.filter((e) => e.c === c)]).filter(([, es]) => es.length);
  const list = byCourse.map(([c, es]) => `${c.short} — ${diffList(es)}`).join(" · ");
  return `<section class="card list icons"><button class="row" data-action="use-hero">
      <div class="tile hero">${icon("cap")}</div>
      <div class="body"><div class="t">Hero has different marks</div><div class="s">${esc(list)}</div></div>
      <span class="val">Use</span></button></section>`;
}

const sheetNames = (sheets) => (sheets.length === 1 ? sheets[0].label : `${sheets[0].label} and ${sheets.length - 1} more`);
const verb = (sheets, one, many) => (sheets.length === 1 ? one : many);

// "Add to Home Screen" (Bot API 8.0), offered only when the icon isn't there yet.
let homeStatus = null;
const homeScreenRow = () => homeStatus !== "missed" ? "" : `
  <section class="card list icons"><button class="row" data-action="home">
    <div class="tile home">${icon("phone")}</div>
    <div class="body"><div class="t">Add to Home Screen</div><div class="s">Open the class app in one tap</div></div>
    ${chevron}</button></section>`;
if (can("8.0")) {
  attempt(() => tg.checkHomeScreenStatus((status) => {
    homeStatus = status;
    const box = $("#home-screen");
    if (box) box.innerHTML = homeScreenRow();
  }));
  attempt(() => tg.onEvent("homeScreenAdded", () => {
    homeStatus = "added";
    haptic.done();
    const box = $("#home-screen");
    if (box) box.innerHTML = "";
  }));
}

// ---- Deadlines tab ---------------------------------------------------------------
const emptyState = (emoji, title, text) =>
  `<section class="card empty-state"><div class="big-emoji">${emoji}</div><b>${title}</b><p>${text}</p></section>`;
const skeleton = (rows = 3) => `<section class="card list deadlines skeleton">${`<div class="row"><div class="due"></div>
  <div class="body"><div class="bar-sk" style="width:68%"></div><div class="bar-sk" style="width:42%;margin-top:9px"></div></div></div>`.repeat(rows)}</section>`;

function renderDeadlines() {
  view.innerHTML = `
    <header class="page-head"><h1 class="title">Deadlines</h1>
      <p class="subtitle" id="dl-sub">From your class groups</p></header>
    <div id="me"></div>
    <div id="dl-body">${skeleton()}</div>
    <div id="cal"></div>`;
  whenData((r) => {
    const body = $("#dl-body");
    if (r.error) return void (body.innerHTML = emptyState("🔒", "Can't show deadlines here", esc(r.error)));
    paintCal();
    $("#dl-sub").textContent = `From your class groups · ${tzName(r.tz)} time`;
    const me = meSection(r);
    $("#me").innerHTML = me;
    paintDeadlines(r);
  });
}

// The announcements and deadlines (again after an edit, without reading them anew).
function paintDeadlines(r) {
  if (!r) return void loadData().then((d) => !d.error && paintDeadlines(d));
  const body = $("#dl-body");
  if (!body || r.error) return;
  const me = $("#me")?.innerHTML.trim();
  const ann = r.announcements ?? [];
  const editable = isAdmin && dlEdit.editing;
  // Admins: one Edit/Done button, on the first heading.
  let first = isAdmin && (ann.length || r.deadlines.length);
  const head = (label, count) => {
    const mode = first ? `<button data-action="item-mode">${dlEdit.editing ? "Done" : "Edit"}</button>` : "";
    first = false;
    return `<h2 class="section-head">${label}<span class="head-end">${count ? `<span class="aside">${count}</span>` : ""}${mode}</span></h2>`;
  };
  // Announcements first: there are few, and they go once they've happened.
  const annList = ann.length
    ? `${head("Announcements", ann.length)}
      <section class="card list deadlines">${ann.map((a) => announcementRow(a, r.tz, { editable })).join("")}</section>`
    : "";
  const hint = editable ? '<p class="note">Tap one to change its text or time, or to delete it.</p>' : "";
  if (!r.deadlines.length) {
    body.innerHTML = me || ann.length
      ? `${annList}${hint}<h2 class="section-head">Class deadlines</h2><p class="note flat">No upcoming deadlines. 🎉 Admins add them with /deadline in the group.</p>`
      : emptyState("🎉", "No upcoming deadlines", "Admins add them with /deadline in the group.");
    return;
  }
  body.innerHTML = annList + groupDeadlines(r.deadlines, r.tz).map(([label, list]) => `
    ${head(label, list.length)}
    <section class="card list deadlines">${list.map((d) => deadlineRow(d, r.tz, { timeOnly: label === "Today" || label === "Tomorrow", editable })).join("")}</section>`)
    .join("") + (hint || '<p class="note">Tap a deadline to open its topic in the group. The bot reminds that topic 3 days, 1 day and 3 hours before.</p>');
}

// ---- "Add to calendar": a feed of the deadlines and the student's exams ---------------
// The bot makes a secret link (/cal/<token>.ics) that calendar apps subscribe
// to. It has the deadlines of the student's groups and, with their student ID
// or group, their exam times and rooms; it follows the ID saved here.
const cal = { url: null, busy: false, error: null, copied: false, ask: false, text: false };

async function calRequest(action) {
  if (cal.busy) return;
  cal.busy = true;
  cal.error = null;
  paintCal();
  const headers = { "X-Telegram-Init-Data": tg.initData, "Content-Type": "application/json" };
  if (state.sid) headers["X-Student-Id"] = state.sid;
  if (state.group) headers["X-Student-Group"] = state.group;
  const r = await fetch("/api/calendar", { method: "POST", headers, body: JSON.stringify({ action }) })
    .then(async (res) => (res.ok ? res.json() : { error: (await res.json().catch(() => ({}))).error || "Couldn't make your calendar link." }))
    .catch(() => ({ error: "Couldn't make your calendar link. Check your connection." }));
  cal.busy = false;
  cal.copied = false;
  cal.ask = false;
  cal.text = false;
  if (r.error) cal.error = r.error;
  else cal.url = r.url ?? null;
  (r.error ? haptic.warn : haptic.done)();
  paintCal();
}

const webcalOf = (url) => url.replace(/^https:/, "webcal:");
const calLinks = {
  google: (url) => `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcalOf(url))}`,
  apple: (url) => url.replace(/\.ics$/, ""), // a page that hands over the webcal:// link
};

function calCard() {
  if (!tg?.initData) return "";
  const err = cal.error ? `<p class="note bad-note">${esc(cal.error)}</p>` : "";
  if (!cal.url) {
    return `<section class="card list icons"><button class="row" data-action="cal-get"${cal.busy ? " disabled" : ""}>
        <div class="tile cal">${icon("calendar")}</div>
        <div class="body"><div class="t">Add to your calendar</div><div class="s">Deadlines, announcements and your exams</div></div>
        ${cal.busy ? '<span class="val">…</span>' : chevron}</button></section>${err}`;
  }
  const row = (action, tile, ic, title, sub, end = chevron) => `<button class="row" data-action="${action}"${cal.busy ? " disabled" : ""}>
      <div class="tile ${tile}">${icon(ic)}</div>
      <div class="body"><div class="t">${title}</div><div class="s">${sub}</div></div>${end}</button>`;
  const confirm = cal.ask === "reset"
    ? "The old link stops working, in every calendar that has it."
    : "Your calendar link stops working, and the bot forgets it.";
  return `<h2 class="section-head">Your calendar</h2>
    <section class="card list icons">
      ${row("cal-google", "gcal", "calendar", "Google Calendar", "Adds it to your Google account")}
      ${row("cal-apple", "acal", "calendar", "Apple Calendar", "iPhone, iPad and Mac")}
      ${row("cal-copy", "clink", "link", "Copy link", "For Outlook or any other calendar app", cal.copied ? '<span class="val ok">Copied ✓</span>' : "")}
    </section>
    ${cal.text ? `<input class="cal-url" readonly value="${esc(cal.url)}" aria-label="Calendar link">` : ""}
    ${err}
    <p class="note">Your calendar updates by itself every few hours, with new deadlines, announcements and your exam times and rooms. Anyone with the link sees them, so keep it to yourself.</p>
    ${cal.ask
      ? `<div class="cal-ask"><span>${confirm}</span>
          <button class="link-btn danger" data-action="cal-${cal.ask}-yes">${cal.ask === "reset" ? "Make a new link" : "Turn off"}</button>
          <button class="link-btn" data-action="cal-no">Cancel</button></div>`
      : `<div class="cal-more"><button class="link-btn" data-action="cal-reset">New link</button>
          <button class="link-btn danger" data-action="cal-off">Turn off</button></div>`}`;
}
function paintCal() {
  const box = $("#cal");
  if (box) box.innerHTML = calCard();
}

const openOut = (url) => attempt(() => (inTg ? tg.openLink(url) : window.open(url, "_blank", "noopener")));
async function copyCal() {
  let copied = false;
  try {
    await navigator.clipboard.writeText(cal.url);
    copied = true;
  } catch {
    // no clipboard here: show the link to copy by hand
  }
  cal.copied = copied;
  cal.text = !copied;
  (copied ? haptic.done : haptic.tap)();
  paintCal();
  if (!copied) $("#cal .cal-url")?.select();
}

document.addEventListener("click", (e) => {
  const action = e.target.closest("[data-action^=cal-]")?.dataset.action;
  if (!action || cal.busy) return;
  if (action === "cal-get") return void calRequest("link");
  if (action === "cal-google" || action === "cal-apple") {
    haptic.tap();
    return void openOut(calLinks[action.slice(4)](cal.url));
  }
  if (action === "cal-copy") return void copyCal();
  if (action === "cal-reset" || action === "cal-off" || action === "cal-no") {
    haptic.select();
    cal.ask = action === "cal-no" ? false : action.slice(4);
    return void paintCal();
  }
  if (action === "cal-reset-yes") return void calRequest("reset");
  if (action === "cal-off-yes") calRequest("off"); // the answer has no link: the card goes back to its first look
});

// ---- "Just for you": the student's rows from linked sheets ---------------------------
let editingMe = false;

function meSection(r) {
  const sheets = r.sheets ?? [];
  if (editingMe || (!state.sid && !state.group)) return meForm(r);
  const who = [state.sid ? `ID ${state.sid}` : "", state.group ? `Group ${state.group}` : ""].filter(Boolean).join(" · ");
  const bar = `<section class="card list icons"><button class="row" data-action="edit-me">
      <div class="tile idc">${icon("idcard")}</div>
      <div class="body"><div class="t">${esc(who)}</div><div class="s">${state.sid && state.sid === state.heroSid ? `From Hero · ${savedHere().toLowerCase()}` : savedHere()}</div></div>
      <span class="val">Change</span></button></section>`;

  // No sheet linked yet: the ID waits on the phone until one is.
  if (!sheets.length) {
    return `<h2 class="section-head">Just for you</h2>${bar}
      <p class="note flat">No exam room list is linked yet. Your rooms and times will show here as soon as it is.</p>`;
  }

  let rows;
  if (busy === "load") rows = `<h2 class="section-head">${esc(sheets[0].label)}</h2>${skeleton()}`;
  else if (!r.personal?.length) {
    rows = emptyState("🔍", `Nothing for ${esc(who)}`,
      `${esc(sheetNames(sheets))} ${verb(sheets, "has", "have")} no rows for you. Check the number, or tap Recheck if the sheet was just updated.`);
  } else {
    // One section per sheet, in the order the server sent (soonest first).
    const bySheet = new Map();
    for (const e of r.personal) bySheet.set(e.sheet, [...(bySheet.get(e.sheet) ?? []), e]);
    rows = [...bySheet].map(([label, items]) => {
      const link = items[0].link;
      return `<h2 class="section-head">${esc(label)}${link ? `<a href="${esc(link)}" data-link>Open sheet</a>` : ""}</h2>
        <section class="card list deadlines">${items.map((e) => entryRow(e, r.tz)).join("")}</section>`;
    }).join("");
  }
  return `<h2 class="section-head">Just for you</h2>${bar}${rows}${syncLine(r)}`;
}

function meForm(r) {
  const sheets = r.sheets ?? [];
  const groups = r.groups ?? [];
  const byId = !sheets.length || sheets.some((s) => s.who !== "group");
  const title = byId ? "Find your exam room" : "Find your group's room";
  const linked = sheets.length ? `${esc(sheetNames(sheets))} ${verb(sheets, "is", "are")} linked in your class group.` : "";
  const text = !sheets.length
    ? "Add your student ID once. When the exam room list is out, your rooms and times will show here."
    : byId
      ? `${linked} Add your student ID once to see your own rooms and times.`
      : `${linked} Pick your group once to see its rooms and times.`;
  const options = groups.map((g) => `<option value="${esc(g)}"${g === state.group ? " selected" : ""}>${esc(g)}</option>`).join("");
  return `<section class="card me-form">
      <div class="me-top"><div class="tile idc">${icon("idcard")}</div>
        <div><b>${title}</b><p>${text}</p></div></div>
      <form class="me-fields" data-form="me" novalidate>
        ${byId ? `<input class="num" name="sid" inputmode="numeric" autocomplete="off" maxlength="10" enterkeyhint="done"
          placeholder="Your 6-digit ID" value="${esc(state.sid ?? "")}" aria-label="Student ID">` : ""}
        ${groups.length ? `<select class="num" name="group" aria-label="Your group">
          <option value="">${byId ? "Group (optional)" : "Choose your group"}</option>${options}</select>` : ""}
        <button class="btn" type="submit">Save</button>
      </form>
      <p class="me-note" id="me-note">${savedHere()}, and sent only to look up your rows.${byId && !hero.login ? " Connect Hero on the Grades tab and it's filled in for you." : ""}</p>
      ${editingMe ? '<button class="link-btn" data-action="cancel-me">Cancel</button>' : ""}
    </section>`;
}

// When the sheets were read, and the Recheck button.
function syncLine(r) {
  const sheets = r.sheets ?? [];
  let text;
  if (busy === "recheck") text = "Reading the sheet again…";
  else if (lastRecheck?.error) text = `⚠️ ${esc(lastRecheck.error)}`;
  else if (lastRecheck && !lastRecheck.failed && lastRecheck.checked) {
    const changes = lastRecheck.changed;
    text = `Checked ${ago(lastRecheck.at)} · ${changes ? `${changes} change${changes === 1 ? "" : "s"}` : "no changes"}`;
  } else if (lastRecheck && !lastRecheck.failed && lastRecheck.waiting) {
    text = "Already up to date: the sheet was read in the last 2 minutes";
  } else {
    const failed = sheets.filter((s) => s.error);
    const read = Math.min(...sheets.map((s) => s.checkedAt ?? 0));
    text = failed.length
      ? `⚠️ ${esc(failed.length === 1 && sheets.length === 1 ? "" : `${failed[0].label}: `)}${esc(failed[0].error)}`
      : `${esc(sheetNames(sheets))} · read ${read ? ago(read) : "once"}`;
  }
  return `<div class="sync"><span>${text}</span>
    <button class="btn ghost${busy === "recheck" ? " spin" : ""}" data-action="recheck"${busy ? " disabled" : ""}>${icon("refresh")}Recheck</button></div>`;
}

function saveMe(form) {
  const input = form.elements.sid;
  const sid = input ? input.value.replace(/\s+/g, "") : state.sid ?? "";
  const group = form.elements.group ? normGroup(form.elements.group.value) : state.group ?? "";
  const note = $("#me-note");
  const refuse = (text) => {
    input?.classList.add("bad");
    if (note) note.textContent = text;
    haptic.warn();
  };
  if (input && sid && !SID_RE.test(sid)) return refuse("A student ID is 4 to 10 digits, like the one on your student card.");
  if (!sid && !group && !editingMe) return refuse(input ? "Type your student ID first." : "Choose your group first.");
  state.sid = sid || null;
  state.group = group || null;
  editingMe = false;
  lastRecheck = null;
  save();
  haptic.done();
  refreshData();
}

document.addEventListener("submit", (e) => {
  const form = e.target.closest("[data-form=me]");
  if (!form) return;
  e.preventDefault();
  saveMe(form);
});
document.addEventListener("input", (e) => {
  if (e.target.name === "sid") e.target.classList.remove("bad");
});

// ---- Materials tab ------------------------------------------------------------------
function renderMaterials() {
  view.innerHTML = `
    <header class="page-head"><h1 class="title">Materials</h1>
      <p class="subtitle">Drive folders, syllabuses and the professors' links</p></header>
    <div class="folds">${COURSES.map((c) => `
      <details class="card list icons fold" data-fold="${c.id}"${state.open.includes(c.id) ? " open" : ""}>
        <summary class="row">
          <div class="tile emoji">${c.emoji}</div>
          <div class="body"><div class="t">${c.short}</div><div class="s">${c.code} · ${materialLinks(c).length} links</div></div>
          ${chevron}</summary>
        <div class="fold-body">${materialRows(c)}</div>
      </details>`).join("")}</div>`;
}

// Remember which courses are open, so the tab looks the same next time.
document.addEventListener("toggle", (e) => {
  const id = e.target.dataset?.fold;
  if (!id || !e.target.matches("details.fold")) return;
  if (state.open.includes(id) === e.target.open) return; // also fires when a page is drawn open
  state.open = state.open.filter((x) => x !== id);
  if (e.target.open) state.open.push(id);
  haptic.select();
  save();
}, true);

// ---- one course -----------------------------------------------------------------------
const plural = (label) => (label.endsWith("z") ? `${label}zes` : `${label}s`);

function partField(p, s) {
  const weight = p.bonus ? '<span class="w">in %</span>' : `<span class="w">${p.weight}%${p.best ? ` · best ${p.best} of ${p.count}` : ""}</span>`;
  if (p.count) {
    const items = Array.from({ length: p.count }, (_, i) => `<label>${i + 1}
        <input class="num" inputmode="decimal" enterkeyhint="next" data-part="${p.key}" data-i="${i}" placeholder="–"
          value="${show(s.values[p.key]?.[i])}" aria-label="${p.label} ${i + 1}"></label>`).join("");
    return `<div class="group"><div class="head">${plural(p.label)}${weight}</div><div class="items">${items}</div></div>`;
  }
  return `<div class="field"><label for="f-${p.key}">${p.label}${weight}</label>
      <input class="num" id="f-${p.key}" inputmode="decimal" enterkeyhint="next" data-part="${p.key}"
        placeholder="${p.bonus ? "0" : "–"}" value="${show(s.values[p.key])}"></div>`;
}

// ---- exam countdown ---------------------------------------------------------------
// Exams: the student's rows from the linked exam room sheets, and deadlines
// that name an exam ("Game Theory final"), for one of our courses, from two
// hours ago on (so one going on now stays), soonest first.
const EXAM_RE = /\b(final|finals|exam|exams|midterm|mid-term|imtihon|экзамен)\b/i;
const NOT_EXAM_RE = /\b(review|revision|prep|preparation|consultation|practice|mock|sample|registration|results?)\b/i;
function examsOf(r, now = Date.now()) {
  return [
    ...(r.personal ?? []).filter((e) => e.due && e.course && (e.room || EXAM_RE.test(`${e.title} ${e.sheet}`)))
      .map((e) => ({ course: courseById(e.course), due: e.due, title: e.sheet || e.title, room: e.room, seat: e.seat, entry: e })),
    ...(r.deadlines ?? []).filter((d) => EXAM_RE.test(d.title) && !NOT_EXAM_RE.test(d.title))
      .map((d) => ({ course: courseFor(d.title, d.topic), due: d.due, title: d.title, room: null, seat: null, deadline: d })),
  ].filter((x) => x.course && x.due > now - 2 * 3600e3).sort((a, b) => a.due - b.due);
}
const examWhere = (x) => [x.room ? `Room ${x.room}` : "", x.seat ? `seat ${x.seat}` : ""].filter(Boolean).join(", ");
// The only place on a course's page that shows its next exam: with the room, and
// what a recheck of the sheet changed. One from a class deadline opens its topic.
function examCountdown(x, tz) {
  const left = countdown(x.due, tz);
  const cls = `card exam-count${x.due - Date.now() < 3 * DAY ? " soon" : ""}`;
  const changed = x.entry?.changed;
  const inner = `<div class="exam-days"><b>${esc(left.big)}</b>${left.small ? `<small>${left.small}</small>` : ""}</div>
      <div class="body"><div class="t">${esc(x.title)}</div><div class="s">${esc(x.entry ? whenText(x.entry, tz) : dueText(tz, x.due))}</div>
        ${examWhere(x) ? `<div class="s"><span class="tag">${esc(examWhere(x))}</span></div>` : ""}${changed ? `<span class="changed">${esc(changeText(changed, tz))}</span>` : ""}</div>`;
  return x.deadline ? `<a class="${cls}" href="${esc(x.deadline.link)}" data-link>${inner}${chevron}</a>` : `<section class="${cls}">${inner}</section>`;
}

// ---- finals planner -----------------------------------------------------------------
// The lowest final exam scores that reach the GPA picked (see planFinals), for
// the courses that count in the GPA on the Grades tab (termGpa) and whose final
// is still ahead.
function finalsPlan() {
  const term = termGpa(hero.login ? heroGpa() : null);
  const up = [...PLAN_TARGETS].reverse().find((t) => !term || t > term.gpa + 1e-9);
  const target = state.planTarget ?? up ?? PLAN_TARGETS[0];
  return { term, target, plan: term && planFinals(term.plan, (c) => scoresOf(c).values, target, state.ungraded, term.rest) };
}
function renderPlan() {
  if (!$("#plan")) view.innerHTML = `
    <header class="topbar" id="topbar">
      ${backButton()}
      <div class="name"><b>🎯 Finals planner</b><small id="plan-now"></small></div>
    </header>
    <h2 class="section-head">GPA you want</h2>
    <div class="plan-chips" id="plan-chips" role="group" aria-label="GPA you want">${PLAN_TARGETS.map((t) => `<button class="plan-chip" data-plan="${t}">${t.toFixed(2)}</button>`).join("")}</div>
    <div id="plan"></div>
    <p class="note" id="plan-note"></p>`;
  paintPlan();
}
function paintPlan() {
  if (!$("#plan")) return;
  const { term, target, plan } = finalsPlan();
  for (const chip of $("#plan-chips").children) {
    chip.classList.toggle("on", +chip.dataset.plan === target);
    chip.setAttribute("aria-pressed", String(+chip.dataset.plan === target));
  }
  $("#plan-now").textContent = `Now ${term ? gpaText(term.gpa) : "–"} predicted`;
  put($("#plan"), planBody(term, plan));
  const kept = (term?.kept ?? []).map((s) => s.own?.short ?? s.name);
  $("#plan-note").textContent = [
    "Each final is the lowest score that gets its course the letter shown, and the plan keeps the hardest final as low as it can.",
    kept.length ? `${andList(kept)} ${kept.length === 1 ? "counts as it stands" : "count as they stand"}.` : "",
    term?.unscored ? `${pluralize(term.unscored, "course")} without scores ${term.unscored === 1 ? "isn't" : "aren't"} counted, as on the Grades tab.` : "",
    `Not graded yet counts as ${state.ungraded ? "full marks" : "zero"}.`,
  ].filter(Boolean).join(" ");
}
function planBody(term, plan) {
  if (!term) return emptyState("📝", "Add your scores first", "The planner works from your scores so far. Add them in a course on the Grades tab.");
  if (!term.plan.length) return emptyState("🎓", "No finals left to plan", "Your final grades are in.");
  if (!plan) {
    const best = term.plan.reduce((sum, c) => sum + letterFor(totalOf(c, 100)).points * c.credits, term.rest.points)
      / term.plan.reduce((sum, c) => sum + c.credits, term.rest.credits);
    return `<section class="card plan-sum off"><b>Out of reach</b><p>Even with 100 on every final, your GPA would be ${gpaText(best)}.</p></section>`;
  }
  const rows = plan.picks.map((p) => {
    const { credits } = term.credits ? p.course : courseById(p.course.id); // ours when Hero sent none
    const need = p.need === null ? '<span class="val muted">can\'t pass</span>'
      : p.need === 0 ? '<span class="val ok">any score</span>' : `<span class="val"><b>${fmt(p.need)}</b></span>`;
    return `<button class="row course" data-course="${p.course.id}">
        ${badge(p.letter)}
        <div class="body"><div class="t">${p.course.short}</div><div class="s">Now expecting ${fmt(scoresOf(p.course).final)} · ${fmt(credits)} credits</div></div>
        ${need}${chevron}</button>`;
  }).join("");
  const needed = plan.picks.filter((p) => p.need).sort((a, b) => b.need - a.need);
  const used = needed.every((p) => scoresOf(p.course).final === p.need);
  return `<section class="card plan-sum"><b>GPA ${gpaText(plan.gpa)}</b>
      <p>${needed.length ? `The hardest final is ${needed[0].course.short}: ${fmt(needed[0].need)}.` : "Any final scores will do."}</p></section>
    <h2 class="section-head">Final exam needed<span class="aside">Tap a course to see it</span></h2>
    <section class="card list badges">${rows}</section>
    ${needed.length ? `<button class="btn wide" data-action="plan-use"${used ? " disabled" : ""}>${used ? "Set as your expected finals ✓" : "Use these as my expected finals"}</button>` : ""}`;
}
document.addEventListener("click", (e) => {
  const target = e.target.closest("[data-plan]")?.dataset.plan;
  const use = e.target.closest("[data-action=plan-use]");
  if (target) {
    haptic.select();
    state.planTarget = +target;
  } else if (use) {
    const { target: picked, plan } = finalsPlan();
    if (!plan) return;
    haptic.done();
    state.planTarget = picked; // the plan stays, as the predicted GPA goes up
    for (const p of plan.picks) if (p.need) scoresOf(p.course).final = p.need;
  } else return;
  save();
  paintPlan();
});

// On a course page: Hero's scores that aren't in the boxes (one tap uses
// them), and which boxes hold Hero's scores.
function heroPull(c) {
  const diffs = heroDiffs([c], { empty: true });
  const from = fromHeroLine(c);
  const pull = !diffs.length ? "" : `<button class="hero-pull" data-action="use-hero" data-id="${c.id}">
      <span>Hero has ${diffs.map((e) => `${esc(scoreLabel(c, e).toLowerCase())}: <b>${fmt(e.v)}</b>`).join(", ")}</span>
      <span class="val">${diffs.length === 1 ? "Use it" : "Use them"}</span></button>`;
  return pull + (from ? `<p class="hero-from">From Hero: ${esc(from)}</p>` : "");
}

// The lines on a course's page that were left open (the marks, the materials).
// It's the same on every course's page, and kept on this phone.
const MORE_KEY = "course-more-v1";
const moreOpen = new Set([readJson(MORE_KEY)].flat().filter((id) => id === "marks" || id === "materials"));
document.addEventListener("toggle", (e) => {
  const id = e.target.dataset?.more;
  // Also fires when a page is drawn open, and when there's nothing to open (see paintMarksLine).
  if (!id || moreOpen.has(id) === e.target.open || e.target.classList.contains("none")) return;
  if (e.target.open) moreOpen.add(id);
  else moreOpen.delete(id);
  haptic.select();
  writeJson(MORE_KEY, [...moreOpen]);
}, true);

// The page of one of our courses: the student's scores, the grade they predict
// and the final each grade needs, then attendance from Hero and what's coming
// up, then the marks and the materials, a line each that opens. Once Hero has
// the final grade, it comes first and the prediction folds away.
function renderCourse(c) {
  const s = scoresOf(c);
  const done = hasFinal(c);
  const unfolded = !!$(".calc")?.open; // drawn again (scores cleared): stays open
  const prediction = `
    <h2 class="section-head">Your scores<button data-action="clear">Clear</button></h2>
    <section class="card">
      <div id="hero-pull"></div>
      ${c.parts.map((p) => partField(p, s)).join("")}
      <div class="setting"><span>Not graded yet counts as</span>
        <span class="seg" role="group" aria-label="Not graded yet counts as">
          <button data-ungraded="100" aria-pressed="${state.ungraded === 100}">Full marks</button>
          <button data-ungraded="0" aria-pressed="${state.ungraded === 0}">Zero</button>
        </span></div>
    </section>

    <h2 class="section-head">Predicted grade</h2>
    <section class="card" aria-live="polite">
      <div class="res-top">
        <div id="r-badge"></div>
        <div>
          <div class="res-total"><b id="r-total"></b> <span>/ 100</span></div>
          <div class="res-line"><b id="r-points"></b> grade points</div>
          <div class="res-line"><b id="r-secured"></b> secured before the final</div>
        </div>
      </div>
      <div class="scale">
        <div class="bands">${BANDS.map((b) => `<i class="g-${family(b.letter)}" data-band="${b.letter}" style="flex:${b.to - b.min}"></i>`).join("")}</div>
        <div class="marker" id="marker"></div>
      </div>
      <div class="scale-labels">${BANDS.map((b) =>
        `<span class="g-${family(b.letter)}" data-label="${b.letter}" style="left:${(b.min + b.to) / 2}%">${b.letter}</span>`).join("")}</div>
      <div class="final-row">
        <label for="final-n">Final exam <span class="w">${c.finalWeight}%</span></label>
        <input class="num" id="final-n" inputmode="decimal" enterkeyhint="done" value="${fmt(s.final)}">
      </div>
      <input class="slider" id="final" type="range" min="0" max="100" step="0.5" value="${s.final}" style="--p: ${finalFill(s.final)}" aria-label="Expected final exam score">
      <div class="hint-line" id="r-next"></div>
    </section>

    <h2 class="section-head">Final exam needed<span class="aside">Tap one to try it</span></h2>
    <section class="card"><div id="admitted"></div><div class="needs-grid" id="needs"></div></section>
    <p class="note" id="needs-note"></p>
    ${c.note ? `<p class="note">${c.note}</p>` : ""}`;
  view.innerHTML = `
    <header class="topbar" id="topbar">
      ${backButton()}
      <div class="name"><b>${c.emoji} ${c.short}</b><small>${c.code} · ${c.credits} credits</small></div>
      <div id="pill"></div>
    </header>
    <div id="course-new"></div>
    <div id="course-exam"></div>
    ${done ? `<div id="course-final"></div>
      <details class="fold calc"${unfolded ? " open" : ""}><summary class="card row">
        <div class="body"><div class="t">Your scores and prediction</div><div class="s" id="calc-sub"></div></div>${chevron}</summary>${prediction}</details>`
    : prediction}

    <div id="hero-again"></div>
    <div id="attendance-head"></div>
    <div id="attendance"></div>

    <div id="course-deadlines"></div>

    <h2 class="section-head">More</h2>
    <section class="card list icons more-lines">
      <details class="fold" id="marks-fold" data-more="marks" hidden${moreOpen.has("marks") ? " open" : ""}>
        <summary class="row"><div class="tile hero">${icon("cap")}</div>
          <div class="body"><div class="t" id="marks-title">Marks</div><div class="s" id="marks-sub"></div></div>${chevron}</summary>
        <div class="fold-body hlist"><div id="marks"></div><div id="in-hero"></div></div></details>
      <details class="fold" data-more="materials"${moreOpen.has("materials") ? " open" : ""}>
        <summary class="row"><div class="tile drive">${icon("folder")}</div>
          <div class="body"><div class="t">Materials</div><div class="s">${c.links?.length ? `Drive, syllabus and ${pluralize(c.links.length, "more link")}` : "Drive and syllabus"}</div></div>${chevron}</summary>
        <div class="fold-body">${materialRows(c)}</div></details>
    </section>`;

  // Saved only when the student changes something: a newer save on another
  // device would lose against one made by just opening the page.
  const changed = () => {
    save();
    if (showResult(c)) haptic.select();
  };

  // Scores
  const inputs = [...view.querySelectorAll("input[data-part]")];
  for (const [n, input] of inputs.entries()) {
    input.addEventListener("input", () => {
      const r = readNum(input.value);
      input.classList.toggle("bad", !r.ok);
      if (!r.ok) return;
      edited = true;
      setScore(c, { ...boxOf(input), v: r.v });
      changed();
    });
    input.addEventListener("blur", () => {
      if (!input.classList.contains("bad")) return;
      input.classList.remove("bad");
      input.value = show(storedOf(c, boxOf(input)));
    });
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      if (inputs[n + 1]) inputs[n + 1].focus();
      else input.blur();
    });
  }
  for (const b of view.querySelectorAll("[data-ungraded]")) {
    b.addEventListener("click", () => {
      state.ungraded = +b.dataset.ungraded;
      for (const x of view.querySelectorAll("[data-ungraded]")) x.setAttribute("aria-pressed", String(x === b));
      haptic.select();
      changed();
    });
  }
  $("[data-action=clear]").addEventListener("click", () => confirmThen(`Clear your ${c.short} scores on this device?`, () => {
    state.courses[c.id] = blank();
    edited = true; // Hero's scores aren't put straight back
    save();
    haptic.done();
    render({ animate: false });
  }));

  // Expected final: the slider and the box stay in sync.
  const slider = $("#final"), box = $("#final-n");
  const setFinal = (v, from) => {
    s.final = v;
    if (from !== slider) slider.value = v;
    if (from !== box) box.value = fmt(v);
    slider.style.setProperty("--p", finalFill(v));
    changed();
  };
  slider.addEventListener("input", () => {
    box.classList.remove("bad");
    setFinal(+slider.value, slider);
  });
  box.addEventListener("input", () => {
    const r = readNum(box.value);
    box.classList.toggle("bad", !r.ok);
    if (r.ok && r.v !== null) setFinal(r.v, box);
  });
  box.addEventListener("blur", () => {
    box.classList.remove("bad");
    box.value = fmt(s.final);
  });
  box.addEventListener("keydown", (e) => e.key === "Enter" && box.blur());
  $("#needs").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-try]");
    if (!chip) return;
    haptic.tap();
    setFinal(+chip.dataset.try);
  });

  lastLetter = undefined;
  paintCourse();

  whenData((r) => {
    paintCourse(); // whether the student is a group admin is known now
    // The next exam, at the top: the student's own row, with the room, rather than
    // a deadline that day. Neither is listed again below; another row is.
    const exams = examsOf(r).filter((x) => x.course === c);
    const sameDay = exams.filter((x) => dayKey(r.tz, x.due) === dayKey(r.tz, exams[0].due));
    const exam = sameDay.find((x) => x.entry) ?? sameDay[0];
    if (exam) $("#course-exam").innerHTML = examCountdown(exam, r.tz);
    const shown = new Set([exam?.entry, ...sameDay.map((x) => x.deadline)]);
    // This course's deadlines and the student's own rows (e.g. the exam room).
    const mine = [
      ...(r.personal ?? []).filter((e) => e.course === c.id && !shown.has(e))
        .map((e) => ({ due: e.due ?? Infinity, row: entryRow(e, r.tz, { inCourse: true }) })),
      ...(r.deadlines ?? []).filter((d) => courseFor(d.title, d.topic) === c && !shown.has(d))
        .map((d) => ({ due: d.due, row: deadlineRow(d, r.tz, { tag: false }) })),
      ...(r.announcements ?? []).filter((a) => courseFor(a.title, a.topic) === c)
        .map((a) => ({ due: a.due, row: announcementRow(a, r.tz, { tag: false }) })),
    ].sort((a, b) => a.due - b.due).slice(0, 4);
    if (!mine.length) return;
    $("#course-deadlines").innerHTML = `<h2 class="section-head">Upcoming</h2>
      <section class="card list deadlines">${mine.map((x) => x.row).join("")}</section>`;
  });
}

// Which score a box on the course page is for: { key, i }, as in storedOf.
const boxOf = ({ dataset }) => ({ key: dataset.part, i: dataset.i === undefined ? undefined : +dataset.i });
// Where the slider's filled part ends (the middle of its 26px thumb).
const finalFill = (v) => `calc(13px + (100% - 26px) * ${v / 100})`;
// Hero has the course's final grade (see gradesOf).
const hasFinal = (c) => {
  const h = heroCourse(c);
  return !!h && gradesOf(h.s, h.sem).final !== null;
};

// What can change on a course page while it's open: what Hero has, and the
// boxes its scores go into. The box being typed in and the slider are left alone.
function paintCourse() {
  const c = courseById(nav.course);
  if (!c || !$("#attendance")) return;
  const h = heroCourse(c);
  const done = hasFinal(c);
  if (done !== !!$("#course-final")) {
    // The final grade came in: the page has another order (once nothing is being typed).
    if (!typingScores()) render({ animate: false });
    return;
  }
  for (const input of view.querySelectorAll("input[data-part]")) {
    if (input !== document.activeElement) input.value = show(storedOf(c, boxOf(input)));
  }
  // Above the boxes: not while one is being typed in, as that would move it.
  if (!document.activeElement?.matches("#view input.num")) {
    put($("#course-new"), h ? newCard(h.sem, h.s) : "");
    put($("#hero-pull"), heroPull(c));
  }
  showResult(c);
  put($("#hero-again"), hero.expired ? `<section class="card list icons">${connectRow()}</section>` : "");
  if (!h) {
    for (const id of ["admitted", "attendance-head", "attendance", "marks", "in-hero"]) put($(`#${id}`), "");
    $("#marks-fold").hidden = true;
    return;
  }
  const g = gradesOf(h.s, h.sem);
  if (done) {
    put($("#pill"), gradePill(finalMark(g, passFail(h.s)), g.final));
    put($("#course-final"), gradeCard("Final grade", g, { pf: passFail(h.s) }));
  }
  put($("#admitted"), done ? "" : admittedLine(g));
  put($("#attendance-head"), `<h2 class="section-head">Attendance<span class="aside">${
    hero.loading.has(h.sem.id) ? "Reading Hero…" : `From Hero ${ago(h.book.at)}`}</span></h2>`);
  put($("#attendance"), attendanceCard(h.s));
  hero.marksFor = { s: h.s, c };
  paintMarks();
  put($("#in-hero"), done ? "" : inHeroNumbers(c, g));
  paintMarksLine(h.s);
}

// Leaving a box: what's above it is brought up to date (see paintCourse), once
// the tap that left it is over.
document.addEventListener("focusout", (e) => e.target.matches("#view input.num") && setTimeout(paintCourse, 300));

// A grade with the final exam score it needs; a tap tries that score.
function tryChip(grade, need) {
  const [value, cls, says] = needText(need);
  return `<button class="nchip g-${family(grade.letter)}${cls}" data-letter="${grade.letter}" ${need ? `data-try="${need}"` : "disabled"}
      aria-label="${grade.letter}, ${grade.min} or more in total: ${need ? `needs ${fmt(need)} on the final, tap to try` : says}">
      <span>${grade.letter}</span><b>${value}</b><small>${grade.min}+ total</small></button>`;
}

// What the scores add up to: the predicted grade and the final each grade
// needs. True when the letter changed.
let lastLetter;
function showResult(c) {
  const t = totalOf(c);
  const g = letterFor(t);
  const fam = `g-${family(g.letter)}`;
  const moved = !!lastLetter && lastLetter !== g.letter;
  lastLetter = g.letter;
  $("#r-badge").outerHTML = `<div id="r-badge" class="badge xl ${fam}">${g.letter}</div>`;
  $("#r-total").textContent = fmt(t);
  $("#r-points").textContent = points(g.points);
  const secured = totalOf(c, 0);
  $("#r-secured").textContent = c.formula === "gt" ? fmt(secured) : `${fmt(secured)} / ${100 - c.finalWeight}`;
  for (const el of view.querySelectorAll("[data-band]")) el.classList.toggle("on", el.dataset.band === g.letter);
  for (const el of view.querySelectorAll("[data-label]")) el.classList.toggle("on", el.dataset.label === g.letter);
  const marker = $("#marker");
  marker.className = `marker ${fam}`;
  marker.style.left = `${Math.min(100, Math.max(0, t))}%`;

  const n = nextGrade(c, t);
  $("#r-next").innerHTML = !hasScores(c)
    ? `<span>✏️</span><span>Add your scores above. Until then, everything counts as ${state.ungraded ? "full marks" : "zero"}.</span>`
    : !n ? "<span>🏆</span><span>You're on track for the top grade.</span>"
    : n.need === null ? `<span>🔒</span><span>${n.next.letter} is out of reach, even with 100 on the final.</span>`
    : `<span>🎯</span><span>${n.next.letter} needs <b>${fmt(n.need)}</b> on the final.</span>`;

  const needs = GRADES.filter((x) => x.letter !== "F").map((x) => [x, neededFor(c, x.min)]);
  put($("#needs"), needs.map(([x, need]) => tryChip(x, need)).join(""));
  for (const chip of $("#needs").children) chip.setAttribute("aria-current", hasScores(c) && chip.dataset.letter === g.letter);
  $("#needs-note").textContent = [
    needs.some(([, need]) => need === 0) ? "✓: any score will do." : "",
    needs.some(([, need]) => need === null) ? "✕: out of reach, even with 100." : "",
  ].filter(Boolean).join(" ");

  // At the top of the page: this grade, or Hero's final one (paintCourse).
  if ($("#course-final")) $("#calc-sub").textContent = hasScores(c) ? `${fmt(t)} with ${fmt(scoresOf(c).final)} on the final` : "No scores added";
  else $("#pill").innerHTML = `<span class="pill ${fam}${moved ? " bump" : ""}"><b>${g.letter}</b>${fmt(t)}</span>`;
  return moved;
}

function confirmThen(text, fn) {
  if (can("6.2") && attempt(() => (tg.showConfirm(text, (ok) => ok && fn()), true))) return;
  if (window.confirm(text)) fn();
}

// ---- start ---------------------------------------------------------------------------
// Links can open a page directly: t.me/<bot>?startapp=deadlines (or materials,
// or a course id such as gt), or ?page=... on the app's own URL. "hero" is the
// page that connects Hero or, for students who have, the Grades tab.
const params = new URLSearchParams(location.search);
const start = String(tg?.initDataUnsafe?.start_param || params.get("tgWebAppStartParam") || params.get("page") || "").toLowerCase();
if (start === "deadlines" || start === "materials") nav.tab = start;
else if ((start === "hero" && !hero.login) || courseById(start)) nav.course = start;

if (inTg) {
  tg.ready();
  tg.expand();
  if (can("6.1")) {
    attempt(() => tg.setHeaderColor("secondary_bg_color"));
    attempt(() => tg.setBackgroundColor("secondary_bg_color"));
    attempt(() => tg.BackButton.onClick(back));
  }
  attempt(() => tg.onEvent("themeChanged", () => {
    document.documentElement.dataset.scheme = tg.colorScheme === "dark" ? "dark" : "light";
    applyChrome();
  }));
} else {
  attempt(() => matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
    document.documentElement.dataset.scheme = e.matches ? "dark" : "light";
  }));
}

fillFromHero(); // Hero's scores read on an earlier visit
for (const id of Object.keys(hero.cache.books)) baselineSeen(id);
render({ animate: false });
if (cloud) {
  sync.read = pullCloud().then((newer) => {
    sync.ready = true;
    if (!typingScores() && fillFromHero()) refreshPage();
    else if (newer) queueUpload(0);
  });
  setInterval(() => !document.hidden && sync.ready && !document.activeElement?.matches("input, select") && pullCloud(), 120e3);
}
loadHero();
if (device) restoreFromDevice();
loadData().then((r) => {
  soonCount = dueSoon(r).length;
  if (soonCount) renderTabbar();
});
