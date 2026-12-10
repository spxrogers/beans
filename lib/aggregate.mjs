// Pure aggregation helpers shared by the data build and the page's tests.
import { CATS } from "./schema.mjs";

export function parseJsonl(text) {
  return String(text).split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l));
}

// Newest entry per (login, can) wins; a retraction removes the rating.
// Blocked logins are dropped. Entries are in file order, which validation
// guarantees is ts order, so ties on ts resolve to the later line.
export function latestPerPerson(entriesByLogin, blocked = new Set()) {
  const out = [];
  for (const [login, entries] of entriesByLogin) {
    if (blocked.has(login)) continue;
    const latest = new Map();
    for (const e of entries) {
      const prev = latest.get(e.can);
      if (!prev || e.ts >= prev.ts) latest.set(e.can, e);
    }
    for (const e of latest.values()) {
      if (e.retract) continue;
      const r = { by: login, can: e.can, ts: e.ts, s: e.s };
      if (e.notes !== undefined) r.notes = e.notes;
      if (e.tasted !== undefined) r.tasted = e.tasted;
      out.push(r);
    }
  }
  return out;
}

export function weightedScore(s, weights) {
  let n = 0;
  let d = 0;
  for (const k of CATS) {
    const v = s?.[k];
    if (typeof v === "number") { n += v * weights[k]; d += weights[k]; }
  }
  return d > 0 ? n / d : null;
}

// Mean of each rater's weighted score. Note-only ratings count as raters
// but add nothing to the mean.
export function communityScore(ratings, weights) {
  let sum = 0;
  let scored = 0;
  for (const r of ratings) {
    const w = weightedScore(r.s, weights);
    if (w !== null) { sum += w; scored++; }
  }
  return { score: scored ? sum / scored : null, count: ratings.length };
}

export function slugify(brand, product, taken = new Set()) {
  const base = `${brand} ${product}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/g, "") || "can";
  let id = base;
  for (let n = 2; taken.has(id); n++) {
    const suffix = `-${n}`;
    id = base.slice(0, 48 - suffix.length).replace(/-+$/g, "") + suffix;
  }
  return id;
}
