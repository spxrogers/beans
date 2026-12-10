// The `validate` check on every PR, run by .github/workflows/validate.yml
// under pull_request_target. It never checks out, installs, imports or runs
// anything from the PR: PR files are read as git blobs and handed to the
// validator from the checked-out base as text.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { validateChange } from "../../lib/validate.mjs";
import { LOGIN_RE } from "../../lib/schema.mjs";

const CONTEXT = "validate";
const MAX_DESCRIPTION = 140;
const STATUSES = { A: "added", M: "modified", D: "removed" };
const REGULAR_FILE = new Set(["100644", "100755"]);
const BOT_BRANCH_RE = /^rating\/([a-z0-9-]+)\//;
const SHA_RE = /^[0-9a-f]{40}$/;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// PR-controlled text that this file puts in errors: quoted and capped.
const q = (v) => JSON.stringify(String(v).slice(0, 40));

// At most 140 UTF-16 units (GitHub's limit), cut on a code point, ending in "…" when cut.
export function statusDescription(text) {
  const s = String(text);
  if (s.length <= MAX_DESCRIPTION) return s;
  let out = "";
  for (const ch of s) {
    if (out.length + ch.length > MAX_DESCRIPTION - 1) break;
    out += ch;
  }
  return out + "…";
}

// `git diff --name-status -z` → [{status, path}]. A/M/D become added/modified/removed;
// any other code is kept as-is so runCheck fails on it.
export function parseNameStatus(buf) {
  const parts = buf.toString("utf8").split("\0");
  if (parts.pop() !== "") throw new Error("malformed name-status output");
  const out = [];
  for (let i = 0; i < parts.length;) {
    const code = parts[i++];
    if (!/^[A-Z][0-9]*$/.test(code)) throw new Error("malformed name-status output");
    const width = code[0] === "R" || code[0] === "C" ? 2 : 1;
    if (i + width > parts.length) throw new Error("malformed name-status output");
    const path = parts[i + width - 1];
    i += width;
    out.push({ status: STATUSES[code] ?? code, path });
  }
  return out;
}

// `git ls-tree -r -z` → Map path → {mode, type, oid}.
export function parseLsTree(buf) {
  const parts = buf.toString("utf8").split("\0");
  if (parts.pop() !== "") throw new Error("malformed ls-tree output");
  const out = new Map();
  for (const row of parts) {
    const m = /^(\d{6}) (blob|commit|tree) ([0-9a-f]{40,64})\t(.*)$/s.exec(row);
    if (!m) throw new Error("malformed ls-tree output");
    out.set(m[4], { mode: m[1], type: m[2], oid: m[3] });
  }
  return out;
}

// Whose PR this is. Bot PRs carry the login in the branch the server made;
// a rating/<x>/ branch on anyone else's PR means nothing.
export function attributeLogin({ pr, botLogin }) {
  const author = String(pr?.user?.login ?? "").toLowerCase();
  const bot = String(botLogin ?? "").toLowerCase();
  if (!bot || author !== bot) return { login: author, isBot: false, error: null };
  const headRepo = pr?.head?.repo?.full_name;
  if (typeof headRepo !== "string" || headRepo !== pr?.base?.repo?.full_name) {
    return { login: null, isBot: true, error: "bot PRs must come from a branch in this repository" };
  }
  const m = BOT_BRANCH_RE.exec(String(pr?.head?.ref ?? ""));
  if (!m) return { login: null, isBot: true, error: "bot PR branch must be rating/<login>/…" };
  return { login: m[1], isBot: true, error: null };
}

// A commit status belongs to a sha, not a PR: if the PR's head commit is also on
// another branch of this repo (say an open bot PR's), a status posted here would
// land on that branch's PRs too. A same-repo PR's own branch doesn't count.
export function shaIsShared(refs, pr) {
  const headRepo = pr?.head?.repo?.full_name;
  const sameRepo = typeof headRepo === "string" && headRepo === pr?.base?.repo?.full_name;
  const own = sameRepo ? `refs/remotes/origin/${pr.head.ref}` : null;
  return refs.some((r) => r !== own);
}

// Each file must be exactly what merging the PR would put on main.
function fileErrors(files) {
  const errors = [];
  for (const f of files) {
    const p = q(f.path);
    if (!["added", "modified", "removed"].includes(f.status)) {
      errors.push(`${p}: unsupported change ${q(f.status)} (only add, modify, delete)`);
    } else if (f.status === "added" && f.before !== null) {
      errors.push(`${p}: added by this PR but main already has it`);
    } else if (f.status !== "added" && f.before === null) {
      errors.push(`${p}: changed by this PR but main no longer has it`);
    } else if (f.status !== "removed" && typeof f.after !== "string") {
      errors.push(`${p}: missing from the PR head`);
    } else if (f.status !== "removed" && !REGULAR_FILE.has(f.mode)) {
      errors.push(`${p}: must be a regular file (mode ${q(f.mode)})`);
    }
  }
  return errors;
}

const escapeHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function summarize({ state, description, kind, who, files, check, errors }) {
  const lines = [
    `### validate: ${state}`,
    "",
    `**Result:** ${escapeHtml(description)}`,
    "",
  ];
  if (kind) lines.push(`- Kind: ${kind} change`);
  if (who?.login) lines.push(`- Attributed to: @${who.login} (${who.isBot ? "bot PR, from its branch" : "PR author"})`);
  lines.push(`- Files changed: ${files.length}`);
  if (check?.ok && kind === "data") lines.push(`- New rating lines: ${check.newLines.length}`, `- New cans: ${check.newCans.length}`);
  if (errors.length) {
    lines.push("", "**Errors:**", "");
    for (const e of errors) lines.push(`- ${escapeHtml(e)}`);
  }
  return lines.join("\n") + "\n";
}

// Pure: the verdict on one PR.
//   files: [{path, status, before, after, mode}], before/after = text on main / at the PR head, or null if absent
//   mainState: {canIds: Set|array, blocked: parsed data/blocked.json from main or null, ratingFiles: Map login → text}
//   repo: "owner/name" the workflow runs in
export function runCheck({ pr, repo, files, mainState, now, botLogin, owner, accountCreatedAt }) {
  files = files ?? [];
  const ownerLogin = String(owner ?? "").toLowerCase();
  const who = attributeLogin({ pr, botLogin });
  const done = (state, errors, extra = {}) => {
    const description = statusDescription(extra.description ?? errors[0] ?? "validation failed");
    const enableAutoMerge = extra.enableAutoMerge ?? false;
    // A green "code change" must not trip auto-merge someone already turned on. A failure
    // blocks the merge by itself, and leaves auto-merge alone so a passing re-run of a
    // bot PR (whose auto-merge only the server turns on) still merges.
    const disableAutoMerge = Boolean(pr?.auto_merge) && state === "success" && extra.kind === "code";
    return { state, description, enableAutoMerge, disableAutoMerge, summary: summarize({ state, description, who, files, errors, ...extra }) };
  };

  const config = [];
  if (!botLogin) config.push("BOT_LOGIN is not set");
  if (!LOGIN_RE.test(ownerLogin)) config.push("OWNER_LOGIN is not set to a GitHub login");
  const blocked = mainState?.blocked;
  if (!Array.isArray(blocked)) config.push("data/blocked.json on main is missing or unreadable");
  if (config.length) return done("failure", config);

  // The check judges a merge into main, so that is the only merge it may approve.
  const base = pr?.base;
  if (!repo || base?.repo?.full_name !== repo) return done("failure", ["the PR's base repository is not this repository"]);
  if (typeof base.ref !== "string" || base.ref !== base.repo.default_branch) {
    return done("failure", ["PRs must target the default branch"]);
  }

  if (who.error) return done("failure", [who.error]);

  const shapeErrors = fileErrors(files);
  if (shapeErrors.length) return done("failure", shapeErrors);

  const changed = new Set(files.map((f) => f.path));
  const ratingFiles = new Map(
    [...(mainState.ratingFiles ?? new Map())].filter(([login]) => !changed.has(`data/ratings/${login}.jsonl`)),
  );
  const check = validateChange({
    files: files.map(({ path, status, before, after }) => ({ path, status, before, after })),
    login: who.login,
    owner: ownerLogin,
    now,
    canIds: new Set(mainState.canIds ?? []),
    blocked: new Set(blocked.map((l) => String(l).toLowerCase())),
    accountCreatedAt,
    ratingFiles,
  });

  if (check.kind === "code") {
    // The server turns on auto-merge for every bot PR, so a bot PR must never pass as code.
    if (who.isBot) return done("failure", ["bot PRs may only change files under data/"], { kind: "code", check });
    return done("success", [], { kind: "code", check, description: `code change, needs @${ownerLogin}` });
  }
  if (!check.ok) return done("failure", check.errors, { kind: "data", check });
  return done("success", [], { kind: "data", check, description: "data ok, merging", enableAutoMerge: !who.isBot });
}

// ---- I/O --------------------------------------------------------------------

function gitIn(cwd) {
  return (...args) => execFileSync("git", args, {
    cwd, maxBuffer: GIT_MAX_BUFFER, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
}

const parseOrNull = (text) => {
  try { return JSON.parse(text); } catch { return null; }
};

// Fetch the PR head and read what the check needs: the PR's changed paths
// (merge-base → head), each as main has it now and as the head has it.
export function gather({ cwd, prNumber, headSha }) {
  const git = gitIn(cwd);
  git("fetch", "--no-tags", "--no-recurse-submodules", "--quiet", "origin", `pull/${prNumber}/head`);
  try {
    git("cat-file", "-e", `${headSha}^{commit}`);
  } catch {
    throw new Error(`PR head ${headSha.slice(0, 7)} was not fetched`);
  }
  const mergeBase = git("merge-base", "HEAD", headSha).toString("utf8").trim();
  if (!SHA_RE.test(mergeBase)) throw new Error("no merge-base with main");
  const diff = parseNameStatus(git("diff", "--name-status", "--no-renames", "--no-ext-diff", "--no-textconv", "-z", mergeBase, headSha));
  const mainTree = parseLsTree(git("ls-tree", "-r", "-z", "--full-tree", "HEAD"));
  const headTree = parseLsTree(git("ls-tree", "-r", "-z", "--full-tree", headSha));
  // Blob bytes only; a submodule entry has no blob here and fails the mode check anyway.
  // Data files must be valid UTF-8, BOM kept (so a BOM fails JSON parsing as it would in the build).
  const read = (entry, path) => {
    if (!entry) return null;
    if (entry.type !== "blob") return "";
    const bytes = git("cat-file", "blob", entry.oid);
    if (!path.startsWith("data/")) return bytes.toString("utf8");
    try {
      return STRICT_UTF8.decode(bytes);
    } catch {
      throw new Error(`${q(path)} is not valid UTF-8`);
    }
  };

  const files = diff.map(({ status, path }) => {
    const h = headTree.get(path);
    return { path, status, before: read(mainTree.get(path), path), after: read(h, path), mode: h ? h.mode : null };
  });

  const canIds = new Set();
  const ratingFiles = new Map();
  let m;
  for (const [path, entry] of mainTree) {
    if ((m = /^data\/cans\/([^/]+)\.json$/.exec(path))) canIds.add(m[1]);
    else if ((m = /^data\/ratings\/([^/]+)\.jsonl$/.exec(path))) ratingFiles.set(m[1], read(entry, path));
  }
  const blockedEntry = mainTree.get("data/blocked.json");
  const blocked = blockedEntry ? parseOrNull(read(blockedEntry, "data/blocked.json")) : null;
  return { files, mainState: { canIds, blocked, ratingFiles } };
}

// Remote-tracking branches (from the base checkout) whose history has sha. [] if sha isn't
// here at all. Throws when the answer can't be trusted: a shallow checkout has only the
// branch it was made from, so other branches' commits would look unshared.
export function containingRefs({ cwd, sha }) {
  const git = gitIn(cwd);
  if (git("rev-parse", "--is-shallow-repository").toString("utf8").trim() !== "false") {
    throw new Error("the checkout is shallow, so the branch list is incomplete");
  }
  try {
    git("rev-parse", "--verify", "--quiet", `${sha}^{commit}`);
  } catch (e) {
    if (e.status === 1) return [];
    throw e;
  }
  return git("for-each-ref", "--format=%(refname)", "--contains", sha, "refs/remotes/origin/")
    .toString("utf8").split("\n").filter(Boolean);
}

function apiClient({ env, fetch }) {
  const base = (env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");
  const graphqlUrl = env.GITHUB_GRAPHQL_URL || `${base}/graphql`;
  const headers = {
    authorization: `Bearer ${env.GH_TOKEN}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "refried-index-validate",
    "content-type": "application/json",
  };
  const call = async (method, url, body) => {
    const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { ok: res.ok, status: res.status, json: parseOrNull(text) };
  };
  return {
    async createdAt(login) {
      try {
        const r = await call("GET", `${base}/users/${encodeURIComponent(login)}`);
        const d = new Date(r.ok ? r.json?.created_at : NaN);
        return Number.isNaN(d.getTime()) ? null : d;
      } catch {
        return null;
      }
    },
    async postStatus(repo, sha, { state, description, targetUrl }) {
      const body = { state, description, context: CONTEXT };
      if (targetUrl) body.target_url = targetUrl;
      const r = await call("POST", `${base}/repos/${repo}/statuses/${sha}`, body);
      if (!r.ok) throw new Error(`posting the ${CONTEXT} status failed (HTTP ${r.status})`);
    },
    async disableAutoMerge(nodeId) {
      const query = `mutation($pullRequestId: ID!) {
  disablePullRequestAutoMerge(input: {pullRequestId: $pullRequestId}) { pullRequest { number } }
}`;
      const r = await call("POST", graphqlUrl, { query, variables: { pullRequestId: nodeId } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      if (r.json?.errors?.length) throw new Error(r.json.errors.map((e) => e.message).join("; "));
    },
    async enableAutoMerge(nodeId, sha) {
      const query = `mutation($pullRequestId: ID!, $expectedHeadOid: GitObjectID!) {
  enablePullRequestAutoMerge(input: {pullRequestId: $pullRequestId, mergeMethod: SQUASH, expectedHeadOid: $expectedHeadOid}) { pullRequest { number } }
}`;
      const r = await call("POST", graphqlUrl, { query, variables: { pullRequestId: nodeId, expectedHeadOid: sha } });
      if (!r.ok) throw new Error(`enabling auto-merge failed (HTTP ${r.status})`);
      if (r.json?.errors?.length) throw new Error(`enabling auto-merge failed: ${r.json.errors.map((e) => e.message).join("; ")}`);
    },
  };
}

function writeSummary(env, text, log) {
  if (!env.GITHUB_STEP_SUMMARY) return;
  try {
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, text);
  } catch (e) {
    log(`could not write the step summary: ${e.message}`);
  }
}

const SKIPPED_SUMMARY = {
  shared: "### validate: skipped\n\nThis PR's head commit is also on another branch of this repository, "
    + "so no status was posted: it would land on that branch's PRs too.\n",
  unknown: "### validate: skipped\n\nCould not tell whether this PR's head commit is also on another branch "
    + "of this repository, so no status was posted.\n",
};

// "shared" | "not-shared" | "unknown" (the check itself failed).
function shareState({ cwd, sha, pr, log }) {
  try {
    return shaIsShared(containingRefs({ cwd, sha }), pr) ? "shared" : "not-shared";
  } catch (e) {
    log(`could not check whether the head commit is shared: ${String(e?.message ?? e).split("\n")[0]}`);
    return "unknown";
  }
}

// Every run that knows the head sha ends with a posted status (the server
// spots stuck PRs from commit statuses), unless that sha is shared with
// another branch of the repo, or that can't be ruled out: then nothing is
// posted and the run fails.
export async function main({
  env = process.env, fetch = globalThis.fetch, cwd = process.cwd(), now = () => new Date(), log = console.error,
} = {}) {
  const repo = env.GITHUB_REPOSITORY ?? "";
  if (!env.GH_TOKEN || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("GH_TOKEN and GITHUB_REPOSITORY must be set");
  const pr = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, "utf8")).pull_request;
  const headSha = pr?.head?.sha;
  if (typeof headSha !== "string" || !SHA_RE.test(headSha)) throw new Error("the event has no pull_request head sha");

  const api = apiClient({ env, fetch });
  const targetUrl = env.GITHUB_SERVER_URL && env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${repo}/actions/runs/${env.GITHUB_RUN_ID}` : undefined;
  let result;
  let failure = null;
  let shared = null;
  try {
    if (!/^[1-9][0-9]*$/.test(env.PR_NUMBER ?? "") || Number(env.PR_NUMBER) !== pr.number) {
      throw new Error("PR_NUMBER does not match the event");
    }
    const botLogin = env.BOT_LOGIN ?? "";
    const owner = String(env.OWNER_LOGIN ?? "").toLowerCase();
    const { files, mainState } = gather({ cwd, prNumber: pr.number, headSha });
    shared = shareState({ cwd, sha: headSha, pr, log });
    if (shared === "not-shared") {
      const who = attributeLogin({ pr, botLogin });
      const needsAge = !who.error && who.login !== owner && LOGIN_RE.test(who.login ?? "");
      const accountCreatedAt = needsAge ? await api.createdAt(who.login) : null;
      result = runCheck({ pr, repo, files, mainState, now: now(), botLogin, owner, accountCreatedAt });
    }
  } catch (e) {
    failure = e;
    shared ??= shareState({ cwd, sha: headSha, pr, log });
    const description = statusDescription(`check error: ${String(e?.message ?? e).split("\n")[0]}`);
    result = {
      state: "failure", description, enableAutoMerge: false, disableAutoMerge: false,
      summary: `### validate: failure\n\n**Result:** ${escapeHtml(description)}\n`,
    };
  }

  if (shared !== "not-shared") {
    writeSummary(env, SKIPPED_SUMMARY[shared], log);
    throw failure ?? new Error(shared === "shared"
      ? "the PR's head commit is on another branch of this repository; no status posted"
      : "could not check whether the PR's head commit is on another branch; no status posted");
  }

  writeSummary(env, result.summary, log);
  if (result.disableAutoMerge) {
    try {
      await api.disableAutoMerge(pr.node_id);
    } catch (e) {
      log(`could not turn off auto-merge: ${e.message}`);
    }
  }
  // Auto-merge goes on before the status: once the status is green the PR is
  // "clean" and GitHub refuses to enable auto-merge on it.
  if (result.enableAutoMerge) {
    try {
      await api.enableAutoMerge(pr.node_id, headSha);
    } catch (e) {
      failure ??= e;
    }
  }
  await api.postStatus(repo, headSha, { state: result.state, description: result.description, targetUrl });
  if (failure) throw failure;
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e?.stack ?? e);
    process.exitCode = 1;
  });
}
