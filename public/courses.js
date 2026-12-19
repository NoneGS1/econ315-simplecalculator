// Fall 2026 courses and their grading, from the course syllabuses.
// Used by the mini app (all calculations run on the student's device).

import { GRADES, letterFor } from "./calc.js";

const drive = (id) => `https://drive.google.com/drive/folders/${id}?usp=sharing`;
const sheet = (id) => `https://docs.google.com/spreadsheets/d/${id}/edit?usp=sharing`;
// Syllabus posts in the class group (open for group members only).
const syllabus = (msg) => `https://t.me/c/3803621408/5/${msg}`;

// A part is one graded item. `count` makes it a group of equal items
// (e.g. 6 quizzes); `best` keeps only the best N of them. `keywords` are the
// words that mark a topic name or a deadline title as being about the course.
// `heroLessons` names the part that the marked lessons in Hero are (see
// heroScores in hero.js): one mark each for a part of several items, their
// average for a single one. Every course's midterm comes from Hero too.
// The term these courses are for.
export const TERM = "Fall 2026";

export const COURSES = [
  {
    id: "gt", name: "Game Theory for Economics", short: "Game Theory", code: "ECON315", credits: 6,
    emoji: "♟️", keywords: ["game theory", "econ315", "econ 315", "gt"],
    materials: drive("17Q16zR2QNTsDfUTSy3A7qEzvnLQZ9l_Y"),
    syllabus: syllabus(3213),
    // Official links from the professor.
    links: [
      { icon: "🌐", label: "Professor's course page", short: "Prof site", url: "https://sites.google.com/site/econxyliao/home/teaching/fall-2026" },
      { icon: "📊", label: "Bonus points · tutorial 13:30–15:30", short: "GT bonus · 13:30", url: sheet("1S5bDhdXzqASEoixqwiK7dwXLz63gkXPqWuYTE0UgwF8"), row: 2 },
      { icon: "📊", label: "Bonus points · tutorial 15:30–17:30", short: "GT bonus · 15:30", url: sheet("1xBoo5Jay5qcYlmC3qdR3EJG9fh78rfs4rN-8b-PvFJs"), row: 2 },
    ],
    finalWeight: 40,
    parts: [
      { key: "midterm", label: "Midterm", weight: 30 },
      { key: "bonus", label: "Bonus", unit: "%", bonus: true },
    ],
    // Assignments & oral tests (30%) = min(100, (1/3 midterm + 2/3 final) × (1 + bonus%)).
    formula: "gt",
    note: "Assignments (30%) = min(100, (⅓ midterm + ⅔ final) × (1 + bonus%))",
  },
  {
    id: "cp2", name: "Computer Programming 2", short: "Programming 2", code: "CS210", credits: 8,
    emoji: "💻", keywords: ["programming", "cs210", "cs 210", "cp2", "cp 2", "cp"],
    materials: drive("1zyEEZoXpfAHR75xyUssTlTul1CW5tNt7"),
    syllabus: syllabus(3212),
    links: [{ icon: "📢", label: "Professor's channel · @nuu_cs210", short: "Channel", url: "https://t.me/nuu_cs210" }],
    finalWeight: 40,
    parts: [
      { key: "midterm", label: "Midterm", weight: 30 },
      { key: "quiz", label: "Quiz", weight: 30, count: 6, best: 5 },
    ],
    heroLessons: "quiz", // the marked labs
    note: "Quizzes: the best 5 of 6 count",
  },
  {
    id: "ce", name: "Circular Economy", short: "Circular Economy", code: "ECON330", credits: 6,
    emoji: "♻️", keywords: ["circular economy", "circular", "econ330", "econ 330"],
    materials: drive("1knMjdgeGYAbkTGpV0dtYQCMCtP8GMV-4"),
    syllabus: syllabus(3214),
    links: [{ icon: "📢", label: "Professor's channel · @circular_economyjed", short: "Channel", url: "https://t.me/circular_economyjed" }],
    finalWeight: 40,
    parts: [
      { key: "participation", label: "Tutorial participation", weight: 11 },
      { key: "project", label: "Group project", weight: 24, count: 4 },
      { key: "midterm", label: "Midterm", weight: 25 },
    ],
    heroLessons: "project",
    note: "Group projects are 6% each",
  },
  {
    id: "mgt", name: "Principles of Management", short: "Management", code: "MGT101", credits: 6,
    emoji: "💼", keywords: ["management", "mgt101", "mgt 101", "mgt"],
    materials: drive("1GDybvJd5SoYx5lTdHTmwTw-NjenIIsrg"),
    syllabus: syllabus(3215),
    materialsByProfessor: true, // the professor's own Drive; no other channel
    links: [{ icon: "📊", label: "Class participation", short: "Participation", url: sheet("1Z-4EWyiG6Wpds_BU5Y5lbUE3Sns6wrRkvncaaE9Pv7c") }],
    heroLessons: "participation", // the marked lessons (their average, if there are several)
    finalWeight: 40,
    parts: [
      { key: "midterm", label: "Midterm", weight: 30 },
      { key: "report", label: "Management analysis report", weight: 20 },
      { key: "participation", label: "Participation & activities", weight: 10 },
    ],
  },
  {
    id: "em", name: "Econometrics", short: "Econometrics", code: "ECON301", credits: 6,
    emoji: "📈", keywords: ["econometrics", "econometric", "ekonometrika", "metrics", "econ301", "econ 301"],
    materials: drive("1i5mkQsQSFFEnzB_k7wxWlP-d6mTyhYfa"),
    syllabus: syllabus(3216),
    links: [{ icon: "📢", label: "Professor's channel · @newuu_econometrics", short: "Channel", url: "https://t.me/newuu_econometrics" }],
    finalWeight: 60,
    parts: [{ key: "midterm", label: "Midterm", weight: 40 }],
  },
];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const matchers = COURSES.map((c) => ({
  course: c,
  re: new RegExp(`(^|[^\\p{L}\\p{N}])(${c.keywords.map(escapeRe).join("|")})(?=$|[^\\p{L}\\p{N}])`, "iu"),
}));

// The course that the first matching text is about (e.g. a deadline title,
// then the name of the topic it was posted in), or null.
export function courseFor(...texts) {
  for (const text of texts) {
    if (!text) continue;
    const hit = matchers.find((m) => m.re.test(text));
    if (hit) return hit.course;
  }
  return null;
}

const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

// Score of one part (0-100). Empty items count as `ungraded`.
function partScore(part, value, ungraded) {
  if (!part.count) return value ?? ungraded;
  const items = Array.from({ length: part.count }, (_, i) => value?.[i] ?? ungraded);
  if (part.best) items.sort((a, b) => b - a).splice(part.best);
  return avg(items);
}

// Course total out of 100 for a given final exam score.
export function courseTotal(course, values = {}, final, ungraded = 100) {
  let total = (final * course.finalWeight) / 100;
  for (const part of course.parts) {
    if (part.bonus) continue;
    total += (partScore(part, values[part.key], ungraded) * part.weight) / 100;
  }
  if (course.formula === "gt") {
    const midterm = values.midterm ?? ungraded;
    const bonus = values.bonus ?? 0;
    total += Math.min(100, (midterm / 3 + (2 * final) / 3) * (1 + bonus / 100)) * 0.3;
  }
  return total;
}

// Lowest final (rounded up to 0.01) that reaches `target`; 0 if any final
// does, null if even 100 doesn't. courseTotal is increasing in the final.
export function finalNeeded(course, values, target, ungraded = 100) {
  const total = (f) => courseTotal(course, values, f, ungraded);
  if (total(0) >= target) return 0;
  if (total(100) < target) return null;
  let lo = 0, hi = 100;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (total(mid) >= target) hi = mid;
    else lo = mid;
  }
  let f = Math.ceil(hi * 100 - 1e-9) / 100;
  if (total(f) < target) f = Math.min(100, f + 0.01);
  return f;
}

// Credit-weighted GPA from { courseId: total }.
export function gpa(totals) {
  let points = 0, credits = 0;
  for (const c of COURSES) {
    if (totals[c.id] === undefined) continue;
    points += letterFor(totals[c.id]).points * c.credits;
    credits += c.credits;
  }
  return credits ? points / credits : null;
}

export { GRADES, letterFor };

// Finals planner: the lowest final exam scores that reach a GPA of `target`
// in these courses, with their scores so far (`valuesOf(course)`). It tries
// every letter grade in every course (F is never planned) and keeps the plan
// whose hardest final is lowest, then the one with the lowest finals in all.
// A course that can't be passed even with 100 counts as F. null when even
// 100 on every final doesn't reach the target. picks: [{ course, letter,
// points, need }], need 0 when any score will do.
export function planFinals(courses, valuesOf, target, ungraded = 100) {
  if (!courses.length) return null;
  const options = courses.map((c) => {
    const ok = GRADES.filter((g) => g.letter !== "F")
      .map((g) => ({ letter: g.letter, points: g.points, need: finalNeeded(c, valuesOf(c), g.min, ungraded) }))
      .filter((o) => o.need !== null);
    return ok.length ? ok : [{ letter: "F", points: 0, need: null }];
  });
  const credits = courses.reduce((s, c) => s + c.credits, 0);
  const picks = [];
  let best = null;
  const EPS = 1e-9;
  (function walk(i, points, hardest, sum) {
    if (best && hardest > best.hardest + EPS) return; // can't beat it
    if (i === courses.length) {
      const gpa = points / credits;
      if (gpa + EPS < target) return;
      if (!best || hardest < best.hardest - EPS || (Math.abs(hardest - best.hardest) <= EPS && sum < best.sum - EPS)) {
        best = { hardest, sum, gpa, picks: [...picks] };
      }
      return;
    }
    for (const o of options[i]) {
      picks[i] = o;
      walk(i + 1, points + o.points * courses[i].credits, Math.max(hardest, o.need ?? 0), sum + (o.need ?? 0));
    }
  })(0, 0, 0, 0);
  return best && { gpa: best.gpa, hardest: best.hardest, picks: courses.map((course, i) => ({ course, ...best.picks[i] })) };
}
