// Hero, the university's learning platform: login, semesters, grades and
// attendance.
//
// The class app calls Hero straight from the student's phone. Hero's API lets
// other websites call it, so the password and Hero's login token never pass
// through the bot's server. The password isn't kept anywhere; the token is
// kept on the phone only.
//
// The requests are the ones Hero's own web app (newuzbekistan.hero.study)
// makes, with "Authorization: Bearer <token>" and ?lang= on every request:
//   POST /users/login {email, pass}               → {token}
//   GET  /gradebook/semesters-list                → the student's semesters
//   GET  /gradebook/gradebook-data?semester_id=…  → grades and attendance
//   GET  /gradebook/semester-settings?id=…        → which grade columns apply
//
// Hero's final grade is 60% of the admission rating and 40% of the exam, which
// gives the exam score needed for each grade (examNeeded).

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

const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const clean = (v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const list = (v) => (Array.isArray(v) ? v : []);
// Hero's times are Unix seconds.
const secs = (v) => {
  const n = num(v);
  return n === null || n <= 0 ? null : n > 1e11 ? Math.round(n / 1000) : n;
};

// ---- semesters ------------------------------------------------------------------

// The student's semesters, newest first, without the ones Hero hides
// (status 4). `id` is what the gradebook takes, `key` what its settings take.
// Hero gives each semester's study dates (study_start, study_end), or on other
// Hero sites begin_date, end_date and a `current` flag.
export function semesterList(raw) {
  if (!Array.isArray(raw)) throw new HeroError("Hero's list of semesters came in a form the app doesn't know yet.", "format");
  const seen = new Set();
  return raw
    .filter((s) => s && typeof s === "object" && Number(s.status) !== 4 && num(s.semester_id) !== null)
    .map((s, order) => ({
      id: String(s.semester_id),
      key: num(s.semesters_semester_id) === null ? null : String(s.semesters_semester_id),
      name: clean(s.semester_name) || `Semester ${order + 1}`,
      start: secs(s.study_start ?? s.begin_date),
      end: secs(s.study_end ?? s.end_date),
      open: Number(s.is_open) === 1,
      current: Number(s.current) === 1,
      order,
    }))
    .filter((s) => !seen.has(s.id) && seen.add(s.id))
    .sort((a, b) => (b.start ?? 0) - (a.start ?? 0) || b.order - a.order)
    .map(({ order, ...s }) => s);
}

// The semester to open: the one Hero marks as current, else the one going on
// now, else the latest that has started (between semesters), else an open
// one, else the newest.
export function currentSemester(semesters, now = Date.now()) {
  const t = now / 1000;
  return semesters.find((s) => s.current)
    ?? semesters.find((s) => s.start !== null && s.end !== null && s.start <= t && t <= s.end)
    ?? semesters.find((s) => s.start !== null && s.start <= t)
    ?? semesters.find((s) => s.open)
    ?? semesters[0]
    ?? null;
}

// "fall 2026" from "Fall 2026", "FALL 2026" or "2026-2027 Fall", else null.
export function termOf(name) {
  const t = String(name ?? "").toLowerCase();
  const season = /fall|autumn|осен|kuz/.test(t) ? "fall" : /spring|весен|bahor/.test(t) ? "spring"
    : /summer|летн|yoz/.test(t) ? "summer" : /winter|зимн|qish/.test(t) ? "winter" : null;
  const year = /(?:^|\D)(20\d\d)(?!\d)/.exec(t)?.[1];
  return season && year ? `${season} ${year}` : null;
}

export async function heroSemesters(token, { fetchFn = fetch } = {}) {
  const raw = await call("/gradebook/semesters-list", { token, fetchFn });
  try {
    return { semesters: semesterList(raw), raw };
  } catch (e) {
    e.raw = { semesters: raw };
    throw e;
  }
}

// ---- gradebook ------------------------------------------------------------------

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

// A mark from Hero ({mark, …}), or null. Hero keeps 0 where nothing is marked
// yet, and its own pages hide a lesson's 0 the same way.
const markOf = (m) => {
  const v = m && typeof m === "object" ? num(m.mark) : null;
  return v === null || v === 0 ? null : v;
};

// Hero's grade columns, the way its gradebook shows them. Per rating period:
// the average of the lesson marks (Т ср), self-study (СРО), the midterm (РК)
// and the period's rating (Р). Then the admission rating (РД), whether the
// student may take the exam (Допуск), the exam (ИК), its retake (ИК fx) and
// the final grade (ИО). Marks name their period by rating_id, one of the
// calendar_ratings.
function readGrades(s, ratingIds, admit) {
  const lists = { average: list(s?.average), selfStudy: list(s?.siw_average), midterm: list(s?.rk), rating: list(s?.rating) };
  const count = Math.max(0, ...Object.values(lists).map((l) => l.length));
  const inPeriod = (marks, p) => {
    if (ratingIds[p] !== undefined && marks.some((m) => num(m?.rating_id) !== null)) {
      return marks.find((m) => num(m?.rating_id) === ratingIds[p]);
    }
    return marks[p];
  };
  const final = s?.final_grade && typeof s.final_grade === "object" ? s.final_grade : null;
  return {
    periods: Array.from({ length: count }, (_, p) =>
      Object.fromEntries(Object.entries(lists).map(([k, marks]) => [k, markOf(inPeriod(marks, p))]))),
    admission: markOf(s?.rd),
    admitted: num(admit.admit) === null ? null : num(admit.admit) === 1,
    exam: markOf(s?.e),
    retake: markOf(s?.fx), // Hero sends false when there's no retake
    final: markOf(final),
    passed: typeof final?.positive_status === "boolean" ? final.positive_status : null,
  };
}

// Hero's attendance codes on a lesson.
export const ATTENDANCE = { none: 0, present: 1, late: 2, absent: 3, excused: 4 };

// The lessons worth listing: those with a mark, and those the student was
// late for or missed. Newest first.
function readLessons(events) {
  return list(events)
    .filter((e) => e && typeof e === "object")
    .map((e) => {
      const status = num(e.status) ?? ATTENDANCE.none;
      const slot = list(e.schedule)[0] ?? {};
      return {
        at: secs(slot.begin_time ?? e.begin_time),
        name: clean(e.lesson_name) || null,
        control: clean(slot.subject_control_name) || null, // a midterm or another graded control
        status,
        mark: status === ATTENDANCE.absent ? null : markOf(e),
        selfStudy: markOf({ mark: e.siw_mark }),
        homework: markOf({ mark: e.homework_mark }),
      };
    })
    .filter((l) => l.mark !== null || l.selfStudy !== null || l.homework !== null || l.status >= ATTENDANCE.late)
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

// Every subject in a semester's /gradebook/gradebook-data, with our courses
// first. Absences are counted the way Hero's gradebook counts them: `used` is
// every absence, `unexcused` those without a valid reason, `left` how many
// more are allowed before the limit. `counted` are the absences that count
// toward the limit (only the unexcused ones in some semesters, then
// `onlyUnexcused`), and `limit` is how many may count in all. `ours`: match
// subjects to our courses (only for the term our courses are for, as other
// terms have other courses with similar names).
export function readGradebook(book, { ours = true } = {}) {
  const subjects = book?.resultSubjects;
  if (!subjects || typeof subjects !== "object") {
    throw new HeroError("Hero's gradebook came in a form the app doesn't know yet.", "format");
  }
  // Some semesters count only unexcused absences against the limit.
  const onlyUnexcused = (admit) =>
    String(book.settings?.extend_limit_absence ?? "") === "1" && String(admit.extend_absence ?? "") === "0";
  const ratingIds = [...new Set(list(book.calendar_ratings).map((r) => num(r?.id)).filter((id) => id !== null))];
  const order = (s) => (s.course ? COURSES.findIndex((c) => c.id === s.course) : COURSES.length);
  return Object.values(subjects)
    .filter((s) => s && typeof s === "object")
    .map((s) => {
      const admit = s.admit && typeof s.admit === "object" ? s.admit : {};
      const name = clean(s.subject?.name) || clean(admit.name);
      const code = clean(s.subject?.code);
      const only = onlyUnexcused(admit);
      const used = num(admit.absence_count_all);
      const unexcused = num(admit.absence_count_no_reason);
      const left = num(only ? admit.avaibale_count_no_reason : admit.avaibale_count_all);
      const counted = only ? unexcused : used;
      return {
        name,
        code: code || null,
        course: ours ? courseOfSubject(name, code)?.id ?? null : null,
        used,
        unexcused,
        left,
        counted,
        limit: counted === null || left === null ? null : Math.max(0, counted + left),
        onlyUnexcused: only,
        total: num(admit.lessons_count),
        grades: readGrades(s, ratingIds, admit),
        lessons: readLessons(s.events),
      };
    })
    .filter((s) => s.name)
    .sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
}

// Which of the optional columns the semester uses (Hero's semester settings),
// or null if that's unknown.
export function columnsOf(settings) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return null;
  if (!["is_siw", "is_rk_average", "is_ratings"].some((k) => k in settings)) return null;
  const on = (v) => v === true || Number(v) === 1;
  return { selfStudy: on(settings.is_siw), midterm: on(settings.is_rk_average), rating: on(settings.is_ratings) };
}

// ---- exam needed -------------------------------------------------------------------

// Hero's final grade (ИО): 60% of the admission rating (РД) and 40% of the exam (ИК).
export const EXAM_SHARE = 0.4;
export const finalFrom = (admission, exam) => admission * (1 - EXAM_SHARE) + exam * EXAM_SHARE;

// The lowest whole exam score that gives a final grade of at least `target`:
// 0 if any score does, null if even 100 doesn't. Whole scores, as exams are
// marked in whole points; it never assumes Hero rounds the final grade up.
export function examNeeded(admission, target) {
  const reaches = (exam) => finalFrom(admission, exam) >= target - 1e-9;
  if (reaches(0)) return 0;
  if (!reaches(100)) return null;
  const exam = Math.ceil((target - admission * (1 - EXAM_SHARE)) / EXAM_SHARE - 1e-9);
  return reaches(exam) ? exam : Math.min(100, exam + 1);
}

// The admission rating to work from: Hero's, or until Hero sets it, the
// average of the period ratings so far (estimated: true). Null when there's
// neither, or the semester doesn't use ratings.
export function admissionOf(grades, columns = null) {
  if (grades.admission !== null) return { value: grades.admission, estimated: false };
  if (columns && !columns.rating) return null;
  const ratings = grades.periods.map((p) => p.rating).filter((r) => r !== null);
  if (!ratings.length) return null;
  return { value: ratings.reduce((a, b) => a + b, 0) / ratings.length, estimated: true };
}

// One semester's grades and attendance. `raw` holds Hero's answers for
// dataLayout(); on a format error it is attached to the error as well.
export async function heroGradebook(token, semester, { fetchFn = fetch, ours = true } = {}) {
  const settings = semester.key
    ? call(`/gradebook/semester-settings?id=${encodeURIComponent(semester.key)}`, { token, fetchFn }).catch((e) => {
      if (e.kind === "expired") throw e;
      return null; // the grades still show, with every column that has marks
    })
    : Promise.resolve(null);
  const [gradebook, semesterSettings] = await Promise.all([
    call(`/gradebook/gradebook-data?semester_id=${encodeURIComponent(semester.id)}`, { token, fetchFn }),
    settings,
  ]);
  const raw = { gradebook, settings: semesterSettings };
  try {
    return { subjects: readGradebook(gradebook, { ours }), columns: columnsOf(semesterSettings), raw };
  } catch (e) {
    if (e instanceof HeroError) e.raw = raw;
    throw e;
  }
}

// ---- data layout ---------------------------------------------------------------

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
