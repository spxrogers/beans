import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createFakeGitHub } from "./fake-github.mjs";
import { createGitHub } from "../lib/github.mjs";
import { submit, pendingStatus } from "../lib/submit.mjs";
import { createHandler } from "../api/index.mjs";
import { signSession } from "../lib/session.mjs";
import { runCheck, attributeLogin } from "../.github/scripts/validate-pr.mjs";

const ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
// Files under `dir`, keyed as `as/...` (the repo path the fake GitHub serves them at).
function readTree(dir, as = dir) {
  const out = {};
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    if (e.isDirectory()) Object.assign(out, readTree(`${dir}/${e.name}`, `${as}/${e.name}`));
    else out[`${as}/${e.name}`] = fs.readFileSync(path.join(ROOT, dir, e.name), "utf8");
  }
  return out;
}
// The repo as it was at launch, served as data/. Not the live data/: real ratings land
// there with real timestamps, after this file's fixed clock (T0).
const SEED = readTree("tests/fixtures/launch-data", "data");
const SPX = "data/ratings/spxrogers.jsonl";
const BF = "data/ratings/beanfriend.jsonl";
const BOT = "refried-index[bot]";
const REPO = "o/r";
const SITE = "https://beans.example.com";
const SECRET = "s".repeat(40);
const T0 = Date.parse("2026-12-09T12:00:00Z");
const USERS = {
  spxrogers: "2011-04-01T00:00:00Z",
  beanfriend: "2020-02-02T00:00:00Z",
  ann: "2019-03-03T00:00:00Z",
  newbie: "2026-12-07T00:00:00Z",
};
const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" });
const line = (o) => JSON.stringify(o) + "\n";

function setup(extraSeed = {}, opts = {}) {
  let t = T0;
  const now = () => new Date(t);
  const tick = (seconds) => { t += seconds * 1000; };
  const fake = createFakeGitHub({ ...SEED, ...extraSeed }, { botLogin: BOT, repo: REPO, users: USERS, ...opts });
  const client = createGitHub({ appId: "1", privateKey: PEM, repo: REPO, fetch: fake.fetch, now });
  const sleeps = []; // ms the code asked to wait; tests don't really wait
  const sleep = async (ms) => { sleeps.push(ms); };
  const run = (login, change) =>
    submit({ ...client, repo: REPO, base: "main", login, owner: "spxrogers", botLogin: BOT, now: now(), change, sleep });
  const pending = (login) => pendingStatus({ gh: client.gh, repo: REPO, login, botLogin: BOT });
  const env = {
    GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: PEM, GITHUB_CLIENT_ID: "cid", GITHUB_CLIENT_SECRET: "csec",
    SESSION_SECRET: SECRET, OWNER_LOGIN: "spxrogers", DATA_REPO: REPO, DATA_BRANCH: "main",
    SITE_ORIGIN: SITE, BOT_LOGIN: BOT,
  };
  const handler = createHandler({ env, fetch: fake.fetch, now });
  const call = (login, method, urlPath, body, { origin = SITE, type = "application/json" } = {}) => {
    const headers = { origin, "content-type": type };
    if (login) headers.cookie = `ri_session=${signSession({ login, exp: T0 / 1000 + 86400 * 30 }, SECRET)}`;
    const init = { method, headers };
    if (body !== undefined) init.body = typeof body === "string" ? body : JSON.stringify(body);
    return handler.fetch(new Request(SITE + urlPath, init));
  };
  return { state: fake.state, fetch: fake.fetch, run, pending, call, tick, now, sleeps };
}

// What the validate check (Task 6) decides, using its real runCheck: merge-base..head
// paths and status (as git name-status gives them), main's current file as before,
// the PR head's file as after.
function checkPr(state, number, now) {
  const files = state.prDiff(number).map((d) => ({
    path: d.path,
    status: d.base === undefined ? "added" : d.head === undefined ? "removed" : "modified",
    before: d.main ?? null,
    after: d.head ?? null,
    mode: d.head === undefined ? null : "100644",
  }));
  const pr = state.pull(number);
  const main = Object.entries(state.tree("main"));
  const canIds = main.map(([p]) => /^data\/cans\/([^/]+)\.json$/.exec(p)?.[1]).filter(Boolean);
  const ratingFiles = new Map(main.flatMap(([p, text]) => {
    const m = /^data\/ratings\/([^/]+)\.jsonl$/.exec(p);
    return m ? [[m[1], text]] : [];
  }));
  const { login } = attributeLogin({ pr, botLogin: BOT });
  return runCheck({
    pr, repo: REPO, files, now, botLogin: BOT, owner: "spxrogers",
    mainState: { canIds, blocked: JSON.parse(state.file("main", "data/blocked.json")), ratingFiles },
    accountCreatedAt: USERS[login] ? new Date(USERS[login]) : null,
  });
}
function assertCheckPasses(state, number, now) {
  const r = checkPr(state, number, now);
  assert.deepEqual([r.state, r.description, r.enableAutoMerge], ["success", "data ok, merging", false], r.summary);
}

test("rate an existing can opens one PR on rating/spxrogers/…, appends one line, enables auto-merge", async () => {
  const { state, run, now } = setup();
  const r = await run("spxrogers", { type: "rate", can: "ortega", s: { flavor: 4, seasoning: 3 }, notes: "better the second time" });

  assert.equal(state.prs.length, 1);
  const pr = state.prs[0];
  assert.equal(pr.head.ref, "rating/spxrogers/2026-12-09T120000Z");
  assert.equal(pr.base.ref, "main");
  assert.equal(pr.user.login, BOT);
  assert.equal(pr.title, "@spxrogers rates Ortega Fat Free Refried Beans: 3.60");
  assert.equal(pr.body, "Submitted on the Refried Index by @spxrogers.\n\nRated-by: spxrogers");
  assert.equal(pr.auto_merge?.merge_method, "squash");

  const entry = { ts: "2026-12-09T12:00:00Z", can: "ortega", s: { flavor: 4, seasoning: 3 }, notes: "better the second time" };
  assert.deepEqual(r, { entry, pr: { number: pr.number, url: pr.html_url } });
  assert.equal(state.file(pr.head.ref, SPX), SEED[SPX] + line(entry));
  assert.deepEqual(state.prDiff(pr.number).map((d) => d.path), [SPX]);
  assert.equal(state.file("main", SPX), SEED[SPX], "main untouched until merge");
  assertCheckPasses(state, pr.number, now());

  state.setStatus(pr.head.sha, { context: "validate", state: "success", description: "data ok, merging" });
  assert.equal(pr.merged, true, "auto-merge fires once validate passes");
  assert.equal(state.file("main", SPX), SEED[SPX] + line(entry));
});

test("second and third submissions append to the same open PR in order", async () => {
  const { state, run, now } = setup();
  const a = await run("spxrogers", { type: "rate", can: "ortega", s: { flavor: 4 } });
  const b = await run("spxrogers", { type: "rate", can: "amys-trad", s: { texture: 2.5 }, notes: "still gummy" });
  const c = await run("spxrogers", { type: "rate", can: "heb-charro", s: {}, notes: "still fantastic" });

  assert.equal(state.prs.length, 1);
  const pr = state.prs[0];
  for (const r of [a, b, c]) assert.deepEqual(r.pr, { number: pr.number, url: pr.html_url });
  // Same wall-clock second: each ts is bumped one second past the previous line.
  assert.deepEqual([a, b, c].map((r) => r.entry.ts), ["2026-12-09T12:00:00Z", "2026-12-09T12:00:01Z", "2026-12-09T12:00:02Z"]);
  assert.equal(state.file(pr.head.ref, SPX), SEED[SPX] + line(a.entry) + line(b.entry) + line(c.entry));
  assert.deepEqual(state.commitsOn(pr.number).map((x) => x.message), [
    "@spxrogers rates Ortega Fat Free Refried Beans: 4.00",
    "@spxrogers rates Amy's Organic Traditional Refried Beans: 2.50",
    "@spxrogers adds notes on H-E-B Texas Style Refried Charro Beans",
  ]);
  assert.equal(pr.title, "@spxrogers rates Ortega Fat Free Refried Beans: 4.00");
  assertCheckPasses(state, pr.number, now());
  assert.deepEqual([...state.branches.keys()].sort(), ["main", "rating/spxrogers/2026-12-09T120000Z"]);
});

test("new can creates data/cans/<slug>.json with addedBy and the rating points to it", async () => {
  const { state, run, now } = setup();
  const r = await run("beanfriend", {
    type: "rate", newCan: { brand: "La Costeña", product: "Refried Pinto Beans", beanType: "Pinto", addedBy: "spxrogers", id: "x" },
    s: { flavor: 4, finish: 3 },
  });
  const id = "la-coste-a-refried-pinto-beans";
  assert.equal(r.canId, id);
  assert.equal(r.entry.can, id);
  const pr = state.prs[0];
  assert.equal(pr.head.ref, "rating/beanfriend/2026-12-09T120000Z");
  const can = JSON.parse(state.file(pr.head.ref, `data/cans/${id}.json`));
  assert.deepEqual(can, {
    id, brand: "La Costeña", product: "Refried Pinto Beans", beanType: "Pinto",
    addedBy: "beanfriend", addedAt: "2026-12-09T12:00:00Z",
  });
  assert.equal(state.file(pr.head.ref, BF), line(r.entry));
  assert.deepEqual(state.commitsOn(pr.number).map((x) => x.path), [`data/cans/${id}.json`, BF], "can file first");
  assert.equal(pr.title, "@beanfriend rates La Costeña Refried Pinto Beans: 3.60");
  assertCheckPasses(state, pr.number, now());
});

test("stuck PR (validate failure) is closed with a comment and valid lines are carried to a fresh PR", async () => {
  const { state, run, tick, now } = setup();
  const a = await run("beanfriend", { type: "rate", can: "ortega", s: { flavor: 2 } });
  tick(6 * 86400);
  const b = await run("beanfriend", { type: "rate", can: "amys-trad", s: { flavor: 3 } });
  const first = state.prs[0];
  assert.equal(state.file(first.head.ref, BF), line(a.entry) + line(b.entry));
  state.setStatus(first.head.sha, { context: "validate", state: "failure", description: "data/ratings/beanfriend.jsonl line 1: ts is more than 7 days old" });

  tick(2 * 86400); // line a is now 8 days old; line b is 2 days old
  const c = await run("beanfriend", { type: "rate", can: "heb-charro", s: { flavor: 5 } });

  assert.equal(state.prs.length, 2);
  const fresh = state.prs[1];
  assert.equal(first.state, "closed");
  assert.equal(first.merged, false);
  assert.equal(first.comments.length, 1);
  assert.match(first.comments[0].body, /ts is more than 7 days old/);
  assert.match(first.comments[0].body, new RegExp(`#${fresh.number}\\b`));

  assert.equal(fresh.state, "open");
  assert.equal(fresh.head.ref, `rating/beanfriend/${c.entry.ts.replaceAll(":", "")}`);
  assert.equal(c.entry.ts, "2026-12-17T12:00:00Z");
  assert.deepEqual(c.pr, { number: fresh.number, url: fresh.html_url });
  assert.equal(state.file(fresh.head.ref, BF), line(b.entry) + line(c.entry), "a dropped, b carried, c appended");
  assert.equal(fresh.auto_merge?.merge_method, "squash");
  assertCheckPasses(state, fresh.number, now());
});

test("stuck PR with a can id that now exists re-points to the existing can", async () => {
  const { state, run, now } = setup();
  const newCan = { brand: "La Costeña", product: "Refried Pinto Beans" };
  const a = await run("beanfriend", { type: "rate", newCan, s: { flavor: 4 } });
  const id = a.canId;
  const first = state.prs[0];

  // Ann added the same can a moment earlier, and her PR merged first.
  const annCan = JSON.stringify({ id, brand: "La Costeña", product: "Refried Pinto Beans", addedBy: "ann", addedAt: "2026-12-09T11:59:00Z" }, null, 2) + "\n";
  state.commit("main", `data/cans/${id}.json`, annCan, "ann adds La Costeña");
  state.commit("main", "data/ratings/ann.jsonl", line({ ts: "2026-12-09T11:59:00Z", can: id, s: { flavor: 3 } }), "ann rates");
  assert.equal(state.pull(first.number).mergeable, false, "add/add conflict on the can file");
  const stale = checkPr(state, first.number, now());
  assert.equal(stale.state, "failure");
  assert.match(stale.description, /^"data\/cans\/la-coste-a-.*": added by this PR but main already has it$/);

  const b = await run("beanfriend", { type: "rate", can: "heb-charro", s: { flavor: 5 } });
  assert.equal(first.state, "closed");
  const fresh = state.prs[1];
  assert.deepEqual(state.prDiff(fresh.number).map((d) => d.path), [BF], "the duplicate can file is dropped");
  assert.equal(state.file(fresh.head.ref, `data/cans/${id}.json`), annCan);
  assert.equal(state.file(fresh.head.ref, BF), line(a.entry) + line(b.entry));
  assert.equal(JSON.parse(state.file(fresh.head.ref, BF).split("\n")[0]).can, id);
  assertCheckPasses(state, fresh.number, now());
  assert.equal(state.pull(fresh.number).mergeable, true);
});

test("retrying a stuck newCan rates the carried can instead of minting a -2 duplicate", async () => {
  const { state, run, tick, now } = setup();
  const a = await run("beanfriend", { type: "rate", newCan: { brand: "La Costeña", product: "Refried Pinto Beans" }, s: { flavor: 4 } });
  const id = a.canId;
  const first = state.prs[0];
  state.setStatus(first.head.sha, { context: "validate", state: "failure", description: "something went sideways" });

  tick(60);
  // The page's Retry resends the same newCan body (case and spacing may drift).
  const b = await run("beanfriend", { type: "rate", newCan: { brand: " la costeña ", product: "Refried  Pinto Beans" }, s: { flavor: 4 } });

  assert.equal(first.state, "closed");
  const fresh = state.prs[1];
  assert.equal(b.entry.can, id);
  assert.equal(b.canId, id);
  const cans = state.prDiff(fresh.number).map((d) => d.path).filter((p) => p.startsWith("data/cans/"));
  assert.deepEqual(cans, [`data/cans/${id}.json`], "exactly one can file, no -2 copy");
  assert.equal(JSON.parse(state.file(fresh.head.ref, `data/cans/${id}.json`)).brand, "La Costeña", "the carried file is kept as it was");
  // Same scores, notes and tasted as the carried line: not appended twice; the carried ts comes back.
  assert.deepEqual(b.entry, a.entry);
  assert.equal(state.file(fresh.head.ref, BF), line(a.entry));
  assertCheckPasses(state, fresh.number, now());
});

test("retrying a stuck rating whose carried line is identical returns that line's ts and adds no duplicate", async () => {
  const { state, run, tick, now } = setup();
  const body = { type: "rate", can: "ortega", s: { flavor: 4, doctor: null }, notes: "pretty good", tasted: "2026-12-09" };
  const a = await run("beanfriend", body);
  const first = state.prs[0];
  state.setStatus(first.head.sha, { context: "validate", state: "failure", description: "something went sideways" });
  tick(90);
  const b = await run("beanfriend", body);
  assert.equal(first.state, "closed");
  const fresh = state.prs[1];
  assert.deepEqual(b.entry, a.entry, "the carried entry, ts included");
  assert.deepEqual(b.pr, { number: fresh.number, url: fresh.html_url });
  assert.equal(state.file(fresh.head.ref, BF), line(a.entry));
  assertCheckPasses(state, fresh.number, now());

  // The page clears a pending entry once beans.json has a line by, can and ts >= its ts.
  state.setStatus(fresh.head.sha, { context: "validate", state: "success", description: "data ok, merging" });
  const merged = JSON.parse(state.file("main", BF).trim());
  assert.ok(merged.can === b.entry.can && merged.ts >= b.entry.ts);

  // Different content is a real new rating and is appended.
  tick(30);
  const c = await run("beanfriend", { ...body, notes: "pretty good, again" });
  assert.notEqual(c.entry.ts, a.entry.ts);
  assert.equal(state.file(state.prs[2].head.ref, BF), line(a.entry) + line(c.entry));
});

test("resending a rating already on the open PR (the page gave up waiting) adds no commit", async () => {
  const { state, run, tick } = setup();
  const body = { type: "rate", can: "ortega", s: { flavor: 4 } };
  const a = await run("beanfriend", body);
  const pr = state.prs[0];
  const commits = state.commitsOn(pr.number).length;
  tick(40);
  const b = await run("beanfriend", body);
  assert.deepEqual(b, { entry: a.entry, pr: { number: pr.number, url: pr.html_url } });
  assert.equal(state.commitsOn(pr.number).length, commits);
  assert.equal(state.file(pr.head.ref, BF), line(a.entry));
});

test("a newCan matching a can already on main rates that can and leaves its file alone", async () => {
  const { state, run, now } = setup();
  const before = state.file("main", "data/cans/ortega.json");
  const r = await run("beanfriend", { type: "rate", newCan: { brand: " ortega", product: "Fat  Free Refried BEANS", price: 9.99, addedBy: "beanfriend" }, s: { flavor: 3 } });
  assert.equal(r.entry.can, "ortega");
  assert.equal(r.canId, "ortega");
  const pr = state.prs[0];
  assert.deepEqual(state.prDiff(pr.number).map((d) => d.path), [BF], "no can file added or changed");
  assert.equal(state.file(pr.head.ref, "data/cans/ortega.json"), before);
  assert.equal(pr.title, "@beanfriend rates Ortega Fat Free Refried Beans: 3.00");
  assertCheckPasses(state, pr.number, now());
});

test("when auto-merge can't be enabled the rating still saves: 201, autoMerge false, and the next write enables it", async () => {
  const { state, call, now } = setup();
  state.allowAutoMerge = false; // Steven's pause valve: "Allow auto-merge" turned off
  const r = await call("beanfriend", "POST", "/api/ratings", { can: "ortega", s: { flavor: 4 } });
  assert.equal(r.status, 201);
  const body = await r.json();
  assert.equal(state.prs.length, 1);
  const pr = state.prs[0];
  assert.equal(pr.state, "open");
  assert.equal(pr.auto_merge, null);
  assert.equal(body.autoMerge, false);
  assert.deepEqual(body.pr, { number: pr.number, url: pr.html_url });
  assert.equal(body.entry.can, "ortega");
  assertCheckPasses(state, pr.number, now());

  state.allowAutoMerge = true;
  const r2 = await call("beanfriend", "POST", "/api/ratings", { can: "amys-trad", s: { flavor: 2 } });
  assert.equal(r2.status, 201);
  const body2 = await r2.json();
  assert.equal(body2.autoMerge, undefined);
  assert.equal(state.prs.length, 1, "added to the same PR");
  assert.equal(pr.auto_merge?.merge_method, "squash", "the next submission turned auto-merge on");
});

test("resuming merging: a rating added to a green waiting PR turns auto-merge on even while GitHub still sees the old clean state", async () => {
  const { state, run, sleeps } = setup({}, { mergeStateLag: 1 });
  state.allowAutoMerge = false;
  const first = await run("beanfriend", { type: "rate", can: "ortega", s: { flavor: 4 } });
  assert.equal(first.autoMerge, false);
  const pr = state.prs[0];
  state.setStatus(pr.head.sha, { context: "validate", state: "success" }); // green, waiting

  state.allowAutoMerge = true;
  const second = await run("beanfriend", { type: "rate", can: "amys-trad", s: { flavor: 2 } });
  assert.equal(state.prs.length, 1, "added to the same PR");
  assert.equal(second.autoMerge, undefined, "the write reports auto-merge as on");
  assert.equal(pr.auto_merge?.merge_method, "squash");
  assert.ok(sleeps.length >= 1 && sleeps.reduce((a, b) => a + b, 0) <= 5000, `waits briefly, got ${sleeps}`);

  state.setStatus(pr.head.sha, { context: "validate", state: "success" });
  assert.equal(pr.merged, true, "merges once validate passes on the new head");
});

test("auto-merge retries stop after a few tries and the write still saves with autoMerge false", async () => {
  const { state, run, sleeps } = setup({}, { mergeStateLag: 99 });
  state.allowAutoMerge = false;
  await run("beanfriend", { type: "rate", can: "ortega", s: { flavor: 4 } });
  const pr = state.prs[0];
  state.setStatus(pr.head.sha, { context: "validate", state: "success" });
  state.allowAutoMerge = true;
  const r = await run("beanfriend", { type: "rate", can: "amys-trad", s: { flavor: 2 } });
  assert.equal(r.autoMerge, false);
  assert.equal(pr.state, "open");
  assert.ok(sleeps.length >= 1 && sleeps.length <= 5, `bounded retries, got ${sleeps.length}`);
});

test("saving facts or weights that change nothing is a 400 unchanged, with no branch or PR", async () => {
  const { state, call } = setup();
  const ortega = JSON.parse(SEED["data/cans/ortega.json"]);
  const { id: _i, addedBy: _b, addedAt: _a, ...facts } = ortega;
  const same = await call("spxrogers", "PUT", "/api/cans/ortega", { facts: { ...facts, brand: "Ortega" } });
  assert.equal(same.status, 400);
  assert.deepEqual(await same.json(), { error: "unchanged", details: ["Nothing changed."] });
  const official = JSON.parse(SEED["data/weights.json"]);
  const w = await call("spxrogers", "PUT", "/api/weights", official);
  assert.equal(w.status, 400);
  assert.deepEqual(await w.json(), { error: "unchanged", details: ["Nothing changed."] });
  assert.deepEqual([...state.branches.keys()], ["main"]);
  assert.equal(state.prs.length, 0);
});

test("weights moved back to main's values on the open PR: the revert is committed and the now-empty PR is closed", async () => {
  const { state, call } = setup();
  const official = JSON.parse(SEED["data/weights.json"]);
  const changed = await call("spxrogers", "PUT", "/api/weights", { ...official, doctor: 0 });
  assert.equal(changed.status, 201);
  const pr = state.prs[0];
  const back = await call("spxrogers", "PUT", "/api/weights", official);
  assert.equal(back.status, 201);
  const body = await back.json();
  assert.equal(body.closed, true);
  assert.equal(pr.state, "closed");
  assert.equal(pr.merged, false);
  assert.equal(state.file(pr.head.ref, "data/weights.json"), SEED["data/weights.json"]);
  assert.match(pr.comments[0].body, /nothing left to change/i);
  // Saving the same weights again is now a no-op against main.
  const again = await call("spxrogers", "PUT", "/api/weights", official);
  assert.equal(again.status, 400);
});

test("weights moved back while the open PR holds other owner edits: the revert is committed and the PR stays open", async () => {
  const lines = [{ ts: "2026-12-05T10:00:00Z", can: "ortega", s: { flavor: 1 }, notes: "spam" }];
  const { state, call, now } = setup({ [BF]: lines.map(line).join("") });
  const official = JSON.parse(SEED["data/weights.json"]);
  for (const [method, p, body] of [
    ["PUT", "/api/cans/ortega", { facts: { store: "H-E-B" } }],
    ["POST", "/api/moderate", { action: "block", who: "spammer" }],
    ["POST", "/api/moderate", { action: "remove", who: "beanfriend", ts: "2026-12-05T10:00:00Z" }],
    ["PUT", "/api/weights", { ...official, doctor: 0 }],
  ]) assert.equal((await call("spxrogers", method, p, body)).status, 201, p);
  const pr = state.prs[0];
  const back = await call("spxrogers", "PUT", "/api/weights", official);
  assert.equal(back.status, 201);
  const body = await back.json();
  assert.equal(body.closed, undefined);
  assert.deepEqual(body.pr, { number: pr.number, url: pr.html_url });
  assert.equal(pr.state, "open");
  assert.equal(state.prs.length, 1);
  assert.deepEqual(state.prDiff(pr.number).map((d) => d.path), ["data/blocked.json", "data/cans/ortega.json", BF], "weights reverted, the rest still pending");
  assert.equal(state.file(pr.head.ref, "data/weights.json"), SEED["data/weights.json"]);
  assert.equal(JSON.parse(state.file(pr.head.ref, "data/cans/ortega.json")).store, "H-E-B");
  assertCheckPasses(state, pr.number, now());
});

test("a file GitHub won't inline (over 1 MB, encoding none) fails the write instead of reading as empty", async () => {
  const lines = [{ ts: "2026-12-05T10:00:00Z", can: "ortega", s: { flavor: 2 } }];
  const { state, call } = setup({ [BF]: lines.map(line).join("") }, { largePaths: [BF] });
  const r = await call("beanfriend", "POST", "/api/ratings", { can: "amys-trad", s: { flavor: 3 } });
  assert.equal(r.status, 502);
  assert.deepEqual(await r.json(), { error: "github" });
  assert.deepEqual([...state.branches.keys()], ["main"]);
  assert.equal(state.prs.length, 0);
});

test("a second newCan with a different product still gets its own id", async () => {
  const { state, run, now } = setup();
  const newCan = { brand: "La Costeña", product: "Refried Pinto Beans" };
  const a = await run("beanfriend", { type: "rate", newCan, s: { flavor: 4 } });
  const b = await run("beanfriend", { type: "rate", newCan: { brand: "La Costeña", product: "Refried Black Beans" }, s: { flavor: 3 } });
  assert.notEqual(b.canId, a.canId, "a different product is a different can");
  assertCheckPasses(state, state.prs[0].number, now());
});

test("the validate check fails an open PR whose file main has since deleted", async () => {
  const { state, run, now } = setup();
  await run("spxrogers", { type: "rate", can: "ortega", s: { flavor: 4 } });
  const pr = state.prs[0];
  assertCheckPasses(state, pr.number, now());
  state.commit("main", SPX, null, "drop the ratings file");
  const r = checkPr(state, pr.number, now());
  assert.equal(r.state, "failure");
  assert.equal(r.description, '"data/ratings/spxrogers.jsonl": changed by this PR but main no longer has it');
});

test("invalid payload (flavor 3.25) returns 400 and creates no branch", async () => {
  const { state, call } = setup();
  const r = await call("beanfriend", "POST", "/api/ratings", { can: "ortega", s: { flavor: 3.25 } });
  assert.equal(r.status, 400);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const body = await r.json();
  assert.equal(body.error, "invalid");
  assert.ok(body.details.some((d) => d.includes("flavor must be 1–5 in steps of 0.5")), body.details.join("; "));
  assert.deepEqual([...state.branches.keys()], ["main"]);
  assert.equal(state.prs.length, 0);
});

test("non-owner editCan / weights / remove / block returns 403", async () => {
  const { state, call } = setup();
  const weights = { flavor: 1, seasoning: 1, texture: 1, finish: 1, doctor: 1 };
  for (const [method, p, body] of [
    ["PUT", "/api/cans/ortega", { facts: { price: 1 } }],
    ["PUT", "/api/weights", weights],
    ["POST", "/api/moderate", { action: "remove", who: "spxrogers", ts: "2026-12-08T18:00:00Z" }],
    ["POST", "/api/moderate", { action: "block", who: "spxrogers" }],
  ]) {
    const r = await call("beanfriend", method, p, body);
    assert.equal(r.status, 403, p);
    assert.deepEqual(await r.json(), { error: "owner-only" });
  }
  assert.deepEqual([...state.branches.keys()], ["main"]);
});

test("owner remove drops every line that person has for the can, so no older rating comes back", async () => {
  const lines = [
    { ts: "2026-12-05T10:00:00Z", can: "ortega", s: { flavor: 2 } },
    { ts: "2026-12-05T10:30:00Z", can: "amys-trad", s: { flavor: 3 } },
    { ts: "2026-12-05T11:00:00Z", can: "ortega", s: { flavor: 1 }, notes: "spam spam spam" },
    { ts: "2026-12-05T12:00:00Z", can: "heb-charro", s: { flavor: 4 } },
  ];
  const { state, call, now } = setup({ [BF]: lines.map(line).join("") });
  // The page shows (and removes by) the newest line; the older ortega line must not be promoted.
  const r = await call("spxrogers", "POST", "/api/moderate", { action: "remove", who: "BeanFriend", ts: "2026-12-05T11:00:00Z" });
  assert.equal(r.status, 201);
  const pr = state.prs[0];
  assert.equal(pr.head.ref, "rating/spxrogers/2026-12-09T120000Z");
  assert.equal(pr.title, "Remove @beanfriend's rating of Ortega Fat Free Refried Beans (2 lines)");
  const after = state.file(pr.head.ref, BF);
  assert.equal(after, line(lines[1]) + line(lines[3]), "other cans untouched, in order");
  assert.ok(!after.split("\n").some((l) => l && JSON.parse(l).can === "ortega"), "no ortega lines left");
  assert.deepEqual(state.prDiff(pr.number).map((d) => d.path), [BF]);
  assertCheckPasses(state, pr.number, now());

  const missing = await call("spxrogers", "POST", "/api/moderate", { action: "remove", who: "beanfriend", ts: "2026-12-05T11:00:00Z" });
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "not-found" });
});

test("owner remove of a person's only can leaves their file empty and still passes the check", async () => {
  const lines = [
    { ts: "2026-12-05T10:00:00Z", can: "ortega", s: { flavor: 2 } },
    { ts: "2026-12-05T11:00:00Z", can: "ortega", s: { flavor: 1 } },
  ];
  const { state, call, now } = setup({ [BF]: lines.map(line).join("") });
  const r = await call("spxrogers", "POST", "/api/moderate", { action: "remove", who: "beanfriend", ts: "2026-12-05T10:00:00Z" });
  assert.equal(r.status, 201);
  const pr = state.prs[0];
  assert.equal(state.file(pr.head.ref, BF), "");
  assertCheckPasses(state, pr.number, now());
});

test("cross-origin POST returns 403; text/plain body returns 415", async () => {
  const { state, call } = setup();
  const body = { can: "ortega", s: { flavor: 4 } };
  const evil = await call("beanfriend", "POST", "/api/ratings", body, { origin: "https://evil.example" });
  assert.equal(evil.status, 403);
  assert.deepEqual(await evil.json(), { error: "origin" });
  const plain = await call("beanfriend", "POST", "/api/ratings", JSON.stringify(body), { type: "text/plain" });
  assert.equal(plain.status, 415);
  const anon = await call(null, "POST", "/api/ratings", body);
  assert.equal(anon.status, 401);
  assert.deepEqual(await anon.json(), { error: "signin" });
  assert.deepEqual([...state.branches.keys()], ["main"]);
});

test("pendingStatus reports failed with the validate description when the status is failure", async () => {
  const { state, run, pending, call } = setup();
  await run("beanfriend", { type: "rate", can: "ortega", s: { flavor: 2 } });
  const pr = state.prs[0];
  const description = "data/ratings/beanfriend.jsonl line 1: unknown can \"nope\"";
  state.setStatus(pr.head.sha, { context: "validate", state: "failure", description });
  const want = { state: "failed", pr: { number: pr.number, url: pr.html_url }, reason: description };
  assert.deepEqual(await pending("beanfriend"), want);

  const r = await call("beanfriend", "GET", "/api/ratings/pending", undefined, { origin: null, type: null });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), want);
});

test("pendingStatus goes none → pending → merged", async () => {
  const { state, run, pending } = setup();
  assert.deepEqual(await pending("beanfriend"), { state: "none" });
  await run("beanfriend", { type: "rate", can: "ortega", s: { flavor: 2 } });
  const pr = state.prs[0];
  const ref = { number: pr.number, url: pr.html_url };
  assert.deepEqual(await pending("beanfriend"), { state: "pending", pr: ref });
  state.setStatus(pr.head.sha, { context: "validate", state: "success", description: "data ok, merging" });
  assert.deepEqual(await pending("beanfriend"), { state: "merged", pr: ref });
  assert.deepEqual(await pending("spxrogers"), { state: "none" });
});

test("a login blocked after sign-in, or a too-new account, is refused on write", async () => {
  const { state, call } = setup({ "data/blocked.json": '["beanfriend"]\n' });
  const blocked = await call("beanfriend", "POST", "/api/ratings", { can: "ortega", s: { flavor: 4 } });
  assert.equal(blocked.status, 400);
  assert.ok((await blocked.json()).details.includes("beanfriend is blocked"));
  const young = await call("newbie", "POST", "/api/ratings", { can: "ortega", s: { flavor: 4 } });
  assert.equal(young.status, 400);
  assert.ok((await young.json()).details.includes("GitHub account must be at least 7 days old"));
  assert.deepEqual([...state.branches.keys()], ["main"]);
});

test("owner edits a can, sets weights and blocks a login, all collected in one PR", async () => {
  const { state, call, now } = setup();
  const edit = await call("spxrogers", "PUT", "/api/cans/ortega", { facts: { price: 2.49, store: "H-E-B" } });
  assert.equal(edit.status, 201);
  const weights = await call("spxrogers", "PUT", "/api/weights", { doctor: 0, flavor: 3, seasoning: 2, texture: 2, finish: 2 });
  assert.equal(weights.status, 201);
  const block = await call("spxrogers", "POST", "/api/moderate", { action: "block", who: "Spammer" });
  assert.equal(block.status, 201);

  assert.equal(state.prs.length, 1);
  const pr = state.prs[0];
  assert.equal(pr.title, "Edit can ortega");
  assert.deepEqual(state.commitsOn(pr.number).map((x) => x.message), ["Edit can ortega", "Set weights 3/2/2/2/0", "Block @spammer"]);
  const ortega = JSON.parse(state.file(pr.head.ref, "data/cans/ortega.json"));
  assert.deepEqual(ortega, { ...JSON.parse(SEED["data/cans/ortega.json"]), price: 2.49, store: "H-E-B" });
  assert.equal(state.file(pr.head.ref, "data/weights.json"), '{"flavor":3,"seasoning":2,"texture":2,"finish":2,"doctor":0}\n');
  assert.deepEqual(JSON.parse(state.file(pr.head.ref, "data/blocked.json")), ["spammer"]);
  assertCheckPasses(state, pr.number, now());

  const badWeights = await call("spxrogers", "PUT", "/api/weights", { flavor: 9, seasoning: 2, texture: 2, finish: 2, doctor: 1 });
  assert.equal(badWeights.status, 400);
  const noCan = await call("spxrogers", "PUT", "/api/cans/no-such-can", { facts: { price: 1 } });
  assert.equal(noCan.status, 404);
});

test("retract appends a retraction for a can you rated, and refuses one you didn't", async () => {
  const { state, run, call } = setup();
  const r = await run("spxrogers", { type: "retract", can: "ortega" });
  assert.deepEqual(r.entry, { ts: "2026-12-09T12:00:00Z", can: "ortega", retract: true });
  assert.equal(state.prs[0].title, "@spxrogers retracts Ortega Fat Free Refried Beans");
  const again = await call("spxrogers", "POST", "/api/ratings/retract", { can: "ortega" });
  assert.equal(again.status, 400, "already retracted on the open PR");
  const never = await call("beanfriend", "POST", "/api/ratings/retract", { can: "ortega" });
  assert.equal(never.status, 400);
});

test("a PR that is already clean is squash-merged directly", async () => {
  const { state, run } = setup({}, { requiredContexts: [] });
  const r = await run("spxrogers", { type: "rate", can: "ortega", s: { flavor: 4 } });
  const pr = state.prs[0];
  assert.equal(pr.merged, true);
  assert.equal(pr.auto_merge, null);
  assert.equal(state.file("main", SPX), SEED[SPX] + line(r.entry));
});

test("if the open PR merges while a rating is being added, the rating goes to a fresh PR", async () => {
  const { state, run, tick } = setup();
  const a = await run("spxrogers", { type: "rate", can: "ortega", s: { flavor: 4 } });
  const first = state.prs[0];
  tick(30);
  let fired = false;
  state.intercept = (method, p) => {
    if (!fired && method === "PUT" && p.includes("/contents/")) {
      fired = true;
      state.setStatus(first.head.sha, { context: "validate", state: "success", description: "data ok, merging" });
    }
  };
  const b = await run("spxrogers", { type: "rate", can: "amys-trad", s: { flavor: 3 } });
  assert.equal(first.merged, true);
  assert.equal(state.prs.length, 2);
  const fresh = state.prs[1];
  assert.deepEqual(b.pr, { number: fresh.number, url: fresh.html_url });
  assert.equal(state.file(fresh.head.ref, SPX), SEED[SPX] + line(a.entry) + line(b.entry));
  assert.deepEqual(state.prDiff(fresh.number).map((d) => d.path), [SPX]);
});

test("fake GitHub rejects endpoints it does not model", async () => {
  const { fetch } = setup();
  await assert.rejects(fetch("https://api.github.com/repos/o/r/pulls/1/files", { method: "GET", headers: {} }), /fake GitHub: unexpected GET/);
});

test("if the open PR merges and its branch is deleted before the write, the rating goes to a fresh PR", async () => {
  const { state, run, tick } = setup({}, { deleteBranchOnMerge: true });
  const a = await run("spxrogers", { type: "rate", can: "ortega", s: { flavor: 4 } });
  const first = state.prs[0];
  tick(30);
  let fired = false;
  state.intercept = (method, p) => {
    if (!fired && method === "GET" && p.endsWith("/status")) {
      fired = true; // merges right after inspectPr read the PR as open
      state.setStatus(first.head.sha, { context: "validate", state: "success", description: "data ok, merging" });
    }
  };
  const b = await run("spxrogers", { type: "rate", can: "amys-trad", s: { flavor: 3 } });
  assert.ok(fired);
  assert.equal(first.merged, true);
  assert.equal(state.branches.has(first.head.ref), false, "head branch deleted on merge");
  assert.equal(state.prs.length, 2);
  const fresh = state.prs[1];
  assert.deepEqual(b.pr, { number: fresh.number, url: fresh.html_url });
  assert.equal(state.file(fresh.head.ref, SPX), SEED[SPX] + line(a.entry) + line(b.entry));
  assert.deepEqual(state.prDiff(fresh.number).map((d) => d.path), [SPX]);
});

test("carry-over does not bring back a line the owner removed on main while the PR was stuck", async () => {
  const old = [
    { ts: "2026-12-07T10:00:00Z", can: "ortega", s: { flavor: 2 } },
    { ts: "2026-12-08T10:00:00Z", can: "amys-trad", s: { flavor: 1 }, notes: "spam spam spam" },
  ];
  const { state, run, now } = setup({ [BF]: old.map(line).join("") });
  const a = await run("beanfriend", { type: "rate", can: "heb-charro", s: { flavor: 4 } });
  const first = state.prs[0];
  assert.equal(state.file(first.head.ref, BF), line(old[0]) + line(old[1]) + line(a.entry));

  state.commit("main", BF, line(old[0]), "Remove @beanfriend's 2026-12-08T10:00:00Z entry (#99)");
  assert.equal(state.pull(first.number).mergeable, false);

  const b = await run("beanfriend", { type: "rate", can: "ortega", s: { flavor: 3 } });
  assert.equal(first.state, "closed");
  const fresh = state.prs[1];
  assert.equal(state.file(fresh.head.ref, BF), line(old[0]) + line(a.entry) + line(b.entry), "the removed line stays removed");
  assertCheckPasses(state, fresh.number, now());
});
