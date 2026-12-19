// Telegram update handling. `api(method, params)` calls the Bot API and
// throws TelegramError on failure; it is injected so the logic can be tested.

import { InputError, compute, fmt, letterFor, parseNumbers, requiredFinal } from "../public/calc.js";
import { COURSES, courseFor } from "../public/courses.js";
import { deadlineCommand, isAdmin, topicName } from "./deadlines.js";
import { NEED_USAGE, SCORE_USAGE, esc, helpMessage, needReply, parseNeed, scoreReply, startMessage } from "./messages.js";
import { sheetCommand } from "./rooms.js";
import { appLink } from "./webapp.js";

export class TelegramError extends Error {}

// Commands everyone sees in the menu; all answered privately. /score, /need,
// /materials, /deadlines and /calc still work but are left out of the menu,
// since /app covers them.
export const COMMANDS = [
  { command: "app", description: "Grades, deadlines, exam rooms and materials" },
  { command: "help", description: "How to use the bot" },
];

// Extra commands shown only to group admins.
export const ADMIN_COMMANDS = [
  { command: "deadline", description: "Add a deadline: /deadline 05.12 23:59 Title", public: true },
  { command: "deadline_delete", description: "Remove a deadline or announcement: /deadline_delete id" },
  { command: "announce", description: "Announce a make-up class, guest lecture…: /announce 20.12 14:00 Text", public: true },
  { command: "pin_app", description: "Post and pin an 'Open app' button in this topic", public: true },
  { command: "sheet", description: "Link a Google Sheet of exam rooms: /sheet link [name] [first day]", public: true },
  { command: "sheets", description: "List the linked sheets" },
  { command: "sheet_delete", description: "Unlink a sheet: /sheet_delete id" },
];

// The bot's profile texts: the description is shown in an empty chat with the
// bot ("What can this bot do?"), the short one on its profile page.
export const DESCRIPTION =
  "Helper bot for the Economics & Data Science — Class of 2028 group chat.\n\n" +
  "📱 The class app shows your grade and the final you need in every course, your predicted GPA, " +
  "upcoming deadlines, your exam rooms and course materials.\n\n🔒 The scores you enter stay on your phone.";
export const SHORT_DESCRIPTION = "Grades, deadlines, exam rooms and course materials for Economics & Data Science, Class of 2028.";

const HTML = { parse_mode: "HTML", link_preview_options: { is_disabled: true } };

export function makeApi(token, fetchFn = fetch) {
  return async (method, params = {}) => {
    const res = await fetchFn(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    });
    const body = await res.json();
    if (!body.ok) throw new TelegramError(`${method}: ${body.description ?? res.status}`);
    return body.result;
  };
}

async function tryCall(api, method, params) {
  try {
    return await api(method, params);
  } catch (e) {
    console.log(String(e));
    return null;
  }
}

export async function registerCommands(api) {
  const ephemeral = (list) => list.map(({ public: pub, ...c }) => ({ ...c, is_ephemeral: !pub }));
  const plain = (list) => list.map(({ public: _, ...c }) => c);
  const admins = { type: "all_chat_administrators" };
  try {
    await api("setMyCommands", { commands: ephemeral(COMMANDS) });
    await api("setMyCommands", { commands: ephemeral([...COMMANDS, ...ADMIN_COMMANDS]), scope: admins });
    return "ephemeral";
  } catch (e) {
    console.log(`Ephemeral commands not accepted (${e.message}); registering plain ones`);
    await api("setMyCommands", { commands: plain(COMMANDS) });
    await api("setMyCommands", { commands: plain([...COMMANDS, ...ADMIN_COMMANDS]), scope: admins });
    return "plain";
  }
}

// Mini app: menu button in private chats with the bot.
export async function registerMenuButton(api, appUrl) {
  await api("setChatMenuButton", { menu_button: { type: "web_app", text: "App", web_app: { url: appUrl } } });
}

// Fills in the bot's description and short description, but only if they are
// empty, so texts written in @BotFather are never overwritten.
export async function registerProfile(api) {
  const done = [];
  if (!(await api("getMyDescription")).description) {
    await api("setMyDescription", { description: DESCRIPTION });
    done.push("description");
  }
  if (!(await api("getMyShortDescription")).short_description) {
    await api("setMyShortDescription", { short_description: SHORT_DESCRIPTION });
    done.push("short description");
  }
  return done.length ? `set ${done.join(" and ")}` : "kept";
}

// opts: { store, tz, appUrl, now, fetch } — store and tz are needed for
// deadlines and sheets; fetch (for downloading sheets) is replaceable in tests.
export async function handleUpdate(api, username, update, opts = {}) {
  if (update.inline_query) return onInline(api, username, update.inline_query);
  const msg =
    update.message ??
    Object.values(update).find((v) => v && typeof v === "object" && v.chat && typeof v.text === "string");
  if (!msg) return;
  // Remember forum topic names (new or renamed topics) for the deadline list.
  const topic = msg.forum_topic_created?.name ?? msg.forum_topic_edited?.name;
  if (topic && opts.store && msg.message_thread_id) return opts.store.setTopic(msg.chat.id, msg.message_thread_id, topic);
  if (msg.text?.startsWith("/")) return onCommand(api, username, msg, opts);
}

function parseCommand(text, username) {
  const space = text.search(/\s/);
  const head = space < 0 ? text : text.slice(0, space);
  const args = space < 0 ? "" : text.slice(space + 1);
  const [cmd, target] = head.slice(1).split("@");
  if (target && target.toLowerCase() !== username.toLowerCase()) return null; // another bot's command
  return [cmd.toLowerCase(), args];
}

function replyFor(cmd, args) {
  if (cmd === "score") return args.trim() ? scoreReply(args) : esc(SCORE_USAGE);
  if (cmd === "need") return args.trim() ? needReply(args) : esc(NEED_USAGE);
  if (cmd === "help") return helpMessage();
  return null;
}

// One row per course (Drive, syllabus, the professor's main link), plus a
// second row for any extra links (e.g. Game Theory's bonus sheets).
export function materialsReply() {
  const rows = [];
  for (const c of COURSES) {
    const links = c.links ?? [];
    rows.push([
      { text: `📁 ${c.short}`, url: c.materials },
      { text: "📄 Syllabus", url: c.syllabus },
      ...links.filter((l) => !l.row).map((l) => ({ text: `${l.icon} ${l.short}`, url: l.url })),
    ]);
    const extra = links.filter((l) => l.row);
    if (extra.length) rows.push(extra.map((l) => ({ text: `${l.icon} ${l.short}`, url: l.url })));
  }
  return {
    text:
      "📚 <b>Course materials</b>\n" +
      "📁 class Drive (Management: the professor's Drive) · 📄 syllabus\n" +
      "📢 professor's channel · 🌐 professor's site · 📊 bonus / participation sheets",
    markup: { inline_keyboard: rows },
  };
}

const APP_TEXT =
  "📱 <b>Class app</b>\nYour grade and the final you need in every course, predicted GPA, " +
  "deadlines, your exam rooms and course materials. The scores you enter stay on your phone.";

// A button that opens the mini app, optionally on one page ("deadlines",
// "materials" or a course id). web_app buttons only work in private chats; in
// groups, link to the bot's main mini app instead (set up once in @BotFather).
function openButton(text, msg, username, appUrl, page) {
  if (msg.chat.type === "private" && appUrl) {
    return { text, web_app: { url: page ? `${appUrl}?page=${page}` : appUrl } };
  }
  return { text, url: appLink(username, page) };
}

// "Open app" plus shortcuts to Deadlines and Materials. In a course's topic,
// there is also a button straight to that course.
export function appKeyboard(msg, username, appUrl) {
  const course = courseFor(topicName(msg));
  const btn = (text, page) => openButton(text, msg, username, appUrl, page);
  return {
    inline_keyboard: [
      [btn("📱 Open app"), ...(course ? [btn(`${course.emoji} ${course.short}`, course.id)] : [])],
      [btn("🗓 Deadlines", "deadlines"), btn("📚 Materials", "materials")],
    ],
  };
}

// Admins: post a public "Open app" message in this topic and pin it, as a
// stand-in for a menu button (Telegram only offers that in private chats).
async function pinApp(api, username, msg) {
  if (msg.chat.type === "private") return { text: "Use /pin_app in the group, in the topic where the button should be pinned." };
  if (!(await isAdmin(api, msg))) return { text: "Only group admins can pin the app button." };
  const posted = await api("sendMessage", {
    chat_id: msg.chat.id,
    ...topicOf(msg),
    text: APP_TEXT,
    ...HTML,
    reply_markup: appKeyboard(msg, username),
  });
  await tryCall(api, "deleteMessage", { chat_id: msg.chat.id, message_id: msg.message_id });
  const pinned = await tryCall(api, "pinChatMessage", {
    chat_id: msg.chat.id, message_id: posted.message_id, disable_notification: true,
  });
  return pinned ? null : { text: "Posted, but I couldn't pin it. Give me the \"Pin messages\" admin right and try again." };
}

async function onCommand(api, username, msg, opts) {
  const parsed = parseCommand(msg.text, username);
  if (!parsed) return;
  const [cmd, args] = parsed;

  const isPrivate = msg.chat.type === "private";
  let reply;
  if (cmd === "deadlines" && isPrivate && opts.appUrl) {
    reply = {
      text: "🗓 The app shows the deadlines of every class group you're in.",
      markup: { inline_keyboard: [[openButton("🗓 Open deadlines", msg, username, opts.appUrl, "deadlines")]] },
    };
  } else if (["deadline", "deadlines", "deadline_delete", "announce", "event", "announce_delete"].includes(cmd)) {
    if (!opts.store) return;
    const out = await deadlineCommand(cmd, args, msg, { api, store: opts.store, tz: opts.tz, now: opts.now, username });
    if (!out) return;
    if (out.public) {
      const sent = await api("sendMessage", {
        chat_id: msg.chat.id, ...topicOf(msg), text: out.public, ...HTML, ...markup({ markup: out.markup }),
      });
      // So an edit in the app can update the post too.
      if (out.itemId && sent?.message_id) await opts.store.setPost(out.itemId, sent.message_id);
      return sent;
    }
    reply = { text: out.private, markup: out.markup };
  } else if (["sheet", "sheets", "sheet_delete"].includes(cmd)) {
    if (!opts.store) return;
    const out = await sheetCommand(cmd, args, msg, {
      api, store: opts.store, tz: opts.tz, now: opts.now, username, fetcher: opts.fetch ?? fetch,
    });
    if (!out) return;
    // Both can come back: the announcement for everyone, and a hint for the admin.
    if (out.public) {
      await api("sendMessage", {
        chat_id: msg.chat.id, ...topicOf(msg), text: out.public, ...HTML, ...markup({ markup: out.markup }),
      });
      if (!out.private) return;
      reply = { text: out.private };
    } else {
      reply = { text: out.private, markup: out.markup };
    }
  } else if (cmd === "app" || cmd === "calc") { // /calc: old name, still works
    reply = { text: APP_TEXT, markup: appKeyboard(msg, username, opts.appUrl) };
  } else if (cmd === "start") {
    reply = { text: startMessage(), markup: { inline_keyboard: [[openButton("📱 Open app", msg, username, opts.appUrl)]] } };
  } else if (cmd === "pin_app") {
    reply = await pinApp(api, username, msg);
    if (!reply) return;
  } else if (cmd === "materials") {
    reply = materialsReply();
  } else {
    const text = replyFor(cmd, args);
    if (text === null) return;
    reply = { text };
  }

  if (isPrivate) {
    return api("sendMessage", { chat_id: msg.chat.id, text: reply.text, ...HTML, ...markup(reply) });
  }
  return replyPrivatelyInGroup(api, username, msg, reply);
}

const markup = (reply) => (reply.markup ? { reply_markup: reply.markup } : {});

// In groups with topics, answer in the topic the command was sent from
// (otherwise Telegram puts the reply in "General").
const topicOf = (msg) =>
  msg.chat.is_forum && msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {};

async function replyPrivatelyInGroup(api, username, msg, reply) {
  const chatId = msg.chat.id;
  const user = msg.from;
  const ephId = msg.ephemeral_message_id;
  const topic = topicOf(msg);

  let sent = false;
  try {
    await sendEphemeral(api, chatId, user.id, reply, ephId, topic);
    sent = true;
  } catch (e) {
    console.log(`Ephemeral reply failed: ${e.message}`);
  }
  if (!ephId) {
    // A visible command may contain someone's marks; remove it if we are
    // allowed to (needs the "Delete messages" admin right).
    await tryCall(api, "deleteMessage", { chat_id: chatId, message_id: msg.message_id });
  }
  if (sent) return;

  // Fallback 1: direct message (works once the user has pressed Start in DM).
  if (await tryCall(api, "sendMessage", { chat_id: user.id, text: reply.text, ...HTML, ...markup(reply) })) return;
  // Fallback 2: explain how to get a private answer, without echoing any marks.
  await tryCall(api, "sendMessage", {
    chat_id: chatId,
    ...topic,
    text:
      `${esc(user.first_name ?? "Hi")}, I couldn't answer you privately here. Either message me at ` +
      `@${esc(username)} (press Start once), or type <code>@${esc(username)} 72 85 10</code> ` +
      "in the message box for a private preview.",
    ...HTML,
  });
}

async function sendEphemeral(api, chatId, userId, reply, ephId, topic = {}) {
  const params = {
    chat_id: chatId,
    ...topic,
    text: reply.text,
    ...HTML,
    ...markup(reply),
    ephemeral_message_parameters: { receiver_user_id: userId },
  };
  if (ephId) params.reply_parameters = { ephemeral_message_id: ephId };
  const sent = await api("sendMessage", params);
  // Safety net: ephemeral messages come back with message_id 0. If Telegram
  // ignored the parameters and posted a normal message, delete it at once.
  if (sent?.message_id) {
    await tryCall(api, "deleteMessage", { chat_id: chatId, message_id: sent.message_id });
    throw new TelegramError("message was not sent as ephemeral");
  }
}

// Inline mode: "@bot 72 85 10" or "@bot need 72 10".
function inlineResult(q, username) {
  const need = /^need\b/i.test(q);
  const args = need ? q.replace(/^need\b/i, "") : q;
  if (!args.trim()) {
    return {
      title: need ? "Type: need [grade] midterm [bonus]" : "Type: midterm final [bonus]",
      description: need ? "e.g. need A 70 20" : "e.g. 72 85 10  ·  or: need A 70 20",
      body: helpMessage(),
    };
  }
  try {
    if (need) {
      const { grade, midterm, bonus } = parseNeed(args);
      let title = "Final exam needed for each grade";
      if (grade) {
        const r = requiredFinal(midterm, bonus, grade.min);
        title =
          r.final === null ? `${grade.letter} is out of reach`
          : r.final === 0 ? `You get ${grade.letter} even with 0 on the final`
          : `${grade.letter}: you need ${fmt(r.final)} / 100 on the final`;
      }
      return { title, body: needReply(args) };
    }
    const [m, f, b = 0] = parseNumbers(args, 2, 3, SCORE_USAGE);
    const r = compute(m, f, b);
    return {
      title: `${letterFor(r.courseTotal).letter} · total ${fmt(r.courseTotal)} / 100 · 30% part ${fmt(r.componentPoints)} / 30`,
      body: scoreReply(args),
    };
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    return { title: "Can't calculate", description: e.message.split("\n")[0], body: `⚠️ ${esc(e.message)}` };
  }
}

async function onInline(api, username, query) {
  const { title, description, body } = inlineResult((query.query ?? "").trim(), username);
  return api("answerInlineQuery", {
    inline_query_id: query.id,
    is_personal: true,
    cache_time: 0,
    results: [
      {
        type: "article",
        id: "result",
        title,
        description: description ?? "Only you see this preview. Tap to post it to the chat.",
        input_message_content: { message_text: body, ...HTML },
      },
    ],
  });
}
