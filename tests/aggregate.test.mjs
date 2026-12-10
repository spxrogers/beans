import { test } from "node:test";
import assert from "node:assert/strict";
import { parseJsonl, latestPerPerson, weightedScore, communityScore, slugify } from "../lib/aggregate.mjs";
import { DEFAULT_WEIGHTS as W } from "../lib/schema.mjs";

const r2 = (n) => Math.round(n * 100) / 100;

test("weightedScore of the real cans", () => {
  assert.equal(r2(weightedScore({ flavor: 4, seasoning: 5, texture: 5, finish: 5 }, W)), 4.67);
  assert.equal(r2(weightedScore({ flavor: 3.5, seasoning: 4, texture: 5, finish: 4 }, W)), 4.06);
  assert.equal(r2(weightedScore({ flavor: 4, seasoning: 3, texture: 4, finish: 3, doctor: 4 }, W)), 3.6);
  assert.equal(r2(weightedScore({ flavor: 3, seasoning: 3, texture: 3, finish: 2, doctor: 3 }, W)), 2.8);
  assert.equal(r2(weightedScore({ flavor: 3, seasoning: 2, texture: 2, finish: 3, doctor: 4 }, W)), 2.7);
});

test("weightedScore of nothing is null", () => {
  assert.equal(weightedScore({}, W), null);
  assert.equal(weightedScore({ flavor: 4 }, { ...W, flavor: 0 }), null);
});

test("communityScore averages per-rater scores; note-only counts as a rater", () => {
  const a = { s: { flavor: 4, seasoning: 5, texture: 5, finish: 5 } };
  const b = { s: { flavor: 3, seasoning: 3, texture: 3, finish: 3, doctor: 3 } };
  const c = communityScore([a, b], W);
  assert.ok(Math.abs(c.score - 3.835) < 0.005);
  assert.equal(c.count, 2);
  const d = communityScore([a, b, { s: {}, notes: "hm" }], W);
  assert.ok(Math.abs(d.score - 3.835) < 0.005);
  assert.equal(d.count, 3);
  assert.deepEqual(communityScore([], W), { score: null, count: 0 });
});

const L = (can, ts, extra = {}) => ({ can, ts, s: { flavor: 3 }, ...extra });

test("latestPerPerson keeps the newer entry per (login, can)", () => {
  const m = new Map([["ann", [L("x", "2026-01-01T00:00:00Z"), L("y", "2026-01-02T00:00:00Z"), { ...L("x", "2026-01-03T00:00:00Z"), s: { flavor: 5 }, notes: "n", tasted: "2026-01-03" }]]]);
  const out = latestPerPerson(m, new Set());
  assert.equal(out.length, 2);
  const x = out.find((r) => r.can === "x");
  assert.deepEqual(x, { by: "ann", can: "x", ts: "2026-01-03T00:00:00Z", s: { flavor: 5 }, notes: "n", tasted: "2026-01-03" });
});

test("a retraction removes the rating; a later rating restores it", () => {
  const retract = (can, ts) => ({ can, ts, retract: true });
  const gone = latestPerPerson(new Map([["ann", [L("x", "2026-01-01T00:00:00Z"), retract("x", "2026-01-02T00:00:00Z")]]]), new Set());
  assert.deepEqual(gone, []);
  const back = latestPerPerson(new Map([["ann", [L("x", "2026-01-01T00:00:00Z"), retract("x", "2026-01-02T00:00:00Z"), L("x", "2026-01-03T00:00:00Z")]]]), new Set());
  assert.equal(back.length, 1);
  assert.equal(back[0].ts, "2026-01-03T00:00:00Z");
});

test("blocked logins are dropped", () => {
  const m = new Map([["ann", [L("x", "2026-01-01T00:00:00Z")]], ["bob", [L("x", "2026-01-01T00:00:00Z")]]]);
  assert.deepEqual(latestPerPerson(m, new Set(["bob"])).map((r) => r.by), ["ann"]);
});

test("parseJsonl skips blank lines", () => {
  assert.deepEqual(parseJsonl('{"a":1}\n\n{"b":2}\n'), [{ a: 1 }, { b: 2 }]);
  assert.deepEqual(parseJsonl(""), []);
});

test("slugify", () => {
  assert.equal(slugify("H-E-B", "Texas Style", new Set()), "h-e-b-texas-style");
  assert.equal(slugify("H-E-B", "Texas Style", new Set(["h-e-b-texas-style"])), "h-e-b-texas-style-2");
  assert.equal(slugify("H-E-B", "Texas Style", new Set(["h-e-b-texas-style", "h-e-b-texas-style-2"])), "h-e-b-texas-style-3");
  const long = slugify("A".repeat(40), "B".repeat(40), new Set());
  assert.ok(long.length <= 48);
  const taken = new Set([long]);
  const next = slugify("A".repeat(40), "B".repeat(40), taken);
  assert.ok(next.length <= 48 && next.endsWith("-2"));
});

test("same ts for the same (login, can): the later line wins", () => {
  const ts = "2026-01-01T00:00:00Z";
  const m = new Map([["ann", [{ ...L("x", ts), s: { flavor: 2 } }, { ...L("x", ts), s: { flavor: 5 } }]]]);
  assert.deepEqual(latestPerPerson(m, new Set()).map((r) => r.s.flavor), [5]);
  const m2 = new Map([["ann", [L("x", ts), { can: "x", ts, retract: true }]]]);
  assert.deepEqual(latestPerPerson(m2, new Set()), []);
});
