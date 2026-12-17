// Hero, the university's learning platform: login and attendance.
//
// The class app calls Hero straight from the student's phone. Hero's API lets
// other websites call it, so the password and Hero's login token never pass
// through the bot's server. The password isn't kept anywhere; the token is
// kept on the phone only.
//
// The requests are the ones Hero's own web app (newuzbekistan.hero.study)
// makes: POST /users/login {email, pass} returns {token}, then
// GET /gradebook/semesters-list and GET /gradebook/gradebook-data?semester_id=…
// with "Authorization: Bearer <token>". Hero adds ?lang= to every request.

import { COURSES, courseFor } from "./courses.js";

export const HERO_API = "https://api.newuzbekistan.hero.study/v1";
export const HERO_SITE = "https://newuzbekistan.hero.study";

// kind: "login" (wrong email or password), "expired" (log in again),
// "captcha", "phone", "network", "server", "format", "error".
export class HeroError extends Error {
  constructor(message, kind = "error") {
    super(message);
    this.kind = kind;
  }
}

// What Hero said, from either of its error shapes: [{field, message}] or {message}.
function heroMessage(data) {
  if (Array.isArray(data)) return data.map((e) => e?.message).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  if (data && typeof data === "object") return String(data.message ?? "").replace(/\s+/g, " ").trim();
  return "";
}

const WRONG_LOGIN = /неверн\S* (логин|email|пароль)|(incorrect|invalid|wrong) (login|email|username|password)|login or password/i;

async function call(path, { token = null, body = null, fetchFn = fetch } = {}) {
  const url = `${HERO_API}${path}${path.includes("?") ? "&" : "?"}lang=en`;
  let res;
  try {
    res = await fetchFn(url, {
      method: body ? "POST" : "GET",
      headers: {
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new HeroError("Couldn't reach Hero. Check your connection and try again.", "network");
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    // not JSON
  }
  if (res.ok) return data;
  const said = heroMessage(data);
  const fields = Array.isArray(data) ? data.map((e) => e?.field).join(" ") : "";
  if (/captcha|clienttoken/i.test(`${said} ${fields}`)) {
    throw new HeroError("Hero asked for a reCAPTCHA check, so logging in from the class app doesn't work right now.", "captcha");
  }
  if (res.status === 401 && token) throw new HeroError("Your Hero login has expired. Connect again.", "expired");
  if (res.status >= 500) throw new HeroError(`Hero isn't working right now (error ${res.status}). Try again later.`, "server");
  if (WRONG_LOGIN.test(said)) throw new HeroError("Wrong email or password.", "login");
  throw new HeroError(said || `Hero answered with error ${res.status}.`);
}

// Logs in and returns Hero's login token.
export async function heroLogin(email, pass, fetchFn = fetch) {
  const data = await call("/users/login", { body: { email: String(email).trim(), pass: String(pass) }, fetchFn });
  if (typeof data?.token === "string" && data.token) return data.token;
  if (data?.confirm_phone_token) {
    throw new HeroError("Hero wants you to confirm your phone number first. Log in once on Hero's website, then try again here.", "phone");
  }
  throw new HeroError("Hero didn't send a login back. Try again later.", "format");
}

// The semester to show: the one Hero marks as current, else the one going on
// now, else the latest. Hero itself hides semesters with status 4.
export function pickSemester(list, now = Date.now()) {
  if (!Array.isArray(list)) throw new HeroError("Hero's list of semesters came in a form the app doesn't know yet.", "format");
  const usable = list.filter((s) => s && typeof s === "object" && Number(s.status) !== 4 && s.semester_id != null);
  const t = now / 1000;
  return usable.find((s) => Number(s.current) === 1)
    ?? usable.find((s) => Number(s.begin_date) <= t && t <= Number(s.end_date))
    ?? [...usable].sort((a, b) => (Number(b.begin_date) || 0) - (Number(a.begin_date) || 0))[0]
    ?? null;
}

const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const clean = (v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

// One of our courses, by course code first (so "MATH303 Game Theory" isn't
// taken for ECON315), then by name.
const OUR_CODES = new Map(COURSES.map((c) => [c.code, c]));
const codeIn = (text) => {
  const m = /\b([A-Z]{2,6})\s?(\d{3,4})\b/.exec(text ?? "");
  return m ? m[1] + m[2] : null;
};
export function courseOfSubject(name, code) {
  const c = codeIn(code) ?? codeIn(name);
  return c ? OUR_CODES.get(c) ?? null : courseFor(name);
}

// Absences per subject from /gradebook/gradebook-data, the way Hero's own
// gradebook counts them: `used` is every absence, `unexcused` those without a
// valid reason, `left` how many more are allowed before the limit.
export function readAttendance(book) {
  const subjects = book?.resultSubjects;
  if (!subjects || typeof subjects !== "object") {
    throw new HeroError("Hero's gradebook came in a form the app doesn't know yet.", "format");
  }
  // Some semesters count only unexcused absences against the limit.
  const onlyUnexcused = (admit) =>
    String(book.settings?.extend_limit_absence ?? "") === "1" && String(admit.extend_absence ?? "") === "0";
  const order = (s) => (s.course ? COURSES.findIndex((c) => c.id === s.course) : COURSES.length);
  return Object.values(subjects)
    .map((s) => {
      const admit = s?.admit && typeof s.admit === "object" ? s.admit : {};
      const name = clean(s?.subject?.name) || clean(admit.name);
      const code = clean(s?.subject?.code);
      return {
        name,
        code: code || null,
        course: courseOfSubject(name, code)?.id ?? null,
        used: num(admit.absence_count_all),
        unexcused: num(admit.absence_count_no_reason),
        left: num(onlyUnexcused(admit) ? admit.avaibale_count_no_reason : admit.avaibale_count_all),
        lessons: num(admit.lessons_count),
      };
    })
    .filter((s) => s.name)
    .sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
}

// The current semester's attendance. `raw` holds Hero's answers for
// dataLayout(); on a format error it is attached to the error as well.
export async function heroAttendance(token, { fetchFn = fetch, now = Date.now() } = {}) {
  const semesters = await call("/gradebook/semesters-list", { token, fetchFn });
  const raw = { semesters };
  try {
    const semester = pickSemester(semesters, now);
    if (!semester) return { semester: null, subjects: [], at: now, raw };
    raw.gradebook = await call(`/gradebook/gradebook-data?semester_id=${encodeURIComponent(semester.semester_id)}`, { token, fetchFn });
    return { semester: clean(semester.semester_name) || null, subjects: readAttendance(raw.gradebook), at: now, raw };
  } catch (e) {
    if (e instanceof HeroError && e.kind === "format") e.raw = raw;
    throw e;
  }
}

// The shape of Hero's answers with every value hidden (text becomes "text",
// numbers "number"), so a student can send it to improve the app without
// sharing their grades or name. Keys that aren't field names (IDs, dates) are
// hidden as well: the first such entry stands for all of them.
const FIELD = /^[A-Za-z_][A-Za-z0-9_]*$/;
export function dataLayout(value, depth = 0) {
  if (depth > 8) return "…";
  if (Array.isArray(value)) {
    if (!value.length) return [];
    const first = dataLayout(value[0], depth + 1);
    return value.length === 1 ? [first] : [first, `…and ${value.length - 1} more`];
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    const others = keys.filter((k) => !FIELD.test(k));
    const out = Object.fromEntries(keys.filter((k) => FIELD.test(k)).slice(0, 100)
      .map((k) => [k, dataLayout(value[k], depth + 1)]));
    if (others.length) {
      out[others.every((k) => /^\d+$/.test(k)) ? "<id>" : "<key>"] = dataLayout(value[others[0]], depth + 1);
      if (others.length > 1) out["…"] = `${others.length} entries`;
    }
    return out;
  }
  if (typeof value === "string") return value === "" ? "" : /^-?\d+([.,]\d+)?$/.test(value.trim()) ? "number as text" : "text";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  return null;
}
