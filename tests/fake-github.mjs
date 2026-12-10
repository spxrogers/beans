// In-memory stand-in for the GitHub endpoints lib/submit.mjs uses. It
// models git (commits, branches, merge-base, squash merges), PRs, commit
// statuses and auto-merge closely enough that wrong call sequences fail
// the way they would against GitHub. Anything it doesn't model throws.
import crypto from "node:crypto";

const API = "https://api.github.com";
const TOKEN = "fake-installation-token";

const sha1 = (s) => crypto.createHash("sha1").update(s).digest("hex");
const blobSha = (text) => sha1(`blob ${Buffer.byteLength(text)}\0${text}`);
const wrap64 = (text) => Buffer.from(text, "utf8").toString("base64").replace(/.{60}/g, "$&\n");

function reply(status, body) {
  if (status === 204) return new Response(null, { status });
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
const notFound = () => reply(404, { message: "Not Found" });
const unprocessable = (message) => reply(422, { message });

export function createFakeGitHub(seedFiles, {
  repo = "o/r",
  botLogin = "refried-index[bot]",
  users = {},
  requiredContexts = ["validate"],
  defaultBranch = "main",
  deleteBranchOnMerge = false, // like the repo setting "Automatically delete head branches"
  largePaths = [], // paths served the way GitHub serves files over 1 MB: encoding "none", empty content
  // GitHub works out a PR's merge state in the background, so right after a push the
  // auto-merge mutation can still judge the PR by its previous head (seen on the live
  // repo: a green PR got one more commit and was still refused as "in clean status").
  // This many enablePullRequestAutoMerge calls after a push see the previous head.
  mergeStateLag = 0,
} = {}) {
  const commits = new Map(); // sha -> { files: Map<path,text>, parent, message, path }
  const branches = new Map(); // name -> commit sha
  const prs = [];
  const staleHead = new Map(); // PR number -> { sha: previous head, looks: calls left that still see it }
  const statuses = new Map(); // commit sha -> [{context, state, description}], newest last
  let seq = 0;
  let clock = Date.parse("2026-01-01T00:00:00Z");
  const stamp = () => new Date((clock += 1000)).toISOString().replace(".000Z", "Z");

  function addCommit(files, parent, message, path = null) {
    const sha = sha1(`commit ${++seq} ${message}`);
    commits.set(sha, { files, parent, message, path });
    return sha;
  }
  branches.set(defaultBranch, addCommit(new Map(Object.entries(seedFiles)), null, "seed"));

  const resolve = (ref) => (branches.has(ref) ? branches.get(ref) : commits.has(ref) ? ref : null);
  const filesAt = (sha) => commits.get(sha).files;

  function ancestors(sha) {
    const seen = new Set();
    for (let c = sha; c; c = commits.get(c).parent) seen.add(c);
    return seen;
  }
  function mergeBase(a, b) {
    const anc = ancestors(a);
    for (let c = b; c; c = commits.get(c).parent) if (anc.has(c)) return c;
    return null;
  }
  function changed(fromSha, toSha) {
    const a = filesAt(fromSha), b = filesAt(toSha);
    return new Set([...a.keys(), ...b.keys()].filter((p) => a.get(p) !== b.get(p)));
  }
  function latestStatuses(sha) {
    const byContext = new Map();
    for (const s of statuses.get(sha) ?? []) byContext.set(s.context, s);
    return [...byContext.values()].reverse();
  }

  // Path-level 3-way merge: a path changed on both sides to different results conflicts.
  function isMergeable(pr) {
    if (pr.state !== "open") return null;
    const baseSha = branches.get(pr.base.ref);
    const mb = mergeBase(baseSha, pr.head.sha);
    const onBase = changed(mb, baseSha);
    const head = filesAt(pr.head.sha), base = filesAt(baseSha);
    for (const p of changed(mb, pr.head.sha)) if (onBase.has(p) && head.get(p) !== base.get(p)) return false;
    return true;
  }
  const checksPass = (pr) =>
    requiredContexts.every((ctx) => latestStatuses(pr.head.sha).find((s) => s.context === ctx)?.state === "success");
  const isClean = (pr) => isMergeable(pr) === true && checksPass(pr);

  function squashMerge(pr) {
    const baseSha = branches.get(pr.base.ref);
    const mb = mergeBase(baseSha, pr.head.sha);
    const files = new Map(filesAt(baseSha));
    const head = filesAt(pr.head.sha);
    for (const p of changed(mb, pr.head.sha)) {
      if (head.has(p)) files.set(p, head.get(p));
      else files.delete(p);
    }
    const sha = addCommit(files, baseSha, `${pr.title} (#${pr.number})`);
    branches.set(pr.base.ref, sha);
    Object.assign(pr, { state: "closed", merged: true, merged_at: stamp(), updated_at: stamp() });
    if (deleteBranchOnMerge) branches.delete(pr.head.ref);
    return sha;
  }
  function tryAutoMerge() {
    for (const pr of prs) if (pr.state === "open" && pr.auto_merge && isClean(pr)) squashMerge(pr);
  }

  const prJson = (pr, detail) => {
    const { comments, ...rest } = pr;
    const out = structuredClone(rest);
    if (detail) out.mergeable = isMergeable(pr);
    return out;
  };

  function pushCommit(branch, path, text, message) {
    const parent = branches.get(branch);
    const files = new Map(filesAt(parent));
    if (text === null) files.delete(path);
    else files.set(path, text);
    const sha = addCommit(files, parent, message, path);
    branches.set(branch, sha);
    for (const pr of prs) {
      if (pr.state !== "open" || pr.head.ref !== branch) continue;
      if (mergeStateLag) staleHead.set(pr.number, { sha: pr.head.sha, looks: mergeStateLag });
      Object.assign(pr, { head: { ...pr.head, sha }, updated_at: stamp() });
    }
    return sha;
  }

  // ---- endpoints ----------------------------------------------------------

  const R = `/repos/${repo}`;
  const routes = [
    ["GET", new RegExp(`^${R}/installation$`), () => reply(200, { id: 1 }), false],
    ["POST", /^\/app\/installations\/1\/access_tokens$/, () => reply(201, { token: TOKEN, expires_at: "2099-01-01T00:00:00Z" }), false],

    ["GET", new RegExp(`^${R}/contents/(.+)$`), ({ m, q }) => {
      const sha = resolve(q.get("ref") ?? defaultBranch);
      if (!sha) return reply(404, { message: `No commit found for the ref ${q.get("ref")}` });
      const path = decodeURIComponent(m[1]);
      const files = filesAt(sha);
      if (files.has(path)) {
        const text = files.get(path);
        if (largePaths.includes(path)) {
          return reply(200, {
            type: "file", encoding: "none", name: path.split("/").pop(), path,
            size: Buffer.byteLength(text), sha: blobSha(text), content: "",
          });
        }
        return reply(200, {
          type: "file", encoding: "base64", name: path.split("/").pop(), path,
          size: Buffer.byteLength(text), sha: blobSha(text), content: wrap64(text),
        });
      }
      const entries = new Map();
      for (const [p, text] of files) {
        if (!p.startsWith(path + "/")) continue;
        const rest = p.slice(path.length + 1);
        const name = rest.split("/")[0];
        if (rest.includes("/")) entries.set(name, { type: "dir", name, path: `${path}/${name}`, sha: sha1(`tree ${path}/${name}`) });
        else entries.set(name, { type: "file", name, path: p, sha: blobSha(text), size: Buffer.byteLength(text) });
      }
      return entries.size ? reply(200, [...entries.values()]) : notFound();
    }],

    ["PUT", new RegExp(`^${R}/contents/(.+)$`), ({ m, body }) => {
      const path = decodeURIComponent(m[1]);
      if (typeof body?.message !== "string" || typeof body?.content !== "string") return unprocessable("Invalid request.");
      const branch = body.branch ?? defaultBranch;
      if (!branches.has(branch)) return reply(404, { message: `Branch ${branch} not found` });
      const current = filesAt(branches.get(branch)).get(path);
      if (current !== undefined && body.sha === undefined) return unprocessable('Invalid request.\n\n"sha" wasn\'t supplied.');
      if (current !== undefined && body.sha !== blobSha(current)) return reply(409, { message: `${path} does not match ${body.sha}` });
      if (current === undefined && body.sha !== undefined) return unprocessable(`${path} does not exist, so no sha is expected`);
      const text = Buffer.from(body.content, "base64").toString("utf8");
      const sha = pushCommit(branch, path, text, body.message);
      return reply(current === undefined ? 201 : 200, { content: { path, sha: blobSha(text) }, commit: { sha, message: body.message } });
    }],

    ["GET", new RegExp(`^${R}/git/ref/heads/(.+)$`), ({ m }) => {
      const name = m[1];
      return branches.has(name) ? reply(200, { ref: `refs/heads/${name}`, object: { type: "commit", sha: branches.get(name) } }) : notFound();
    }],

    ["POST", new RegExp(`^${R}/git/refs$`), ({ body }) => {
      const ref = body?.ref;
      if (typeof ref !== "string" || !ref.startsWith("refs/heads/")) return unprocessable("Reference name is invalid");
      const name = ref.slice("refs/heads/".length);
      if (branches.has(name)) return unprocessable("Reference already exists");
      if (!commits.has(body.sha)) return unprocessable("Object does not exist");
      branches.set(name, body.sha);
      return reply(201, { ref, object: { type: "commit", sha: body.sha } });
    }],

    ["GET", new RegExp(`^${R}/compare/(.+?)\\.\\.\\.(.+)$`), ({ m }) => {
      const baseSha = resolve(decodeURIComponent(m[1]));
      const headSha = resolve(decodeURIComponent(m[2]));
      if (!baseSha || !headSha) return notFound();
      const mb = mergeBase(baseSha, headSha);
      const count = (from) => { let n = 0; for (let c = from; c && c !== mb; c = commits.get(c).parent) n++; return n; };
      const ahead = count(headSha), behind = count(baseSha);
      const status = ahead && behind ? "diverged" : ahead ? "ahead" : behind ? "behind" : "identical";
      const a = filesAt(mb), h = filesAt(headSha);
      const files = [...changed(mb, headSha)].sort().map((filename) => ({
        filename, status: !a.has(filename) ? "added" : !h.has(filename) ? "removed" : "modified",
      }));
      return reply(200, {
        status, ahead_by: ahead, behind_by: behind,
        base_commit: { sha: baseSha }, merge_base_commit: { sha: mb }, files,
      });
    }],

    ["GET", new RegExp(`^${R}/pulls$`), ({ q }) => {
      const st = q.get("state") ?? "open";
      const sort = q.get("sort") ?? "created";
      const dir = q.get("direction") ?? (sort === "created" ? "desc" : "asc");
      const per = Math.min(Number(q.get("per_page") ?? 30), 100);
      const page = Number(q.get("page") ?? 1);
      const key = sort === "updated" ? "updated_at" : "created_at";
      const list = prs
        .filter((p) => st === "all" || p.state === st)
        .sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : a.number - b.number) * (dir === "desc" ? -1 : 1));
      return reply(200, list.slice((page - 1) * per, page * per).map((p) => prJson(p, false)));
    }],

    ["POST", new RegExp(`^${R}/pulls$`), ({ body }) => {
      const { title, head, base, body: text = "" } = body ?? {};
      if (typeof title !== "string" || !branches.has(head) || !branches.has(base)) return unprocessable("Validation Failed");
      if (prs.some((p) => p.state === "open" && p.head.ref === head)) return unprocessable(`A pull request already exists for ${repo.split("/")[0]}:${head}.`);
      if (changed(mergeBase(branches.get(base), branches.get(head)), branches.get(head)).size === 0) {
        return unprocessable(`No commits between ${base} and ${head}`);
      }
      const number = prs.length + 1;
      const now = stamp();
      const pr = {
        number, node_id: `PR_node_${number}`, html_url: `https://github.com/${repo}/pull/${number}`,
        state: "open", title, body: text, user: { login: botLogin },
        head: { ref: head, sha: branches.get(head), repo: { full_name: repo, default_branch: "main" } },
        base: { ref: base, sha: branches.get(base), repo: { full_name: repo, default_branch: "main" } },
        merged: false, merged_at: null, auto_merge: null, created_at: now, updated_at: now, comments: [],
      };
      prs.push(pr);
      return reply(201, prJson(pr, false));
    }],

    ["GET", new RegExp(`^${R}/pulls/(\\d+)$`), ({ m }) => {
      const pr = prs.find((p) => p.number === Number(m[1]));
      return pr ? reply(200, prJson(pr, true)) : notFound();
    }],

    ["PATCH", new RegExp(`^${R}/pulls/(\\d+)$`), ({ m, body }) => {
      const pr = prs.find((p) => p.number === Number(m[1]));
      if (!pr) return notFound();
      if (body?.state !== undefined && !["open", "closed"].includes(body.state)) return unprocessable("Validation Failed");
      if (pr.merged && body?.state === "open") return unprocessable("Cannot reopen a merged pull request");
      for (const k of ["state", "title", "body"]) if (body?.[k] !== undefined) pr[k] = body[k];
      pr.updated_at = stamp();
      return reply(200, prJson(pr, true));
    }],

    ["PUT", new RegExp(`^${R}/pulls/(\\d+)/merge$`), ({ m, body }) => {
      const pr = prs.find((p) => p.number === Number(m[1]));
      if (!pr) return notFound();
      if (body?.merge_method !== "squash") return reply(405, { message: "Merge method is not allowed on this repository" });
      if (pr.state !== "open") return reply(405, { message: "Pull Request is not mergeable" });
      if (!isMergeable(pr)) return reply(405, { message: "Pull Request is not mergeable" });
      if (!checksPass(pr)) return reply(405, { message: "Required status check \"validate\" is expected." });
      return reply(200, { merged: true, sha: squashMerge(pr), message: "Pull Request successfully merged" });
    }],

    ["POST", new RegExp(`^${R}/issues/(\\d+)/comments$`), ({ m, body }) => {
      const pr = prs.find((p) => p.number === Number(m[1]));
      if (!pr) return notFound();
      if (typeof body?.body !== "string" || body.body === "") return unprocessable("Validation Failed");
      const c = { id: pr.comments.length + 1, body: body.body, user: { login: botLogin } };
      pr.comments.push(c);
      return reply(201, c);
    }],

    ["GET", new RegExp(`^${R}/commits/([^/]+)/status$`), ({ m }) => {
      const sha = resolve(m[1]);
      if (!sha) return unprocessable(`No commit found for SHA: ${m[1]}`);
      const list = latestStatuses(sha);
      const state = list.some((s) => s.state === "failure" || s.state === "error") ? "failure"
        : list.length && list.every((s) => s.state === "success") ? "success" : "pending";
      return reply(200, { state, sha, total_count: list.length, statuses: structuredClone(list) });
    }],

    ["GET", /^\/users\/([^/]+)$/, ({ m }) => {
      const login = Object.keys(users).find((u) => u.toLowerCase() === m[1].toLowerCase());
      return login ? reply(200, { login, created_at: users[login] }) : notFound();
    }],

    ["POST", /^\/graphql$/, ({ body }) => {
      const query = String(body?.query ?? "");
      if (!/\benablePullRequestAutoMerge\b/.test(query) || !/mergeMethod:\s*SQUASH\b/.test(query)) {
        throw new Error(`fake GitHub: unexpected GraphQL ${query}`);
      }
      const pr = prs.find((p) => p.node_id === body.variables?.pullRequestId);
      const fail = (message) => reply(200, { data: { enablePullRequestAutoMerge: null }, errors: [{ message }] });
      if (!pr) return fail(`Could not resolve to a node with the global id of '${body.variables?.pullRequestId}'`);
      if (pr.state !== "open") return fail("Pull request is closed");
      if (!state.allowAutoMerge) return fail("Pull request Auto merge is not allowed for this repository");
      const stale = staleHead.get(pr.number);
      let judged = pr;
      if (stale?.looks > 0) {
        stale.looks--;
        judged = { ...pr, head: { ...pr.head, sha: stale.sha } };
      }
      if (isClean(judged)) return fail("Pull request Pull request is in clean status");
      pr.auto_merge = { merge_method: "squash", enabled_by: { login: botLogin } };
      return reply(200, { data: { enablePullRequestAutoMerge: { pullRequest: { number: pr.number } } } });
    }],
  ];

  const state = {
    branches, prs, calls: [],
    allowAutoMerge: true, // the repo setting "Allow auto-merge"
    intercept: null, // optional (method, path) => void, run before each request is handled
    file: (ref, path) => filesAt(resolve(ref)).get(path),
    tree: (ref) => Object.fromEntries(filesAt(resolve(ref))),
    pull: (n) => prJson(prs.find((p) => p.number === n), true),
    commit(branch, path, text, message = `edit ${path}`) {
      const sha = pushCommit(branch, path, text, message);
      tryAutoMerge();
      return sha;
    },
    setStatus(sha, { context, state: st, description = "" }) {
      if (!statuses.has(sha)) statuses.set(sha, []);
      statuses.get(sha).push({ context, state: st, description });
      tryAutoMerge();
    },
    // Paths changed merge-base..head, with the merge-base's text, main's current text and the head's text.
    prDiff(n) {
      const pr = prs.find((p) => p.number === n);
      const baseSha = branches.get(pr.base.ref);
      const mb = mergeBase(baseSha, pr.head.sha);
      return [...changed(mb, pr.head.sha)].sort().map((path) => ({
        path, base: filesAt(mb).get(path), main: filesAt(baseSha).get(path), head: filesAt(pr.head.sha).get(path),
      }));
    },
    // Commits on the PR's head that its base doesn't have, oldest first.
    commitsOn(n) {
      const pr = prs.find((p) => p.number === n);
      const onBase = ancestors(branches.get(pr.base.ref));
      const out = [];
      for (let c = pr.head.sha; c && !onBase.has(c); c = commits.get(c).parent) {
        const { message, path } = commits.get(c);
        out.unshift({ message, path });
      }
      return out;
    },
  };

  async function fetch(url, opts = {}) {
    const u = new URL(url);
    const method = (opts.method ?? "GET").toUpperCase();
    if (u.origin !== API) throw new Error(`fake GitHub: unexpected ${method} ${url}`);
    const route = routes.find(([m, re]) => m === method && re.test(u.pathname));
    if (!route) throw new Error(`fake GitHub: unexpected ${method} ${u.pathname}`);
    state.calls.push(`${method} ${u.pathname}${u.search}`);
    state.intercept?.(method, u.pathname);
    const [, re, handle, needsToken = true] = route;
    const headers = new Headers(opts.headers ?? {});
    if (needsToken && headers.get("authorization") !== `Bearer ${TOKEN}`) return reply(401, { message: "Bad credentials" });
    let body;
    if (opts.body !== undefined) body = JSON.parse(opts.body);
    return handle({ m: re.exec(u.pathname), q: u.searchParams, body });
  }

  return { fetch, state };
}
