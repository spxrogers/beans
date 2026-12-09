// The one validator shared by the API, the PR check and the data build.
// Every error is a short human-readable string.

import {
  CATS, CAN_FIELDS, CAN_ID_RE, LOGIN_RE, TS_RE, DATE_RE, LIMITS,
} from "./schema.mjs";

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const has = (o, k) => Object.hasOwn(o, k);

function isRealTs(v) {
  if (typeof v !== "string" || !TS_RE.test(v)) return false;
  const d = new Date(v);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 19) + "Z" === v;
}

function isRealDate(v) {
  if (typeof v !== "string" || !DATE_RE.test(v)) return false;
  const d = new Date(v + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

// Attacker-controlled text goes into error strings (and PR comments), so
// always quote it and cap its length.
const q = (v) => JSON.stringify(String(v).slice(0, 40));

const MAX_ERRORS = 50;
function capErrors(errs) {
  if (errs.length <= MAX_ERRORS) return errs;
  return [...errs.slice(0, MAX_ERRORS), `…and ${errs.length - MAX_ERRORS} more`];
}

const isHalfStep = (v) =>
  typeof v === "number" && Number.isFinite(v) && v >= 1 && v <= 5 && v * 2 === Math.round(v * 2);

const isLogin = (v) => typeof v === "string" && LOGIN_RE.test(v);

// ---- single objects -------------------------------------------------------

const LINE_KEYS = new Set(["ts", "can", "s", "notes", "tasted", "retract"]);

export function validateLine(obj) {
  if (!isObj(obj)) return ["line must be a JSON object"];
  const errs = [];
  for (const k of Object.keys(obj)) {
    if (!LINE_KEYS.has(k)) errs.push(`unknown field ${q(k)}`);
  }
  if (!isRealTs(obj.ts)) errs.push("ts must be YYYY-MM-DDTHH:MM:SSZ (UTC, whole seconds)");
  if (typeof obj.can !== "string" || !CAN_ID_RE.test(obj.can)) errs.push("can must be a can id (a-z, 0-9, -, up to 48)");

  if (has(obj, "retract")) {
    if (obj.retract !== true) errs.push("retract must be true");
    for (const k of ["s", "notes", "tasted"]) {
      if (has(obj, k)) errs.push(`retract line must not have ${k}`);
    }
    return errs;
  }

  let scored = 0;
  if (!has(obj, "s") || !isObj(obj.s)) {
    errs.push("s must be an object of scores");
  } else {
    for (const [k, v] of Object.entries(obj.s)) {
      if (!CATS.includes(k)) errs.push(`unknown category ${q(k)}`);
      else if (!isHalfStep(v)) errs.push(`${k} must be 1–5 in steps of 0.5`);
      else scored++;
    }
  }
  if (has(obj, "notes")) {
    if (typeof obj.notes !== "string") errs.push("notes must be a string");
    else if (obj.notes.length > LIMITS.notes) errs.push(`notes must be at most ${LIMITS.notes} characters`);
  }
  if (has(obj, "tasted") && !isRealDate(obj.tasted)) errs.push("tasted must be YYYY-MM-DD");
  if (isObj(obj.s) && Object.keys(obj.s).length === 0 && !(typeof obj.notes === "string" && obj.notes.length > 0)) {
    errs.push("a rating needs at least one score or a note");
  }
  return errs;
}

export function validateCan(obj, { id } = {}) {
  if (!isObj(obj)) return ["can must be a JSON object"];
  const errs = [];
  for (const k of Object.keys(obj)) {
    if (!has(CAN_FIELDS, k)) errs.push(`unknown field ${q(k)}`);
  }
  for (const [k, rule] of Object.entries(CAN_FIELDS)) {
    if (!has(obj, k)) {
      if (rule.required) errs.push(`${k} is required`);
      continue;
    }
    const v = obj[k];
    switch (rule.type) {
      case "id":
        if (typeof v !== "string" || !CAN_ID_RE.test(v)) errs.push("id must be a can id (a-z, 0-9, -, up to 48)");
        else if (id !== undefined && v !== id) errs.push(`id ${q(v)} must match the filename id ${q(id)}`);
        break;
      case "string":
        if (typeof v !== "string") errs.push(`${k} must be a string`);
        else if (rule.required && v.trim() === "") errs.push(`${k} is required`);
        else if (v.length > rule.max) errs.push(`${k} must be at most ${rule.max} characters`);
        break;
      case "enum":
        if (!rule.values.includes(v)) errs.push(`${k} must be one of ${rule.values.map((x) => JSON.stringify(x)).join(", ")}`);
        break;
      case "number":
        if (v !== "" && !(typeof v === "number" && Number.isFinite(v) && v >= 0)) errs.push(`${k} must be a number ≥ 0 or ""`);
        break;
      case "login":
        if (!isLogin(v)) errs.push(`${k} must be a lowercase GitHub login`);
        break;
      case "ts":
        if (!isRealTs(v)) errs.push(`${k} must be YYYY-MM-DDTHH:MM:SSZ`);
        break;
    }
  }
  return errs;
}

export function validateWeights(obj) {
  if (!isObj(obj)) return ["weights must be a JSON object"];
  const errs = [];
  for (const k of Object.keys(obj)) {
    if (!CATS.includes(k)) errs.push(`unknown category ${q(k)}`);
  }
  for (const k of CATS) {
    if (!has(obj, k)) errs.push(`${k} is missing`);
    else if (!(Number.isInteger(obj[k]) && obj[k] >= 0 && obj[k] <= 5)) errs.push(`${k} must be a whole number 0–5`);
  }
  return errs;
}

function validateBlocked(arr) {
  if (!Array.isArray(arr)) return ["blocked list must be an array of logins"];
  const errs = [];
  arr.forEach((l, i) => {
    if (!isLogin(l)) errs.push(`entry ${i + 1} must be a lowercase GitHub login`);
  });
  return errs;
}

// ---- files ----------------------------------------------------------------

// Split JSONL text into [{n, obj, err}]. Text must be "" or end in "\n".
function parseJsonl(text) {
  const out = [];
  if (text === "") return { entries: out, errors: [] };
  const errors = [];
  if (!text.endsWith("\n")) errors.push("file must end with a newline");
  const rows = text.split("\n");
  if (rows[rows.length - 1] === "") rows.pop();
  rows.forEach((row, i) => {
    const n = i + 1;
    if (row.trim() === "") return out.push({ n, obj: null, err: "blank line" });
    try {
      out.push({ n, obj: JSON.parse(row), err: null });
    } catch {
      out.push({ n, obj: null, err: "not valid JSON" });
    }
  });
  return { entries: out, errors };
}

// Validate a whole ratings file. Returns errors and the parsed entries.
function checkRatingsText(path, text, canIds) {
  const { entries, errors: fileErrs } = parseJsonl(text);
  const errs = fileErrs.map((e) => `${path}: ${e}`);
  let prev = null;
  for (const { n, obj, err } of entries) {
    if (err) { errs.push(`${path} line ${n}: ${err}`); continue; }
    for (const e of validateLine(obj)) errs.push(`${path} line ${n}: ${e}`);
    if (isObj(obj) && typeof obj.can === "string" && CAN_ID_RE.test(obj.can) && !canIds.has(obj.can)) {
      errs.push(`${path} line ${n}: unknown can ${q(obj.can)}`);
    }
    if (isObj(obj) && isRealTs(obj.ts)) {
      if (prev !== null && obj.ts <= prev) errs.push(`${path} line ${n}: ts must be later than the previous line`);
      prev = obj.ts;
    }
  }
  return { errs, entries };
}

function parseJson(path, text) {
  try {
    return { value: JSON.parse(text), errs: [] };
  } catch {
    return { value: undefined, errs: [`${path}: not valid JSON`] };
  }
}

function checkCanText(path, id, text) {
  const { value, errs } = parseJson(path, text);
  if (errs.length) return { errs, value };
  return { errs: validateCan(value, { id }).map((e) => `${path}: ${e}`), value };
}

function checkWeightsText(path, text) {
  const { value, errs } = parseJson(path, text);
  if (errs.length) return errs;
  return validateWeights(value).map((e) => `${path}: ${e}`);
}

function checkBlockedText(path, text) {
  const { value, errs } = parseJson(path, text);
  if (errs.length) return errs;
  return validateBlocked(value).map((e) => `${path}: ${e}`);
}

export function validateDataset({ cans, ratingFiles, weights, blocked }) {
  const errs = [];
  const canIds = new Set();
  for (const [id, obj] of cans ?? new Map()) {
    canIds.add(id);
    for (const e of validateCan(obj, { id })) errs.push(`data/cans/${id}.json: ${e}`);
  }
  for (const e of validateWeights(weights)) errs.push(`data/weights.json: ${e}`);
  for (const e of validateBlocked(blocked)) errs.push(`data/blocked.json: ${e}`);
  for (const [login, text] of ratingFiles ?? new Map()) {
    const path = isLogin(login) ? `data/ratings/${login}.jsonl` : `data/ratings/${q(login)}.jsonl`;
    if (!isLogin(login)) errs.push(`${path}: filename must be a lowercase GitHub login`);
    errs.push(...checkRatingsText(path, text, canIds).errs);
  }
  return capErrors(errs);
}

// ---- PR changes -----------------------------------------------------------

function classify(path) {
  let m;
  if ((m = /^data\/ratings\/([^/]+)\.jsonl$/.exec(path))) return { kind: "ratings", key: m[1], ok: isLogin(m[1]) };
  if ((m = /^data\/cans\/([^/]+)\.json$/.exec(path))) return { kind: "can", key: m[1], ok: CAN_ID_RE.test(m[1]) };
  if (path === "data/weights.json") return { kind: "weights", key: "", ok: true };
  if (path === "data/blocked.json") return { kind: "blocked", key: "", ok: true };
  return { kind: "other", key: "", ok: false };
}

// Number of complete lines in text that is "" or ends in "\n".
const lineCount = (t) => (t === "" ? 0 : t.split("\n").length - 1);

// Limit: this only sees the files in the change (plus ctx.ratingFiles, an
// optional Map<login,text> of ratings on main), so removing a can is judged
// against those references only.
export function validateChange(ctx) {
  const r = validateChangeInner(ctx);
  return { ...r, errors: capErrors(r.errors) };
}

function validateChangeInner(ctx) {
  const files = ctx.files ?? [];
  if (files.some((f) => !String(f.path).startsWith("data/"))) {
    return { ok: true, kind: "code", errors: [], newLines: [], newCans: [] };
  }

  const errors = [];
  const newLines = [];
  const newCans = [];
  if (!(ctx.now instanceof Date) || Number.isNaN(ctx.now.getTime())) {
    return { ok: false, kind: "data", errors: ["check time (now) is not a valid date"], newLines, newCans };
  }
  const now = ctx.now.getTime();
  const isOwner = ctx.login === ctx.owner;

  if (files.length === 0) errors.push("no files changed");
  if (!isLogin(ctx.login)) errors.push(`login ${q(ctx.login)} must be a lowercase GitHub login`);

  if (!isOwner) {
    if (ctx.blocked.has(ctx.login)) errors.push(`${ctx.login} is blocked`);
    if (!(ctx.accountCreatedAt instanceof Date) || Number.isNaN(ctx.accountCreatedAt.getTime())) {
      errors.push("GitHub account age could not be checked");
    } else if (now - ctx.accountCreatedAt.getTime() < LIMITS.accountAgeDays * 86400000) {
      errors.push(`GitHub account must be at least ${LIMITS.accountAgeDays} days old`);
    }
  }

  // Classify every path first.
  const items = [];
  for (const f of files) {
    const c = classify(f.path);
    const hostile = f.path.split("/").some((seg) => seg === "" || seg === "." || seg === "..") || f.path.includes("\\");
    if (hostile || !c.ok) {
      errors.push(`${q(f.path)}: not a recognised data file`);
      continue;
    }
    if (!["added", "modified", "removed"].includes(f.status)) {
      errors.push(`${f.path}: unknown status ${q(f.status)}`);
      continue;
    }
    items.push({ f, ...c });
  }

  if (!isOwner) {
    const ratings = items.filter((i) => i.kind === "ratings");
    if (ratings.length !== 1) {
      errors.push(`a PR must change exactly one ratings file (found ${ratings.length})`);
    }
    for (const i of items) {
      if (i.kind === "ratings") {
        if (i.key !== ctx.login) errors.push(`${i.f.path}: only ${ctx.login} may change this file`);
        if (i.f.status === "removed") errors.push(`${i.f.path}: ratings files cannot be removed`);
      } else if (i.kind === "can") {
        if (i.f.status !== "added") errors.push(`${i.f.path}: existing cans can only be edited by the owner`);
      } else {
        errors.push(`${i.f.path}: only the owner may change this file`);
      }
    }
  }

  for (const i of items) {
    if (i.f.status === "removed" && (i.kind === "weights" || i.kind === "blocked")) {
      errors.push(`${i.f.path}: this file cannot be removed`);
    }
  }

  // Cans first, so rating lines can point at cans added in the same PR.
  const knownCans = new Set(ctx.canIds);
  for (const i of items.filter((x) => x.kind === "can")) {
    const { f } = i;
    if (f.status === "removed") continue;
    if (f.status === "added" && ctx.canIds.has(i.key)) {
      errors.push(`${f.path}: can "${i.key}" already exists`);
      continue;
    }
    if (f.status === "modified" && !ctx.canIds.has(i.key)) {
      errors.push(`${f.path}: can "${i.key}" does not exist yet`);
      continue;
    }
    if (typeof f.after !== "string") { errors.push(`${f.path}: missing file contents`); continue; }
    const { errs, value } = checkCanText(f.path, i.key, f.after);
    errors.push(...errs);
    if (errs.length === 0) {
      if (!isOwner && value.addedBy !== ctx.login) errors.push(`${f.path}: addedBy must be ${ctx.login}`);
      if (f.status === "added") { newCans.push(value); knownCans.add(i.key); }
    }
  }

  if (!isOwner && newCans.length > LIMITS.cansPerPr) {
    errors.push(`at most ${LIMITS.cansPerPr} new cans per PR (found ${newCans.length})`);
  }

  for (const i of items) {
    const { f } = i;
    if (f.status === "removed") continue;
    if (i.kind === "weights" || i.kind === "blocked") {
      if (typeof f.after !== "string") { errors.push(`${f.path}: missing file contents`); continue; }
      errors.push(...(i.kind === "weights" ? checkWeightsText(f.path, f.after) : checkBlockedText(f.path, f.after)));
      continue;
    }
    if (i.kind !== "ratings") continue;

    if (typeof f.after !== "string") { errors.push(`${f.path}: missing file contents`); continue; }
    const before = f.before ?? "";
    if (f.status === "modified" && typeof f.before !== "string") {
      errors.push(`${f.path}: missing previous contents`);
      continue;
    }
    if (f.status === "added" && before !== "") errors.push(`${f.path}: added file already has contents`);

    const { errs, entries } = checkRatingsText(f.path, f.after, knownCans);
    errors.push(...errs);

    const beforeOk = before === "" || before.endsWith("\n");
    const isAppend = f.after.startsWith(before);
    if (!beforeOk) errors.push(`${f.path}: existing file does not end in a newline`);
    if (!isAppend) {
      if (!isOwner) errors.push(`${f.path}: ratings are append-only (existing lines changed)`);
      continue;
    }
    if (!beforeOk) continue;

    const added = entries.slice(lineCount(before));
    if (!isOwner && added.length === 0) errors.push(`${f.path}: no new rating lines`);
    for (const { n, obj } of added) {
      if (!isObj(obj)) continue;
      if (isRealTs(obj.ts)) {
        const t = Date.parse(obj.ts);
        if (t - now > LIMITS.futureMs) errors.push(`${f.path} line ${n}: ts is more than 5 minutes in the future`);
        else if (now - t > LIMITS.pastMs) errors.push(`${f.path} line ${n}: ts is more than 7 days old`);
      }
      newLines.push(obj);
    }
  }

  // Removed cans must not be referenced by any line we can see.
  const removedCans = items.filter((i) => i.kind === "can" && i.f.status === "removed");
  if (removedCans.length) {
    const referenced = new Set();
    const touched = new Set(items.filter((i) => i.kind === "ratings").map((i) => i.key));
    const texts = items.filter((i) => i.kind === "ratings" && i.f.status !== "removed").map((i) => i.f.after);
    for (const [login, text] of ctx.ratingFiles ?? new Map()) if (!touched.has(login)) texts.push(text);
    for (const t of texts) {
      if (typeof t !== "string") continue;
      for (const { obj } of parseJsonl(t).entries) if (isObj(obj) && typeof obj.can === "string") referenced.add(obj.can);
    }
    for (const i of removedCans) {
      if (referenced.has(i.key)) errors.push(`${i.f.path}: can ${q(i.key)} still has ratings`);
    }
  }

  if (newLines.length > LIMITS.linesPerPr && !isOwner) {
    errors.push(`at most ${LIMITS.linesPerPr} new rating lines per PR (found ${newLines.length})`);
  }

  const ok = errors.length === 0;
  return { ok, kind: "data", errors, newLines: ok ? newLines : [], newCans: ok ? newCans : [] };
}
