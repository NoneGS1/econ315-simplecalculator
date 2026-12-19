// /deadline, /announce, /deadlines, /deadline_delete and the reminder messages.

import { InputError } from "../public/calc.js";
import { DEADLINE_USAGE, formatDate, formatDay, parseDeadline, timeLeft } from "./time.js";
import { appLink } from "./webapp.js";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const tzName = (tz) => tz.split("/").pop().replace(/_/g, " ");

// An error or usage hint as HTML. Example commands and date formats go in
// <code>: tapping one copies it (a tappable /command would send it bare), and
// Telegram doesn't turn "DD.MM" into a link.
const hint = (text) => esc(text)
  .replace(/^(\/(?:deadline|announce) .+)$/gm, "<code>$1</code>")
  .replace(/\b(DD\.MM\.YYYY|DD\.MM|YYYY-MM-DD)\b/g, "<code>$1</code>");

export async function isAdmin(api, msg) {
  if (msg.sender_chat && msg.sender_chat.id === msg.chat.id) return true; // anonymous admin
  try {
    const m = await api("getChatMember", { chat_id: msg.chat.id, user_id: msg.from.id });
    return m.status === "creator" || m.status === "administrator";
  } catch {
    return false;
  }
}

// Name of the forum topic a message was sent in, or null. Telegram attaches
// the topic's first message (forum_topic_created) as reply_to_message, unless
// the message is a reply to something else.
export const topicName = (msg) =>
  (msg.is_topic_message && msg.reply_to_message?.forum_topic_created?.name) || null;

// A button that opens the mini app on its Deadlines page.
const deadlinesButton = (username, text) =>
  username ? { inline_keyboard: [[{ text, url: appLink(username, "deadlines") }]] } : undefined;

// When an announcement is: "Sat 20 Dec, 14:00 (Tashkent time)", or the day alone.
const eventWhen = (d, tz) => (d.all_day ? `${formatDay(tz, d.due)} · all day` : `${formatDate(tz, d.due)} (${esc(tzName(tz))} time)`);
const when = (d, tz) => (d.kind === "event" ? eventWhen(d, tz) : `${formatDate(tz, d.due)} (${esc(tzName(tz))} time)`);

// The bot's post about a new deadline or announcement (d: a row of the store).
export function postText(d, tz, now = Date.now()) {
  if (d.kind === "event") {
    return [
      "📣 <b>Announcement</b>",
      `<b>${esc(d.title)}</b>`,
      `🗓 ${eventWhen(d, tz)}`,
      "",
      `<i>It's in the app's Deadlines tab. id <code>#${d.id}</code></i>`,
    ].join("\n");
  }
  return [
    "📌 <b>New deadline</b>",
    `<b>${esc(d.title)}</b>`,
    `🗓 ${formatDate(tz, d.due)} (${esc(tzName(tz))} time) · ${timeLeft(d.due, now)}`,
    "",
    `<i>I'll remind this topic 3 days, 1 day and 3 hours before. id <code>#${d.id}</code></i>`,
  ].join("\n");
}

// Returns { public: text } to post in the topic, or { private: text } to show
// only to the sender; either may come with `markup` (an inline keyboard).
// /event is another name for /announce, and /announce_delete for /deadline_delete.
export async function deadlineCommand(cmd, args, msg, { api, store, tz, now = Date.now(), username }) {
  const inGroup = msg.chat.type !== "private";
  if (cmd === "event") cmd = "announce";
  if (cmd === "announce_delete") cmd = "deadline_delete";

  if (cmd === "deadlines") {
    if (!inGroup) return { private: "Use /deadlines in the group to see its deadlines." };
    const all = await store.upcoming(msg.chat.id, now);
    if (!all.length) return { private: "🗓 No upcoming deadlines. 🎉" };
    const deadlines = all.filter((d) => d.kind !== "event"), events = all.filter((d) => d.kind === "event");
    const where = (d) => (d.topic ? ` · ${esc(d.topic)}` : "");
    return {
      private: [
        ...(deadlines.length ? ["🗓 <b>Upcoming deadlines</b>"] : ["🗓 No upcoming deadlines. 🎉"]),
        ...deadlines.map((d) =>
          `\n<b>${esc(d.title)}</b>${where(d)}\n` +
          `${formatDate(tz, d.due)} · ${timeLeft(d.due, now)} · <code>#${d.id}</code>`),
        ...(events.length ? ["\n📣 <b>Announcements</b>"] : []),
        ...events.map((d) =>
          `\n<b>${esc(d.title)}</b>${where(d)}\n` +
          `${d.all_day ? `${formatDay(tz, d.due)} · all day` : formatDate(tz, d.due)} · <code>#${d.id}</code>`),
        `\n<i>Times are ${esc(tzName(tz))} time.</i>`,
      ].join("\n"),
      markup: deadlinesButton(username, "🗓 Open in the app"),
    };
  }

  // Adding and removing are for group admins only.
  if (!inGroup) {
    return {
      private: cmd === "announce"
        ? "Post announcements in the group, inside the topic they're about."
        : "Add deadlines in the group, inside the topic where the reminders should go.",
    };
  }
  if (!(await isAdmin(api, msg))) {
    return { private: cmd === "announce" ? "Only group admins can post announcements." : "Only group admins can add or remove deadlines." };
  }

  if (cmd === "announce") {
    try {
      const { due, title, timed } = parseDeadline(args, tz, now, { announce: true });
      const threadId = msg.chat.is_forum && msg.message_thread_id ? msg.message_thread_id : null;
      const topic = topicName(msg);
      if (threadId && topic) await store.setTopic(msg.chat.id, threadId, topic);
      const id = await store.add({
        chatId: msg.chat.id, threadId, title, due, createdBy: msg.from?.id ?? null, now, kind: "event", allDay: !timed,
      });
      return {
        public: postText({ id, kind: "event", title, due, all_day: !timed }, tz, now),
        markup: deadlinesButton(username, "🗓 Open in the app"),
        itemId: id,
      };
    } catch (e) {
      if (e instanceof InputError) return { private: `⚠️ ${hint(e.message)}` };
      throw e;
    }
  }

  if (cmd === "deadline") {
    try {
      const { due, title } = parseDeadline(args, tz, now);
      const threadId = msg.chat.is_forum && msg.message_thread_id ? msg.message_thread_id : null;
      const topic = topicName(msg);
      if (threadId && topic) await store.setTopic(msg.chat.id, threadId, topic);
      const id = await store.add({ chatId: msg.chat.id, threadId, title, due, createdBy: msg.from?.id ?? null, now });
      return {
        public: postText({ id, kind: "deadline", title, due }, tz, now),
        markup: deadlinesButton(username, "🗓 All deadlines"),
        itemId: id,
      };
    } catch (e) {
      if (e instanceof InputError) return { private: `⚠️ ${hint(e.message)}` };
      throw e;
    }
  }

  if (cmd === "deadline_delete") {
    const id = parseInt(args.replace("#", ""), 10);
    if (!id) return { private: "Usage: /deadline_delete id\nThe ids are shown in /deadlines." };
    const removed = await store.remove(msg.chat.id, id);
    return { private: removed ? `🗑 Removed: <b>${esc(removed.title)}</b>` : `No deadline or announcement with id #${id} in this group.` };
  }
  return null;
}

// An admin changes or deletes a deadline or announcement in the app.
// body: { id, title, date: "2026-12-20", time: "14:00" or "" } or { id, remove: true }.
// The bot's post about it is updated too, and when the time changes or it is
// deleted, the topic is told (Telegram doesn't notify anyone of edits).
// Returns { status, body } for the response.
export async function editItem(body, { api, store, tz, userId, username, isGroupAdmin, now = Date.now() }) {
  const id = Number(body?.id);
  const row = Number.isInteger(id) && id > 0 ? await store.item(id) : null;
  if (!row) return { status: 404, body: { error: "It isn't there any more. Pull down to refresh." } };
  if (!(await isGroupAdmin(row.chat_id, userId))) return { status: 403, body: { error: "Only admins of its group can change this." } };
  const event = row.kind === "event";
  const thread = row.thread_id ? { message_thread_id: row.thread_id } : {};
  const button = deadlinesButton(username, "🗓 Open in the app");
  const send = (text) => api("sendMessage", { chat_id: row.chat_id, ...thread, text, parse_mode: "HTML",
    ...(button ? { reply_markup: button } : {}) }).catch((e) => console.log(String(e)));
  const fixPost = (text, markup) => row.post_id && api("editMessageText", {
    chat_id: row.chat_id, message_id: row.post_id, text, parse_mode: "HTML", ...(markup ? { reply_markup: markup } : {}),
  }).catch((e) => console.log(String(e))); // too old to edit, or deleted

  if (body.remove) {
    await store.remove(row.chat_id, row.id);
    await fixPost(`🗑 <s>${esc(row.title)}</s>\n<i>${event ? "Cancelled" : "Removed"}</i>`);
    await send(`🗑 <b>${event ? "Cancelled" : "Deadline removed"}</b>\n<b>${esc(row.title)}</b>\n<i>was ${when(row, tz)}</i>`);
    return { status: 200, body: { ok: true } };
  }

  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(body.date ?? ""));
  const time = String(body.time ?? "").trim();
  if (!date || (time && !/^\d{1,2}:\d{2}$/.test(time)) || (!time && !event && body.time !== "")) {
    return { status: 400, body: { error: "Pick a date (and a time)." } };
  }
  let parsed;
  try {
    // An announcement that is on right now may be saved with its own time.
    parsed = parseDeadline(`${date[1]}-${date[2]}-${date[3]} ${time} ${String(body.title ?? "").trim()}`, tz,
      Math.min(now, row.due - 1), { announce: event });
  } catch (e) {
    if (e instanceof InputError) return { status: 400, body: { error: e.message.split("\n")[0] } };
    throw e;
  }
  const { due, title, timed } = parsed;
  if (due !== row.due && due <= now) return { status: 400, body: { error: "That time is already in the past." } };
  const after = await store.editItem(row.id, { title, due, allDay: !timed }, now);
  const moved = after.due !== row.due || after.all_day !== row.all_day;
  if (title !== row.title || moved) await fixPost(postText(after, tz, now), button);
  if (moved) await send(`✏️ <b>${event ? "New time" : "New deadline time"}</b>\n<b>${esc(title)}</b>\n🗓 ${when(after, tz)}\n<i>was ${when(row, tz)}</i>`);
  return { status: 200, body: { ok: true } };
}

export const reminderText = (d, tz) =>
  `⏰ <b>${esc(d.title)}</b> is due ${d.label}\n🗓 ${formatDate(tz, d.due)} (${esc(tzName(tz))} time)`;

// The reminder message for one deadline, ready for sendMessage.
export function reminderMessage(d, tz, username) {
  const markup = deadlinesButton(username, "🗓 All deadlines");
  return {
    chat_id: d.chat_id,
    ...(d.thread_id ? { message_thread_id: d.thread_id } : {}),
    text: reminderText(d, tz),
    parse_mode: "HTML",
    ...(markup ? { reply_markup: markup } : {}),
  };
}

export { DEADLINE_USAGE };
