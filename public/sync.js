// Keeps the app's saved data the same on a student's phone and computer,
// through Telegram's CloudStorage (Bot API 6.9). Telegram keeps it for this
// user and this bot only; the bot's server can't read it. One value holds at
// most 4096 characters, so the data is split into parts:
//
//   <key>-n     {"n": parts, "at": savedAt, "h": checksum}, written last
//   <key>-0…    the JSON, in order
//   sync        "off" when the student turned syncing off (on every device)

export const PART_SIZE = 4000;
export const OFF_KEY = "sync";
export const MAX_PARTS = 40;

export const metaKey = (key) => `${key}-n`;
export const partKeys = (key, n) => Array.from({ length: n }, (_, i) => `${key}-${i}`);

// FNV-1a of the whole JSON, to tell parts of two different saves apart.
export function checksum(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${text.length}:${(h >>> 0).toString(16)}`;
}

// The values to write for `json` (a string), meta last.
export function splitState(key, json, at, size = PART_SIZE) {
  const parts = [];
  for (let i = 0; i < json.length || i === 0; i += size) parts.push(json.slice(i, i + size));
  if (parts.length > MAX_PARTS) return null;
  return [
    ...parts.map((value, i) => [`${key}-${i}`, value]),
    [metaKey(key), JSON.stringify({ n: parts.length, at, h: checksum(json) })],
  ];
}

// Reads the meta value: { n, at } or null.
export function readMeta(value) {
  try {
    const m = JSON.parse(value || "null");
    if (Number.isInteger(m?.n) && m.n > 0 && m.n <= MAX_PARTS && Number.isFinite(m.at) && typeof m.h === "string") {
      return { n: m.n, at: m.at, h: m.h };
    }
  } catch {}
  return null;
}

// Puts the parts back together. Returns the saved object, or null when a part
// is missing or the parts are from different saves (written at the same time
// on two devices).
export function joinState(key, meta, values) {
  if (!meta) return null;
  let json = "";
  for (const k of partKeys(key, meta.n)) {
    const v = values[k];
    if (typeof v !== "string") return null;
    json += v;
  }
  if (checksum(json) !== meta.h) return null;
  try {
    const saved = JSON.parse(json);
    return saved && typeof saved === "object" && saved.savedAt === meta.at ? saved : null;
  } catch {
    return null;
  }
}
