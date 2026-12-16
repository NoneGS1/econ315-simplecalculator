// /sheet, /sheets, /sheet_delete, and rechecking linked sheets when someone
// taps Recheck in the app.
//
// An admin links a Google Sheet of exam rooms (or of anything else that
// differs between students) in a topic. Students add their student ID (or
// group) in the class app and see their own rows: course, time and room.
// Sheets are read when linked and again when someone taps Recheck, never on
// a timer.

import { InputError } from "../public/calc.js";
import { isAdmin } from "./deadlines.js";
import { NOT_SHARED, SHEET_USAGE, canonicalLink, downloadSheet, downloadTabs, parseSheetArgs, sheetRef } from "./sheets.js";
import { appLink } from "./webapp.js";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const n = (x) => x.toLocaleString("en-US");
const plural = (x, one, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;

const dayFormat = (tz) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short" });
const ago = (ms, now) => {
  const min = Math.round((now - ms) / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
};

const roomButton = (username, text = "🪪 Find my room") =>
  username ? { inline_keyboard: [[{ text, url: appLink(username, "deadlines") }]] } : undefined;

// Returns { public, markup, private } like deadlineCommand: `public` is posted
// in the topic (with `markup`), `private` is shown only to the sender.
export async function sheetCommand(cmd, args, msg, { api, store, tz, now = Date.now(), username, fetcher = fetch }) {
  const inGroup = msg.chat.type !== "private";

  if (cmd === "sheets") {
    if (!inGroup) return { private: "Use /sheets in the group to see the sheets linked there." };
    const list = await store.sheetsIn(msg.chat.id);
    if (!list.length) return { private: "📋 No sheets linked yet. Admins link one with /sheet." };
    return {
      private: [
        "📋 <b>Linked sheets</b>",
        ...list.map((s) =>
          `\n<b><a href="${esc(s.url)}">${esc(s.label)}</a></b> · <code>#${s.id}</code>\n` +
          `${plural(s.people, s.who === "group" ? "group" : "student")} · ${plural(s.entry_count, "row")} · ` +
          `read ${ago(s.checked_at ?? s.created_at, now)}` +
          (s.error ? `\n⚠️ Last recheck failed: ${esc(s.error)}` : "")),
        "\n<i>Students tap Recheck in the app to read a sheet again. Admins: /sheet link updates one, " +
          "/sheet_delete id removes one.</i>",
      ].join("\n"),
      markup: roomButton(username, "🪪 Open in the app"),
    };
  }

  // Linking and removing are for group admins only.
  if (!inGroup) return { private: "Link sheets in the group, in the topic where updates should be posted." };
  if (!(await isAdmin(api, msg))) return { private: "Only group admins can link or remove sheets." };

  if (cmd === "sheet_delete") {
    const id = parseInt(args.replace("#", ""), 10);
    if (!id) return { private: "Usage: /sheet_delete id\nThe ids are shown in /sheets." };
    const removed = await store.removeSheet(msg.chat.id, id);
    return { private: removed ? `🗑 Unlinked: <b>${esc(removed.label)}</b>` : `No sheet with id #${id} in this group.` };
  }

  if (cmd !== "sheet") return null;
  if (!args.trim()) return { private: esc(SHEET_USAGE) };
  try {
    const { link, label, anchor } = parseSheetArgs(args, now);
    const url = canonicalLink(sheetRef(link));
    const tabs = await downloadSheet(link, fetcher);
    const threadId = msg.chat.is_forum && msg.message_thread_id ? msg.message_thread_id : null;
    const s = await store.linkSheet({
      chatId: msg.chat.id, threadId, url, label, anchor, tabs, createdBy: msg.from?.id ?? null, tz, now,
    });
    const day = dayFormat(tz);
    const span = s.first === null ? null
      : day.format(s.first) === day.format(s.last) ? day.format(s.first) : `${day.format(s.first)} – ${day.format(s.last)}`;
    const whom = s.who === "group" ? plural(s.people, "group") : plural(s.people, "student");
    const out = {
      public: [
        `📋 <b>${esc(s.label)}</b> ${s.updated ? "updated" : "linked"}`,
        span ? `${whom} · ${span}` : whom,
        s.updated && s.changed ? `🔄 ${plural(s.changed, "room or time", "rooms or times")} changed since the last read.` : null,
        "",
        s.who === "group"
          ? "Pick your group in the class app (Deadlines tab) to see your room and time."
          : "Add your student ID in the class app (Deadlines tab) to see your room and time. " +
            "If the sheet changes, tap Recheck there.",
        "",
        `<i><a href="${esc(s.url)}">Open the sheet</a> · id <code>#${s.id}</code></i>`,
      ].filter((l) => l !== null).join("\n"),
      markup: roomButton(username, s.who === "group" ? "🪪 Find my group's room" : "🪪 Find my room"),
    };
    if (s.undated) {
      out.private =
        'ℹ️ The sheet gives weekdays but no dates, so the app shows "Monday, 09:45" and can\'t count down. ' +
        "To add dates, link it again with the date of the first exam day at the end, for example:\n" +
        `<code>/sheet ${esc(url)} ${esc(s.label)} 04.01</code>`;
    }
    return out;
  } catch (e) {
    if (e instanceof InputError) return { private: `⚠️ ${esc(e.message)}` };
    console.error(`/sheet: ${e.stack ?? e}`);
    return { private: "⚠️ I couldn't read that sheet just now. Try again in a minute." };
  }
}

// The group's notice that a recheck found changed rooms or times.
export function changeNotice(notice, username) {
  const markup = roomButton(username, "🪪 Check my room");
  return {
    chat_id: notice.chat_id,
    ...(notice.thread_id ? { message_thread_id: notice.thread_id } : {}),
    text:
      `🔄 <b>${esc(notice.label)}</b>: ${plural(notice.count, "room or time", "rooms or times")} changed for our class. ` +
      "Check yours in the class app.",
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...(markup ? { reply_markup: markup } : {}),
  };
}

// Downloads and reads the given sheets again (someone tapped Recheck). A
// sheet read within the last 2 minutes is skipped. Returns counts for the app:
// { checked, changed, waiting, failed }.
export async function recheckSheets(sheets, { api, store, tz, now = Date.now(), username, fetcher = fetch }) {
  const out = { checked: 0, changed: 0, waiting: 0, failed: 0 };
  for (const s of sheets) {
    if (!(await store.claimRecheck(s.id, now))) {
      out.waiting++;
      continue;
    }
    let tabs;
    try {
      tabs = await downloadTabs(s.url, JSON.parse(s.tabs || "[]"), fetcher);
    } catch (e) {
      out.failed++;
      if (!(e instanceof InputError)) console.error(`recheck #${s.id}: ${e.stack ?? e}`);
      await store.sheetFailed(s.id, e instanceof InputError ? e.message : NOT_SHARED, now);
      continue;
    }
    try {
      const r = await store.recheckSheet(s.id, tabs, { tz, now });
      out.checked++;
      out.changed += r.changed;
      if (r.notice && api) {
        await api("sendMessage", changeNotice(r.notice, username)).catch((e) => console.log(`notice: ${e.message}`));
      }
    } catch (e) {
      out.failed++;
      if (!(e instanceof InputError)) console.error(`recheck #${s.id}: ${e.stack ?? e}`);
      await store.sheetFailed(s.id, e instanceof InputError ? e.message : "I couldn't read the sheet just now.", now);
    }
  }
  return out;
}
