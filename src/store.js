// Deadline storage on SQLite. `sql.exec(query, ...params)` must return an
// object with toArray() (Durable Object SQL storage has exactly this shape;
// the tests use node:sqlite through a small adapter).

import { InputError } from "../public/calc.js";
import { newToken } from "./calendar.js";
import { hashText, readSheet } from "./sheets.js";
import { DEFAULT_TZ, dueIn, zonedParts, zonedToUtc } from "./time.js";

// A sheet is downloaded again at most this often, however many people tap Recheck.
export const RECHECK_GAP = 2 * 60e3;
// The group hears about changed rooms or times at most this often.
export const NOTICE_GAP = 2 * 3600e3;
// Personal entries stay in the app this long after they start (an exam that
// is on right now still shows its room).
const SHOW_AFTER_START = 3 * 3600e3;
const MAX_ENTRIES = 8000;

// When a deadline's reminders go out: 3 days before, the day before, and 3
// hours before. The first two go out at the deadline's own time of day, but by
// 20:00: most deadlines are at 23:59, and the first run after that is past
// midnight, when "tomorrow" is already today.
const REMINDERS = 3;
const REMIND_BY = 20; // o'clock
export function reminderTimes(due, tz) {
  const { y, mo, d, h, mi } = zonedParts(tz, due);
  const daysBefore = (n) => (h < REMIND_BY ? zonedToUtc(tz, y, mo, d - n, h, mi) : zonedToUtc(tz, y, mo, d - n, REMIND_BY, 0));
  return [daysBefore(3), daysBefore(1), due - 3 * 3600e3];
}

// How many of a deadline's reminders have come due at `now`.
export const nextStage = (due, now, tz) => reminderTimes(due, tz).filter((t) => t <= now).length;

// An announcement with a time stays in the app this long after it starts (a
// make-up class that is on right now still shows).
const EVENT_SHOWS = 2 * 3600e3;
// Upcoming: deadlines not yet due, announcements not yet over.
const UPCOMING = "d.due > (CASE WHEN d.kind = 'event' AND d.all_day = 0 THEN ? ELSE ? END)";

// Deadlines with the name of their topic (null if unknown).
const WITH_TOPIC =
  "SELECT d.*, t.name AS topic FROM deadlines d LEFT JOIN topics t ON t.chat_id = d.chat_id AND t.thread_id = d.thread_id";

// What a changed entry is compared on: [column, field of readSheet's entries].
const COMPARED = [["room", "room"], ["seat", "seat"], ["due", "due"], ["day", "day"], ["t_start", "start"]];

// Reads the downloaded tabs of a sheet ([{ gid, name, text }]) into entries
// with a stable key each, so a later read can tell what changed. Tabs without
// student IDs or groups (e.g. a summary) are skipped.
function readTabs(tabs, { label, anchor, tz, now }) {
  const entries = [];
  const used = [];
  const seen = new Map();
  let firstError = null;
  for (const tab of tabs) {
    let read;
    try {
      read = readSheet(tab.text, { label, anchor, tz, now });
    } catch (e) {
      if (!(e instanceof InputError)) throw e;
      firstError ??= e;
      continue;
    }
    if (!read.entries.length) continue;
    used.push({ gid: tab.gid ?? null, name: tab.name ?? null, who: read.who, hash: hashText(tab.text) });
    for (const e of read.entries) {
      const base = `${tab.gid ?? ""}|${e.grp ?? `${e.lo}-${e.hi}`}|${e.title}`;
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      entries.push({ ...e, k: n > 1 ? `${base}#${n}` : base });
    }
  }
  if (!entries.length) {
    throw firstError ?? new InputError("I found student IDs in that sheet, but no rooms or times next to them.");
  }
  if (entries.length > MAX_ENTRIES) throw new InputError("That sheet has too many rows for me.");
  const whoKinds = new Set(used.map((t) => t.who));
  const dated = entries.filter((e) => e.due !== null).map((e) => e.due);
  return {
    entries,
    tabs: used.map(({ gid, name }) => ({ gid, name })),
    hash: used.map((t) => t.hash).join(","), // a recheck downloads only these tabs
    who: whoKinds.size > 1 ? "both" : [...whoKinds][0],
    people: new Set(entries.map((e) => e.grp ?? `${e.lo}-${e.hi}`)).size,
    undated: entries.length - dated.length,
    first: dated.length ? Math.min(...dated) : null,
    last: dated.length ? Math.max(...dated) : null,
  };
}

const sheetSummary = (s, read) => ({
  id: s.id, label: s.label, chat_id: s.chat_id, thread_id: s.thread_id, url: s.url, anchor: s.anchor,
  entries: read.entries.length, people: read.people, who: read.who, undated: read.undated,
  first: read.first, last: read.last, tabs: read.tabs.map((t) => t.name).filter(Boolean),
});

export class DeadlineStore {
  // tz: the group's time zone, for when reminders go out.
  constructor(sql, tz = DEFAULT_TZ) {
    this.sql = sql;
    this.tz = tz;
    this.rows(`CREATE TABLE IF NOT EXISTS deadlines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id INTEGER NOT NULL,
      thread_id INTEGER,
      title TEXT NOT NULL,
      due INTEGER NOT NULL,
      stage INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER
    )`);
    // Announcements (make-up classes, guest lectures…) are kept here too, as
    // kind "event": never reminded. all_day: no time was given (due is 23:59).
    // post_id: the bot's post about it in the group, kept up to date on edits.
    for (const column of ["kind TEXT NOT NULL DEFAULT 'deadline'", "all_day INTEGER NOT NULL DEFAULT 0", "post_id INTEGER"]) {
      try {
        this.rows(`ALTER TABLE deadlines ADD COLUMN ${column}`);
      } catch {
        // already there
      }
    }
    // Forum topic names, so deadlines can say which topic they belong to.
    this.rows(`CREATE TABLE IF NOT EXISTS topics (
      chat_id INTEGER NOT NULL,
      thread_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      PRIMARY KEY (chat_id, thread_id)
    )`);
    // Google Sheets linked with /sheet (exam rooms and other schedules that
    // differ between students), and the rows read from them. Only student IDs
    // or groups are kept, never names.
    this.rows(`CREATE TABLE IF NOT EXISTS sheets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id INTEGER NOT NULL,
      thread_id INTEGER,
      url TEXT NOT NULL,
      label TEXT NOT NULL,
      anchor TEXT,
      tabs TEXT NOT NULL DEFAULT '[]',
      hash TEXT,
      entry_count INTEGER NOT NULL DEFAULT 0,
      people INTEGER NOT NULL DEFAULT 0,
      who TEXT,
      checked_at INTEGER,
      changed_at INTEGER,
      error TEXT,
      pending INTEGER NOT NULL DEFAULT 0,
      announced_at INTEGER,
      created_by INTEGER,
      created_at INTEGER NOT NULL,
      UNIQUE (chat_id, url)
    )`);
    this.rows(`CREATE TABLE IF NOT EXISTS entries (
      sheet_id INTEGER NOT NULL,
      k TEXT NOT NULL,
      lo INTEGER,
      hi INTEGER,
      grp TEXT,
      title TEXT NOT NULL,
      course TEXT,
      due INTEGER,
      all_day INTEGER NOT NULL DEFAULT 0,
      day TEXT,
      t_start TEXT,
      t_end TEXT,
      room TEXT,
      seat TEXT,
      ord INTEGER NOT NULL DEFAULT 0,
      prev TEXT,
      changed_at INTEGER,
      PRIMARY KEY (sheet_id, k)
    )`);
    this.rows("CREATE INDEX IF NOT EXISTS entries_by_id ON entries (lo, hi)");
    this.rows("CREATE INDEX IF NOT EXISTS entries_by_group ON entries (grp)");
    // Small settings, e.g. which version of the command menu Telegram has.
    this.rows("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)");
    // What marked lessons in Hero count as (see markParts), for each group.
    this.rows(`CREATE TABLE IF NOT EXISTS group_mark_parts (
      chat_id INTEGER NOT NULL,
      course TEXT NOT NULL,
      lesson TEXT NOT NULL,
      part TEXT NOT NULL,
      set_by INTEGER,
      set_at INTEGER,
      PRIMARY KEY (chat_id, course, lesson)
    )`);
    // They used to be kept once, for every group (the mark_parts table). The
    // groups the bot is in get a copy each, one time only.
    if (!this.getMeta("mark_parts_by_group")) {
      try {
        for (const chatId of this.knownChats()) {
          this.rows(
            `INSERT OR IGNORE INTO group_mark_parts (chat_id, course, lesson, part, set_by, set_at)
             SELECT ?, course, lesson, part, set_by, set_at FROM mark_parts`,
            chatId,
          );
        }
      } catch {
        // a new database, without that table
      }
      this.setMeta("mark_parts_by_group", "1");
    }
    // Calendar feeds (/cal/<token>.ics), one per Telegram user who asked for
    // one in the app, with the student ID or group the app last sent, so the
    // feed can include their exams.
    this.rows(`CREATE TABLE IF NOT EXISTS calendars (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL UNIQUE,
      sid INTEGER,
      grp TEXT,
      created_at INTEGER NOT NULL,
      read_at INTEGER
    )`);
  }

  // What a course's marked lessons in Hero count as for the members of these
  // groups, set by the groups' admins in the app: { course, lesson, part }.
  // `lesson` is the lesson's name in lower case ("lecture № 27"); `part` a part
  // key of the course, or "none". Where two groups differ, the latest counts.
  markParts(chatIds) {
    const ids = chatIds.slice(0, 50);
    if (!ids.length) return [];
    return this.rows(
      `SELECT course, lesson, part, MAX(set_at) AS set_at FROM group_mark_parts
       WHERE chat_id IN (${ids.map(() => "?").join(",")}) GROUP BY course, lesson ORDER BY course, lesson`,
      ...ids,
    ).filter((r) => r.part !== "auto").map(({ course, lesson, part }) => ({ course, lesson, part }));
  }

  // Sets it in these groups. `part` null puts the lesson back to the course's
  // usual part (kept as "auto", so it also replaces another group's choice).
  setMarkPart(chatIds, course, lesson, part, userId = null, now = Date.now()) {
    for (const chatId of chatIds) {
      this.rows(
        "INSERT OR REPLACE INTO group_mark_parts (chat_id, course, lesson, part, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?)",
        chatId, course, lesson, part ?? "auto", userId, now,
      );
    }
  }

  // The user's calendar token: the one they have, or a new one (with `reset`,
  // always a new one, so the old link stops working).
  calendarLink(userId, sid = null, group = null, reset = false, now = Date.now()) {
    if (reset) this.rows("DELETE FROM calendars WHERE user_id = ?", userId);
    const [row] = this.rows("SELECT token FROM calendars WHERE user_id = ?", userId);
    if (row) {
      this.rows("UPDATE calendars SET sid = ?, grp = ? WHERE user_id = ?", sid, group, userId);
      return row.token;
    }
    const token = newToken();
    this.rows("INSERT INTO calendars (token, user_id, sid, grp, created_at) VALUES (?, ?, ?, ?, ?)", token, userId, sid, group, now);
    return token;
  }

  // Keeps the feed's student ID and group the same as the app's.
  calendarUpdate(userId, sid = null, group = null) {
    this.rows("UPDATE calendars SET sid = ?, grp = ? WHERE user_id = ? AND (sid IS NOT ? OR grp IS NOT ?)",
      sid, group, userId, sid, group);
  }

  calendarOff(userId) {
    this.rows("DELETE FROM calendars WHERE user_id = ?", userId);
  }

  calendarByToken(token, now = Date.now()) {
    const [row] = this.rows("SELECT user_id, sid, grp FROM calendars WHERE token = ?", String(token));
    if (row) this.rows("UPDATE calendars SET read_at = ? WHERE token = ?", now, String(token));
    return row ?? null;
  }

  // Every group the bot has stored something for (deadlines, topics, sheets).
  // Private chats (positive IDs) are left out.
  knownChats() {
    return this.rows(
      "SELECT chat_id FROM deadlines UNION SELECT chat_id FROM topics UNION SELECT chat_id FROM sheets",
    ).map((r) => r.chat_id).filter((id) => id < 0);
  }

  getMeta(key) {
    return this.rows("SELECT v FROM meta WHERE k = ?", key)[0]?.v ?? null;
  }

  setMeta(key, value) {
    this.rows("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)", key, value);
  }

  rows(query, ...params) {
    return this.sql.exec(query, ...params).toArray();
  }

  // kind: "deadline" (reminded) or "event" (an announcement, never reminded).
  add({ chatId, threadId = null, title, due, createdBy = null, now = Date.now(), kind = "deadline", allDay = false }) {
    const event = kind === "event";
    // Reminders whose time has already passed are skipped, not sent at once.
    const [row] = this.rows(
      "INSERT INTO deadlines (chat_id, thread_id, title, due, stage, created_by, kind, all_day) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
      chatId, threadId, title, due, event ? REMINDERS : nextStage(due, now, this.tz), createdBy,
      event ? "event" : "deadline", event && allDay ? 1 : 0,
    );
    return row.id;
  }

  // Remembers (or renames) a forum topic.
  setTopic(chatId, threadId, name) {
    this.rows(
      `INSERT INTO topics (chat_id, thread_id, name) VALUES (?, ?, ?)
       ON CONFLICT (chat_id, thread_id) DO UPDATE SET name = excluded.name`,
      chatId, threadId, String(name).slice(0, 128),
    );
  }

  // One group's upcoming deadlines (a limit of -1 is no limit).
  upcoming(chatId, now = Date.now(), limit = -1) {
    return this.rows(`${WITH_TOPIC} WHERE d.chat_id = ? AND ${UPCOMING} ORDER BY d.due LIMIT ?`,
      chatId, now - EVENT_SHOWS, now, limit);
  }

  // Several groups' upcoming deadlines, soonest first. The limit is for each
  // group, so a very long list in one can't push out another's.
  upcomingIn(chatIds, now = Date.now(), limit = 100) {
    return chatIds.flatMap((id) => this.upcoming(id, now, limit)).sort((a, b) => a.due - b.due || a.id - b.id);
  }

  // One deadline or announcement, with its topic's name.
  item(id) {
    return this.rows(`${WITH_TOPIC} WHERE d.id = ?`, id)[0] ?? null;
  }

  setPost(id, messageId) {
    this.rows("UPDATE deadlines SET post_id = ? WHERE id = ?", messageId, id);
  }

  // Changes the text and time. A deadline's reminders start again from the
  // new time (those already past are skipped, as when it was added).
  editItem(id, { title, due, allDay = false }, now = Date.now()) {
    const [row] = this.rows("SELECT kind, stage FROM deadlines WHERE id = ?", id);
    if (!row) return null;
    const event = row.kind === "event";
    this.rows("UPDATE deadlines SET title = ?, due = ?, all_day = ?, stage = ? WHERE id = ?",
      title, due, event && allDay ? 1 : 0, event ? row.stage : nextStage(due, now, this.tz), id);
    return this.item(id);
  }

  remove(chatId, id) {
    return this.rows("DELETE FROM deadlines WHERE chat_id = ? AND id = ? RETURNING id, title, kind", chatId, id)[0] ?? null;
  }

  // Reminders to send now. Each deadline gets at most one (the latest due
  // stage) per run, and is marked so it is never sent twice. One that couldn't
  // be sent goes back with remindAgain.
  takeDue(now = Date.now()) {
    const out = [];
    const open = this.rows("SELECT * FROM deadlines WHERE kind = 'deadline' AND due > ? AND stage < ?", now, REMINDERS);
    for (const d of open) {
      const stage = nextStage(d.due, now, this.tz);
      if (stage > d.stage) {
        this.rows("UPDATE deadlines SET stage = ? WHERE id = ?", stage, d.id);
        out.push({ ...d, label: dueIn(this.tz, d.due, now) });
      }
    }
    // Forget deadlines that ended more than a week ago.
    this.rows("DELETE FROM deadlines WHERE due < ?", now - 7 * 24 * 3600e3);
    return out;
  }

  // Puts back reminders (as takeDue gave them) that couldn't be sent. The next
  // run tries them again, until the deadline has passed.
  remindAgain(reminders) {
    for (const { id, stage } of reminders) {
      this.rows("UPDATE deadlines SET stage = ? WHERE id = ? AND stage > ?", stage, id, stage);
    }
  }

  // ---- sheets ----

  // Links a downloaded sheet to a group (or reads it again, when the same link
  // is linked twice). tabs: [{ gid, name, text }]. Returns a summary for the
  // announcement; throws InputError when there is nothing to read.
  linkSheet({ chatId, threadId = null, url, label, anchor = null, tabs, createdBy = null, tz, now = Date.now() }) {
    const read = readTabs(tabs, { label, anchor, tz, now });
    const old = this.rows("SELECT * FROM sheets WHERE chat_id = ? AND url = ?", chatId, url)[0];
    let id;
    if (old) {
      id = old.id;
      this.rows(
        `UPDATE sheets SET thread_id = ?, label = ?, anchor = ?, tabs = ?, hash = ?, entry_count = ?, people = ?,
         who = ?, checked_at = ?, error = NULL WHERE id = ?`,
        threadId, label, anchor, JSON.stringify(read.tabs), read.hash, read.entries.length, read.people,
        read.who, now, id,
      );
    } else {
      [{ id }] = this.rows(
        `INSERT INTO sheets (chat_id, thread_id, url, label, anchor, tabs, hash, entry_count, people, who,
         checked_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        chatId, threadId, url, label, anchor, JSON.stringify(read.tabs), read.hash, read.entries.length,
        read.people, read.who, now, createdBy, now,
      );
    }
    // Linking the same sheet again marks what changed, unless its name or
    // first exam day changed too (then every row would look changed).
    const mark = !!old && old.label === label && old.anchor === anchor;
    const { changed } = this.saveEntries(id, read.entries, now, mark);
    if (changed) this.rows("UPDATE sheets SET changed_at = ? WHERE id = ?", now, id);
    return { ...sheetSummary({ id, label, chat_id: chatId, thread_id: threadId, url, anchor }, read), updated: !!old, changed };
  }

  // Brings a sheet's stored entries in line with `entries`, writing only the
  // rows that differ (Durable Object storage is billed per row written). With
  // `mark`, entries whose room or time changed remember the old values
  // (`prev`) and when (`changed_at`), and new entries are marked new.
  saveEntries(sheetId, entries, now, mark) {
    const old = new Map(this.rows("SELECT * FROM entries WHERE sheet_id = ?", sheetId).map((e) => [e.k, e]));
    const hadRows = old.size > 0;
    const withCourses = entries.some((e) => e.course);
    let changed = 0, ours = 0;
    for (const e of entries) {
      const row = [e.lo, e.hi, e.grp, e.title, e.course, e.due, e.allDay ? 1 : 0, e.day, e.start, e.end, e.room, e.seat, e.ord ?? 0];
      const o = old.get(e.k);
      old.delete(e.k);
      let prev = null, changedAt = null;
      if (o) {
        const stored = [o.lo, o.hi, o.grp, o.title, o.course, o.due, o.all_day, o.day, o.t_start, o.t_end, o.room, o.seat, o.ord];
        if (row.every((v, i) => (v ?? null) === (stored[i] ?? null))) continue; // unchanged: nothing to write
        const diff = {};
        for (const [col, field] of COMPARED) if ((o[col] ?? null) !== (e[field] ?? null)) diff[field] = o[col];
        if (!Object.keys(diff).length) [prev, changedAt] = [o.prev, o.changed_at];
        else if (mark) [prev, changedAt] = [JSON.stringify(diff), now];
      } else if (mark && hadRows) {
        [prev, changedAt] = [JSON.stringify({ new: true }), now];
      }
      if (mark && changedAt === now) {
        changed++;
        if (e.course || !withCourses) ours++;
      }
      this.rows(
        `INSERT OR REPLACE INTO entries (sheet_id, k, lo, hi, grp, title, course, due, all_day, day, t_start, t_end,
         room, seat, ord, prev, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        sheetId, e.k, ...row, prev, changedAt,
      );
    }
    for (const k of old.keys()) this.rows("DELETE FROM entries WHERE sheet_id = ? AND k = ?", sheetId, k);
    return { changed, ours };
  }

  // Claims a recheck of one sheet: true (and the time is noted) if it hasn't
  // been downloaded within RECHECK_GAP, so many taps cause one download.
  claimRecheck(id, now = Date.now()) {
    return this.rows(
      "UPDATE sheets SET checked_at = ? WHERE id = ? AND (checked_at IS NULL OR checked_at <= ?) RETURNING id",
      now, id, now - RECHECK_GAP,
    ).length > 0;
  }

  // Reads a sheet again after a recheck download. Returns { changed, notice },
  // where notice (or null) is a change announcement to post in the group now.
  recheckSheet(id, tabs, { tz, now = Date.now() } = {}) {
    const s = this.rows("SELECT * FROM sheets WHERE id = ?", id)[0];
    if (!s) return { changed: 0, notice: null };
    const hash = tabs.map((t) => hashText(t.text)).join(",");
    if (hash === s.hash) {
      this.rows("UPDATE sheets SET checked_at = ?, error = NULL WHERE id = ?", now, id);
      return { changed: 0, notice: null };
    }
    const read = readTabs(tabs, { label: s.label, anchor: s.anchor, tz, now });
    const { changed, ours } = this.saveEntries(id, read.entries, now, true);
    const pending = s.pending + ours;
    const announce = pending > 0 && (s.announced_at === null || now - s.announced_at >= NOTICE_GAP);
    this.rows(
      `UPDATE sheets SET hash = ?, entry_count = ?, people = ?, who = ?, checked_at = ?, error = NULL,
       changed_at = CASE WHEN ? > 0 THEN ? ELSE changed_at END, pending = ?, announced_at = ? WHERE id = ?`,
      read.hash, read.entries.length, read.people, read.who, now, changed, now,
      announce ? 0 : pending, announce ? now : s.announced_at, id,
    );
    return {
      changed,
      notice: announce ? { chat_id: s.chat_id, thread_id: s.thread_id, label: s.label, count: pending } : null,
    };
  }

  // Notes why the last recheck failed (shown in the app); the old entries stay.
  sheetFailed(id, error, now = Date.now()) {
    this.rows("UPDATE sheets SET error = ?, checked_at = ? WHERE id = ?", String(error).slice(0, 300), now, id);
  }

  sheetsAll() {
    return this.rows("SELECT * FROM sheets ORDER BY id");
  }

  sheetsIn(chatId) {
    return this.rows("SELECT * FROM sheets WHERE chat_id = ? ORDER BY id", chatId);
  }

  removeSheet(chatId, id) {
    const removed = this.rows("DELETE FROM sheets WHERE chat_id = ? AND id = ? RETURNING id, label", chatId, id)[0];
    if (removed) this.rows("DELETE FROM entries WHERE sheet_id = ?", id);
    return removed ?? null;
  }

  // Entries for one student ID or group, from the given sheets.
  entriesFor(sheetIds, sid = null, group = null, now = Date.now()) {
    const ids = (sheetIds ?? []).filter(Number.isInteger).slice(0, 50);
    if (!ids.length || (sid === null && !group)) return [];
    return this.rows(
      `SELECT e.*, s.label, s.url FROM entries e JOIN sheets s ON s.id = e.sheet_id
       WHERE e.sheet_id IN (${ids.map(() => "?").join(",")})
         AND ((e.lo <= ? AND e.hi >= ?) OR e.grp = ?)
         AND (e.due IS NULL OR e.due > ?)
       ORDER BY e.due IS NULL, e.due, e.ord, e.title LIMIT 50`,
      ...ids, sid ?? -1, sid ?? -1, group ?? "", now - SHOW_AFTER_START,
    );
  }

  // Group codes in the given sheets, for the app's group picker.
  groupsIn(sheetIds) {
    const ids = (sheetIds ?? []).filter(Number.isInteger).slice(0, 50);
    if (!ids.length) return [];
    return this.rows(
      `SELECT DISTINCT grp FROM entries WHERE grp IS NOT NULL AND sheet_id IN (${ids.map(() => "?").join(",")})
       ORDER BY grp LIMIT 200`,
      ...ids,
    ).map((r) => r.grp);
  }
}
