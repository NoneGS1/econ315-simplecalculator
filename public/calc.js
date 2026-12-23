// Grade math for the ECON315 game theory course.
//
//   component    = min(100, (1/3 * midterm + 2/3 * final) * (1 + bonus / 100))
//   course total = 30% midterm + 40% final + 30% component
//
// Midterm and final are out of 100; bonus is a percentage (10 -> x1.10).

export const PASS = 40; // D
const CAP = 100;

// Letter grades by course total (cumulative grade), from the course syllabus.
export const GRADES = [
  { letter: "A+", min: 93, points: 4.5 },
  { letter: "A", min: 85, points: 4.0 },
  { letter: "B+", min: 75, points: 3.5 },
  { letter: "B", min: 65, points: 3.0 },
  { letter: "C+", min: 60, points: 2.75 },
  { letter: "C", min: 50, points: 2.5 },
  { letter: "D", min: 40, points: 2.0 },
  { letter: "F", min: 0, points: 0 },
];

// Totals are sums of fractions that a computer can't always hold exactly: one
// that is 75 on paper can come out as 74.99999999999999. Being short by less
// than this still counts as reaching a grade. (Marks have two decimals, so a
// total that is really lower is always short by more.)
const ROUNDING = 1e-9;
const reaches = (total, min) => total >= min - ROUNDING;

export const letterFor = (total) => GRADES.find((g) => reaches(total, g.min));

export const findGrade = (text) =>
  GRADES.find((g) => g.letter !== "F" && g.letter === text.trim().toUpperCase().replace(/\s+/g, ""));

export class InputError extends Error {}

export const fmt = (x) => String(Number(x.toFixed(2)));

// Shorter numbers, for lists. A total to one decimal: "78.5". It's never rounded
// up to another grade's minimum: 74.96 is "74.9", as it's still a B.
export function shortTotal(total) {
  const near = Math.round(total * 10) / 10;
  return fmt(letterFor(near) === letterFor(total) ? near : Math.floor(total * 10) / 10);
}
// The final a grade needs, as a whole score that is always enough: 85.52 is "86".
export const shortNeed = (need) => String(Math.ceil(need));

function check(name, v, max = 100) {
  if (!(v >= 0 && v <= max)) throw new InputError(`${name} must be between 0 and ${max} (you wrote ${fmt(v)}).`);
}

export function compute(midterm, final, bonus = 0) {
  check("Midterm", midterm);
  check("Final", final);
  check("Bonus", bonus);
  const weighted = midterm / 3 + (2 * final) / 3;
  const multiplier = 1 + bonus / 100;
  const boosted = weighted * multiplier;
  const component = Math.min(CAP, boosted);
  const componentPoints = component * 0.3;
  return {
    midterm, final, bonus, weighted, multiplier, boosted, component, componentPoints,
    capped: boosted > CAP,
    courseTotal: midterm * 0.3 + final * 0.4 + componentPoints,
  };
}

// The lowest final exam score, in steps of 0.01, whose total reaches `target`:
// 0 if any score does, null if even 100 doesn't. `total` gives the total for a
// final, and must not go down as the final goes up.
export function lowestFinal(total, target) {
  if (reaches(total(0), target)) return 0;
  if (!reaches(total(100), target)) return null;
  let lo = 0, hi = 10000; // hundredths: lo isn't enough, hi is
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (reaches(total(mid / 100), target)) hi = mid;
    else lo = mid;
  }
  return hi / 100;
}

// The lowest final that gives a course total >= target (see lowestFinal):
// { final }, with { atZero } when it's 0, or { final: null, best } if even 100
// is not enough.
export function requiredFinal(midterm, bonus = 0, target = PASS) {
  check("Midterm", midterm);
  check("Bonus", bonus);
  check("Target", target);
  const total = (f) => compute(midterm, f, bonus).courseTotal;
  const final = lowestFinal(total, target);
  if (final === 0) return { final, atZero: total(0) };
  if (final === null) return { final, best: total(100) };
  return { final };
}

const NUMBER = /^[+-]?(\d+([.,]\d*)?|[.,]\d+)%?$/;

// Parse between `min` and `max` numbers ("72,5 85 10%" -> [72.5, 85, 10]).
export function parseNumbers(text, min, max, usage) {
  const parts = text.replace(/;/g, " ").trim().split(/\s+/).filter(Boolean);
  if (parts.length < min || parts.length > max) throw new InputError(usage);
  return parts.map((p) => {
    if (!NUMBER.test(p)) throw new InputError(`"${p}" is not a number.\n\n${usage}`);
    return parseFloat(p.replace(/%$/, "").replace(",", "."));
  });
}
