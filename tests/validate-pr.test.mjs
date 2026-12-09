import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  runCheck, parseNameStatus, parseLsTree, attributeLogin, statusDescription, shaIsShared, gather, main,
} from "../.github/scripts/validate-pr.mjs";

const FIXTURES = new URL("./fixtures/prs/", import.meta.url).pathname;
const BOT = "refried-index[bot]";

function loadFixture(file) {
  const fx = JSON.parse(fs.readFileSync(path.join(FIXTURES, file), "utf8"));
  const { ratingFiles = {}, ...rest } = fx.mainState;
  return {
    fx,
    input: {
      pr: fx.pr,
      repo: fx.repo,
      files: fx.files,
      mainState: { ...rest, ratingFiles: new Map(Object.entries(ratingFiles)) },
      now: new Date(fx.now),
      botLogin: fx.botLogin,
      owner: fx.owner,
      accountCreatedAt: fx.accountCreatedAt === null ? null : new Date(fx.accountCreatedAt),
    },
  };
}

for (const file of fs.readdirSync(FIXTURES).filter((f) => f.endsWith(".json")).sort()) {
  const { fx, input } = loadFixture(file);
  test(fx.name, () => {
    const r = runCheck(input);
    assert.equal(r.state, fx.expect.state, r.summary);
    assert.equal(r.description, fx.expect.description);
    assert.equal(r.enableAutoMerge, fx.expect.enableAutoMerge);
    assert.equal(r.disableAutoMerge, fx.expect.disableAutoMerge ?? false);
    assert.ok(r.description.length <= 140);
    assert.equal(typeof r.summary, "string");
  });
}

test("description longer than 140 chars is cut on a code point and ends in …", () => {
  assert.equal(statusDescription("x".repeat(140)), "x".repeat(140));
  const cut = statusDescription("x".repeat(138) + "🫘🫘🫘");
  assert.ok(cut.length <= 140);
  assert.ok(cut.endsWith("…"));
  assert.doesNotMatch(cut, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/, "no lone high surrogate");
});

test("summary quotes nothing raw from the PR beyond validator errors", () => {
  const { input } = loadFixture("fork-appends-owner-file.json");
  input.pr = { ...input.pr, title: "<script>TITLE</script>", body: "BODY" };
  input.files = [{ ...input.files[0], path: "data/ratings/<img src=x>.jsonl" }];
  const r = runCheck(input);
  assert.equal(r.state, "failure");
  assert.doesNotMatch(r.summary, /TITLE|BODY|<img/);
});

// ---- attribution ------------------------------------------------------------

const repo = (full_name) => ({ full_name });
const pr = (login, ref, headRepo = "o/r") => ({ user: { login }, head: { ref, repo: headRepo && repo(headRepo) }, base: { repo: repo("o/r") } });

test("attributeLogin: bot PR takes the login from rating/<login>/", () => {
  assert.deepEqual(attributeLogin({ pr: pr(BOT, "rating/ann/2026-12-09T120000Z"), botLogin: BOT }), { login: "ann", isBot: true, error: null });
});

test("attributeLogin: bot PR from a fork, or with no head repo, fails", () => {
  assert.match(attributeLogin({ pr: pr(BOT, "rating/ann/x", "mallory/r"), botLogin: BOT }).error, /branch in this repository/);
  assert.match(attributeLogin({ pr: pr(BOT, "rating/ann/x", null), botLogin: BOT }).error, /branch in this repository/);
});

test("attributeLogin: bot PR with a branch that isn't rating/<login>/ fails", () => {
  for (const ref of ["rating/Ann/x", "rating/ann", "x/rating/ann/y", "rating//x"]) {
    assert.match(attributeLogin({ pr: pr(BOT, ref), botLogin: BOT }).error, /rating\/<login>/, ref);
  }
});

test("attributeLogin: anyone else is their own lowercased login, whatever the branch", () => {
  assert.deepEqual(attributeLogin({ pr: pr("BeanFriend", "rating/spxrogers/x", "beanfriend/r"), botLogin: BOT }), { login: "beanfriend", isBot: false, error: null });
  assert.deepEqual(attributeLogin({ pr: pr("ann", "rating/ann/x"), botLogin: "" }), { login: "ann", isBot: false, error: null });
});

// ---- shared head commits ---------------------------------------------------------

const prAt = (headRepo, ref) => ({ head: { ref, repo: { full_name: headRepo } }, base: { ref: "main", repo: { full_name: "o/r" } } });

test("shaIsShared: a fork PR at a bot branch's sha is skipped", () => {
  assert.equal(shaIsShared(["refs/remotes/origin/rating/bob/2026-12-09T110000Z"], prAt("mallory/r", "rating/bob/2026-12-09T110000Z")), true);
});

test("shaIsShared: a fork PR at a sha found only in the fork is posted", () => {
  assert.equal(shaIsShared([], prAt("beanfriend/r", "patch-1")), false);
});

test("shaIsShared: a same-repo bot PR whose sha is only on its own branch is posted", () => {
  assert.equal(shaIsShared(["refs/remotes/origin/rating/ann/x"], prAt("o/r", "rating/ann/x")), false);
});

test("shaIsShared: a fork PR at main's tip is skipped", () => {
  assert.equal(shaIsShared(["refs/remotes/origin/HEAD", "refs/remotes/origin/main"], prAt("mallory/r", "main")), true);
});

test("shaIsShared: a same-repo PR whose sha is also on another branch is skipped", () => {
  assert.equal(shaIsShared(["refs/remotes/origin/rating/ann/x", "refs/remotes/origin/rating/bob/y"], prAt("o/r", "rating/ann/x")), true);
  assert.equal(shaIsShared(["refs/remotes/origin/rating/bob/y"], { head: { ref: "rating/bob/y", repo: null }, base: { repo: { full_name: "o/r" } } }), true);
});

// ---- git output parsing -----------------------------------------------------

const z = (...parts) => Buffer.from(parts.map((p) => p + "\0").join(""));

test("parseNameStatus maps A/M/D and keeps paths with spaces, tabs and newlines", () => {
  assert.deepEqual(parseNameStatus(z("A", "data/cans/new can.json", "M", "a\nb\tc.md", "D", "old")), [
    { status: "added", path: "data/cans/new can.json" },
    { status: "modified", path: "a\nb\tc.md" },
    { status: "removed", path: "old" },
  ]);
  assert.deepEqual(parseNameStatus(Buffer.alloc(0)), []);
});

test("parseNameStatus keeps renames, copies and type changes as their raw code (so the check fails) without losing sync", () => {
  assert.deepEqual(parseNameStatus(z("R100", "a", "b", "C75", "c", "d", "T", "e", "U", "f", "X", "g", "M", "h")), [
    { status: "R100", path: "b" },
    { status: "C75", path: "d" },
    { status: "T", path: "e" },
    { status: "U", path: "f" },
    { status: "X", path: "g" },
    { status: "modified", path: "h" },
  ]);
});

test("parseNameStatus throws on malformed output", () => {
  assert.throws(() => parseNameStatus(Buffer.from("M\0")), /malformed/);
  assert.throws(() => parseNameStatus(Buffer.from("M\0a")), /malformed/);
  assert.throws(() => parseNameStatus(z("", "a")), /malformed/);
  assert.throws(() => parseNameStatus(z("R100", "a")), /malformed/);
});

test("parseLsTree reads mode, type and object id per path", () => {
  const oid = "b".repeat(40);
  const out = parseLsTree(z(`100644 blob ${oid}\tdata/a b.json`, `120000 blob ${oid}\tx\ny`, `160000 commit ${oid}\tsub`));
  assert.deepEqual([...out], [
    ["data/a b.json", { mode: "100644", type: "blob", oid }],
    ["x\ny", { mode: "120000", type: "blob", oid }],
    ["sub", { mode: "160000", type: "commit", oid }],
  ]);
  assert.throws(() => parseLsTree(z("garbage")), /malformed/);
});

// ---- real git: gather() and main() -------------------------------------------

const GIT_ENV = {
  ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
};
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: GIT_ENV, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
const write = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const L1 = '{"ts":"2026-12-01T10:00:00Z","can":"ortega","s":{"flavor":3}}\n';
const L2 = '{"ts":"2026-12-09T11:59:00Z","can":"ortega","s":{"flavor":4}}\n';
const L3 = '{"ts":"2026-12-09T11:59:30Z","can":"heb-charro","s":{"flavor":5}}\n';
const CAN = (id) => JSON.stringify({ id, brand: "B", product: "P", addedBy: "spxrogers", addedAt: "2026-08-13T14:30:00Z" }) + "\n";

const tmpRoots = [];
after(() => { for (const r of tmpRoots) fs.rmSync(r, { recursive: true, force: true }); });

// origin (bare) with main and refs/pull/1/head; a full clone of main to check from.
function makeRepos(prFiles, { mainAfterFork = {}, alsoBranches = [] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "validate-pr-"));
  tmpRoots.push(root);
  const origin = path.join(root, "origin.git");
  const work = path.join(root, "work");
  const checkout = path.join(root, "checkout");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "init", "-q", "-b", "main", work);
  write(work, "data/blocked.json", "[]\n");
  write(work, "data/cans/ortega.json", CAN("ortega"));
  write(work, "data/cans/heb-charro.json", CAN("heb-charro"));
  write(work, "data/ratings/beanfriend.jsonl", L1);
  write(work, "data/ratings/spxrogers.jsonl", "");
  write(work, "index.html", "<html></html>\n");
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "base");
  git(work, "checkout", "-q", "-b", "pr");
  for (const [rel, text] of Object.entries(prFiles)) {
    if (text === null) git(work, "rm", "-q", "--", rel);
    else write(work, rel, text);
  }
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "pr");
  const headSha = git(work, "rev-parse", "HEAD");
  git(work, "checkout", "-q", "main");
  for (const [rel, text] of Object.entries(mainAfterFork)) write(work, rel, text);
  if (Object.keys(mainAfterFork).length) {
    git(work, "add", "-A");
    git(work, "commit", "-q", "-m", "main moved on");
  }
  git(work, "push", "-q", origin, "main", "pr:refs/pull/1/head", ...alsoBranches.map((b) => `pr:refs/heads/${b}`));
  git(root, "clone", "-q", origin, checkout);
  return { root, checkout, headSha };
}

test("gather reads changed paths from merge-base, before from main's current file, after from the PR head", () => {
  const { checkout, headSha } = makeRepos(
    { "data/ratings/beanfriend.jsonl": L1 + L2, "data/cans/new can.json": CAN("x"), "docs/a b\nc.md": "hi\n" },
    { mainAfterFork: { "data/ratings/beanfriend.jsonl": L1 + L3, "data/cans/la-preferida.json": CAN("la-preferida") } },
  );
  const { files, mainState } = gather({ cwd: checkout, prNumber: 1, headSha });
  assert.deepEqual(files, [
    { path: "data/cans/new can.json", status: "added", before: null, after: CAN("x"), mode: "100644" },
    { path: "data/ratings/beanfriend.jsonl", status: "modified", before: L1 + L3, after: L1 + L2, mode: "100644" },
    { path: "docs/a b\nc.md", status: "added", before: null, after: "hi\n", mode: "100644" },
  ]);
  assert.deepEqual([...mainState.canIds].sort(), ["heb-charro", "la-preferida", "ortega"]);
  assert.deepEqual(mainState.blocked, []);
  assert.deepEqual([...mainState.ratingFiles], [["beanfriend", L1 + L3], ["spxrogers", ""]]);
});

test("gather: blocked.json that is missing or not JSON on main comes back as null", () => {
  const { checkout, headSha } = makeRepos({ "data/ratings/beanfriend.jsonl": L1 + L2 });
  fs.writeFileSync(path.join(checkout, "data/blocked.json"), "not json");
  git(checkout, "commit", "-q", "-am", "break blocked");
  assert.equal(gather({ cwd: checkout, prNumber: 1, headSha }).mainState.blocked, null);
  git(checkout, "rm", "-q", "data/blocked.json");
  git(checkout, "commit", "-q", "-m", "drop blocked");
  assert.equal(gather({ cwd: checkout, prNumber: 1, headSha }).mainState.blocked, null);
});

function fakeApi({ users = {}, failStatus = false, graphqlErrors = null } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method ?? "GET", url, body, auth: new Headers(init.headers).get("authorization") });
    const ok = (json) => new Response(JSON.stringify(json), { status: 200, headers: { "content-type": "application/json" } });
    const u = new URL(url);
    let m;
    if ((m = /^\/users\/([^/]+)$/.exec(u.pathname))) {
      return users[m[1]] ? ok({ login: m[1], created_at: users[m[1]] }) : new Response("{}", { status: 404 });
    }
    if (/^\/repos\/o\/r\/statuses\/[0-9a-f]{40}$/.test(u.pathname)) {
      return failStatus ? new Response("{}", { status: 500 }) : new Response("{}", { status: 201 });
    }
    if (u.pathname === "/graphql") return ok(graphqlErrors ? { errors: graphqlErrors } : { data: { enablePullRequestAutoMerge: { pullRequest: { number: 1 } } } });
    throw new Error(`unexpected ${url}`);
  };
  return { fetch, calls };
}

function envFor(root, checkout, prJson, extra = {}) {
  const eventPath = path.join(root, "event.json");
  fs.writeFileSync(eventPath, JSON.stringify({ pull_request: prJson }));
  const summary = path.join(root, "summary.md");
  return {
    summary,
    env: {
      GH_TOKEN: "tok", PR_NUMBER: "1", BOT_LOGIN: BOT, OWNER_LOGIN: "spxrogers", GITHUB_REPOSITORY: "o/r",
      GITHUB_API_URL: "https://api.test", GITHUB_GRAPHQL_URL: "https://api.test/graphql", GITHUB_EVENT_PATH: eventPath,
      GITHUB_STEP_SUMMARY: summary, GITHUB_SERVER_URL: "https://github.test", GITHUB_RUN_ID: "99", ...extra,
    },
  };
}
const forkPr = (headSha, login = "beanfriend", extra = {}) => ({
  number: 1, node_id: "PR_1", user: { login }, head: { ref: "patch-1", sha: headSha, repo: { full_name: `${login}/r` } },
  base: { ref: "main", repo: { full_name: "o/r", default_branch: "main" } }, auto_merge: null, ...extra,
});
const logs = () => {
  const lines = [];
  const log = (m) => lines.push(m);
  log.lines = lines;
  return log;
};
const NOW = () => new Date("2026-12-09T12:00:00Z");

test("main: passing fork data PR enables auto-merge for the judged sha, then posts success", async () => {
  const { root, checkout, headSha } = makeRepos({ "data/ratings/beanfriend.jsonl": L1 + L2 });
  const { env, summary } = envFor(root, checkout, forkPr(headSha));
  const api = fakeApi({ users: { beanfriend: "2020-02-02T00:00:00Z" } });
  const r = await main({ env, fetch: api.fetch, cwd: checkout, now: NOW, log: logs() });
  assert.equal(r.state, "success");
  assert.deepEqual(api.calls.map((c) => `${c.method} ${c.url}`), [
    "GET https://api.test/users/beanfriend",
    "POST https://api.test/graphql",
    `POST https://api.test/repos/o/r/statuses/${headSha}`,
  ]);
  assert.ok(api.calls.every((c) => c.auth === "Bearer tok"));
  assert.deepEqual(api.calls[1].body.variables, { pullRequestId: "PR_1", expectedHeadOid: headSha });
  assert.deepEqual(api.calls[2].body, {
    state: "success", description: "data ok, merging", context: "validate", target_url: "https://github.test/o/r/actions/runs/99",
  });
  assert.match(fs.readFileSync(summary, "utf8"), /data ok, merging/);
});

test("main: failing data PR posts failure with the first error and no auto-merge", async () => {
  const { root, checkout, headSha } = makeRepos({ "data/ratings/spxrogers.jsonl": L2 });
  const { env } = envFor(root, checkout, forkPr(headSha));
  const api = fakeApi({ users: { beanfriend: "2020-02-02T00:00:00Z" } });
  const r = await main({ env, fetch: api.fetch, cwd: checkout, now: NOW, log: logs() });
  assert.equal(r.state, "failure");
  const posts = api.calls.filter((c) => c.method === "POST");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.state, "failure");
  assert.match(posts[0].body.description, /only beanfriend may change this file/);
});

test("main: a user lookup that fails for a non-owner fails the check", async () => {
  const { root, checkout, headSha } = makeRepos({ "data/ratings/beanfriend.jsonl": L1 + L2 });
  const { env } = envFor(root, checkout, forkPr(headSha));
  const api = fakeApi({ users: {} });
  const r = await main({ env, fetch: api.fetch, cwd: checkout, now: NOW, log: logs() });
  assert.equal(r.state, "failure");
  assert.equal(api.calls.at(-1).body.description, "GitHub account age could not be checked");
});

test("main: bot PRs pass without the check enabling auto-merge (the server does that)", async () => {
  const { root, checkout, headSha } = makeRepos({ "data/ratings/spxrogers.jsonl": L2 }, { alsoBranches: ["rating/spxrogers/2026-12-09T115900Z"] });
  const botPr = { ...forkPr(headSha), user: { login: BOT }, head: { ref: "rating/spxrogers/2026-12-09T115900Z", sha: headSha, repo: { full_name: "o/r" } } };
  const { env } = envFor(root, checkout, botPr);
  const api = fakeApi();
  const r = await main({ env, fetch: api.fetch, cwd: checkout, now: NOW, log: logs() });
  assert.equal(r.state, "success");
  assert.deepEqual(api.calls.map((c) => c.method + " " + new URL(c.url).pathname), [`POST /repos/o/r/statuses/${headSha}`]);
});

test("main: an error after the head sha is known still posts a failure status, then rejects", async () => {
  const { root, checkout } = makeRepos({ "data/ratings/beanfriend.jsonl": L1 + L2 });
  const missing = "c".repeat(40);
  const { env } = envFor(root, checkout, forkPr(missing));
  const api = fakeApi({ users: { beanfriend: "2020-02-02T00:00:00Z" } });
  await assert.rejects(main({ env, fetch: api.fetch, cwd: checkout, now: NOW, log: logs() }), /not fetched/);
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].url, `https://api.test/repos/o/r/statuses/${missing}`);
  assert.equal(api.calls[0].body.state, "failure");
  assert.match(api.calls[0].body.description, /^check error: /);
  assert.ok(api.calls[0].body.description.length <= 140);
});

test("main: PR_NUMBER that doesn't match the event fails closed with a posted status", async () => {
  const { root, checkout, headSha } = makeRepos({ "data/ratings/beanfriend.jsonl": L1 + L2 });
  const { env } = envFor(root, checkout, forkPr(headSha), { PR_NUMBER: "1; rm -rf /" });
  const api = fakeApi();
  await assert.rejects(main({ env, fetch: api.fetch, cwd: checkout, now: NOW, log: logs() }), /PR_NUMBER/);
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].body.state, "failure");
});

test("main: auto-merge errors still post the success status, then reject", async () => {
  const { root, checkout, headSha } = makeRepos({ "data/ratings/beanfriend.jsonl": L1 + L2 });
  const { env } = envFor(root, checkout, forkPr(headSha));
  const api = fakeApi({ users: { beanfriend: "2020-02-02T00:00:00Z" }, graphqlErrors: [{ message: "Head sha didn't match expected head oid" }] });
  await assert.rejects(main({ env, fetch: api.fetch, cwd: checkout, now: NOW, log: logs() }), /expected head oid/);
  assert.equal(api.calls.at(-1).body.state, "success");
});

test("main: a fork PR at an open bot branch's sha posts nothing, writes why, and rejects", async () => {
  const { root, checkout, headSha } = makeRepos({ "data/ratings/spxrogers.jsonl": L2 }, { alsoBranches: ["rating/spxrogers/2026-12-09T115900Z"] });
  const { env, summary } = envFor(root, checkout, forkPr(headSha, "mallory", { auto_merge: { merge_method: "squash" } }));
  const api = fakeApi({ users: { mallory: "2020-02-02T00:00:00Z" } });
  await assert.rejects(main({ env, fetch: api.fetch, cwd: checkout, now: NOW, log: logs() }), /another branch/);
  assert.deepEqual(api.calls, []);
  assert.match(fs.readFileSync(summary, "utf8"), /skipped/);
});

test("main: a fork PR at a shared sha posts nothing even when the check itself errors", async () => {
  const { root, checkout, headSha } = makeRepos({ "data/ratings/spxrogers.jsonl": L2 }, { alsoBranches: ["rating/spxrogers/2026-12-09T115900Z"] });
  const { env } = envFor(root, checkout, forkPr(headSha, "mallory"), { PR_NUMBER: "2" });
  const api = fakeApi();
  await assert.rejects(main({ env, fetch: api.fetch, cwd: checkout, now: NOW, log: logs() }), /PR_NUMBER/);
  assert.deepEqual(api.calls, []);
});

test("main: the step summary is written before the status, so it survives a failed post", async () => {
  const { root, checkout, headSha } = makeRepos({ "data/ratings/beanfriend.jsonl": L1 + L2 });
  const { env, summary } = envFor(root, checkout, forkPr(headSha));
  const api = fakeApi({ users: { beanfriend: "2020-02-02T00:00:00Z" }, failStatus: true });
  await assert.rejects(main({ env, fetch: api.fetch, cwd: checkout, now: NOW, log: logs() }), /posting the validate status failed/);
  assert.match(fs.readFileSync(summary, "utf8"), /data ok, merging/);
});

test("main: a code PR that already has auto-merge on gets it turned off before the status", async () => {
  const { root, checkout, headSha } = makeRepos({ "index.html": "<html>new</html>\n" });
  const { env } = envFor(root, checkout, forkPr(headSha, "beanfriend", { auto_merge: { merge_method: "squash" } }));
  const api = fakeApi({ users: { beanfriend: "2020-02-02T00:00:00Z" } });
  const r = await main({ env, fetch: api.fetch, cwd: checkout, now: NOW, log: logs() });
  assert.equal(r.description, "code change, needs @spxrogers");
  const posts = api.calls.filter((c) => c.method === "POST");
  assert.equal(posts.length, 2);
  assert.match(posts[0].body.query, /disablePullRequestAutoMerge/);
  assert.deepEqual(posts[0].body.variables, { pullRequestId: "PR_1" });
  assert.equal(posts[1].body.state, "success");
});

test("main: an error turning auto-merge off is logged, not fatal", async () => {
  const { root, checkout, headSha } = makeRepos({ "index.html": "<html>new</html>\n" });
  const { env } = envFor(root, checkout, forkPr(headSha, "beanfriend", { auto_merge: { merge_method: "squash" } }));
  const api = fakeApi({ users: { beanfriend: "2020-02-02T00:00:00Z" }, graphqlErrors: [{ message: "nope" }] });
  const log = logs();
  const r = await main({ env, fetch: api.fetch, cwd: checkout, now: NOW, log });
  assert.equal(r.state, "success");
  assert.deepEqual(log.lines, ["could not turn off auto-merge: nope"]);
  assert.equal(api.calls.at(-1).body.state, "success");
});

test("main: a failing verdict leaves auto-merge that is already on alone", async () => {
  const { root, checkout, headSha } = makeRepos({ "data/ratings/spxrogers.jsonl": L2 });
  const { env } = envFor(root, checkout, forkPr(headSha, "beanfriend", { auto_merge: { merge_method: "squash" } }));
  const api = fakeApi({ users: { beanfriend: "2020-02-02T00:00:00Z" } });
  const r = await main({ env, fetch: api.fetch, cwd: checkout, now: NOW, log: logs() });
  assert.equal(r.state, "failure");
  assert.equal(api.calls.filter((c) => c.url.endsWith("/graphql")).length, 0);
  assert.equal(api.calls.at(-1).body.state, "failure");
});

test("main: a check error on a bot PR with auto-merge on posts failure and leaves auto-merge alone", async () => {
  const { root, checkout } = makeRepos({ "data/ratings/spxrogers.jsonl": L2 });
  const missing = "c".repeat(40);
  const botPr = {
    ...forkPr(missing), user: { login: BOT }, auto_merge: { merge_method: "squash" },
    head: { ref: "rating/spxrogers/2026-12-09T115900Z", sha: missing, repo: { full_name: "o/r" } },
  };
  const { env } = envFor(root, checkout, botPr);
  const api = fakeApi();
  await assert.rejects(main({ env, fetch: api.fetch, cwd: checkout, now: NOW, log: logs() }), /not fetched/);
  assert.deepEqual(api.calls.map((c) => new URL(c.url).pathname), [`/repos/o/r/statuses/${missing}`]);
  assert.equal(api.calls[0].body.state, "failure");
});

test("main: when the shared-sha check itself can't run, nothing is posted", async () => {
  const { root, headSha } = makeRepos({ "data/ratings/beanfriend.jsonl": L1 + L2 });
  const notARepo = fs.mkdtempSync(path.join(os.tmpdir(), "validate-pr-"));
  tmpRoots.push(notARepo);
  const { env, summary } = envFor(root, notARepo, forkPr(headSha, "beanfriend", { auto_merge: { merge_method: "squash" } }));
  const api = fakeApi({ users: { beanfriend: "2020-02-02T00:00:00Z" } });
  const log = logs();
  await assert.rejects(main({ env, fetch: api.fetch, cwd: notARepo, now: NOW, log }));
  assert.deepEqual(api.calls, []);
  assert.match(fs.readFileSync(summary, "utf8"), /Could not tell whether/);
  assert.match(log.lines.join("\n"), /could not check whether the head commit is shared/);
});

test("main: a shallow checkout counts as unknown, so nothing is posted", async () => {
  const { root, headSha } = makeRepos({ "data/ratings/beanfriend.jsonl": L1 + L2 });
  const shallow = path.join(root, "shallow");
  git(root, "clone", "-q", "--depth", "1", `file://${path.join(root, "origin.git")}`, shallow);
  const { env, summary } = envFor(root, shallow, forkPr(headSha));
  const api = fakeApi({ users: { beanfriend: "2020-02-02T00:00:00Z" } });
  const log = logs();
  await assert.rejects(main({ env, fetch: api.fetch, cwd: shallow, now: NOW, log }), /could not check|shallow/);
  assert.deepEqual(api.calls, []);
  assert.match(fs.readFileSync(summary, "utf8"), /Could not tell whether/);
  assert.match(log.lines.join("\n"), /shallow/);
});

test("gather: invalid UTF-8 in a data file fails with a clear error; a BOM is kept so the validator rejects it", () => {
  const { checkout, headSha } = makeRepos({ "data/ratings/beanfriend.jsonl": Buffer.concat([Buffer.from(L1), Buffer.from([0xff, 0x0a])]) });
  assert.throws(() => gather({ cwd: checkout, prNumber: 1, headSha }), /"data\/ratings\/beanfriend.jsonl" is not valid UTF-8/);
  const bom = makeRepos({ "data/cans/new.json": "\uFEFF" + CAN("new") });
  const { files } = gather({ cwd: bom.checkout, prNumber: 1, headSha: bom.headSha });
  assert.ok(files[0].after.startsWith("\uFEFF"));
});

test("main: invalid UTF-8 in a data file posts a failure naming the file", async () => {
  const { root, checkout, headSha } = makeRepos({ "data/ratings/beanfriend.jsonl": Buffer.concat([Buffer.from(L1), Buffer.from([0xc3, 0x28, 0x0a])]) });
  const { env } = envFor(root, checkout, forkPr(headSha));
  const api = fakeApi({ users: { beanfriend: "2020-02-02T00:00:00Z" } });
  await assert.rejects(main({ env, fetch: api.fetch, cwd: checkout, now: NOW, log: logs() }), /not valid UTF-8/);
  assert.equal(api.calls.at(-1).body.description, 'check error: "data/ratings/beanfriend.jsonl" is not valid UTF-8');
});
