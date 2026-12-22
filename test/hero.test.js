// Hero client (public/hero.js) against a fake Hero API. The shapes follow
// what Hero's API sends (field names from a student's data layout, with every
// value hidden); all values here are made up.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  HERO_API, HeroError, absenceLevel, admissionOf, columnsOf, creditLookup, currentSemester, dataLayout, examNeeded, finalFrom, gpaMark,
  gpaItems, gpaOf, gradePoints, heroCredits, isLabelled, lessonKey, lessonPart, overallWith, heroAttend, heroGradebook, heroLogin, heroProfile, heroScores, heroSemesters, heroSubjectInfo, holdEarlyFinal, isAttendanceQr, isPassFail, readAttendance, nameKey,
  passNeeded, passedOf, readCredits, readGradebook, readProfile, readSubjectInfo, semesterList, semesterOpen, termOf,
} from "../public/hero.js";
import { COURSES, GRADES } from "../public/courses.js";

const NOW = Date.parse("2026-12-17T10:00:00Z");
const sec = (iso) => Date.parse(iso) / 1000;

// A fake fetch: `routes` maps a path (without ?lang=en) to [status, body].
function fakeHero(routes) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, ...init, body: init.body ? JSON.parse(init.body) : undefined });
    const u = new URL(url);
    assert.equal(u.searchParams.get("lang"), "en");
    u.searchParams.delete("lang");
    const key = u.pathname.replace("/v1", "") + (u.search || "");
    const route = routes[key];
    if (!route) return new Response("not found", { status: 404 });
    if (route instanceof Error) throw route;
    const [status, body] = route;
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };
  return { fetchFn, calls };
}

// /gradebook/semesters-list: oldest first, as Hero sends it.
const semester = (id, semesterId, key, name, start, end, extra = {}) => ({
  id, department_id: 3, education_program_id: 9, learner_id: 777, semester_id: semesterId, work_education_plan_id: 41,
  status: 2, learner_signature: 0, adviser_signature: 0, dean_signature: 0, created_at: 1, updated_at: 1, deleted: 0,
  external_id: null, template_id: null, extend_absence: 0, personal_admit: 0, created_source: 1, year_of_study: 1,
  semesters_semester_id: key, semester_name: name, study_start: sec(start), study_end: sec(end), is_open: 0,
  extend_limit_absence: 0, limit_absence_all: 30, limit_absence_no_reason: 20, rd_min: 50, ...extra,
});
const SEMESTERS = [
  semester(11, 401, 71, "FALL 2024", "2024-09-02", "2025-01-15"),
  semester(12, 402, 72, "SPRING 2025", "2025-01-27", "2025-06-10"),
  semester(13, 403, 73, "FALL 2025", "2025-09-01", "2026-01-14"),
  semester(14, 404, 74, "SPRING 2026", "2026-01-26", "2026-06-09"),
  semester(15, 405, 75, "FALL 2026", "2026-09-01", "2027-01-13", { is_open: 1 }),
  semester(16, 406, 76, "SPRING 2027", "2027-01-25", "2027-06-08", { status: 4 }), // hidden by Hero
];

// /gradebook/gradebook-data
const mark = (m, ratingId = 900) => ({
  mark: m, type: 1, load_id: 1, subject_id: 1, rating_date: sec("2026-11-01"), rating_id: ratingId, positive_status: m >= 50,
});
const noMark = () => ({ mark: 0, type: 5, load_id: 1, subject_id: 1, rating_date: null, rating_id: null, positive_status: false });
const admit = (all, noReason, leftAll, leftNoReason, extra = {}) => ({
  admit: 1, subject_id: 1, learner_id: 777, semester_id: 405, admit_type: 1, extend_absence: 1, personal_admit: 0,
  id: 1, image_version: 1, image_extension: "png", department_id: 1, name: "x", description: "x", admit_description: "x",
  allPercent: 5, noReasonPercent: 2, lessons_count: 30,
  absence_count_all: all, absence_count_no_reason: noReason,
  avaibale_count_all: leftAll, avaibale_count_no_reason: leftNoReason,
  avaibale_percent_all: 20, avaibale_percent_no_reason: 15, ...extra,
});
const lesson = (id, iso, status, m, extra = {}) => ({
  id, gradebook_id: 5, learner_id: 777, mark: m, status, user_id: 1, updated_at: 1, created_at: 1, deleted: 0,
  absence_id: null, time: sec(iso), siw_mark: null, is_quiz: 0, previous_status: null, qr_auto_set_status: 0,
  appeal_start: null, change_source: "web", homework_mark: null, schedule_id: 1, stream_id: 1, employee_id: 1,
  lesson_id: id, comment: null, is_siw: 0, stream_name: "S-1", subject_id: 1, subject_name: "x",
  first_name_en: "Teacher", last_name_en: "", sur_name_en: "One", lesson_number: 1, lesson_type: 2,
  lesson_name: "Seminar", language_department_id: 1, absence: [],
  schedule: [{
    id: 1, load_id: 1, begin_time: sec(iso), end_time: sec(iso) + 4800, subject_id: 1, employee_id: 1, event_type: 1,
    subject_control_id: null, first_name_en: "Teacher", subject_control_name: null,
  }],
  is_remediation: false, remediation_start: null, remediation_end: null, ...extra,
});
const subject = (name, a, more = {}) => ({
  subject: {
    name, short_name: null, load_id: 1, module: null, department_id: 1,
    imagesUrls: { "56x56": "a.png", "112x112": "b.png", original: "c.png" }, employee: { 31: "Teacher One", 32: "Teacher Two" },
  },
  events: [], average: [], rk: [], rating: [], siw_average: [],
  rd: noMark(), admit: a, e: noMark(), fx: false, final_grade: { mark: 0, subject_id: 1, positive_status: false },
  ...more,
});
const calendar = (id) => ({
  semester_calendar_id: 1, id, date: sec("2026-11-01"), name: `Rating ${id}`, subject_control_id: 1, type: 1,
  intermediate_control_id: 1, final_control_type: 0,
});
const GRADEBOOK = {
  resultSubjects: {
    9001: subject("Physical Education", admit(1, 0, 7, 8)),
    9002: subject("Game Theory for Economics", admit(2, 1, 6, 7), {
      average: [mark(78.5)], rk: [mark(81)], rating: [mark(79.4)], siw_average: [mark(0)],
      events: [
        lesson(1, "2026-10-01T04:00:00Z", 1, 85), // present, with a mark
        lesson(2, "2026-10-08T04:00:00Z", 3, 88), // absent, but marked (a project handed in)
        lesson(3, "2026-10-15T04:00:00Z", 4, 0), // excused
        lesson(4, "2026-10-22T04:00:00Z", 1, 0), // present, no mark: not listed
        lesson(5, "2026-10-29T04:00:00Z", 2, 72, { // late, and the midterm
          schedule: [{ id: 2, load_id: 1, begin_time: sec("2026-10-29T04:00:00Z"), subject_control_id: 5, subject_control_name: "Midterm exam" }],
        }),
        lesson(6, "2026-11-05T04:00:00Z", 1, 0, { siw_mark: 90 }), // a self-study mark only
      ],
    }),
    9003: subject("Game Theory MATH303", admit(0, 0, 8, 8)), // another department's course, not our ECON315
    9004: subject("Principles of Management", admit(5, 3, 0, 2, { admit: 0 })),
  },
  calendar_ratings: [calendar(900)],
  load_controls: [{ semester_calendar_id: 1, id: 1, date: 1, name: "Midterm", subject_control_id: 5, load_id: 1, type: 1, intermediate_control_id: 1, final_control_type: 0 }],
  settings: { extend_limit_absence: 0 },
};
// A finished semester.
const OLD_GRADEBOOK = {
  resultSubjects: {
    7001: subject("Introduction to Programming", admit(1, 0, 9, 9), {
      average: [mark(88, 800)], rating: [mark(90, 800)], rd: mark(89, null), e: mark(91, null),
      final_grade: { mark: 90, subject_id: 1, positive_status: true },
    }),
    7002: subject("Calculus 1", admit(3, 1, 6, 7), {
      average: [mark(60, 800)], rating: [mark(62, 800)], rd: mark(62, null), e: mark(70, null),
      final_grade: { mark: 66.8, subject_id: 1, positive_status: true },
    }),
  },
  calendar_ratings: [calendar(800)], load_controls: [], settings: { extend_limit_absence: 0 },
};
const SETTINGS = { is_ratings: 1, is_siw: 0, semester_id: 405, is_rk_average: 1, count_valid_absences: 0 };

test("login sends email and pass straight to Hero and returns the token", async () => {
  const { fetchFn, calls } = fakeHero({ "/users/login": [200, { token: "tok-123" }] });
  assert.equal(await heroLogin(" student@example.com ", "secret", fetchFn), "tok-123");
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith(`${HERO_API}/users/login?`));
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(calls[0].body, { email: "student@example.com", pass: "secret" });
  assert.equal(calls[0].headers.Authorization, undefined);
});

test("login errors say what went wrong", async () => {
  const kind = async (route) => {
    try {
      await heroLogin("a@example.com", "x", fakeHero({ "/users/login": route }).fetchFn);
    } catch (e) {
      assert.ok(e instanceof HeroError);
      return [e.kind, e.message];
    }
    return null;
  };
  // Hero's real answer to a wrong password (Russian, from its API).
  assert.deepEqual(await kind([400, [{ field: "email", message: "Введен неверный логин или пароль.  Повторите попытку." }]]),
    ["login", "Wrong email or password."]);
  assert.equal((await kind([400, [{ field: "clientToken", message: "Ошибка Recaptcha" }]]))[0], "captcha");
  assert.equal((await kind([400, [{ field: "clientToken", message: "Необходимо заполнить поле." }]]))[0], "captcha");
  assert.equal((await kind([200, { confirm_phone_token: "c", phone_number: "+998" }]))[0], "phone");
  assert.equal((await kind([503, "down"]))[0], "server");
  assert.equal((await kind(new TypeError("Failed to fetch")))[0], "network");
  assert.deepEqual(await kind([403, { message: "Your account is blocked." }]), ["error", "Your account is blocked."]);
});

test("semesters: newest first, without hidden ones, and the one going on now opens first", () => {
  const list = semesterList(SEMESTERS);
  assert.deepEqual(list.map((s) => s.name), ["FALL 2026", "SPRING 2026", "FALL 2025", "SPRING 2025", "FALL 2024"]);
  assert.deepEqual(list[0], { id: "405", key: "75", name: "FALL 2026", start: sec("2026-09-01"), end: sec("2027-01-13"), open: true, current: false });
  // Hero lists FALL 2024 first; the app opens the semester going on now.
  assert.equal(currentSemester(list, NOW).id, "405");
  assert.equal(currentSemester(list, Date.parse("2025-03-10")).id, "402");
  // Between two semesters: the latest that has started.
  assert.equal(currentSemester(list, Date.parse("2026-07-01")).id, "404");
  // Before any: the open one.
  assert.equal(currentSemester(list, Date.parse("2020-01-01")).id, "405");
  // Hero sites with begin_date, end_date and a `current` flag.
  const other = semesterList([
    { semester_id: 7, semester_name: "A", status: 2, current: 0, begin_date: sec("2026-01-01"), end_date: sec("2026-05-01") },
    { semester_id: 8, semester_name: "B", status: 2, current: 1, begin_date: sec("2026-09-01"), end_date: sec("2027-01-01") },
  ]);
  assert.equal(currentSemester(other, Date.parse("2026-03-01")).id, "8");
  assert.equal(currentSemester([], NOW), null);
  assert.throws(() => semesterList({ items: [] }), (e) => e.kind === "format");
});

test("termOf reads the term from a semester's name", () => {
  assert.equal(termOf("FALL 2026"), "fall 2026");
  assert.equal(termOf("Fall 2026"), termOf("2026-2027 Fall"));
  assert.equal(termOf("Spring 2027"), "spring 2027");
  assert.equal(termOf("Semester 5"), null);
});

test("readGradebook: attendance, grades and the lessons worth listing", () => {
  const list = readGradebook(GRADEBOOK);
  assert.deepEqual(list.map((s) => [s.name, s.course, s.used, s.unexcused, s.left]), [
    ["Game Theory for Economics", "gt", 2, 1, 6],
    ["Principles of Management", "mgt", 5, 3, 0],
    ["Game Theory MATH303", null, 0, 0, 8], // MATH303 is not our ECON315
    ["Physical Education", null, 1, 0, 7],
  ]);
  const gt = list[0];
  assert.deepEqual(gt.grades, {
    periods: [{ average: 78.5, selfStudy: null, midterm: 81, rating: 79.4 }],
    admission: null, admitted: true, exam: null, retake: null, final: null, passed: false,
  });
  assert.equal(list[1].grades.admitted, false);
  // Newest first; a present lesson without a mark is left out; an absence keeps its mark.
  assert.deepEqual(gt.lessons.map((l) => [l.status, l.mark, l.control, l.selfStudy]), [
    [1, null, null, 90],
    [2, 72, "Midterm exam", null],
    [4, null, null, null],
    [3, 88, null, null],
    [1, 85, null, null],
  ]);
  assert.equal(gt.lessons[1].at, sec("2026-10-29T04:00:00Z"));
  assert.equal(gt.lessons[1].name, "Seminar");
  // The limit: the absences that count, plus those still allowed.
  assert.deepEqual(list.map((s) => [s.counted, s.limit, s.onlyUnexcused]), [[2, 8, false], [5, 5, false], [0, 8, false], [1, 8, false]]);
  // When the semester counts only unexcused absences (and the subject says so).
  const strict = structuredClone(GRADEBOOK);
  strict.settings.extend_limit_absence = "1";
  strict.resultSubjects[9004].admit.extend_absence = "0";
  const mgt = readGradebook(strict).find((s) => s.course === "mgt");
  assert.deepEqual([mgt.left, mgt.counted, mgt.limit, mgt.onlyUnexcused], [2, 3, 5, true]);
  assert.throws(() => readGradebook({ data: [] }), (e) => e.kind === "format");
});

test("readGradebook: a finished semester, and our courses only in our term", () => {
  const [calc, intro] = readGradebook(OLD_GRADEBOOK, { ours: false });
  assert.equal(intro.course, null);
  assert.equal(calc.name, "Calculus 1");
  assert.deepEqual(intro.grades, {
    periods: [{ average: 88, selfStudy: null, midterm: null, rating: 90 }],
    admission: 89, admitted: true, exam: 91, retake: null, final: 90, passed: true,
  });
  // Matched by keywords, "Introduction to Programming" would pass for Programming 2.
  assert.equal(readGradebook(OLD_GRADEBOOK).find((s) => s.name === intro.name).course, "cp2");
});

test("marks are matched to their rating period by rating_id", () => {
  const book = structuredClone(GRADEBOOK);
  book.calendar_ratings = [calendar(900), calendar(901)];
  book.resultSubjects[9002].rating = [mark(70, 901), mark(60, 900)];
  book.resultSubjects[9002].average = [mark(65, 900)];
  const gt = readGradebook(book).find((s) => s.course === "gt");
  assert.deepEqual(gt.grades.periods.map((p) => [p.average, p.rating]), [[65, 60], [null, 70]]);
});

test("exam needed: Hero's final grade is 60% admission rating and 40% exam", () => {
  assert.equal(finalFrom(80, 70), 76);
  // With an admission rating of 68.5: the lowest whole exam score for each grade.
  const needs = GRADES.filter((g) => g.letter !== "F").map((g) => [g.letter, examNeeded(68.5, g.min)]);
  assert.deepEqual(needs, [["A+", null], ["A", null], ["B+", 85], ["B", 60], ["C+", 48], ["C", 23], ["D", 0]]);
  assert.ok(finalFrom(68.5, 60) >= 65 && finalFrom(68.5, 59) < 65);
  // Exact scores aren't pushed up by rounding errors; the ends of the scale.
  assert.equal(examNeeded(75, 75), 75);
  assert.equal(examNeeded(85, 85), 85);
  assert.equal(examNeeded(0, 40), 100);
  assert.equal(examNeeded(0, 50), null);
  assert.equal(examNeeded(100, 93), 83);
});

test("admissionOf uses Hero's admission rating, else the ratings so far", () => {
  const grades = (admission, ...ratings) => ({
    admission, periods: ratings.map((rating) => ({ average: null, selfStudy: null, midterm: null, rating })),
  });
  assert.deepEqual(admissionOf(grades(68.5, 80)), { value: 68.5, estimated: false });
  assert.deepEqual(admissionOf(grades(null, 80, 70)), { value: 75, estimated: true });
  assert.deepEqual(admissionOf(grades(null, 80, null)), { value: 80, estimated: true });
  assert.equal(admissionOf(grades(null, 80), { selfStudy: false, midterm: true, rating: false }), null);
  assert.equal(admissionOf(grades(null, null)), null);
  assert.equal(admissionOf(grades(null)), null);
});

// /subject/my-list: each semester's subjects with their credits; electives come
// as a list of choices.
const planned = (id, name, credits, extra = {}) => ({
  id, name, code: "", credit_count: credits, ects: credits, semester_id: 1, semesters_id: 1, mandatory: 1, ...extra,
});
const MY_LIST = {
  semesters: {
    71: {
      id: 71, name: "1", semester_name: "FALL 2024", count_credit: 22, semester_number: 1, subjects: [
        { id: 1, component: 1, subject_list_id: null, subject_id: 3101, subject: planned(3101, "Introduction to Programming", 8), list: [] },
        { id: 2, component: 1, subject_list_id: null, subject_id: 3102, subject: planned(3102, "Calculus 1", 6, { ects: 0 }), list: [] },
        {
          id: 3, component: 2, subject_list_id: 55, subject_id: 0, subject: [],
          list: { used: 1, limit: 1, name: "Electives", subjectList: [planned(3103, "Academic English", 4), planned(3104, "Philosophy", 4)] },
        },
        { id: 4, component: 1, subject_list_id: null, subject_id: 3105, subject: planned(3105, "Physical Education", 0), list: [] },
      ],
    },
    75: {
      id: 75, name: "5", semester_name: "FALL 2026", count_credit: 12, semester_number: 5, subjects: [
        { id: 5, component: 1, subject_list_id: null, subject_id: 3201, subject: planned(3201, "Game Theory for Economics", 6, { credit_count: 4 }), list: [] },
      ],
    },
  },
  currentSubject: [planned(3202, "Principles of Management", 6)],
};

test("readCredits reads every subject's credits from Hero's subject list", () => {
  const credits = readCredits(MY_LIST);
  // ECTS first, else credit_count; subjects without credits are left out.
  assert.deepEqual(credits.ids, { 3101: 8, 3102: 6, 3103: 4, 3104: 4, 3201: 6, 3202: 6 });
  assert.deepEqual(Object.keys(credits.names).sort(), [
    "academic english", "calculus 1", "game theory for economics", "introduction to programming", "philosophy", "principles of management",
  ]);
  assert.equal(nameKey("  Research   &amp; Writing "), "research & writing");
  // Semesters as a list work too; anything else isn't Hero's subject list.
  assert.deepEqual(readCredits({ semesters: Object.values(MY_LIST.semesters) }).ids[3103], 4);
  assert.deepEqual(readCredits({ semesters: {}, currentSubject: [] }), { ids: {}, names: {} });
  assert.throws(() => readCredits([]), (e) => e.kind === "format");
});

test("creditLookup finds a subject's credits by ID, else by name", () => {
  const creditsOf = creditLookup(readCredits(MY_LIST));
  assert.equal(creditsOf({ id: 3101, name: "Something else" }), 8);
  assert.equal(creditsOf({ id: 9999, name: "Calculus  1" }), 6);
  assert.equal(creditsOf({ id: null, name: "Philosophy" }), 4);
  assert.equal(creditsOf({ id: 9999, name: "Physical Education" }), null);
  assert.equal(creditLookup(null)({ id: 3101, name: "Calculus 1" }), null);
});

test("readGradebook gives each subject Hero's subject ID", () => {
  const book = {
    resultSubjects: {
      61: subject("With an admission row", admit(0, 0, 8, 8, { subject_id: 3101 })),
      62: subject("Only marks", admit(0, 0, 8, 8, { subject_id: null }), { final_grade: { mark: 70, subject_id: 3102, positive_status: true } }),
      63: subject("Nothing but the key", admit(0, 0, 8, 8, { subject_id: 0 }), { final_grade: { mark: 0, subject_id: 0, positive_status: false }, rd: { ...noMark(), subject_id: 0 } }),
    },
    calendar_ratings: [], load_controls: [], settings: {},
  };
  assert.deepEqual(readGradebook(book, { ours: false }).map((s) => [s.name, s.id]), [
    ["Nothing but the key", 63], ["Only marks", 3102], ["With an admission row", 3101],
  ]);
});

test("readGradebook gives each subject its run this semester (load ID), for its page", () => {
  const book = {
    resultSubjects: {
      61: subject("On the subject", admit(0, 0, 8, 8, { subject_id: 3101 }), {}),
      62: subject("On the marks", admit(0, 0, 8, 8, { subject_id: 3102 }), { final_grade: { mark: 70, subject_id: 3102, load_id: 502, positive_status: true } }),
      63: subject("Nowhere", admit(0, 0, 8, 8, { subject_id: 3103 }), { final_grade: { mark: 0, subject_id: 3103, positive_status: false } }),
    },
    calendar_ratings: [], load_controls: [], settings: {},
  };
  book.resultSubjects[61].subject.load_id = 501;
  delete book.resultSubjects[62].subject.load_id;
  delete book.resultSubjects[63].subject.load_id;
  book.resultSubjects[63].rd = { ...noMark(), load_id: null };
  assert.deepEqual(readGradebook(book, { ours: false }).map((s) => [s.name, s.id, s.loadId]), [
    ["Nowhere", 3103, null], ["On the marks", 3102, 502], ["On the subject", 3101, 501],
  ]);
});

// /gradebook/subject: a course's page.
const SUBJECT_PAGE = {
  finalControls: [{ id: 1, name: "Exam" }],
  subject: { code: "ECON315", id: 3201, credit_count: 4, ects: 6, practice_hours: 30, laboratory_hours: 0, lecture_hours: 30 },
  wep: { component: "1", disciplineCycles: { name: "Major" } },
  admit: "1",
  settings: { semester_id: 405, limit_absence_no_reason: 8, limit_absence_all: 10, extend_limit_absence: 0 },
};

test("readSubjectInfo reads a course's final control and credits", () => {
  assert.deepEqual(readSubjectInfo(SUBJECT_PAGE), { controls: ["Exam"], credits: 6 });
  // ECTS first, else Hero's credits; names as text; nothing when there's none.
  assert.deepEqual(readSubjectInfo({ ...SUBJECT_PAGE, subject: { credit_count: "3", ects: 0 }, finalControls: [{ name: "  Pass /  Fail " }, "Credit", { id: 2 }] }),
    { controls: ["Pass / Fail", "Credit"], credits: 3 });
  assert.deepEqual(readSubjectInfo({ finalControls: [], subject: {} }), { controls: [], credits: null });
  assert.deepEqual(readSubjectInfo({}), { controls: [], credits: null });
  assert.throws(() => readSubjectInfo([SUBJECT_PAGE]), (e) => e.kind === "format");
  assert.throws(() => readSubjectInfo(null), (e) => e.kind === "format");
});

test("isPassFail: by the course's final control, and History of Uzbekistan always", () => {
  assert.equal(isPassFail("History of Uzbekistan"), true);
  assert.equal(isPassFail("First Principles of NewUU", ["Exam"]), true);
  assert.equal(isPassFail("First principles of New UU"), true);
  assert.equal(isPassFail("  history of uzbekistan  ", ["Exam"]), true);
  assert.equal(isPassFail("O‘zbekiston tarixi"), true);
  assert.equal(isPassFail("История Узбекистана"), true);
  assert.equal(isPassFail("Physical Education", ["Pass/Fail"]), true);
  assert.equal(isPassFail("Physical Education", ["Зачёт"]), true);
  assert.equal(isPassFail("Physical Education", ["Credit"]), true);
  assert.equal(isPassFail("Calculus 1", ["Exam"]), false);
  assert.equal(isPassFail("Calculus 1", ["Credit", "Exam"]), false); // graded in the end
  assert.equal(isPassFail("Calculus 1", ["Differentiated credit"]), false);
  assert.equal(isPassFail("Calculus 1", ["Дифференцированный зачёт"]), false);
  assert.equal(isPassFail("Calculus 1", []), false);
  assert.equal(isPassFail("Calculus 1"), false);
  assert.equal(isPassFail(null, null), false);
});

test("passedOf: Hero's verdict, else 40 or more; passNeeded: the exam score to pass", () => {
  const course = (g) => ({ periods: [], admission: null, admitted: null, exam: null, retake: null, final: null, passed: null, ...g });
  assert.equal(passedOf(course({ final: 68.4, passed: true })), true);
  assert.equal(passedOf(course({ final: 52, passed: false })), false); // Hero says not passed
  assert.equal(passedOf(course({ final: 40 })), true);
  assert.equal(passedOf(course({ final: 39.6 })), false);
  assert.equal(passedOf(course({ admission: 70 })), null);
  assert.equal(passNeeded(50), 25); // 0.6 × 50 + 0.4 × 25 = 40
  assert.equal(passNeeded(50), examNeeded(50, 40));
  assert.equal(passNeeded(70), 0); // any score
  assert.equal(passNeeded(0), 100);
});

// A course's grades, the way readGradebook gives them.
const grades = (g = {}) => ({
  periods: [], admission: null, admitted: null, exam: null, retake: null, final: null, passed: null, ...g,
});

test("gpaMark: the final grade, or an estimate until it's in", () => {
  assert.equal(gpaMark(grades({ final: 74, admission: 70 })), 74);
  assert.equal(gpaMark(grades({ admission: 70 })), null);
  assert.equal(gpaMark(grades({ admission: 70 }), true), 70); // the exam taken to go as well
  assert.equal(gpaMark(grades({ admission: 70, exam: 80 }), true), finalFrom(70, 80));
  assert.equal(gpaMark(grades({ admission: 70, exam: 40, retake: 80 }), true), finalFrom(70, 80));
  const period = (average, rating) => ({ average, selfStudy: null, midterm: null, rating });
  assert.equal(gpaMark(grades({ periods: [period(60, 80), period(50, 70)] }), true), 75); // ratings so far
  assert.equal(gpaMark(grades({ periods: [period(60, null), period(55, null)] }), true), 55); // the latest average
  assert.equal(gpaMark(grades(), true), null);
});

test("semesterOpen: the current semester, and any whose study dates haven't ended", () => {
  const list = semesterList(SEMESTERS);
  const open = (id, now = NOW) => semesterOpen(list.find((s) => s.id === id), list, now);
  assert.equal(open("405"), true); // the current one
  assert.equal(open("404"), false); // over
  // After its study dates, until the next one starts (the exams): still the current one.
  assert.equal(open("405", Date.parse("2027-01-20")), true);
  // Between two semesters, the one that ended isn't the current one once another has started.
  assert.equal(open("404", Date.parse("2026-09-10")), false);
  assert.equal(semesterOpen(null, list, NOW), false);
  assert.equal(semesterOpen({ id: "x", end: null }, list, NOW), false);
  assert.equal(semesterOpen({ id: "x", end: sec("2027-02-01") }, list, NOW), true);
});

test("holdEarlyFinal: while the semester is going on, a final grade counts once the exam is in", () => {
  // Before the exam: Hero's final grade is only early.
  const before = grades({ admission: 70, final: 42, passed: true });
  assert.deepEqual(holdEarlyFinal(before, true), { ...before, final: null, passed: null, early: 42 });
  assert.equal(before.final, 42); // not changed
  // With the exam or its retake in, the final grade counts.
  assert.equal(holdEarlyFinal(grades({ admission: 70, exam: 80, final: 74 }), true).final, 74);
  assert.equal(holdEarlyFinal(grades({ admission: 70, retake: 80, final: 74 }), true).final, 74);
  // Once the semester is over, every final grade counts.
  assert.equal(holdEarlyFinal(before, false).final, 42);
  // No final grade: nothing to hold.
  const none = grades({ admission: 70 });
  assert.equal(holdEarlyFinal(none, true), none);
  // An early final grade isn't in the GPA; Hero's estimate counts instead.
  assert.equal(gpaMark(holdEarlyFinal(before, true)), null);
  assert.equal(gpaMark(holdEarlyFinal(before, true), true), 70);
});

test("absenceLevel: a warning from 2 absences left, and none left or over the limit is worse", () => {
  assert.deepEqual([null, 8, 3, 2, 1, 0, -1].map(absenceLevel), ["none", "ok", "ok", "warn", "warn", "bad", "bad"]);
});

test("gpaOf: credit-weighted, on the university's 4.5 scale", () => {
  assert.deepEqual(GRADES.map((g) => gradePoints(g.min)), [4.5, 4, 3.5, 3, 2.75, 2.5, 2, 0]);
  const course = (id, g) => ({ id, name: `Course ${id}`, grades: grades(g) });
  const credits = { 1: 8, 2: 6, 3: 4 };
  const creditsOf = (s) => credits[s.id] ?? null;
  const done = [course(1, { final: 90 }), course(2, { final: 66.8 }), course(3, { final: 30 })]; // A, B, F
  assert.deepEqual(gpaOf(done, creditsOf), { gpa: (4 * 8 + 3 * 6 + 0 * 4) / 18, credits: 18, courses: 3, estimated: 0, skipped: 0, weighted: true });
  // Courses without a final grade don't count, unless it's an estimate.
  const open = [course(1, { final: 93 }), course(2, { admission: 76 }), course(4, { final: 70 })];
  assert.deepEqual(gpaOf(open, creditsOf), { gpa: 4.5, credits: 8, courses: 1, estimated: 0, skipped: 1, weighted: true });
  assert.deepEqual(gpaOf(open, creditsOf, { estimate: true }),
    { gpa: (4.5 * 8 + 3.5 * 6) / 14, credits: 14, courses: 2, estimated: 1, skipped: 1, weighted: true });
  // Without credits from Hero every course counts the same.
  assert.deepEqual(gpaOf(done), { gpa: (4 + 3 + 0) / 3, credits: null, courses: 3, estimated: 0, skipped: 0, weighted: false });
  assert.equal(gpaOf([course(2, { admission: 76 })], creditsOf), null);
  assert.equal(gpaOf([]), null);
  // markOf gives each course's mark (here 80, a B+, for those without a final grade).
  assert.deepEqual(gpaOf(open, creditsOf, { markOf: (s) => s.grades.final ?? 80 }),
    { gpa: (4.5 * 8 + 3.5 * 6) / 14, credits: 14, courses: 2, estimated: 1, skipped: 1, weighted: true });
  assert.equal(gpaOf(open, creditsOf, { markOf: () => null }), null);
});

test("gpaItems: which courses count, with their marks and weights, as gpaOf counts them", () => {
  const course = (id, g) => ({ id, name: `Course ${id}`, grades: grades(g) });
  const [a, b, c, d] = [course(1, { final: 93 }), course(2, { admission: 76 }), course(3, { final: 70 }), course(4, {})];
  const creditsOf = (s) => ({ 1: 8, 2: 6, 4: 6 })[s.id] ?? null;
  // c has no credits and d no mark.
  const { items, skipped, weighted } = gpaItems([a, b, c, d], creditsOf, { estimate: true });
  assert.deepEqual(items, [{ s: a, mark: 93, weight: 8 }, { s: b, mark: 76, weight: 6 }]);
  assert.deepEqual([skipped, weighted], [1, true]);
  const points = items.reduce((sum, x) => sum + gradePoints(x.mark) * x.weight, 0);
  assert.equal(points / 14, gpaOf([a, b, c, d], creditsOf, { estimate: true }).gpa);
  // No credits from Hero at all: every course weighs the same.
  assert.deepEqual(gpaItems([a, b, c]), { items: [{ s: a, mark: 93, weight: 1 }, { s: c, mark: 70, weight: 1 }], skipped: 0, weighted: false });
  assert.deepEqual(gpaItems([]), { items: [], skipped: 0, weighted: false });
});

test("heroCredits asks Hero for the subject list with the token", async () => {
  const { fetchFn, calls } = fakeHero({ "/subject/my-list": [200, MY_LIST] });
  const { credits, raw } = await heroCredits("tok-123", { fetchFn });
  assert.equal(credits.ids[3101], 8);
  assert.deepEqual(raw, MY_LIST);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers.Authorization, "Bearer tok-123");
  const odd = fakeHero({ "/subject/my-list": [200, ["nothing"]] });
  await assert.rejects(heroCredits("tok", { fetchFn: odd.fetchFn }), (e) => e.kind === "format" && e.raw.subjects[0] === "nothing");
  const expired = fakeHero({ "/subject/my-list": [401, { message: "Unauthorized" }] });
  await assert.rejects(heroCredits("old", { fetchFn: expired.fetchFn }), (e) => e.kind === "expired");
});

test("heroSubjectInfo asks Hero for a course's page with the token", async () => {
  const { fetchFn, calls } = fakeHero({ "/gradebook/subject?subject_id=3201&load_id=501": [200, SUBJECT_PAGE] });
  const { info, raw } = await heroSubjectInfo("tok-123", { id: 3201, loadId: 501, name: "Game Theory for Economics" }, { fetchFn });
  assert.deepEqual(info, { controls: ["Exam"], credits: 6 });
  assert.deepEqual(raw, SUBJECT_PAGE);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers.Authorization, "Bearer tok-123");
  const odd = fakeHero({ "/gradebook/subject?subject_id=1&load_id=2": [200, ["nothing"]] });
  await assert.rejects(heroSubjectInfo("tok", { id: 1, loadId: 2 }, { fetchFn: odd.fetchFn }), (e) => e.kind === "format" && e.raw.subject[0] === "nothing");
  const expired = fakeHero({ "/gradebook/subject?subject_id=1&load_id=2": [401, { message: "Unauthorized" }] });
  await assert.rejects(heroSubjectInfo("old", { id: 1, loadId: 2 }, { fetchFn: expired.fetchFn }), (e) => e.kind === "expired");
  const missing = fakeHero({});
  await assert.rejects(heroSubjectInfo("tok", { id: 1, loadId: 2 }, { fetchFn: missing.fetchFn }), (e) => e instanceof HeroError);
});

test("columnsOf reads which columns the semester uses", () => {
  assert.deepEqual(columnsOf(SETTINGS), { selfStudy: false, midterm: true, rating: true });
  assert.equal(columnsOf(null), null);
  assert.equal(columnsOf({ message: "Not found" }), null);
});

test("heroSemesters and heroGradebook ask Hero with the token", async () => {
  const { fetchFn, calls } = fakeHero({
    "/gradebook/semesters-list": [200, SEMESTERS],
    "/gradebook/gradebook-data?semester_id=405": [200, GRADEBOOK],
    "/gradebook/semester-settings?id=75": [200, SETTINGS],
  });
  const { semesters, raw } = await heroSemesters("tok-123", { fetchFn });
  assert.equal(semesters.length, 5);
  assert.deepEqual(raw, SEMESTERS);
  const book = await heroGradebook("tok-123", currentSemester(semesters, NOW), { fetchFn });
  assert.equal(book.subjects.length, 4);
  assert.deepEqual(book.columns, { selfStudy: false, midterm: true, rating: true });
  assert.ok(book.raw.gradebook.resultSubjects && book.raw.settings);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((c) => c.headers.Authorization === "Bearer tok-123" && c.method === "GET"));
});

test("the grades still show when the semester's settings can't be read", async () => {
  const { fetchFn } = fakeHero({
    "/gradebook/gradebook-data?semester_id=401": [200, OLD_GRADEBOOK],
    "/gradebook/semester-settings?id=71": [500, { message: "Internal error" }],
  });
  const book = await heroGradebook("tok", { id: "401", key: "71", name: "FALL 2024" }, { fetchFn, ours: false });
  assert.equal(book.columns, null);
  assert.equal(book.subjects[1].grades.final, 90);
});

test("an expired login and an unknown format are reported", async () => {
  const expired = fakeHero({ "/gradebook/semesters-list": [401, { message: "Unauthorized" }] });
  await assert.rejects(heroSemesters("old", { fetchFn: expired.fetchFn }), (e) => e.kind === "expired");
  const expiredBook = fakeHero({
    "/gradebook/gradebook-data?semester_id=405": [401, { message: "Unauthorized" }],
    "/gradebook/semester-settings?id=75": [401, { message: "Unauthorized" }],
  });
  await assert.rejects(heroGradebook("old", { id: "405", key: "75" }, { fetchFn: expiredBook.fetchFn }), (e) => e.kind === "expired");
  const odd = fakeHero({
    "/gradebook/semesters-list": [200, { list: [] }],
    "/gradebook/gradebook-data?semester_id=405": [200, { subjects: [] }],
  });
  await assert.rejects(heroSemesters("tok", { fetchFn: odd.fetchFn }), (e) => e.kind === "format" && Array.isArray(e.raw.semesters.list));
  await assert.rejects(heroGradebook("tok", { id: "405", key: null }, { fetchFn: odd.fetchFn }),
    (e) => e.kind === "format" && Array.isArray(e.raw.gradebook.subjects));
});

test("dataLayout keeps the shape and hides every value", () => {
  const layout = dataLayout({ semesters: SEMESTERS, gradebook: GRADEBOOK, settings: SETTINGS });
  const text = JSON.stringify(layout);
  for (const secret of ["FALL 2026", "Game Theory", "Teacher", "Seminar", "405", "78.5", "a.png"]) assert.ok(!text.includes(secret), secret);
  assert.equal(layout.semesters[0].semester_name, "text");
  assert.equal(layout.semesters[0].study_start, "number");
  assert.equal(layout.semesters[1], "…and 5 more");
  assert.deepEqual(Object.keys(layout.gradebook.resultSubjects), ["<id>", "…"]);
  const first = layout.gradebook.resultSubjects["<id>"];
  assert.equal(first.admit.absence_count_all, "number");
  assert.equal(first.subject.name, "text");
  assert.deepEqual(first.subject.employee, { "<id>": "text", "…": "2 entries" });
  assert.deepEqual(first.subject.imagesUrls, { original: "text", "<key>": "text", "…": "2 entries" });
  assert.deepEqual(dataLayout({ a: true, b: null, c: "", d: "12.5" }), { a: "boolean", b: null, c: "", d: "number as text" });
});

test("readProfile keeps only the student ID, and only a plain number", () => {
  const profile = { id: 7, role: "learner", person: { first_name: "Student", last_name: "Example" }, avatar: "a.png",
    educationProgramGroupName: "ECON-28", learner: { id: 3, IDU: " 1234567 ", status: "active" } };
  assert.deepEqual(readProfile(profile), { sid: "1234567" });
  assert.deepEqual(readProfile({ data: profile }), { sid: "1234567" });
  for (const IDU of ["", "U123", "12", "12345678901", null, 1234.5]) assert.deepEqual(readProfile({ learner: { IDU } }), { sid: null }, String(IDU));
  assert.deepEqual(readProfile(null), { sid: null });
  assert.deepEqual(readProfile({}), { sid: null });
});

test("heroProfile reads the student ID from Hero's profile, with the login token", async () => {
  const path = `/users/current?${new URLSearchParams({ expand: "courseCategories,preferredCategories" })}`;
  const { fetchFn, calls } = fakeHero({ [path]: [200, { learner: { IDU: "7654321" } }] });
  const got = await heroProfile("tok", { fetchFn });
  assert.deepEqual(got.profile, { sid: "7654321" });
  assert.deepEqual(got.raw, { learner: { IDU: "7654321" } });
  assert.equal(calls[0].headers.Authorization, "Bearer tok");
  const expired = fakeHero({ [path]: [401, { message: "Unauthorized" }] });
  await assert.rejects(heroProfile("tok", { fetchFn: expired.fetchFn }), (e) => e.kind === "expired");
});

test("heroScores: the midterm, and the marked lessons as a course's quizzes or projects, oldest first", () => {
  const course = (id) => COURSES.find((c) => c.id === id);
  const lesson = (day, mark, name = "Laboratory", control = null) => ({ at: Date.parse(`2026-${day}T09:00:00Z`) / 1000, name, control, status: 1, mark, selfStudy: 90, homework: null });
  const grades = (midterm) => ({ periods: [{ average: 80, selfStudy: null, midterm, rating: 80 }] });
  // Newest first, as readGradebook gives them.
  const lessons = [
    lesson("12-04", 90), lesson("11-20", 70.5), lesson("11-04", 77, "Lecture № 15", "Mid Term Exam"),
    lesson("10-23", null), lesson("10-09", 60), lesson("09-25", 95),
  ];
  assert.deepEqual(heroScores(course("cp2"), { grades: grades(null), lessons }), [
    { key: "midterm", v: 77 }, { key: "quiz", i: 0, v: 95 }, { key: "quiz", i: 1, v: 60 }, { key: "quiz", i: 2, v: 70.5 }, { key: "quiz", i: 3, v: 90 },
  ]);
  // Hero's midterm column comes first; projects stop at 4; exams are left out.
  const many = [lesson("12-20", 66, "Final exam"), ...Array.from({ length: 6 }, (_, k) => lesson(`10-${10 + k}`, 50 + k))];
  assert.deepEqual(heroScores(course("ce"), { grades: grades(83), lessons: many }), [
    { key: "midterm", v: 83 }, ...[50, 51, 52, 53].map((v, i) => ({ key: "project", i, v })),
  ]);
  // Management: its participation is one score, the average of the marked lessons.
  assert.deepEqual(heroScores(course("mgt"), { grades: grades(64), lessons: [lesson("12-15", 80, "Lecture № 27"), lesson("11-04", 77, "Lecture № 15", "Mid Term Exam")] }), [
    { key: "midterm", v: 64 }, { key: "participation", v: 80 },
  ]);
  assert.deepEqual(heroScores(course("mgt"), { grades: grades(64), lessons: [lesson("12-15", 80), lesson("12-01", 75), lesson("11-20", 91)] })[1],
    { key: "participation", v: 82 });
  assert.deepEqual(heroScores(course("mgt"), { grades: grades(64), lessons: [] }), [{ key: "midterm", v: 64 }]);
  // Other courses: only the midterm, whatever lessons are marked.
  for (const id of ["gt", "em"]) assert.deepEqual(heroScores(course(id), { grades: grades(64), lessons }), [{ key: "midterm", v: 64 }], id);
  assert.deepEqual(heroScores(course("em"), { grades: grades(null), lessons: [lesson("10-01", 88)] }), []);
  assert.deepEqual(heroScores(course("gt"), null), []);
});

test("admins' labels: what a marked lesson counts as, for everyone", () => {
  const course = (id) => COURSES.find((c) => c.id === id);
  const lesson = (day, mark, name, control = null) => ({ at: Date.parse(`2026-${day}T09:00:00Z`) / 1000, name, control, status: 1, mark, selfStudy: null, homework: null });
  const grades = (midterm) => ({ periods: [{ average: 80, selfStudy: null, midterm, rating: 80 }] });
  assert.equal(lessonKey({ name: "  Lecture   № 27 " }), "lecture № 27");
  assert.equal(lessonKey({ name: null, control: "Mid Term Exam" }), "mid term exam");
  assert.equal(lessonKey({}), null);
  const labs = [lesson("09-25", 95, "Lab 1"), lesson("10-09", 60, "Lab 2"), lesson("10-23", 88, "Lecture № 9"), lesson("11-20", 70, "Lab 3")];
  // Without labels: every marked lesson is a quiz.
  assert.deepEqual(heroScores(course("cp2"), { grades: grades(null), lessons: labs }).map((x) => x.v), [95, 60, 88, 70]);
  // "Lecture № 9" isn't a quiz: the quizzes move up; and it's the midterm when Hero's column is empty.
  const labels = { "lecture № 9": "midterm" };
  assert.equal(lessonPart(course("cp2"), labs[2], labels), "midterm");
  assert.ok(isLabelled(labs[2], labels) && !isLabelled(labs[0], labels));
  assert.deepEqual(heroScores(course("cp2"), { grades: grades(null), lessons: labs }, labels), [
    { key: "midterm", v: 88 }, { key: "quiz", i: 0, v: 95 }, { key: "quiz", i: 1, v: 60 }, { key: "quiz", i: 2, v: 70 },
  ]);
  // Hero's midterm column still comes first.
  assert.deepEqual(heroScores(course("cp2"), { grades: grades(81), lessons: labs }, labels)[0], { key: "midterm", v: 81 });
  // "none": not counted at all.
  assert.deepEqual(heroScores(course("cp2"), { grades: grades(null), lessons: labs }, { "lab 2": "none" }).map((x) => x.v), [95, 88, 70]);
  // A course with no usual part for its lessons: only what admins labelled counts.
  const mgt = [lesson("12-15", 80, "Lecture № 27"), lesson("12-08", 90, "Lecture № 25")];
  assert.deepEqual(heroScores(course("em"), { grades: grades(null), lessons: mgt }), []);
  assert.deepEqual(heroScores(course("mgt"), { grades: grades(null), lessons: mgt }, { "lecture № 25": "report" }), [
    { key: "report", v: 90 }, { key: "participation", v: 80 },
  ]);
  // A label naming a part the course doesn't have is ignored; exams aren't counted unless labelled.
  assert.equal(lessonPart(course("mgt"), mgt[0], { "lecture № 27": "quiz" }), "participation");
  assert.equal(lessonPart(course("ce"), lesson("12-20", 66, "Final exam")), null);
  assert.equal(lessonPart(course("ce"), lesson("12-20", 66, "Final exam"), { "final exam": "project" }), "project");
});

test("isAttendanceQr: only Hero's own attendance links", () => {
  assert.equal(isAttendanceQr(`${HERO_API}/q-r/code?code=abc123`), true);
  assert.equal(isAttendanceQr(` ${HERO_API}/q-r/code/abc `), true);
  for (const text of [
    "https://example.com/v1/q-r/code?code=abc", `${HERO_API}/users/current`, "http://api.newuzbekistan.hero.study/v1/q-r/code?x=1",
    "https://api.newuzbekistan.hero.study.example.com/v1/q-r/code", "not a link", "", null,
  ]) assert.equal(isAttendanceQr(text), false, String(text));
});

test("readAttendance reads Hero's answer the way its result page does", () => {
  const data = { subject: "Game Theory for Economics", stream: "x", event_type: 0, begin_time: 1765000000, end_time: 1765004800, time: "", status: 1 };
  assert.deepEqual(readAttendance({ result: "success", data }),
    { status: 1, subject: "Game Theory for Economics", type: "Lecture", begin: 1765000000, end: 1765004800, time: null });
  assert.equal(readAttendance({ status: "success", data: { ...data, status: 2, event_type: 2 } }).type, "Laboratory");
  assert.equal(readAttendance({ result: "success", data: { ...data, status: 0 } }).status, 0);
  assert.equal(readAttendance({ result: "success", data: { ...data, status: 4 } }).status, 4);
  for (const raw of [{ result: "failed", data }, { result: "success" }, { result: "success", data: { ...data, subject: "" } }, null,
    { result: "success", data: { ...data, status: 9 } }]) assert.equal(readAttendance(raw).status, 3);
});

test("heroAttend opens the scanned link as it is, with the login, and nothing else", async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, ...init });
    return new Response(JSON.stringify({ result: "success", data: { subject: "Econometrics", event_type: 1, status: 1 } }), { status: 200 });
  };
  const link = `${HERO_API}/q-r/code?code=abc123`;
  const { scan } = await heroAttend("tok", link, { fetchFn });
  assert.equal(scan.status, 1);
  assert.equal(scan.type, "Practice");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, link);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].headers.Authorization, "Bearer tok");
  assert.equal(calls[0].body, undefined);
  await assert.rejects(heroAttend("tok", "https://example.com/v1/q-r/code?code=1", { fetchFn }), (e) => e.kind === "qr");
  assert.equal(calls.length, 1);
  const expired = async () => new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 });
  await assert.rejects(heroAttend("tok", link, { fetchFn: expired }), (e) => e.kind === "expired");
});

test("overallWith: the overall GPA if this semester ends with a given GPA", () => {
  const overall = { gpa: 3, credits: 100, courses: 20, weighted: true };
  const now = { gpa: 3.2, credits: 130, courses: 25, weighted: true };
  assert.ok(Math.abs(overallWith(overall, now, 4) - (3 * 100 + 4 * 30) / 130) < 1e-9);
  assert.ok(Math.abs(overallWith(overall, now, 2) - (3 * 100 + 2 * 30) / 130) < 1e-9);
  assert.equal(overallWith(overall, now, 3), 3);
  // No credits from Hero: every course counts the same.
  const plain = { gpa: 3, credits: null, courses: 10, weighted: false };
  assert.ok(Math.abs(overallWith(plain, { ...plain, courses: 15 }, 4) - 50 / 15) < 1e-9);
  // Nothing added: the overall GPA as it is.
  assert.equal(overallWith(overall, overall, 4.5), 3);
});
