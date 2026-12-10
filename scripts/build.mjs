// Validates data/ and writes the deployable site into public/.
// Usage: node scripts/build.mjs [--data data] [--out public] [--index index.html]
import { readFileSync, readdirSync, mkdirSync, writeFileSync, cpSync, rmSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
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
const indexPath = resolve(opt("--index", join(root, "index.html")));

// ---- the page ----
// The copy in outDir gets <meta http-equiv="Content-Security-Policy" content="script-src 'sha256-…'">,
// so the browser runs the page's one inline script and nothing else. These checks keep that true:
// exactly one inline <script>, and no on*= handler or javascript: URL anywhere in the markup.

// Attributes of each tag in markup. A quoted value may hold ">", and a name may follow a quoted
// value with no space between, as in the HTML tokenizer. Anything tag-like counts, even inside
// <style> or a comment, which can only make the check stricter.
function* attributes(markup) {
  const re = /<([a-zA-Z][^\s/>]*)/g;
  let m;
  while ((m = re.exec(markup))) {
    let i = re.lastIndex;
    for (;;) {
      while (i < markup.length && /[\s/]/.test(markup[i])) i++;
      if (i >= markup.length || markup[i] === ">") break;
      let j = i + 1;
      while (j < markup.length && !/[\s/>=]/.test(markup[j])) j++;
      const name = markup.slice(i, j).toLowerCase();
      i = j;
      while (i < markup.length && /\s/.test(markup[i])) i++;
      let value = "";
      if (markup[i] === "=") {
        i++;
        while (i < markup.length && /\s/.test(markup[i])) i++;
        const q = markup[i];
        let end;
        if (q === '"' || q === "'") {
          end = markup.indexOf(q, i + 1);
          if (end === -1) end = markup.length;
          value = markup.slice(i + 1, end);
          end++;
        } else {
          end = i;
          while (end < markup.length && !/[\s>]/.test(markup[end])) end++;
          value = markup.slice(i, end);
        }
        i = end;
      }
      yield { tag: m[1].toLowerCase(), name, value };
    }
    re.lastIndex = i;
  }
}

const codePoint = (n) => (n > 0x10ffff ? "\ufffd" : String.fromCodePoint(n));
// What a URL attribute means to the browser: character references decoded, and the spaces and
// control characters a URL parser drops removed (all of them, which is stricter).
const urlOf = (v) =>
  v
    .replace(/&#x([0-9a-f]+);?|&#(\d+);?|&(colon|tab|newline);/gi, (_, hex, dec, named) =>
      hex ? codePoint(parseInt(hex, 16)) : dec ? codePoint(Number(dec)) : { colon: ":", tab: "\t", newline: "\n" }[named.toLowerCase()])
    .replace(/[\u0000-\u0020]/g, "")
    .toLowerCase();

function checkPage(html) {
  const errors = [];
  const opens = html.match(/<script\b/gi) ?? [];
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
  if (opens.length !== 1 || scripts.length !== 1) {
    errors.push(`index.html must have exactly one inline <script>, found ${opens.length} <script> tags`);
    return { errors };
  }
  const [element, attrs, body] = scripts[0];
  if (/\bsrc\s*=/i.test(attrs)) errors.push("index.html must have exactly one inline <script>, and it must not have a src");
  // "<!--" or "<script" inside a script changes where the browser ends it, so this parse could be wrong.
  if (/<!--|<script/i.test(body)) errors.push("the inline <script> must not contain \"<!--\" or \"<script\"");
  if (/Content-Security-Policy/i.test(html)) errors.push("index.html must not carry its own CSP meta; the build adds it");
  for (const { tag, name, value } of attributes(html.replace(element, ""))) {
    if (/^on./.test(name)) errors.push(`<${tag}> has an event handler attribute ${name}=; use addEventListener in the script`);
    if (urlOf(value).startsWith("javascript:")) errors.push(`<${tag} ${name}> holds a javascript: URL`);
  }
  // The browser hashes the script text after turning CRLF and CR into LF.
  const hash = createHash("sha256").update(body.replace(/\r\n?/g, "\n"), "utf8").digest("base64");
  return { errors, hash };
}

function withCspMeta(html, hash) {
  const charset = /<meta charset="?utf-8"?\s*\/?>\r?\n?/i.exec(html);
  if (!charset) return { error: 'index.html needs <meta charset="utf-8"> at the top of <head>, for the CSP meta to follow' };
  const at = charset.index + charset[0].length;
  if (at > html.search(/<script\b/i) || at > html.search(/<link\b/i)) return { error: '<meta charset="utf-8"> must come before every <link> and <script>' };
  const meta = `<meta http-equiv="Content-Security-Policy" content="script-src 'sha256-${hash}'">\n`;
  return { html: html.slice(0, at) + meta + html.slice(at) };
}

let page;
{
  let source;
  try {
    source = readFileSync(indexPath, "utf8");
  } catch (e) {
    console.error(`Page check failed:\n  - could not read ${indexPath}: ${e.message}`);
    process.exit(1);
  }
  const { errors, hash } = checkPage(source);
  const built = errors.length ? null : withCspMeta(source, hash);
  if (built?.error) errors.push(built.error);
  if (errors.length) {
    console.error("Page check failed:");
    for (const e of errors) console.error("  - " + e);
    process.exit(1);
  }
  page = built.html;
}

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
writeFileSync(join(outDir, "index.html"), page);
cpSync(join(root, "assets"), join(outDir, "assets"), { recursive: true });
writeFileSync(join(outDir, "data", "beans.json"), JSON.stringify(beans, null, 2) + "\n");
writeFileSync(join(outDir, "data", "submissions.jsonl"), submissions.map((s) => JSON.stringify(s) + "\n").join(""));
console.log(`Built ${beans.cans.length} cans, ${ratings.length} ratings into ${outDir}`);
