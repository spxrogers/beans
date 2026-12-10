// Turns a signed-in person's submission into a commit on their bot PR.
// One open bot PR per person: later submissions add commits to it, and a
// stuck one is closed and its still-valid lines carried to a fresh PR.
import { validateChange, validateLine, validateCan, validateWeights } from "./validate.mjs";
import { slugify, weightedScore } from "./aggregate.mjs";
import { CATS, CAN_ID_RE, LOGIN_RE, DEFAULT_WEIGHTS, LIMITS } from "./schema.mjs";
import { GitHubError } from "./github.mjs";

export class SubmitError extends Error {
  constructor(status, code, details) {
    super(code);
    this.name = "SubmitError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
const invalid = (...details) => new SubmitError(400, "invalid", details);
const notFound = () => new SubmitError(404, "not-found");
// The change would leave things exactly as they are.
const unchanged = () => new SubmitError(400, "unchanged", ["Nothing changed."]);

// Thrown when the PR we just added to turned out to be closed or merged.
class PrGoneError extends Error {}

const OWNER_ONLY = new Set(["editCan", "weights", "remove", "block"]);
const CHANGE_TYPES = new Set(["rate", "retract", ...OWNER_ONLY]);
const BLOCKED_PATH = "data/blocked.json";
const WEIGHTS_PATH = "data/weights.json";
const canPath = (id) => `data/cans/${id}.json`;
const ratingsPath = (login) => `data/ratings/${login}.jsonl`;
const prRef = (pr) => ({ number: pr.number, url: pr.html_url });

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const q = (v) => JSON.stringify(String(v).slice(0, 40));
// Can names and the like land in commit titles: keep them on one line.
const oneLine = (s) => String(s).replace(/\s+/g, " ").trim();
const toTs = (ms) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
const pretty = (obj) => JSON.stringify(obj, null, 2) + "\n";

function parseOrNull(text) {
  try { return JSON.parse(text); } catch { return null; }
}

// Non-blank lines of a JSONL text, with their parsed objects (null if not JSON).
function rows(text) {
  return (text ?? "").split("\n").filter((raw) => raw.trim() !== "").map((raw) => ({ raw, obj: parseOrNull(raw) }));
}

function lastTs(text) {
  const all = rows(text);
  for (let i = all.length - 1; i >= 0; i--) if (typeof all[i].obj?.ts === "string") return all[i].obj.ts;
  return null;
}

// Whole seconds, and always after the file's last line (the validator wants strictly increasing ts).
function nextTs(text, now) {
  let t = Math.floor(now.getTime() / 1000) * 1000;
  const last = Date.parse(lastTs(text) ?? "");
  if (Number.isFinite(last)) t = Math.max(t, last + 1000);
  return toTs(t);
}

function repoApi(gh, repo) {
  const R = `/repos/${repo}`;
  const is404 = (e) => e instanceof GitHubError && e.status === 404;
  return {
    async headSha(branch) {
      return (await gh("GET", `${R}/git/ref/heads/${branch}`)).json.object.sha;
    },
    async mergeBase(baseSha, headSha) {
      return (await gh("GET", `${R}/compare/${baseSha}...${headSha}`)).json.merge_base_commit.sha;
    },
    // Every path the branch changes since it left base (the PR's whole diff).
    async changedPaths(baseSha, headSha) {
      const { json } = await gh("GET", `${R}/compare/${baseSha}...${headSha}`);
      return (json.files ?? []).map((f) => f.filename);
    },
    // {text, sha} or null when the file doesn't exist at ref.
    async read(path, ref) {
      try {
        const { json } = await gh("GET", `${R}/contents/${path}?ref=${encodeURIComponent(ref)}`);
        if (typeof json?.content !== "string") throw new GitHubError(502, `${path} is not a file`);
        // Over 1 MB GitHub sends encoding "none" and no content: fail rather than read it as empty.
        if (json.encoding !== "base64") throw new GitHubError(502, `${path} is too large to read through the contents API`);
        return { text: Buffer.from(json.content, "base64").toString("utf8"), sha: json.sha };
      } catch (e) {
        if (is404(e)) return null;
        throw e;
      }
    },
    async canIds(ref) {
      try {
        const { json } = await gh("GET", `${R}/contents/data/cans?ref=${encodeURIComponent(ref)}`);
        return new Set(json.filter((e) => e.type === "file" && e.name.endsWith(".json")).map((e) => e.name.slice(0, -5)));
      } catch (e) {
        if (is404(e)) return new Set();
        throw e;
      }
    },
    async createdAt(login) {
      try {
        const d = new Date((await gh("GET", `/users/${login}`)).json.created_at);
        return Number.isNaN(d.getTime()) ? null : d;
      } catch (e) {
        if (is404(e)) return null;
        throw e;
      }
    },
  };
}

async function listBotPrs(gh, repo, { login, botLogin, state, sort, maxPages }) {
  const prefix = `rating/${login}/`;
  const bot = botLogin.toLowerCase();
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    const { json } = await gh("GET", `/repos/${repo}/pulls?state=${state}&sort=${sort}&direction=desc&per_page=100&page=${page}`);
    for (const p of json) {
      if (String(p.user?.login).toLowerCase() === bot && String(p.head?.ref).startsWith(prefix)) out.push(p);
    }
    if (json.length < 100) break;
  }
  return out;
}

// The PR's full details, plus why it is stuck (null if it isn't).
async function inspectPr(gh, repo, number) {
  const { json: pr } = await gh("GET", `/repos/${repo}/pulls/${number}`);
  const { json: st } = await gh("GET", `/repos/${repo}/commits/${pr.head.sha}/status`);
  const validate = (st.statuses ?? []).find((s) => s.context === "validate");
  let reason = null;
  if (validate?.state === "failure") reason = validate.description || "the validate check failed";
  else if (pr.mergeable === false) reason = "it no longer merges cleanly with main";
  return { pr, reason };
}

// The branch as we're about to leave it: reads come from `ref`, and puts
// queue commits (one per path; re-putting a path moves it to the end).
function workspace(api, ref, baseSha) {
  const branchCache = new Map();
  const baseCache = new Map();
  const writes = new Map();
  const load = async (cache, at, path) => {
    if (!cache.has(path)) cache.set(path, await api.read(path, at) ?? { text: null, sha: null });
    return cache.get(path);
  };
  return {
    writes,
    addedCans: new Set(), // can ids this branch adds that base doesn't have
    current: (path) => load(branchCache, ref, path), // before our writes: {text, sha}
    async text(path) {
      return writes.has(path) ? writes.get(path).text : (await load(branchCache, ref, path)).text;
    },
    async base(path) {
      return (await load(ref === baseSha ? branchCache : baseCache, baseSha, path)).text;
    },
    put(path, text, message) {
      writes.delete(path);
      writes.set(path, { text, message });
    },
  };
}

async function readCan(ws, id) {
  const text = await ws.text(canPath(id));
  const can = text === null ? null : parseOrNull(text);
  return isObj(can) ? can : null;
}
const canName = (can, id) => oneLine(can ? `${can.brand} ${can.product}` : id);

// Lines the stuck PR added (head minus merge-base, so lines removed on main
// since stay removed) and their new can files, kept if they still pass on the
// current base. A can whose id now exists on base is dropped and its lines
// point at the existing can.
async function carryOver({ api, ws, stuck, login, canIds, now, baseSha }) {
  const path = ratingsPath(login);
  const headSha = stuck.head.sha;
  const mbSha = await api.mergeBase(baseSha, headSha);
  const onMergeBase = new Set(rows((await api.read(path, mbSha))?.text).map((r) => r.raw));
  const baseText = (await ws.base(path)) ?? "";
  let prev = lastTs(baseText); // carried lines are appended to the current base
  const kept = [];
  const cans = new Map();
  for (const { raw, obj } of rows((await api.read(path, headSha))?.text)) {
    if (onMergeBase.has(raw) || validateLine(obj).length) continue;
    const t = Date.parse(obj.ts);
    if (t - now.getTime() > LIMITS.futureMs || now.getTime() - t > LIMITS.pastMs) continue;
    if (prev !== null && obj.ts <= prev) continue;
    if (!canIds.has(obj.can) && !cans.has(obj.can)) {
      const file = await api.read(canPath(obj.can), headSha);
      const can = file && parseOrNull(file.text);
      if (!isObj(can) || validateCan(can, { id: obj.can }).length || can.addedBy !== login) continue;
      cans.set(obj.can, file.text);
    }
    kept.push(raw);
    prev = obj.ts;
  }
  for (const [id, text] of cans) {
    ws.put(canPath(id), text, `Carry over can ${id} from #${stuck.number}`);
    ws.addedCans.add(id);
  }
  if (kept.length) {
    ws.put(path, baseText + kept.map((l) => l + "\n").join(""), `Carry over ${kept.length} rating(s) from #${stuck.number}`);
  }
}

// ---- the changes ------------------------------------------------------------

function cleanScores(s) {
  if (s === undefined) return {};
  if (!isObj(s)) return s;
  return Object.fromEntries(Object.entries(s).filter(([, v]) => v !== null && v !== ""));
}

async function officialWeights(ws) {
  const w = parseOrNull((await ws.base(WEIGHTS_PATH)) ?? "");
  return validateWeights(w).length ? DEFAULT_WEIGHTS : w;
}

const sameName = (a, b) => typeof a === "string" && typeof b === "string" && a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

const sameCan = (can, facts) => !!can && sameName(can.brand, facts.brand) && sameName(can.product, facts.product);

// A can this branch adds, added by `login`, with the same brand and product.
async function ownAddedCan(ws, login, facts) {
  for (const id of ws.addedCans) {
    const can = await readCan(ws, id);
    if (can && can.addedBy === login && sameCan(can, facts)) return { id, can };
  }
  return null;
}

// A can already on base with the same brand and product (anyone's: only the rating is attached to it).
async function baseCan(ws, canIds, facts) {
  if (typeof facts.brand !== "string" || typeof facts.product !== "string") return null;
  const ids = [...canIds].sort();
  for (let i = 0; i < ids.length; i += 20) {
    const batch = ids.slice(i, i + 20);
    const texts = await Promise.all(batch.map((id) => ws.base(canPath(id))));
    for (let j = 0; j < batch.length; j++) {
      const can = texts[j] === null ? null : parseOrNull(texts[j]);
      if (isObj(can) && sameCan(can, facts)) return { id: batch[j], can };
    }
  }
  return null;
}

// Same scores, notes, tasted and retract, whatever the ts.
const sameContent = (a, b) => {
  const key = (e) => JSON.stringify([
    Object.entries(isObj(e.s) ? e.s : {}).sort(([x], [y]) => (x < y ? -1 : 1)),
    e.notes ?? null, e.tasted ?? null, e.retract === true,
  ]);
  return key(a) === key(b);
};

async function rate({ ws, change, login, canIds, now }) {
  const hasCan = change.can !== undefined;
  let reuseAdded = false;
  if (hasCan === (change.newCan !== undefined)) throw invalid("give either can or newCan");
  const path = ratingsPath(login);
  const current = (await ws.text(path)) ?? "";
  const ts = nextTs(current, now);
  let can, id;
  if (hasCan) {
    id = change.can;
    if (typeof id !== "string" || !CAN_ID_RE.test(id)) throw invalid("can must be a can id (a-z, 0-9, -, up to 48)");
    can = await readCan(ws, id);
    if (!can) throw invalid(`unknown can ${q(id)}`);
  } else {
    if (!isObj(change.newCan)) throw invalid("newCan must be an object of can facts");
    const { id: _id, addedBy: _by, addedAt: _at, ...facts } = change.newCan;
    // A retry of a stuck newCan: its can file was just carried over (or is already on
    // this person's open PR), so rate that can rather than mint "<id>-2". A can that is
    // already on base is rated as it is; its file is never touched.
    const same = (await ownAddedCan(ws, login, facts)) ?? (await baseCan(ws, canIds, facts));
    if (same) {
      ({ id, can } = same);
      reuseAdded = true;
    } else {
      id = slugify(String(facts.brand ?? ""), String(facts.product ?? ""), new Set([...canIds, ...ws.addedCans]));
      can = { id, ...facts, addedBy: login, addedAt: ts };
    }
  }

  const entry = { ts, can: id, s: cleanScores(change.s) };
  if (change.notes !== undefined && change.notes !== "") entry.notes = change.notes;
  if (change.tasted !== undefined && change.tasted !== "") entry.tasted = change.tasted;

  const score = weightedScore(entry.s, await officialWeights(ws));
  const message = score === null
    ? `@${login} adds notes on ${canName(can, id)}`
    : `@${login} rates ${canName(can, id)}: ${score.toFixed(2)}`;

  // A retry of a rating that is already on this branch but not yet on base (carried over
  // from a stuck PR, or added to the open one by a request the page gave up on): don't
  // append it twice. Its ts comes back, so the page's pending entry still clears on merge.
  const onBase = new Set(rows(await ws.base(path)).map((r) => r.raw));
  const prior = rows(current).filter((r) => r.obj?.can === id).pop();
  if (prior && !onBase.has(prior.raw) && isObj(prior.obj) && sameContent(prior.obj, entry)) {
    return { message, ts, entry: prior.obj, canId: hasCan ? undefined : id }; // ts names a new branch only
  }
  if (!hasCan && !reuseAdded) {
    ws.put(canPath(id), pretty(can), message);
    ws.addedCans.add(id);
  }
  ws.put(path, current + JSON.stringify(entry) + "\n", message);
  return { message, ts, entry, canId: hasCan ? undefined : id };
}

async function retract({ ws, change, login, now }) {
  const id = change.can;
  if (typeof id !== "string" || !CAN_ID_RE.test(id)) throw invalid("can must be a can id (a-z, 0-9, -, up to 48)");
  const path = ratingsPath(login);
  const current = (await ws.text(path)) ?? "";
  const latest = rows(current).filter((r) => r.obj?.can === id).pop()?.obj;
  if (!latest || latest.retract) throw invalid(`you have no rating of ${q(id)} to retract`);
  const ts = nextTs(current, now);
  const entry = { ts, can: id, retract: true };
  const message = `@${login} retracts ${canName(await readCan(ws, id), id)}`;
  ws.put(path, current + JSON.stringify(entry) + "\n", message);
  return { message, ts, entry };
}

async function editCan({ ws, change }) {
  const { id, facts } = change;
  if (typeof id !== "string" || !CAN_ID_RE.test(id)) throw invalid("id must be a can id (a-z, 0-9, -, up to 48)");
  if (!isObj(facts)) throw invalid("facts must be an object");
  const existing = await readCan(ws, id);
  if (!existing) throw notFound();
  // A blank fact the file doesn't have yet counts as the same.
  if (Object.entries(facts).every(([k, v]) => existing[k] === v || (existing[k] === undefined && v === ""))) throw unchanged();
  const message = `Edit can ${id}`;
  ws.put(canPath(id), pretty({ ...existing, ...facts, id, addedBy: existing.addedBy, addedAt: existing.addedAt }), message);
  return { message };
}

async function setWeights({ ws, change }) {
  const w = change.weights;
  const errs = validateWeights(w);
  if (errs.length) throw invalid(...errs);
  const current = parseOrNull((await ws.text(WEIGHTS_PATH)) ?? "");
  if (!validateWeights(current).length && CATS.every((k) => current[k] === w[k])) throw unchanged();
  const message = `Set weights ${CATS.map((k) => w[k]).join("/")}`;
  ws.put(WEIGHTS_PATH, JSON.stringify(Object.fromEntries(CATS.map((k) => [k, w[k]]))) + "\n", message);
  return { message };
}

const loginOf = (who) => {
  const l = typeof who === "string" ? who.toLowerCase() : "";
  if (!LOGIN_RE.test(l)) throw invalid("who must be a GitHub login");
  return l;
};

// Removes every line `who` has for the can of the line at `ts`. Removing only that line
// would let the build promote their older line for the can, bringing an old rating back.
async function removeLine({ ws, change }) {
  const who = loginOf(change.who);
  if (typeof change.ts !== "string") throw invalid("ts must be the entry's timestamp");
  const path = ratingsPath(who);
  const text = await ws.text(path);
  if (text === null) throw notFound();
  const all = rows(text);
  const hit = all.find((r) => r.obj?.ts === change.ts);
  if (!hit) throw notFound();
  const can = hit.obj.can;
  const keep = all.filter((r) => !(isObj(r.obj) && r.obj.can === can));
  const n = all.length - keep.length;
  const message = `Remove @${who}'s rating of ${canName(await readCan(ws, can), can)}${n > 1 ? ` (${n} lines)` : ""}`;
  ws.put(path, keep.map((r) => r.raw + "\n").join(""), message);
  return { message };
}

async function block({ ws, change, owner }) {
  const who = loginOf(change.who);
  if (who === owner) throw invalid("the owner can't be blocked");
  const list = parseOrNull((await ws.text(BLOCKED_PATH)) ?? "");
  if (!Array.isArray(list)) throw new SubmitError(500, "config");
  if (list.includes(who)) throw invalid(`@${who} is already blocked`);
  const message = `Block @${who}`;
  ws.put(BLOCKED_PATH, JSON.stringify([...list, who]) + "\n", message);
  return { message };
}

const APPLY = { rate, retract, editCan, weights: setWeights, remove: removeLine, block };

// ---- submit -------------------------------------------------------------------

const AUTO_MERGE = `mutation($pullRequestId: ID!) {
  enablePullRequestAutoMerge(input: {pullRequestId: $pullRequestId, mergeMethod: SQUASH}) { pullRequest { number } }
}`;

const AUTO_MERGE_TRIES = 4;
const AUTO_MERGE_WAIT_MS = 500; // waits 0.5 s, 1 s, 1.5 s between tries: 3 s at most
const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// true once auto-merge is on (or the PR merged), false if GitHub refused, e.g. while
// "Allow auto-merge" is off. The PR exists either way, and the next submission tries again.
//
// GitHub refuses auto-merge on a PR it sees as clean (green and mergeable), so then we
// merge it directly. But GitHub works out the merge state in the background: right after
// we push to a green PR that was waiting (merging was paused), it can still call the PR
// clean while the direct merge is refused because the new head has no validate result
// yet. So when the direct merge is refused, wait a moment and ask for auto-merge again.
async function enableAutoMerge(gh, graphql, repo, pr, sleep) {
  const log = (step, e) => console.warn(`auto-merge #${pr.number} ${step}: ${e.message}`);
  for (let attempt = 1; ; attempt++) {
    try {
      await graphql(AUTO_MERGE, { pullRequestId: pr.node_id });
      return true;
    } catch (e) {
      if (!(e instanceof GitHubError)) throw e;
      log("enable", e);
      if (!/clean status/i.test(e.message)) break;
    }
    try {
      await gh("PUT", `/repos/${repo}/pulls/${pr.number}/merge`, { merge_method: "squash" });
      return true;
    } catch (e) {
      if (!(e instanceof GitHubError)) throw e;
      log("merge", e);
    }
    if (attempt >= AUTO_MERGE_TRIES) break;
    await sleep(AUTO_MERGE_WAIT_MS * attempt);
  }
  // It may have merged in the meantime ("Pull request is closed").
  try {
    return (await gh("GET", `/repos/${repo}/pulls/${pr.number}`)).json.merged === true;
  } catch {
    return false;
  }
}

export async function submit(opts) {
  try {
    return await submitOnce(opts);
  } catch (e) {
    // The open PR merged (or was closed) under us: our commit is on a dead
    // branch, so redo the submission against the new base, once.
    if (e instanceof PrGoneError) return submitOnce(opts);
    throw e;
  }
}

async function submitOnce({ gh, graphql, repo, base, login, owner, botLogin, now, change, sleep = realSleep }) {
  if (!isObj(change) || !CHANGE_TYPES.has(change.type)) throw invalid("unknown change");
  if (OWNER_ONLY.has(change.type) && login !== owner) throw new SubmitError(403, "owner-only");

  const api = repoApi(gh, repo);
  const baseSha = await api.headSha(base);
  const canIds = await api.canIds(baseSha);
  const blocked = parseOrNull((await api.read(BLOCKED_PATH, baseSha))?.text ?? "");
  if (!Array.isArray(blocked)) throw new SubmitError(500, "config");
  const accountCreatedAt = login === owner ? null : await api.createdAt(login);

  const open = (await listBotPrs(gh, repo, { login, botLogin, state: "open", sort: "created", maxPages: 10 }))[0];
  const inspected = open ? await inspectPr(gh, repo, open.number) : null;
  if (inspected && inspected.pr.state !== "open") throw new PrGoneError();
  const reuse = inspected && !inspected.reason ? inspected.pr : null;
  const stuck = inspected?.reason ? inspected : null;

  // Read the reused PR at its head sha: a branch name can vanish when the PR merges.
  const ws = workspace(api, reuse ? reuse.head.sha : baseSha, baseSha);
  if (reuse) for (const id of await api.canIds(reuse.head.sha)) if (!canIds.has(id)) ws.addedCans.add(id);
  if (stuck) await carryOver({ api, ws, stuck: stuck.pr, login, canIds, now, baseSha });

  const result = await APPLY[change.type]({ ws, change, login, owner, canIds, now });

  // What the PR will change versus base once this commit lands.
  const paths = new Set([...ws.writes.keys(), ratingsPath(login), ...[...ws.addedCans].map(canPath)]);
  const files = [];
  const diff = async (path) => {
    const before = await ws.base(path);
    const after = await ws.text(path);
    if (after === null || after === before) return;
    files.push({ path, status: before === null ? "added" : "modified", before, after });
  };
  for (const path of paths) await diff(path);
  // Nothing differs from base. With no open PR that means the change was a no-op.
  if (files.length === 0 && !reuse) throw unchanged();
  // On the open PR, look at its whole diff: other paths it changes (an owner's block,
  // facts edit, ...) still count. Only if none do did this change undo everything the
  // PR did: then commit it and close the PR, which could never pass the check.
  if (files.length === 0) {
    for (const path of await api.changedPaths(baseSha, reuse.head.sha)) if (!paths.has(path)) await diff(path);
  }
  const emptied = files.length === 0;
  const check = emptied ? { ok: true } : validateChange({
    files, login, owner, now, canIds,
    blocked: new Set(blocked.map((l) => String(l).toLowerCase())), accountCreatedAt,
  });
  if (!check.ok) throw invalid(...check.errors);

  const branch = reuse ? reuse.head.ref : `rating/${login}/${(result.ts ?? toTs(now.getTime())).replaceAll(":", "")}`;
  if (!reuse) await gh("POST", `/repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: baseSha });
  for (const [path, { text, message }] of ws.writes) {
    const { sha } = await ws.current(path);
    const body = { message, content: Buffer.from(text, "utf8").toString("base64"), branch };
    if (sha) body.sha = sha;
    try {
      await gh("PUT", `/repos/${repo}/contents/${path}`, body);
    } catch (e) {
      // A missing branch usually means the PR merged and its branch was deleted.
      if (reuse && e instanceof GitHubError && (e.status === 404 || e.status === 422)) {
        const { json: latest } = await gh("GET", `/repos/${repo}/pulls/${reuse.number}`);
        if (latest.state !== "open") throw new PrGoneError();
      }
      throw e;
    }
  }

  let pr;
  if (reuse) {
    ({ json: pr } = await gh("GET", `/repos/${repo}/pulls/${reuse.number}`));
    if (pr.state !== "open") throw new PrGoneError();
    if (emptied) {
      await gh("POST", `/repos/${repo}/issues/${pr.number}/comments`, {
        body: "Nothing left to change: the last commit put everything back the way it is on main, so this PR is closed.",
      });
      await gh("PATCH", `/repos/${repo}/pulls/${pr.number}`, { state: "closed" });
      return { pr: prRef(pr), closed: true };
    }
  } else {
    ({ json: pr } = await gh("POST", `/repos/${repo}/pulls`, {
      title: result.message, head: branch, base,
      body: `Submitted on the Refried Index by @${login}.\n\nRated-by: ${login}`,
    }));
    if (stuck) {
      await gh("POST", `/repos/${repo}/issues/${stuck.pr.number}/comments`, {
        body: `These beans got stuck: ${stuck.reason}\n\nRefrying in #${pr.number}. Ratings that still pass came along; the rest stayed behind.`,
      });
      await gh("PATCH", `/repos/${repo}/pulls/${stuck.pr.number}`, { state: "closed" });
    }
  }
  const autoMerge = pr.auto_merge ? true : await enableAutoMerge(gh, graphql, repo, pr, sleep);

  const out = { pr: prRef(pr) };
  if (!autoMerge) out.autoMerge = false;
  if (result.entry) out.entry = result.entry;
  if (result.canId) out.canId = result.canId;
  return out;
}

export async function pendingStatus({ gh, repo, login, botLogin }) {
  const [open] = await listBotPrs(gh, repo, { login, botLogin, state: "open", sort: "created", maxPages: 10 });
  if (open) {
    const { pr, reason } = await inspectPr(gh, repo, open.number);
    return reason ? { state: "failed", pr: prRef(pr), reason } : { state: "pending", pr: prRef(pr) };
  }
  const [last] = await listBotPrs(gh, repo, { login, botLogin, state: "closed", sort: "updated", maxPages: 1 });
  if (!last) return { state: "none" };
  if (last.merged_at) return { state: "merged", pr: prRef(last) };
  return { state: "failed", pr: prRef(last), reason: "it was closed without merging" };
}
