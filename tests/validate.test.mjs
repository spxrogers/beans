import { test } from "node:test";
import assert from "node:assert/strict";
import { validateLine, validateCan, validateWeights, validateDataset, validateChange } from "../lib/validate.mjs";
import { CATS, DEFAULT_WEIGHTS, LIMITS } from "../lib/schema.mjs";

const OK_LINE = { ts: "2026-12-09T01:04:22Z", can: "heb-charro", s: { flavor: 3.5 } };
const with_ = (o) => ({ ...OK_LINE, ...o });
const fails = (obj, re) => {
  const e = validateLine(obj);
  assert.ok(e.length > 0, "expected errors");
  if (re) assert.match(e.join("\n"), re);
};

test("schema exports", () => {
  assert.deepEqual([...CATS], ["flavor", "seasoning", "texture", "finish", "doctor"]);
  assert.deepEqual({ ...DEFAULT_WEIGHTS }, { flavor: 3, seasoning: 2, texture: 2, finish: 2, doctor: 1 });
  assert.equal(LIMITS.linesPerPr, 20);
});

test("line: valid cases", () => {
  assert.deepEqual(validateLine(OK_LINE), []);
  assert.deepEqual(validateLine(with_({ s: {}, notes: "just a note" })), []);
  assert.deepEqual(validateLine({ ts: OK_LINE.ts, can: "heb-charro", retract: true }), []);
  assert.deepEqual(validateLine(with_({ tasted: "2026-12-08", notes: "x" })), []);
});

test("line: score rules", () => {
  fails(with_({ s: { flavor: 3.25 } }), /flavor must be 1–5 in steps of 0.5/);
  fails(with_({ s: { flavor: 0.5 } }));
  fails(with_({ s: { flavor: 6 } }));
  fails(with_({ s: { flavor: "4" } }));
  fails(with_({ s: { flavor: null } }));
  fails(with_({ s: { gluten: 3 } }), /unknown category/);
  assert.deepEqual(validateLine(with_({ s: { flavor: 1, doctor: 5 } })), []);
});

test("line: unknown keys, notes, empty s", () => {
  fails(with_({ x: 1 }), /unknown field "x"/);
  fails(with_({ notes: "a".repeat(501) }), /500/);
  assert.deepEqual(validateLine(with_({ notes: "a".repeat(500) })), []);
  fails(with_({ s: {} }));
  fails(with_({ s: {}, notes: "" }));
  fails(with_({ tasted: "2026-02-30" }), /tasted/);
  fails(null);
  fails([]);
});

test("line: retract rules", () => {
  fails({ ts: OK_LINE.ts, can: "heb-charro", retract: true, s: { flavor: 3 } }, /retract/);
  fails({ ts: OK_LINE.ts, can: "heb-charro", retract: true, notes: "x" }, /retract/);
  fails({ ts: OK_LINE.ts, can: "heb-charro", retract: false });
});

test("line: ts and can format", () => {
  fails(with_({ ts: "2026-12-09T01:04:22" }), /ts/);
  fails(with_({ ts: "2026-12-09T01:04:22.000Z" }), /ts/);
  fails(with_({ ts: "2026-13-09T01:04:22Z" }), /ts/);
  fails(with_({ can: "Bad Id" }), /can/);
  fails({ can: "heb-charro", s: { flavor: 3 } }, /ts/);
});

const OK_CAN = { id: "heb-charro", brand: "H-E-B", product: "Charro", beanType: "Pinto", fatType: "Vegetable oil", sodium: 630, serving: 130, ingredients: 9, netWt: 15.4, price: "", store: "HEB", addedBy: "bob", addedAt: "2026-12-09T01:00:00Z" };

test("can validation", () => {
  assert.deepEqual(validateCan(OK_CAN, { id: "heb-charro" }), []);
  const { brand, ...noBrand } = OK_CAN;
  assert.ok(validateCan(noBrand, { id: "heb-charro" }).length);
  assert.ok(validateCan({ ...OK_CAN, beanType: "Kidney" }, { id: "heb-charro" }).length);
  assert.match(validateCan(OK_CAN, { id: "other" }).join(), /filename id/);
  assert.ok(validateCan({ ...OK_CAN, sodium: -1 }, { id: "heb-charro" }).length);
  assert.ok(validateCan({ ...OK_CAN, extra: 1 }, { id: "heb-charro" }).length);
  assert.ok(validateCan({ ...OK_CAN, brand: "x".repeat(61) }, { id: "heb-charro" }).length);
  assert.ok(validateCan({ ...OK_CAN, addedBy: "Bob" }, { id: "heb-charro" }).length);
});

test("weights validation", () => {
  assert.deepEqual(validateWeights({ flavor: 3, seasoning: 2, texture: 2, finish: 2, doctor: 1 }), []);
  assert.ok(validateWeights({ flavor: 2.5, seasoning: 2, texture: 2, finish: 2, doctor: 1 }).length);
  assert.ok(validateWeights({ flavor: 6, seasoning: 2, texture: 2, finish: 2, doctor: 1 }).length);
  assert.ok(validateWeights({ flavor: 3, seasoning: 2, texture: 2, finish: 2 }).length);
});

const L = (ts, can = "heb-charro") => JSON.stringify({ ts, can, s: { flavor: 3 } }) + "\n";
const dataset = (ratingFiles) => ({
  cans: new Map([["heb-charro", OK_CAN]]),
  ratingFiles,
  weights: { ...DEFAULT_WEIGHTS },
  blocked: [],
});

test("dataset: ordering, unknown cans", () => {
  assert.deepEqual(validateDataset(dataset(new Map([["bob", L("2026-12-09T01:00:00Z") + L("2026-12-09T01:00:01Z")]]))), []);
  const same = validateDataset(dataset(new Map([["bob", L("2026-12-09T01:00:00Z") + L("2026-12-09T01:00:00Z")]])));
  assert.match(same.join(), /data\/ratings\/bob.jsonl line 2: ts must be later/);
  assert.ok(validateDataset(dataset(new Map([["bob", L("2026-12-09T01:00:05Z") + L("2026-12-09T01:00:01Z")]]))).length);
  assert.match(validateDataset(dataset(new Map([["bob", L("2026-12-09T01:00:00Z", "nope")]]))).join(), /unknown can "nope"/);
  assert.ok(validateDataset(dataset(new Map([["Bob", ""]]))).length);
  assert.ok(validateDataset(dataset(new Map([["bob", "{bad}\n"]]))).length);
  assert.ok(validateDataset({ ...dataset(new Map()), blocked: ["Bad Login"] }).length);
});

// ---- validateChange ----
const NOW = new Date("2026-12-09T12:00:00Z");
const OLD = new Date("2026-01-01T00:00:00Z");
const T1 = "2026-12-09T11:00:00Z";
const T2 = "2026-12-09T11:30:00Z";

function ctx(files, over = {}) {
  return { files, login: "bob", owner: "spxrogers", now: NOW, canIds: new Set(["heb-charro", "amys"]), blocked: new Set(), accountCreatedAt: OLD, ...over };
}
const ratings = (login, before, after, status = before === null ? "added" : "modified") => ({ path: `data/ratings/${login}.jsonl`, status, before, after });
const canFile = (id, obj) => ({ path: `data/cans/${id}.json`, status: "added", before: null, after: JSON.stringify({ ...OK_CAN, id, ...obj }) });
const check = (c) => validateChange(c);
const bad = (c, re) => {
  const r = check(c);
  assert.equal(r.ok, false, "expected failure");
  assert.equal(r.kind, "data");
  if (re) assert.match(r.errors.join("\n"), re);
  return r;
};

test("append one valid line passes as data", () => {
  const r = check(ctx([ratings("bob", L("2026-12-08T10:00:00Z"), L("2026-12-08T10:00:00Z") + L(T1))]));
  assert.equal(r.ok, true, r.errors.join());
  assert.equal(r.kind, "data");
  assert.equal(r.newLines.length, 1);
  assert.equal(r.newLines[0].ts, T1);
  const first = check(ctx([ratings("bob", null, L(T1))]));
  assert.equal(first.ok, true, first.errors.join());
});

test("edit an existing line fails (not append-only)", () => {
  bad(ctx([ratings("bob", L(T1), L(T1).replace("3", "4") + L(T2))]), /append-only/);
});

test("delete a line fails for non-owner, passes for owner", () => {
  const before = L(T1) + L(T2);
  bad(ctx([ratings("bob", before, L(T1))]), /append-only/);
  const r = check(ctx([ratings("bob", before, L(T1))], { login: "spxrogers" }));
  assert.equal(r.ok, true, r.errors.join());
});

test("touching another login's ratings file fails", () => {
  bad(ctx([ratings("alice", null, L(T1))]), /only bob may change/);
});

test("two ratings files in one PR fails", () => {
  bad(ctx([ratings("bob", null, L(T1)), ratings("alice", null, L(T1))]), /exactly one ratings file/);
});

test("new can added with matching addedBy passes; existing id fails; addedBy mismatch fails", () => {
  const rate = ratings("bob", null, L(T1, "new-can"));
  const r = check(ctx([rate, canFile("new-can", { addedBy: "bob" })]));
  assert.equal(r.ok, true, r.errors.join());
  assert.equal(r.newCans.length, 1);
  assert.equal(r.newCans[0].id, "new-can");
  bad(ctx([ratings("bob", null, L(T1)), canFile("amys", { addedBy: "bob" })]), /already exists/);
  bad(ctx([rate, canFile("new-can", { addedBy: "alice" })]), /addedBy must be bob/);
  bad(ctx([ratings("bob", null, L(T1, "ghost"))]), /unknown can/);
});

test("non-owner modifying data/cans, weights.json or blocked.json fails", () => {
  const rate = ratings("bob", null, L(T1));
  bad(ctx([rate, { path: "data/cans/amys.json", status: "modified", before: "{}", after: JSON.stringify({ ...OK_CAN, id: "amys" }) }]), /owner/);
  bad(ctx([rate, { path: "data/weights.json", status: "modified", before: "{}", after: JSON.stringify(DEFAULT_WEIGHTS) }]), /only the owner/);
  bad(ctx([rate, { path: "data/blocked.json", status: "modified", before: "[]", after: "[]" }]), /only the owner/);
  const own = check(ctx([
    { path: "data/weights.json", status: "modified", before: "{}", after: JSON.stringify(DEFAULT_WEIGHTS) },
    { path: "data/blocked.json", status: "modified", before: "[]", after: '["troll"]' },
  ], { login: "spxrogers" }));
  assert.equal(own.ok, true, own.errors.join());
  bad(ctx([{ path: "data/weights.json", status: "modified", before: "{}", after: '{"flavor":9}' }], { login: "spxrogers" }), /weights/);
  bad(ctx([{ path: "data/blocked.json", status: "modified", before: "[]", after: '{"a":1}' }], { login: "spxrogers" }), /array/);
});

test("ts 6 minutes in the future fails; 8 days old fails; not after previous line fails", () => {
  bad(ctx([ratings("bob", null, L("2026-12-09T12:06:00Z"))]), /future/);
  assert.equal(check(ctx([ratings("bob", null, L("2026-12-09T12:04:59Z"))])).ok, true);
  bad(ctx([ratings("bob", null, L("2026-12-01T11:00:00Z"))]), /7 days/);
  bad(ctx([ratings("bob", L(T2), L(T2) + L(T1))]), /later than the previous/);
  bad(ctx([ratings("bob", L(T2), L(T2) + L(T2))]), /later than the previous/);
});

test("21 new lines fails; 6 new cans fails", () => {
  const lines = (n) => Array.from({ length: n }, (_, i) => L(`2026-12-09T11:${String(i).padStart(2, "0")}:00Z`)).join("");
  assert.equal(check(ctx([ratings("bob", null, lines(20))])).ok, true);
  bad(ctx([ratings("bob", null, lines(21))]), /at most 20/);
  const cans = (n) => Array.from({ length: n }, (_, i) => canFile(`can-${i}`, { addedBy: "bob" }));
  assert.equal(check(ctx([ratings("bob", null, L(T1)), ...cans(5)])).ok, true);
  bad(ctx([ratings("bob", null, L(T1)), ...cans(6)]), /at most 5/);
});

test("account 6 days old fails; owner with a 1-day-old account passes", () => {
  const f = [ratings("bob", null, L(T1))];
  bad(ctx(f, { accountCreatedAt: new Date("2026-12-03T12:00:01Z") }), /days old/);
  assert.equal(check(ctx(f, { accountCreatedAt: new Date("2026-12-02T12:00:00Z") })).ok, true);
  bad(ctx(f, { accountCreatedAt: null }), /account age/);
  const o = check(ctx([ratings("spxrogers", null, L(T1))], { login: "spxrogers", accountCreatedAt: new Date("2026-12-08T12:00:00Z") }));
  assert.equal(o.ok, true, o.errors.join());
});

test("blocked login fails", () => {
  bad(ctx([ratings("bob", null, L(T1))], { blocked: new Set(["bob"]) }), /blocked/);
});

test("any path outside data/ returns ok:true, kind:\"code\"", () => {
  const r = check(ctx([{ path: "index.html", status: "modified", before: "a", after: "b" }], { blocked: new Set(["bob"]), accountCreatedAt: null }));
  assert.deepEqual(r, { ok: true, kind: "code", errors: [], newLines: [], newCans: [] });
  assert.equal(check(ctx([ratings("bob", null, L(T1)), { path: "lib/x.mjs", status: "added", before: null, after: "" }])).kind, "code");
});

test("before not ending in newline fails", () => {
  const before = L(T1).trimEnd();
  bad(ctx([ratings("bob", before, before + "\n" + L(T2))]), /newline/);
});

test("hostile data paths are rejected", () => {
  bad(ctx([ratings("bob", null, L(T1)), { path: "data/../index.html", status: "modified", before: "a", after: "b" }]), /not a recognised/);
  bad(ctx([ratings("bob", null, L(T1)), { path: "data/other.txt", status: "added", before: null, after: "x" }]), /not a recognised/);
  bad(ctx([ratings("Bob", null, L(T1))], { login: "Bob" }));
});

test("owner PR must leave every touched file valid in full", () => {
  const o = (files) => ctx(files, { login: "spxrogers" });
  bad(o([ratings("bob", L(T2), L(T2) + L(T1))]), /later than the previous/);
  bad(o([{ path: "data/cans/amys.json", status: "modified", before: "{}", after: '{"id":"amys"}' }]), /brand is required/);
  const ok = check(o([{ path: "data/cans/amys.json", status: "modified", before: "{}", after: JSON.stringify({ ...OK_CAN, id: "amys" }) }]));
  assert.equal(ok.ok, true, ok.errors.join());
});

test("__proto__ keys are rejected in a line, in s and in a can file", () => {
  const line = JSON.parse(`{"ts":"${T1}","can":"heb-charro","s":{"flavor":3},"__proto__":{"x":1}}`);
  fails(line, /unknown field "__proto__"/);
  const s = JSON.parse(`{"ts":"${T1}","can":"heb-charro","s":{"__proto__":3,"flavor":3}}`);
  fails(s, /unknown category "__proto__"/);
  const can = JSON.parse(JSON.stringify(OK_CAN).replace("{", '{"__proto__":{"a":1},'));
  assert.match(validateCan(can, { id: "heb-charro" }).join(), /unknown field "__proto__"/);
});

test("invalid ctx.now fails closed", () => {
  const f = [ratings("bob", null, L(T1))];
  bad(ctx(f, { now: new Date("nope") }), /valid date/);
  bad(ctx(f, { now: "2026-12-09T12:00:00Z" }), /valid date/);
  bad(ctx(f, { now: undefined }), /valid date/);
});

test("error text is quoted, truncated and capped", () => {
  const evil = "a".repeat(200) + "\nINJECT";
  const e = validateLine(with_({ [evil]: 1 })).join();
  assert.ok(e.length < 100 && !e.includes("INJECT"));
  const r = bad(ctx([{ path: "data/" + evil, status: "renamed", before: null, after: "" }]));
  assert.ok(r.errors.join().length < 200);
  const many = Array.from({ length: 80 }, (_, i) => `{"ts":"2026-12-09T11:${String(i % 60).padStart(2, "0")}:00Z","can":"nope"}\n`).join("");
  const big = bad(ctx([ratings("bob", null, many)]));
  assert.equal(big.errors.length, 51);
  assert.match(big.errors[50], /^…and \d+ more$/);
});

test("unknown status, zero files and bad added files fail", () => {
  bad(ctx([{ path: "data/ratings/bob.jsonl", status: "renamed", before: null, after: L(T1) }]), /unknown status "renamed"/);
  bad(ctx([]), /no files/);
  bad(ctx([{ path: "data/ratings/bob.jsonl", status: "added", before: L(T1), after: L(T1) + L(T2) }]), /already has contents/);
});

test("removals: non-owner cannot; owner cannot remove weights/blocked or a referenced can", () => {
  const rate = ratings("bob", null, L(T1));
  bad(ctx([{ path: "data/ratings/bob.jsonl", status: "removed", before: L(T1), after: null }]), /cannot be removed/);
  bad(ctx([rate, { path: "data/cans/amys.json", status: "removed", before: "{}", after: null }]), /only be edited by the owner/);
  const own = (files, over) => ctx(files, { login: "spxrogers", ...over });
  bad(own([{ path: "data/weights.json", status: "removed", before: "{}", after: null }]), /cannot be removed/);
  bad(own([{ path: "data/blocked.json", status: "removed", before: "[]", after: null }]), /cannot be removed/);
  const rmCan = { path: "data/cans/amys.json", status: "removed", before: "{}", after: null };
  bad(own([rmCan, ratings("bob", null, L(T1, "amys"))]), /still has ratings/);
  bad(own([rmCan], { ratingFiles: new Map([["alice", L(T1, "amys")]]) }), /still has ratings/);
  const ok = check(own([rmCan], { ratingFiles: new Map([["alice", L(T1)]]) }));
  assert.equal(ok.ok, true, ok.errors.join());
});
