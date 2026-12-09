// Validates data/ and writes the deployable site into public/.
// Usage: node scripts/build.mjs [--data data] [--out public]
import { readFileSync, readdirSync, mkdirSync, writeFileSync, cpSync, rmSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateDataset } from "../lib/validate.mjs";
import { parseJsonl, latestPerPerson } from "../lib/aggregate.mjs";
import { OWNER_LOGIN } from "../lib/schema.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const dataDir = resolve(opt("--data", "data"));
const outDir = resolve(opt("--out", "public"));

const read = (...p) => readFileSync(join(dataDir, ...p), "utf8");
const names = (dir, ext) =>
  existsSync(join(dataDir, dir)) ? readdirSync(join(dataDir, dir)).filter((f) => f.endsWith(ext)).sort() : [];

function fail(errors) {
  console.error("Data check failed:");
  for (const e of errors) console.error("  - " + e);
  process.exit(1);
}

let cans, ratingFiles, weights, blocked;
try {
  cans = new Map(names("cans", ".json").map((f) => [f.slice(0, -5), JSON.parse(read("cans", f))]));
  ratingFiles = new Map(names("ratings", ".jsonl").map((f) => [f.slice(0, -6), read("ratings", f)]));
  weights = JSON.parse(read("weights.json"));
  blocked = JSON.parse(read("blocked.json"));
} catch (e) {
  fail([`could not read data: ${e.message}`]);
}

const within = (inner, outer) => inner === outer || inner.startsWith(outer.endsWith("/") ? outer : outer + "/");
for (const protectedDir of [root, dataDir]) {
  if (within(protectedDir, outDir)) {
    console.error(`Refusing to build into ${outDir}: it is, or contains, ${protectedDir}`);
    process.exit(1);
  }
}

const errors = validateDataset({ cans, ratingFiles, weights, blocked });
if (errors.length) fail(errors);

const blockedSet = new Set(blocked);
const entriesByLogin = new Map([...ratingFiles].map(([login, text]) => [login, parseJsonl(text)]));
const ratings = latestPerPerson(entriesByLogin, blockedSet).sort((a, b) => a.ts.localeCompare(b.ts) || a.by.localeCompare(b.by));
const submissions = [...entriesByLogin]
  .filter(([by]) => !blockedSet.has(by))
  .flatMap(([by, entries]) => entries.map((e) => ({ ...e, by })))
  .sort((a, b) => a.ts.localeCompare(b.ts) || a.by.localeCompare(b.by));

const beans = {
  version: 1,
  owner: (process.env.OWNER_LOGIN || OWNER_LOGIN).toLowerCase(),
  builtAt: new Date().toISOString().slice(0, 19) + "Z",
  weights,
  cans: [...cans.values()].sort((a, b) => a.id.localeCompare(b.id)),
  ratings,
};

rmSync(outDir, { recursive: true, force: true });
mkdirSync(join(outDir, "data"), { recursive: true });
cpSync(join(root, "index.html"), join(outDir, "index.html"));
cpSync(join(root, "assets"), join(outDir, "assets"), { recursive: true });
writeFileSync(join(outDir, "data", "beans.json"), JSON.stringify(beans, null, 2) + "\n");
writeFileSync(join(outDir, "data", "submissions.jsonl"), submissions.map((s) => JSON.stringify(s) + "\n").join(""));
console.log(`Built ${beans.cans.length} cans, ${ratings.length} ratings into ${outDir}`);
