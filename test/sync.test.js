// Splitting the app's saved data into Telegram CloudStorage values and back.

import { test } from "node:test";
import assert from "node:assert/strict";

import { MAX_PARTS, checksum, joinState, metaKey, readMeta, splitState } from "../public/sync.js";

const state = (n, savedAt = 1700000000000, ch = "x") => ({ savedAt, courses: { gt: { values: { midterm: 50 }, final: 70 } }, pad: ch.repeat(n) });

test("small data is one part, then the meta", () => {
  const s = state(10);
  const items = splitState("k", JSON.stringify(s), s.savedAt);
  assert.deepEqual(items.map(([k]) => k), ["k-0", "k-n"]);
  assert.deepEqual(readMeta(items[1][1]), { n: 1, at: s.savedAt, h: checksum(JSON.stringify(s)) });
  assert.deepEqual(joinState("k", readMeta(items[1][1]), Object.fromEntries(items)), s);
});

test("large data is split under 4096 characters a value", () => {
  const s = state(9000);
  const items = splitState("k", JSON.stringify(s), s.savedAt);
  assert.equal(items.length, 4);
  assert.ok(items.every(([, v]) => v.length <= 4096));
  const values = Object.fromEntries(items);
  assert.deepEqual(joinState("k", readMeta(values[metaKey("k")]), values), s);
});

test("parts from different saves, or missing, are not used", () => {
  const a = state(9000, 1), b = state(9000, 2, "y");
  const va = Object.fromEntries(splitState("k", JSON.stringify(a), 1));
  const vb = Object.fromEntries(splitState("k", JSON.stringify(b), 2));
  assert.equal(joinState("k", readMeta(vb["k-n"]), { ...vb, "k-1": va["k-1"] }), null);
  assert.equal(joinState("k", readMeta(va["k-n"]), { ...va, "k-0": vb["k-0"] }), null);
  const { "k-2": _gone, ...missing } = va;
  assert.equal(joinState("k", readMeta(va["k-n"]), missing), null);
  for (const bad of [null, "", "{}", '{"n":0,"at":1,"h":"x"}', '{"n":1,"at":1}', `{"n":${MAX_PARTS + 1},"at":1}`, "nope"]) assert.equal(readMeta(bad), null, bad);
  assert.equal(splitState("k", "x".repeat(4000 * MAX_PARTS + 1), 1), null);
});
