// Cloudflare Worker entry point.
//
//   POST /webhook  Telegram sends updates here (checked with a secret header).
//   GET  /setup    Registers the webhook, commands and the mini app menu button.
//                  Needed once for a new bot; after that, commands and the menu
//                  button are refreshed by themselves when a deploy changes them.
//   GET  /app/     The mini app (static files in public/, served by Cloudflare).
//   GET  /api/deadlines  The app's data for the signed-in Telegram user:
//                  deadlines, and their rows (exam rooms…) from linked sheets.
//   POST /api/recheck    The same, after reading the linked sheets again
//                  (the app's Recheck button; at most once per 2 minutes per sheet).
//   POST /api/calendar   The user's calendar link: {action: "link" | "reset" | "off"}.
//   POST /api/mark-part  Group admins: what a course's marked lesson in Hero
//                  counts as, for everyone in their groups: {course, lesson, part}.
//   POST /api/item  Group admins: change or delete a deadline or announcement:
//                  {id, title, date, time} or {id, remove: true}.
//   GET  /cal/<token>.ics  Their calendar feed (deadlines and exam rows), for
//                  calendar apps. /cal/<token> hands Apple Calendar the webcal link.
//   cron           Every 15 minutes: sends deadline reminders, and again those
//                  that couldn't be sent.
//
// Secret: BOT_TOKEN (from @BotFather). Variable: TIMEZONE (wrangler.toml).

import { InputError } from "../public/calc.js";
import { COURSES } from "../public/courses.js";
import { ADMIN_COMMANDS, COMMANDS, handleUpdate, makeApi, registerCommands, registerMenuButton, registerProfile } from "./bot.js";
import { CAL_NAME, TOKEN_RE, calendarFeed, subscribePage } from "./calendar.js";
import { editItem, reminderMessage } from "./deadlines.js";
import { recheckSheets } from "./rooms.js";
import { hashText, normGroup } from "./sheets.js";
import { DeadlineStore } from "./store.js";
import { DEFAULT_TZ } from "./time.js";
import { appDataForUser, memberOf, validateInitData } from "./webapp.js";

let cachedUsername;
const botUsername = async (api) => (cachedUsername ??= (await api("getMe")).username);

// Derive the webhook secret from the bot token so only one secret is needed.
async function webhookSecret(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`webhook:${token}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 64);
}

// The database: one SQLite-backed Durable Object for the whole bot. Each call
// is a POST {method, args} that runs the DeadlineStore method. Sheets are read
// in here too (linkSheet, recheckSheet), where there is more CPU time to spare.
const STORE_METHODS = [
  "add", "setTopic", "upcoming", "upcomingIn", "remove", "takeDue", "remindAgain",
  "linkSheet", "claimRecheck", "recheckSheet", "sheetFailed", "sheetsAll", "sheetsIn", "removeSheet",
  "entriesFor", "groupsIn", "getMeta", "setMeta", "knownChats",
  "calendarLink", "calendarUpdate", "calendarOff", "calendarByToken",
  "markParts", "setMarkPart", "item", "setPost", "editItem",
];

export class Store {
  constructor(state, env) {
    this.db = new DeadlineStore(state.storage.sql, tzOf(env));
  }

  async fetch(request) {
    const { method, args } = await request.json();
    if (!STORE_METHODS.includes(method)) return new Response("bad method", { status: 400 });
    try {
      return Response.json(this.db[method](...args) ?? null);
    } catch (e) {
      // Messages meant for the user (e.g. "no student IDs in that sheet") go back as they are.
      if (e instanceof InputError) return Response.json({ error: e.message }, { status: 422 });
      throw e;
    }
  }
}

function storeClient(env) {
  if (!env.STORE) return null;
  const stub = env.STORE.get(env.STORE.idFromName("main"));
  const call = async (method, ...args) => {
    const res = await stub.fetch("https://store/", { method: "POST", body: JSON.stringify({ method, args }) });
    if (res.status === 422) throw new InputError((await res.json()).error);
    if (!res.ok) throw new Error(`store.${method}: ${res.status}`);
    return res.json();
  };
  return Object.fromEntries(STORE_METHODS.map((m) => [m, (...args) => call(m, ...args)]));
}

const tzOf = (env) => env?.TIMEZONE || DEFAULT_TZ;

// The command menu and the app's menu button, as this version of the code has
// them. When a deploy changes them, the first request afterwards registers them
// again, so nobody has to open /setup.
const setupVersion = (appUrl) => hashText(JSON.stringify([COMMANDS, ADMIN_COMMANDS, appUrl]));
const setupChecked = new Set(); // app URLs checked by this Worker instance

async function registerAll(api, appUrl) {
  const commands = await registerCommands(api);
  await registerMenuButton(api, appUrl);
  return commands;
}

async function refreshSetup(api, store, appUrl) {
  if (setupChecked.has(appUrl) || !store) return false;
  setupChecked.add(appUrl);
  try {
    const version = setupVersion(appUrl);
    if ((await store.getMeta("setup")) === version) return false;
    await registerAll(api, appUrl);
    await store.setMeta("setup", version);
    console.log("Commands and menu button registered again after a change");
    return true;
  } catch (e) {
    setupChecked.delete(appUrl); // try again on a later request
    console.error(`refreshSetup: ${e.message}`);
    return false;
  }
}

// A lesson's name as marks are labelled by: lower case, spaces tidied.
const markLesson = (name) => {
  const t = typeof name === "string" ? name.replace(/\s+/g, " ").trim().toLowerCase() : "";
  return t && t.length <= 80 ? t : null;
};

// The student ID and group the app sends (saved on the student's phone).
function studentOf(headers) {
  const sid = (headers.get("X-Student-Id") ?? "").trim();
  const group = normGroup(headers.get("X-Student-Group"));
  return { sid: /^\d{4,10}$/.test(sid) ? Number(sid) : null, group: group || null };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!env.BOT_TOKEN) return new Response("BOT_TOKEN secret is not set", { status: 500 });
    const api = makeApi(env.BOT_TOKEN);
    const appUrl = `${url.origin}/app/`;
    if (url.pathname === "/webhook" || url.pathname.startsWith("/api/")) {
      const pending = refreshSetup(api, storeClient(env), appUrl);
      if (ctx?.waitUntil) ctx.waitUntil(pending);
      else await pending;
    }

    if (url.pathname === "/webhook" && request.method === "POST") {
      const secret = await webhookSecret(env.BOT_TOKEN);
      if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret) {
        return new Response("forbidden", { status: 403 });
      }
      const update = await request.json();
      try {
        await handleUpdate(api, await botUsername(api), update, { store: storeClient(env), tz: tzOf(env), appUrl });
      } catch (e) {
        console.error(`update ${update.update_id}: ${e.stack ?? e}`);
      }
      return new Response("ok"); // always 200 so Telegram doesn't resend
    }

    // Mini app: deadlines and personal rows for the signed-in Telegram user.
    const recheck = url.pathname === "/api/recheck";
    if (url.pathname === "/api/deadlines" || recheck) {
      if (recheck && request.method !== "POST") return new Response("POST only", { status: 405 });
      const user = await validateInitData(request.headers.get("X-Telegram-Init-Data"), env.BOT_TOKEN);
      if (!user) return Response.json({ error: "Open the app from Telegram." }, { status: 401 });
      const tz = tzOf(env);
      const store = storeClient(env);
      if (!store) return Response.json({ tz, deadlines: [], announcements: [], personal: [], groups: [], sheets: [] });
      const student = studentOf(request.headers);
      // A calendar feed, if the user has one, follows the app's student ID.
      const following = store.calendarUpdate(user.id, student.sid, student.group).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(following);
      else await following;
      try {
        const username = recheck ? await botUsername(api).catch(() => null) : null;
        const data = await appDataForUser(api, store, user.id, {
          ...student,
          recheck: recheck ? (sheets) => recheckSheets(sheets, { api, store, tz, username }) : null,
        });
        return Response.json({ tz, ...data }, { headers: { "Cache-Control": "no-store" } });
      } catch (e) {
        console.error(`${url.pathname}: ${e.stack ?? e}`);
        return Response.json({ error: "Couldn't load deadlines." }, { status: 502 });
      }
    }

    // A group admin says what a marked lesson in Hero counts as (e.g. Management's
    // "Lecture № 27" is participation), for the members of the groups they're an
    // admin of. Their apps then read it with the deadlines.
    if (url.pathname === "/api/mark-part") {
      if (request.method !== "POST") return new Response("POST only", { status: 405 });
      const user = await validateInitData(request.headers.get("X-Telegram-Init-Data"), env.BOT_TOKEN);
      if (!user) return Response.json({ error: "Open the app from Telegram." }, { status: 401 });
      const store = storeClient(env);
      if (!store) return Response.json({ error: "This isn't set up on this bot." }, { status: 503 });
      const body = await request.json().catch(() => ({}));
      const course = COURSES.find((c) => c.id === body.course);
      const lesson = markLesson(body.lesson);
      const part = body.part === null || body.part === "none" || course?.parts.some((p) => p.key === body.part) ? body.part : undefined;
      if (!course || !lesson || part === undefined) return Response.json({ error: "Unknown course, lesson or part." }, { status: 400 });
      try {
        const { allowed, admins } = await memberOf(api, user.id, await store.knownChats());
        if (!admins.size) return Response.json({ error: "Only group admins can set this." }, { status: 403 });
        await store.setMarkPart([...admins], course.id, lesson, part, user.id);
        return Response.json({ markParts: await store.markParts([...allowed]) });
      } catch (e) {
        console.error(`/api/mark-part: ${e.stack ?? e}`);
        return Response.json({ error: "Couldn't save that. Try again." }, { status: 502 });
      }
    }

    // A group admin changes or deletes a deadline or announcement in the app.
    if (url.pathname === "/api/item") {
      if (request.method !== "POST") return new Response("POST only", { status: 405 });
      const user = await validateInitData(request.headers.get("X-Telegram-Init-Data"), env.BOT_TOKEN);
      if (!user) return Response.json({ error: "Open the app from Telegram." }, { status: 401 });
      const store = storeClient(env);
      if (!store) return Response.json({ error: "This isn't set up on this bot." }, { status: 503 });
      const body = await request.json().catch(() => ({}));
      try {
        const out = await editItem(body, {
          api, store, tz: tzOf(env), userId: user.id, username: await botUsername(api).catch(() => null),
          isGroupAdmin: async (chatId, userId) => (await memberOf(api, userId, [chatId])).admins.has(chatId),
        });
        return Response.json(out.body, { status: out.status });
      } catch (e) {
        console.error(`/api/item: ${e.stack ?? e}`);
        return Response.json({ error: "Couldn't save that. Try again." }, { status: 502 });
      }
    }

    // The app's "Add to calendar": the user's secret feed link.
    if (url.pathname === "/api/calendar") {
      if (request.method !== "POST") return new Response("POST only", { status: 405 });
      const user = await validateInitData(request.headers.get("X-Telegram-Init-Data"), env.BOT_TOKEN);
      if (!user) return Response.json({ error: "Open the app from Telegram." }, { status: 401 });
      const store = storeClient(env);
      if (!store) return Response.json({ error: "Calendars aren't set up on this bot." }, { status: 503 });
      const { action } = await request.json().catch(() => ({}));
      if (!["link", "reset", "off"].includes(action)) return Response.json({ error: "Unknown action." }, { status: 400 });
      try {
        if (action === "off") {
          await store.calendarOff(user.id);
          return Response.json({ off: true });
        }
        const { sid, group } = studentOf(request.headers);
        const token = await store.calendarLink(user.id, sid, group, action === "reset");
        return Response.json({ url: `${url.origin}/cal/${token}.ics`, name: CAL_NAME }, { headers: { "Cache-Control": "no-store" } });
      } catch (e) {
        console.error(`/api/calendar: ${e.stack ?? e}`);
        return Response.json({ error: "Couldn't make your calendar link." }, { status: 502 });
      }
    }

    const cal = /^\/cal\/([^/]+?)(\.ics)?$/.exec(url.pathname);
    if (cal && request.method === "GET") {
      const [, token, ics] = cal;
      const store = storeClient(env);
      const row = TOKEN_RE.test(token) && store ? await store.calendarByToken(token) : null;
      if (!row) return new Response("This calendar link was turned off or replaced. Get a new one in the class app.", { status: 404 });
      if (!ics) {
        const webcal = `webcal://${url.host}/cal/${token}.ics`;
        return new Response(subscribePage(webcal), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
      }
      try {
        const data = await appDataForUser(api, store, row.user_id, { sid: row.sid, group: row.grp });
        return new Response(calendarFeed(data, { host: url.host, tz: tzOf(env) }), {
          headers: { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "private, max-age=900" },
        });
      } catch (e) {
        console.error(`/cal: ${e.stack ?? e}`);
        return new Response("Couldn't load the calendar. Try again later.", { status: 503, headers: { "Retry-After": "900" } });
      }
    }

    if (url.pathname === "/setup") {
      try {
        const me = await api("getMe");
        await api("setWebhook", {
          url: `${url.origin}/webhook`,
          secret_token: await webhookSecret(env.BOT_TOKEN),
          drop_pending_updates: true,
        });
        const commands = await registerAll(api, appUrl);
        const store = storeClient(env);
        if (store) await store.setMeta("setup", setupVersion(appUrl)).catch(() => {});
        const profile = await registerProfile(api).catch((e) => `not set (${e.message})`);
        return Response.json({ ok: true, bot: `@${me.username}`, webhook: `${url.origin}/webhook`, app: appUrl, commands, profile });
      } catch (e) {
        return Response.json({ ok: false, error: e.message }, { status: 502 });
      }
    }

    return new Response("ECON315 score bot is running.");
  },

  async scheduled(event, env) {
    const store = storeClient(env);
    if (!env.BOT_TOKEN || !store) return;
    const api = makeApi(env.BOT_TOKEN);
    const due = await store.takeDue(Date.now());
    if (!due.length) return;
    const username = await botUsername(api).catch(() => null); // only needed for the button
    const failed = [];
    for (const d of due) {
      try {
        await api("sendMessage", reminderMessage(d, tzOf(env), username));
      } catch (e) {
        console.error(`reminder #${d.id}, to be tried again: ${e.message}`);
        failed.push({ id: d.id, stage: d.stage });
      }
    }
    if (failed.length) await store.remindAgain(failed);
  },
};
