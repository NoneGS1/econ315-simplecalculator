import { test } from "node:test";
import assert from "node:assert/strict";

import { compute, fmt, letterFor, requiredFinal, shortNeed, shortTotal } from "../public/calc.js";
import { COURSES, courseFor, courseTotal, finalNeeded, gpa, planFinals } from "../public/courses.js";

const course = (id) => COURSES.find((c) => c.id === id);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test("weights add up to 100 for every course", () => {
  for (const c of COURSES) {
    const sum = c.finalWeight + c.parts.reduce((s, p) => s + (p.weight ?? 0), 0) + (c.formula === "gt" ? 30 : 0);
    assert.equal(sum, 100, c.id);
  }
});

test("Game Theory matches the bot's formula", () => {
  for (const [m, f, b] of [[60, 70, 0], [72, 85, 10], [95, 97, 20]]) {
    close(courseTotal(course("gt"), { midterm: m, bonus: b }, f), compute(m, f, b).courseTotal);
  }
});

test("Programming 2: best 5 of 6 quizzes", () => {
  const c = course("cp2");
  // quizzes 100, 40, 80, 90, 70, 60 -> best five average 80 -> 24 points
  const v = { midterm: 70, quiz: [100, 40, 80, 90, 70, 60] };
  close(courseTotal(c, v, 0), 0.3 * 70 + 24);
  close(courseTotal(c, v, 50), 0.3 * 70 + 24 + 20);
  // ungraded quizzes count as 100 by default, or 0 if asked
  close(courseTotal(c, { midterm: 70, quiz: [80] }, 0), 21 + 30); // five 100s are the best five
  close(courseTotal(c, { midterm: 70, quiz: [80] }, 0, 0), 21 + 0.3 * 80 / 5);
});

test("Circular Economy and Econometrics", () => {
  close(courseTotal(course("ce"), { participation: 90, project: [80, 70, 100, 90], midterm: 60 }, 50),
    0.11 * 90 + 0.06 * (80 + 70 + 100 + 90) + 0.25 * 60 + 0.4 * 50);
  close(courseTotal(course("em"), { midterm: 50 }, 80), 0.4 * 50 + 0.6 * 80);
  close(courseTotal(course("mgt"), { midterm: 80, report: 70, participation: 100 }, 60), 24 + 14 + 10 + 24);
  assert.equal(COURSES.length, 5);
});

test("final needed", () => {
  // Econometrics, midterm 50: 20 + 0.6f >= 85 -> f = 108.33 (out of reach); >= 65 -> 75
  assert.equal(finalNeeded(course("em"), { midterm: 50 }, 85), null);
  assert.equal(finalNeeded(course("em"), { midterm: 50 }, 65), 75);
  assert.equal(finalNeeded(course("em"), { midterm: 100 }, 40), 0);
  const f = finalNeeded(course("cp2"), { midterm: 70, quiz: [100, 40, 80, 90, 70, 60] }, 85);
  assert.equal(f, 100); // 45 + 0.4f >= 85
});

test("final needed: a round score that is exactly enough isn't 0.01 more, in the app or the bot", () => {
  assert.equal(finalNeeded(course("gt"), { midterm: 78 }, 75), 73);
  assert.equal(requiredFinal(78, 0, 75).final, 73);
  // Game Theory without a bonus is 40% midterm + 60% final: every whole-number
  // midterm and grade where the final needed is a whole number too.
  let checked = 0;
  for (let midterm = 0; midterm <= 100; midterm++) {
    for (const min of Object.values(GRADE_MIN)) {
      const need = (10 * min - 4 * midterm) / 6;
      if (!Number.isInteger(need) || need <= 0 || need > 100) continue;
      assert.equal(finalNeeded(course("gt"), { midterm }, min), need, `midterm ${midterm}, ${min}+`);
      assert.equal(requiredFinal(midterm, 0, min).final, need, `/need, midterm ${midterm}, ${min}+`);
      checked++;
    }
  }
  assert.ok(checked > 150);
  // Any other is still rounded up: 78.333… needs 78.34.
  assert.equal(finalNeeded(course("gt"), { midterm: 70 }, 75), 78.34);
  assert.equal(requiredFinal(70, 0, 75).final, 78.34);
});

test("a total that is exactly a grade's minimum gets that grade", () => {
  // 26.4 + 19.8 + 38.8 = 85, which adds up to 84.99999999999999 on a computer.
  const total = courseTotal(course("cp2"), { midterm: 88, quiz: [82, 51, 40, 68, 86, 43] }, 97);
  assert.equal(letterFor(total).letter, "A");
  assert.equal(gpa({ cp2: total }), 4);
  assert.equal(letterFor(84.9999).letter, "B+"); // really lower
});

test("credit-weighted GPA", () => {
  // A (4.0) in an 8-credit course, B (3.0) in a 6-credit one
  close(gpa({ cp2: 86, em: 70 }), (4 * 8 + 3 * 6) / 14);
  assert.equal(gpa({}), null);
});

test("which course a topic or deadline title is about", () => {
  const id = (...texts) => courseFor(...texts)?.id ?? null;
  assert.equal(id("Game Theory"), "gt");
  assert.equal(id("GT problem set 9"), "gt");
  assert.equal(id("Programming 2 — Quiz 6"), "cp2");
  assert.equal(id("Circular Economy group project 4"), "ce");
  assert.equal(id("Principles of Management report"), "mgt");
  assert.equal(id("Econometrics final exam"), "em");
  assert.equal(id("HW3", "Game Theory"), "gt"); // title says nothing, topic does
  assert.equal(id("Econometrics PS5", "Game Theory"), "em"); // the title wins
  for (const none of ["Midterm review", "GTX 4090", "CPU", "General", "", null]) assert.equal(id(none), null, none);
});

test("planFinals: the lowest finals that reach a target GPA", () => {
  const values = {
    gt: { midterm: 70, bonus: 5 }, cp2: { midterm: 75, quiz: [80, 90, 70, 85, 95, 60] }, ce: { participation: 90, project: [80, 85, 90, 75], midterm: 65 },
    mgt: { midterm: 72, report: 80, participation: 90 }, em: { midterm: 60 },
  };
  const valuesOf = (c) => values[c.id];
  const total = (c, final) => courseTotal(c, values[c.id], final);
  for (const target of [2.5, 3, 3.5, 3.75, 3.9]) {
    const plan = planFinals(COURSES, valuesOf, target);
    assert.ok(plan, `target ${target}`);
    assert.ok(plan.gpa >= target - 1e-9);
    // Each final reaches its letter, and the GPA of those letters is the plan's.
    const totals = {};
    for (const p of plan.picks) {
      assert.equal(p.need, finalNeeded(p.course, values[p.course.id], GRADE_MIN[p.letter]));
      totals[p.course.id] = total(p.course, p.need);
      assert.ok(totals[p.course.id] >= GRADE_MIN[p.letter] - 1e-6, `${p.course.id} ${p.letter}`);
    }
    assert.ok(Math.abs(gpa(totals) - plan.gpa) < 1e-9 || gpa(totals) >= plan.gpa);
    assert.equal(plan.hardest, Math.max(...plan.picks.map((p) => p.need)));
    // No plan has a lower hardest final.
    const lower = plan.hardest - 0.5;
    const capped = COURSES.map((c) => {
      const best = ["A+", "A", "B+", "B", "C+", "C", "D"].find((l) => { const n = finalNeeded(c, values[c.id], GRADE_MIN[l]); return n !== null && n <= lower; });
      return best ? POINTS[best] * c.credits : 0;
    });
    const credits = COURSES.reduce((s, c) => s + c.credits, 0);
    assert.ok(capped.reduce((a, b) => a + b, 0) / credits < target, `target ${target}: a lower plan exists`);
  }
  // Higher targets need harder finals.
  assert.ok(planFinals(COURSES, valuesOf, 3.75).hardest > planFinals(COURSES, valuesOf, 3).hardest);
  assert.equal(planFinals(COURSES, valuesOf, 4), null); // 100 on every final gives 3.91
  // Out of reach even with 100 everywhere.
  assert.equal(planFinals(COURSES, () => ({ midterm: 0, quiz: [0, 0, 0, 0, 0, 0], project: [0, 0, 0, 0], participation: 0, report: 0, bonus: 0 }), 4.5), null);
  assert.equal(planFinals([], valuesOf, 3), null);
});

test("planFinals: other subjects and finished courses count as they stand", () => {
  const valuesOf = () => ({ midterm: 70 });
  const [gt, em] = ["gt", "em"].map((id) => COURSES.find((c) => c.id === id));
  const credits = gt.credits + em.credits;
  // Nothing else: the same plan as without it.
  assert.deepEqual(planFinals([gt, em], valuesOf, 3.5, 100, { points: 0, credits: 0 }), planFinals([gt, em], valuesOf, 3.5));
  // An A+ in as many credits: the two courses only need a 2.5 for a GPA of 3.5.
  const up = planFinals([gt, em], valuesOf, 3.5, 100, { points: 4.5 * credits, credits });
  const alone = planFinals([gt, em], valuesOf, 2.5);
  assert.deepEqual(up.picks, alone.picks);
  assert.ok(Math.abs(up.gpa - (4.5 + alone.gpa) / 2) < 1e-9);
  // A fail in as many credits: even an A+ in both gives 2.25.
  assert.equal(planFinals([gt, em], valuesOf, 2.5, 100, { points: 0, credits }), null);
  assert.ok(planFinals([gt, em], valuesOf, 2, 100, { points: 0, credits }).gpa >= 2);
});
const GRADE_MIN = { "A+": 93, A: 85, "B+": 75, B: 65, "C+": 60, C: 50, D: 40 };
const POINTS = { "A+": 4.5, A: 4, "B+": 3.5, B: 3, "C+": 2.75, C: 2.5, D: 2 };

test("short numbers never promise a grade that isn't there", () => {
  assert.equal(shortTotal(78.48), "78.5");
  assert.equal(shortTotal(88.7), "88.7");
  assert.equal(shortTotal(75), "75");
  // Still a B and still a B+: not "75" and "85".
  assert.equal(shortTotal(74.96), "74.9");
  assert.equal(shortTotal(84.99), "84.9");
  assert.equal(shortTotal(74.99999999999999), "75"); // 75 on paper
  for (let t = 0; t <= 10000; t++) {
    assert.equal(letterFor(+shortTotal(t / 100)), letterFor(t / 100), fmt(t / 100));
  }
  // The whole score shown is always enough, and one point less never is.
  assert.equal(shortNeed(85.52), "86");
  assert.equal(shortNeed(73), "73");
  for (const c of COURSES) {
    const v = { midterm: 71 };
    for (const min of [40, 50, 60, 65, 75, 85, 93]) {
      const need = finalNeeded(c, v, min);
      if (!need) continue;
      assert.ok(courseTotal(c, v, +shortNeed(need)) >= min - 1e-9, `${c.id} ${min}`);
      assert.ok(courseTotal(c, v, +shortNeed(need) - 1) < min - 1e-9, `${c.id} ${min}`);
    }
  }
});
