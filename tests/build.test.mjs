import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const run = (data, out) => spawnSync(process.execPath, ["scripts/build.mjs", "--data", data, "--out", out], { encoding: "utf8" });

test("builds the real data", () => {
  const out = mkdtempSync(join(tmpdir(), "beans-"));
  const r = run("data", out);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(out, "index.html")));
  assert.ok(existsSync(join(out, "assets", "bean-spinner.svg")));
  const b = JSON.parse(readFileSync(join(out, "data", "beans.json"), "utf8"));
  assert.equal(b.version, 1);
  assert.equal(b.owner, "spxrogers");
  assert.equal(b.cans.length, 5);
  assert.equal(b.ratings.length, 5);
  assert.ok(b.ratings.every((x) => x.by === "spxrogers"));
  assert.deepEqual(b.weights, { flavor: 3, seasoning: 2, texture: 2, finish: 2, doctor: 1 });
  const lines = readFileSync(join(out, "data", "submissions.jsonl"), "utf8").trimEnd().split("\n");
  assert.equal(lines.length, 5);
  assert.ok(lines.every((l) => JSON.parse(l).by === "spxrogers"));
});

test("invalid data fails the build", () => {
  const out = mkdtempSync(join(tmpdir(), "beans-"));
  const r = run("tests/fixtures/bad-data", out);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /flavor/);
});

test("blocked logins are dropped from beans.json and submissions.jsonl", () => {
  const out = mkdtempSync(join(tmpdir(), "beans-"));
  const r = run("tests/fixtures/blocked-data", out);
  assert.equal(r.status, 0, r.stderr);
  const b = JSON.parse(readFileSync(join(out, "data", "beans.json"), "utf8"));
  assert.deepEqual(b.ratings.map((x) => x.by), ["ann"]);
  const subs = readFileSync(join(out, "data", "submissions.jsonl"), "utf8").trimEnd().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(subs.map((x) => x.by), ["ann"]);
});

test("refuses an --out that is the repo root, the data dir or an ancestor", () => {
  for (const out of [".", "data", "..", "/"]) {
    const r = run("data", out);
    assert.equal(r.status, 1, `out=${out}`);
    assert.match(r.stderr, /Refusing/);
  }
});

test("owner login from the environment is lowercased", () => {
  const out = mkdtempSync(join(tmpdir(), "beans-"));
  const r = spawnSync(process.execPath, ["scripts/build.mjs", "--data", "data", "--out", out], { encoding: "utf8", env: { ...process.env, OWNER_LOGIN: "SpxRogers" } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(readFileSync(join(out, "data", "beans.json"), "utf8")).owner, "spxrogers");
});
