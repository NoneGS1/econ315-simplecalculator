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
//   GET  /subject/my-list                         → every semester's subjects, with credits
//   GET  /gradebook/subject?subject_id=…&load_id=… → one course's page: final control, credits
//   GET  /users/current                           → the profile, for the student ID only
//   GET  <the link in a class's attendance QR code> → marks the student present
//
// Hero's final grade is 60% of the admission rating and 40% of the exam, which
// gives the exam score needed for each grade (examNeeded). A final grade Hero
// shows before the exam doesn't count yet (holdEarlyFinal). The GPA is worked
// out here from the final grades and credits (gpaOf), on the university's
// 4.5 scale. Pass/fail courses (isPassFail) get P or F and stay out of it.

import { PASS } from "./calc.js";
import { COURSES, courseFor, letterFor } from "./courses.js";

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

async function call(path, { token = null, body = null, fetchFn = fetch, url: exact = null } = {}) {
  const url = exact ?? `${HERO_API}${path}${path.includes("?") ? "&" : "?"}lang=en`;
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
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : null);
// An ID Hero gives: a positive whole number, else null.
const idOf = (v) => {
  const n = num(v);
  return n !== null && n > 0 && Number.isInteger(n) ? n : null;
};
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
        mark: markOf(e), // kept when the student was absent too: Hero shows it, and a project can be marked anyway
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
// `onlyUnexcused`), and `limit` is how many may count in all. `id` is Hero's
// subject ID, which finds the subject's credits, and `loadId` its run this
// semester (both open its page, see heroSubjectInfo). `ours`: match subjects to our
// courses (only for the term our courses are for, as other terms have other
// courses with similar names).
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
  // The subject's ID: its admission row and marks carry it (the list's keys may be other IDs).
  const idIn = (s, admit, key) => [admit.subject_id, obj(s.final_grade)?.subject_id, obj(s.rd)?.subject_id,
    obj(list(s.events)[0])?.subject_id, key].map(idOf).find((id) => id !== null) ?? null;
  const loadIn = (s) => [obj(s.subject)?.load_id, obj(s.final_grade)?.load_id, obj(s.rd)?.load_id,
    obj(list(s.average)[0])?.load_id, obj(list(s.rating)[0])?.load_id].map(idOf).find((id) => id !== null) ?? null;
  return Object.entries(subjects)
    .filter(([, s]) => s && typeof s === "object")
    .map(([key, s]) => {
      const admit = s.admit && typeof s.admit === "object" ? s.admit : {};
      const name = clean(s.subject?.name) || clean(admit.name);
      const code = clean(s.subject?.code);
      const only = onlyUnexcused(admit);
      const used = num(admit.absence_count_all);
      const unexcused = num(admit.absence_count_no_reason);
      const left = num(only ? admit.avaibale_count_no_reason : admit.avaibale_count_all);
      const counted = only ? unexcused : used;
      return {
        id: idIn(s, admit, key),
        loadId: loadIn(s),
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

// The name a marked lesson is labelled by (see lessonPart): lower case,
// spaces tidied, e.g. "lecture № 27". null for a lesson without a name.
export function lessonKey(l) {
  const t = String(l?.name ?? l?.control ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  return t && t.length <= 80 ? t : null;
}

// What a marked lesson of one of our courses counts as in the Grades tab: a
// part key of the course, or null for nothing. `labels` ({ lesson key: part
// key or "none" }) are what group admins set in the app, for everyone; they
// come first. Otherwise a lesson named like a midterm is the midterm, other
// exams count for nothing, and the rest are the course's `heroLessons` part
// (Programming 2's quizzes, Circular Economy's projects, Management's
// participation), if it has one.
const EXAM_LESSON = /mid[\s-]?term|final|exam|экзамен|рубеж|imtihon/i;
const MIDTERM_LESSON = /mid[\s-]?term|рубеж/i;
export function lessonPart(course, l, labels = {}) {
  const has = (key) => course.parts.some((p) => p.key === key);
  const set = labels[lessonKey(l)];
  if (set === "none") return null;
  if (set && has(set)) return set;
  const named = `${l.control ?? ""} ${l.name ?? ""}`;
  if (MIDTERM_LESSON.test(named)) return has("midterm") ? "midterm" : null;
  if (EXAM_LESSON.test(named)) return null;
  return course.heroLessons && has(course.heroLessons) ? course.heroLessons : null;
}
export const isLabelled = (l, labels = {}) => lessonKey(l) in labels;

// The Grades tab's scores that Hero has for one of our courses (`s`, from
// readGradebook): the midterm (Hero's midterm column, else a marked lesson
// that counts as it), and each part's marked lessons (see lessonPart): for a
// part of several items, one mark each, oldest first; for a part that is one
// score, their average. Hero keeps no mark as 0, so a lesson marked 0 can't be
// told from one not marked. [{ key, i, v }], with i only for a part of
// several items.
const score100 = (v) => typeof v === "number" && v >= 0 && v <= 100;
const average = (xs) => Number((xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2));
export function heroScores(course, s, labels = {}) {
  if (!course || !s?.grades) return [];
  const lessons = [...(s.lessons ?? [])].filter((l) => score100(l.mark)).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  const byPart = new Map();
  for (const l of lessons) {
    const key = lessonPart(course, l, labels);
    if (key) byPart.set(key, [...(byPart.get(key) ?? []), l.mark]);
  }
  const column = s.grades.periods.map((p) => p.midterm).find((v) => v !== null) ?? null;
  if (course.parts.some((p) => p.key === "midterm")) {
    if (score100(column)) byPart.set("midterm", [column]);
    else if (byPart.has("midterm")) byPart.set("midterm", byPart.get("midterm").slice(0, 1)); // the first midterm lesson
  }
  const out = [];
  const midtermFirst = [...course.parts].sort((a, b) => (b.key === "midterm") - (a.key === "midterm"));
  for (const part of midtermFirst) {
    const marks = byPart.get(part.key);
    if (!marks?.length) continue;
    if (part.count) marks.slice(0, part.count).forEach((v, i) => out.push({ key: part.key, i, v }));
    else out.push({ key: part.key, v: average(marks) });
  }
  return out;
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

// A semester is going on while it's the current one (see currentSemester) or
// its study dates haven't ended. Exams come after the study dates, so the
// current semester stays open until the next one starts.
export function semesterOpen(sem, semesters, now = Date.now()) {
  if (!sem) return false;
  return sem.id === currentSemester(semesters, now)?.id || (typeof sem.end === "number" && sem.end > now / 1000);
}

// Hero can show a final grade before the exam is in. While the semester is
// going on, a final grade counts only once the exam (or its retake) is in.
// Until then `final` and `passed` are null, and Hero's number is kept as
// `early`.
export function holdEarlyFinal(g, open) {
  if (!open || g.final === null || g.exam !== null || g.retake !== null) return g;
  return { ...g, final: null, passed: null, early: g.final };
}

// How close a course is to its absence limit: "ok", "warn" (2 or fewer left),
// "bad" (none left), or "none" when Hero gives no limit.
export const absenceLevel = (left) => (left === null ? "none" : left <= 0 ? "bad" : left <= 2 ? "warn" : "ok");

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

// ---- GPA -----------------------------------------------------------------------------

// A subject's name as a key, to match a subject between Hero's lists.
export const nameKey = (name) => clean(String(name ?? "").replace(/&amp;/g, "&")).toLowerCase();

// Credits per subject from /subject/my-list (Hero's "My subjects" page), by
// subject ID and by name. Each semester lists its subjects, electives inside a
// list of choices (subject_list_id). A subject's credits are its `ects`, else
// its `credit_count`; subjects with neither (0) are left out.
export function readCredits(raw) {
  const data = obj(raw);
  if (!data) throw new HeroError("Hero's list of subjects came in a form the app doesn't know yet.", "format");
  const ids = {};
  const names = {};
  const add = (value, ...moreIds) => {
    const s = obj(value);
    if (!s) return;
    const credits = [s.ects, s.credit_count].map(num).find((c) => c !== null && c > 0) ?? null;
    if (credits === null) return;
    for (const id of [s.id, ...moreIds].map(idOf)) if (id !== null) ids[id] = credits;
    const name = nameKey(s.name);
    if (name && !(name in names)) names[name] = credits;
  };
  const semesters = obj(data.semesters) ? Object.values(data.semesters) : list(data.semesters);
  for (const sem of semesters) {
    for (const value of list(obj(sem)?.subjects)) {
      const item = obj(value);
      if (!item) continue;
      if (item.subject_list_id) list(obj(item.list)?.subjectList).forEach((s) => add(s));
      else if (obj(item.subject)) add(item.subject, item.subject_id);
      else add(item);
    }
  }
  list(data.currentSubject).forEach((s) => add(s));
  return { ids, names };
}

// Finds a gradebook subject's credits in readCredits' lists: by ID, else by name.
export function creditLookup(credits) {
  const ids = obj(credits?.ids) ?? {};
  const names = obj(credits?.names) ?? {};
  return (s) => (s.id === null || s.id === undefined ? null : num(ids[s.id])) ?? num(names[nameKey(s.name)]) ?? null;
}

// Grade points on the university's scale: A+ 4.5, A 4, B+ 3.5, B 3, C+ 2.75,
// C 2.5, D 2 and F 0.
export const gradePoints = (mark) => letterFor(mark).points;

// The mark a course counts with in the GPA: its final grade. With `estimate`,
// a course without one counts with the final grade it's heading for: 60% of
// the admission rating (or of the ratings so far) and 40% of the exam, taking
// the exam to go as well as the admission rating while it isn't in. Before any
// rating, the latest average of the lesson marks. Null when there's nothing.
export function gpaMark(g, estimate = false) {
  if (g.final !== null) return g.final;
  if (!estimate) return null;
  const admission = admissionOf(g)?.value ?? null;
  const exam = g.retake ?? g.exam;
  if (admission !== null) return exam === null ? admission : finalFrom(admission, exam);
  if (exam !== null) return exam;
  return [...g.periods].reverse().find((p) => p.average !== null)?.average ?? null;
}

// The overall GPA if the semester going on now ends with `gpa`: the GPA of
// the semesters that are over (`overall`, from gpaOf) and this one, weighted
// by credits (or by courses, when Hero sent no credits). `now` is gpaOf of
// everything with this semester, for its credits or courses.
export function overallWith(overall, now, gpa) {
  const weight = (g) => (overall.weighted ? g.credits : g.courses);
  const before = weight(overall);
  const added = weight(now) - before;
  if (!(added > 0)) return overall.gpa;
  return (overall.gpa * before + gpa * added) / (before + added);
}

// The courses that count in a GPA, each with its `mark` and `weight`: with
// their final grade, or with `estimate`, gpaMark's estimate until it's in;
// `markOf` gives each course's mark instead. When Hero gives credits, they are
// the weight and courses without credits don't count (`skipped`); when it
// gives none at all, every course weighs the same (`weighted` false). Leave
// pass/fail courses out before.
export function gpaItems(subjects, creditsOf = () => null, { estimate = false, markOf = (s) => gpaMark(s.grades, estimate) } = {}) {
  const marked = list(subjects).map((s) => ({ s, mark: num(markOf(s)), credits: creditsOf(s) })).filter((x) => x.mark !== null);
  const weighted = marked.some((x) => x.credits !== null);
  const counted = weighted ? marked.filter((x) => x.credits !== null) : marked;
  return {
    items: counted.map(({ s, mark, credits }) => ({ s, mark, weight: weighted ? credits : 1 })),
    skipped: marked.length - counted.length,
    weighted,
  };
}

// The GPA of some courses: the average of their grade points by weight (see
// gpaItems, which takes the same arguments). `credits` is null when Hero gave
// none, and `estimated` is how many have no final grade yet. Null when no
// course counts.
export function gpaOf(subjects, creditsOf, options) {
  const { items, skipped, weighted } = gpaItems(subjects, creditsOf, options);
  if (!items.length) return null;
  const total = items.reduce((sum, x) => sum + x.weight, 0);
  return {
    gpa: items.reduce((sum, x) => sum + gradePoints(x.mark) * x.weight, 0) / total,
    credits: weighted ? total : null,
    courses: items.length,
    estimated: items.filter((x) => x.s.grades.final === null).length,
    skipped,
    weighted,
  };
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

// ---- one course's page: final control and credits ----------------------------------

// What Hero's page for a course says (GET /gradebook/subject, "Final control"
// there): its forms of final control, such as an exam or a pass/fail test, and
// its credits (ECTS, else Hero's own credits).
export function readSubjectInfo(raw) {
  const data = obj(raw);
  if (!data) throw new HeroError("Hero's course page came in a form the app doesn't know yet.", "format");
  const controls = list(data.finalControls).map((c) => clean(typeof c === "string" ? c : obj(c)?.name)).filter(Boolean);
  const subject = obj(data.subject) ?? {};
  const credits = [subject.ects, subject.credit_count].map(num).find((c) => c !== null && c > 0) ?? null;
  return { controls, credits };
}

// Pass/fail courses get P or F instead of a letter and don't count in the GPA.
// Hero's final control says so ("Pass/Fail", "Credit", "Зачёт", "Sinov"), unless
// the course also has an exam or a graded test ("Differentiated credit").
// History of Uzbekistan is pass/fail at the university, whatever Hero says.
const PASS_FAIL_CONTROL = /pass|fail|credit|зач[её]т|sinov/i;
const GRADED_CONTROL = /exam|экзам|imtihon|differ|дифф|graded/i;
// Pass/fail whatever Hero's course page says (it doesn't always say so).
const PASS_FAIL_NAME = /history of uzbekistan|o['ʻ’‘`]?zbekiston tarixi|история узбекистана|first principles of new ?uu/i;
export const isPassFail = (name, controls = []) => PASS_FAIL_NAME.test(name ?? "")
  || (list(controls).some((c) => PASS_FAIL_CONTROL.test(c)) && !list(controls).some((c) => GRADED_CONTROL.test(c)));

// Whether a pass/fail course is passed: Hero's verdict on the final grade, else
// a final grade of at least 40 (a D, the lowest pass). Null before it's in.
export const passedOf = (g) => (g.final === null ? null : g.passed ?? g.final >= PASS);

// Before the exam of a pass/fail course: the exam score it needs to pass.
export const passNeeded = (admission) => examNeeded(admission, PASS);

// One course's page (see readSubjectInfo), for a subject from readGradebook
// with its `id` and `loadId`.
export async function heroSubjectInfo(token, s, { fetchFn = fetch } = {}) {
  const path = `/gradebook/subject?subject_id=${encodeURIComponent(s.id)}&load_id=${encodeURIComponent(s.loadId)}`;
  const raw = await call(path, { token, fetchFn });
  try {
    return { info: readSubjectInfo(raw), raw };
  } catch (e) {
    if (e instanceof HeroError) e.raw = { subject: raw };
    throw e;
  }
}

// Every semester's subjects and their credits, for the GPA.
export async function heroCredits(token, { fetchFn = fetch } = {}) {
  const raw = await call("/subject/my-list", { token, fetchFn });
  try {
    return { credits: readCredits(raw), raw };
  } catch (e) {
    if (e instanceof HeroError) e.raw = { subjects: raw };
    throw e;
  }
}

// The student ID from Hero's profile (learner.IDU, shown on Hero as "ID: …"),
// to fill in the one used for exam rooms. Nothing else is kept from the
// profile: no names, no photo. null when it isn't a plain number.
export function readProfile(raw) {
  const p = obj(raw?.data) ?? obj(raw);
  const id = clean(String(obj(p?.learner)?.IDU ?? "")).replace(/\s+/g, "");
  return { sid: /^\d{4,10}$/.test(id) ? id : null };
}

export async function heroProfile(token, { fetchFn = fetch } = {}) {
  const raw = await call("/users/current?expand=courseCategories,preferredCategories", { token, fetchFn });
  return { profile: readProfile(raw), raw };
}

// ---- attendance QR codes --------------------------------------------------------

// The QR code shown in class is a link to Hero's API. Hero's own scanner opens
// it with the student's login, and nothing else: Hero then marks them present
// (or late). Only such links are opened, so the login can't go anywhere else.
export function isAttendanceQr(text) {
  try {
    const u = new URL(String(text ?? "").trim());
    return u.protocol === "https:" && u.origin === new URL(HERO_API).origin && u.pathname.startsWith("/v1/q-r/code");
  } catch {
    return false;
  }
}

// What Hero says after a scan, the way its own result page shows it.
export const SCAN_STATUS = {
  0: { kind: "wait", title: "Not started yet", text: "The class hasn't started yet. Wait for it to start and scan again." },
  1: { kind: "ok", title: "You're present", text: "Hero marked you present." },
  2: { kind: "late", title: "You're late", text: "Hero marked you late." },
  3: { kind: "bad", title: "Code not valid", text: "Hero didn't accept this code. It may have expired: scan the one on the screen now." },
  4: { kind: "excused", title: "Excused absence", text: "Hero has you as absent with a valid reason." },
};
const LESSON_TYPES = ["Lecture", "Practice", "Laboratory", "Exam", "Midterm control", "FX", "Retake"];

// Hero's answer to a scan: { status (see SCAN_STATUS), subject, type, begin, end, time }.
// Like Hero's page, anything without lesson data is an invalid code.
export function readAttendance(raw) {
  const d = obj(raw?.data);
  const ok = String(raw?.result ?? raw?.status ?? "") === "success" && !!d && clean(String(d.subject ?? "")) !== "";
  if (!ok) return { status: 3, subject: null, type: null, begin: null, end: null, time: null };
  const status = num(d.status);
  return {
    status: status !== null && SCAN_STATUS[status] ? status : 3,
    subject: clean(String(d.subject)),
    type: LESSON_TYPES[num(d.event_type) ?? -1] ?? null,
    begin: secs(d.begin_time),
    end: secs(d.end_time),
    time: clean(String(d.time ?? "")) || null,
  };
}

export async function heroAttend(token, link, { fetchFn = fetch } = {}) {
  if (!isAttendanceQr(link)) throw new HeroError("That isn't a Hero attendance code.", "qr");
  const raw = await call("", { token, fetchFn, url: String(link).trim() });
  return { scan: readAttendance(raw), raw };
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
