// Backend for the mini app: checks Telegram's signed init data and returns
// the deadlines of the groups the user belongs to, and their own rows (exam
// rooms and the like) from the sheets linked in those groups.

const enc = new TextEncoder();

async function hmac(key, data) {
  const k = await crypto.subtle.importKey("raw", typeof key === "string" ? enc.encode(key) : key,
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(data)));
}

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

// Validates Telegram.WebApp.initData as described in the Bot API docs
// ("Validating data received via the Mini App"). Returns the user, or null.
export async function validateInitData(initData, botToken, { now = Date.now(), maxAgeSec = 24 * 3600 } = {}) {
  if (!initData) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const checkString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const secret = await hmac("WebAppData", botToken);
  const expected = hex(await hmac(secret, checkString));
  if (expected.length !== hash.length) return null;
  let diff = 0; // constant-time comparison
  for (let i = 0; i < hash.length; i++) diff |= expected.charCodeAt(i) ^ hash.charCodeAt(i);
  if (diff) return null;
  const authDate = Number(params.get("auth_date"));
  if (!authDate || now / 1000 - authDate > maxAgeSec) return null;
  try {
    return JSON.parse(params.get("user"));
  } catch {
    return null;
  }
}

const MEMBER = new Set(["creator", "administrator", "member"]);
const ADMIN = new Set(["creator", "administrator"]);

// Link that opens the bot's main mini app, optionally on one page
// ("deadlines", "materials" or a course id). Works in groups too.
export const appLink = (username, page) => `https://t.me/${username}?startapp${page ? `=${page}` : ""}`;

// Link to a topic (or the group) for members: t.me/c/<id without -100>/<topic>
export function topicLink(chatId, threadId) {
  const internal = String(chatId).replace(/^-100/, "");
  return threadId ? `https://t.me/c/${internal}/${threadId}` : `https://t.me/c/${internal}`;
}

// The chats (of those given) that the user is a member of (`allowed`), and
// those they are an admin of (`admins`).
export async function memberOf(api, userId, chatIds) {
  const allowed = new Set(), admins = new Set();
  await Promise.all([...new Set(chatIds)].map(async (chatId) => {
    try {
      const m = await api("getChatMember", { chat_id: chatId, user_id: userId });
      if (MEMBER.has(m.status) || (m.status === "restricted" && m.is_member)) allowed.add(chatId);
      if (ADMIN.has(m.status)) admins.add(chatId);
    } catch {
      // not a member, or the bot was removed from that group
    }
  }));
  return { allowed, admins };
}

// Entries are marked as changed in the app for this long.
const SHOW_CHANGED = 3 * 24 * 3600e3;

function personalEntry(e, now) {
  let changed = null;
  if (e.changed_at && now - e.changed_at < SHOW_CHANGED) {
    try {
      changed = JSON.parse(e.prev);
    } catch {
      changed = {};
    }
  }
  return {
    title: e.title, course: e.course, due: e.due, allDay: !!e.all_day, day: e.day,
    start: e.t_start, end: e.t_end, room: e.room, seat: e.seat,
    sheet: e.label, link: e.url, changed,
  };
}

// Everything the app shows from the server, for one Telegram user: the
// deadlines of the groups they're in and, from the sheets linked in those
// groups, the rows for their student ID (`sid`) or `group`. `recheck`, if
// given, is called with those sheets first (someone tapped Recheck).
export async function appDataForUser(api, store, userId,
  { sid = null, group = null, now = Date.now(), recheck = null } = {}) {
  const [sheets, chats] = await Promise.all([store.sheetsAll(), store.knownChats()]);
  const { allowed, admins } = await memberOf(api, userId, chats);
  // Only what belongs to the user's own groups is read from here on.
  const [ours, markParts] = await Promise.all([
    store.upcomingIn([...allowed], now),
    Promise.resolve().then(() => store.markParts([...allowed])).catch(() => []), // the rest works without them
  ]);
  let mine = sheets.filter((s) => allowed.has(s.chat_id));
  let rechecked = null;
  if (recheck && mine.length) {
    rechecked = await recheck(mine);
    const fresh = new Map((await store.sheetsAll()).map((s) => [s.id, s]));
    mine = mine.map((s) => fresh.get(s.id)).filter(Boolean);
  }
  const ids = mine.map((s) => s.id);
  const [personal, groups] = ids.length
    ? await Promise.all([sid !== null || group ? store.entriesFor(ids, sid, group, now) : [], store.groupsIn(ids)])
    : [[], []];
  const item = (d) => ({ id: d.id, title: d.title, due: d.due, topic: d.topic ?? null, link: topicLink(d.chat_id, d.thread_id) });
  return {
    deadlines: ours.filter((d) => d.kind !== "event").map(item),
    // Make-up classes, guest lectures…: shown, never reminded. allDay: no time
    // was given (due is 23:59 that day).
    announcements: ours.filter((d) => d.kind === "event").map((d) => ({ ...item(d), allDay: !!d.all_day })),
    personal: personal.map((e) => personalEntry(e, now)),
    groups,
    sheets: mine.map((s) => ({
      id: s.id, label: s.label, who: s.who, people: s.people, link: s.url,
      checkedAt: s.checked_at, changedAt: s.changed_at, error: s.error,
    })),
    // What Hero's marked lessons count as (set by admins), and whether this
    // user is one, to set them.
    markParts,
    admin: admins.size > 0,
    ...(rechecked ? { recheck: rechecked } : {}),
  };
}

// Upcoming deadlines from every group the user is a member of.
export const deadlinesForUser = async (api, store, userId, now = Date.now()) =>
  (await appDataForUser(api, store, userId, { now })).deadlines;
