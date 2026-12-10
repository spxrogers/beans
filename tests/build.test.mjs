import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

const run = (data, out) => spawnSync(process.execPath, ["scripts/build.mjs", "--data", data, "--out", out], { encoding: "utf8" });

// A frozen copy of data/ as it was at launch (5 cans, Steven's 5 ratings). Tests that
// need exact numbers use it: the live data/ grows every time someone rates.
const LAUNCH = "tests/fixtures/launch-data";

test("builds the launch data", () => {
  const out = mkdtempSync(join(tmpdir(), "beans-"));
  const r = run(LAUNCH, out);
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

test("builds the live data/ (whatever it holds today)", () => {
  const out = mkdtempSync(join(tmpdir(), "beans-"));
  const r = run("data", out);
  assert.equal(r.status, 0, r.stderr);
  const b = JSON.parse(readFileSync(join(out, "data", "beans.json"), "utf8"));
  assert.equal(b.version, 1);
  assert.equal(b.owner, "spxrogers");
  assert.ok(b.cans.length >= 1, "at least one can");
  assert.deepEqual(b.weights, JSON.parse(readFileSync("data/weights.json", "utf8")));
  const canIds = new Set(b.cans.map((c) => c.id));
  assert.ok(b.ratings.every((x) => typeof x.by === "string" && canIds.has(x.can)), "every rating names a person and a can");
  const lines = readFileSync(join(out, "data", "submissions.jsonl"), "utf8").trimEnd().split("\n");
  assert.ok(lines.length >= b.ratings.length, "every counted rating is a submission");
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
  const r = spawnSync(process.execPath, ["scripts/build.mjs", "--data", LAUNCH, "--out", out], { encoding: "utf8", env: { ...process.env, OWNER_LOGIN: "SpxRogers" } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(readFileSync(join(out, "data", "beans.json"), "utf8")).owner, "spxrogers");
});

const scriptBody = (html) => {
  const m = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, "no inline <script>");
  return m[1];
};
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("base64");
const CSP_META = /<meta http-equiv="Content-Security-Policy" content="script-src 'sha256-([A-Za-z0-9+/=]+)'">/;

test("public/index.html contains a script-src sha256 meta matching the inline script", () => {
  const out = mkdtempSync(join(tmpdir(), "beans-"));
  const r = run(LAUNCH, out);
  assert.equal(r.status, 0, r.stderr);
  const src = readFileSync("index.html", "utf8");
  const html = readFileSync(join(out, "index.html"), "utf8");
  const m = CSP_META.exec(html);
  assert.ok(m, "no CSP meta in public/index.html");
  assert.equal(m[1], sha256(scriptBody(html)), "meta hash does not match the inline script");
  assert.ok(m.index < html.indexOf("<link") && m.index < html.indexOf("<script"), "CSP meta must come before the font link and the script");
  assert.ok(!/Content-Security-Policy|sha256-/.test(src), "the source index.html must stay hash-free");
  assert.equal(html.replace(m[0] + "\n", ""), src, "the build changed more than the injected meta");
});

// index.html with one change, built from a temp file via --index.
function buildPage(edit) {
  const dir = mkdtempSync(join(tmpdir(), "beans-page-"));
  const page = join(dir, "index.html");
  writeFileSync(page, edit(readFileSync("index.html", "utf8")));
  return spawnSync(process.execPath, ["scripts/build.mjs", "--data", "data", "--out", join(dir, "out"), "--index", page], { encoding: "utf8" });
}
const inBody = (snippet) => (html) => html.replace("<body>", "<body>\n" + snippet);

test("build fails on an index.html with an onclick attribute", () => {
  const r = buildPage(inBody(`<button onclick="steal()">Free beans</button>`));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /onclick/);
});

test("build fails on an index.html with two scripts", () => {
  const r = buildPage(inBody(`<script>window.extra=1</script>`));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /exactly one inline <script>/);
});

test("build fails on other unsafe markup", () => {
  const cases = [
    ["external script next to the inline one", inBody(`<script src="https://cdn.example.com/x.js"></script>`), /exactly one inline <script>/],
    ["the one script loaded by src", (h) => h.replace(/<script>[\s\S]*<\/script>/, `<script src="/app.js"></script>`), /must not have a src/],
    ["handler with no space before it", inBody(`<a href="/"onmouseover="x()">hi</a>`), /onmouseover/],
    ["uppercase handler inside the bean template", (h) => h.replace(`<template id="beanTpl"><svg `, `<template id="beanTpl"><svg ONLOAD="x()" `), /onload/i],
    ["unquoted handler", inBody(`<img src=x onerror=x()>`), /onerror/],
    ["javascript: href", inBody(`<a href="javascript:alert(1)">hi</a>`), /javascript:/],
    ["encoded javascript: href", inBody(`<a href=" &#106;ava&#x73;cript&colon;alert(1)">hi</a>`), /javascript:/],
    ["comment opener inside the script", (h) => h.replace("<script>", "<script>/* <!-- */"), /<!--/],
  ];
  for (const [name, edit, re] of cases) {
    const r = buildPage(edit);
    assert.equal(r.status, 1, `${name}: build passed`);
    assert.match(r.stderr, re, `${name}: ${r.stderr}`);
  }
});

test("text that only looks like a handler does not fail the build", () => {
  const r = buildPage(inBody(`<p title="onclick=x()">onclick= is plain text here, and so are button= and content=</p>`));
  assert.equal(r.status, 0, r.stderr);
});

test("link previews: OG and Twitter tags point at a 1200×630 PNG and the icons ship", () => {
  const out = mkdtempSync(join(tmpdir(), "beans-"));
  const r = run(LAUNCH, out);
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(join(out, "index.html"), "utf8");
  const meta = (attr, key) => new RegExp(`<meta ${attr}="${key}" content="([^"]*)">`).exec(html)?.[1];
  const pngSize = (file) => {
    const b = readFileSync(file);
    assert.equal(b.toString("latin1", 1, 4), "PNG", `${file} is a PNG`);
    return [b.readUInt32BE(16), b.readUInt32BE(20)];
  };
  const ORIGIN = "https://beans.spxrogers.com";
  for (const key of ["og:title", "og:description", "og:image:alt", "og:url", "og:image"]) assert.ok(meta("property", key), `has ${key}`);
  assert.equal(meta("name", "twitter:card"), "summary_large_image");
  const image = meta("property", "og:image");
  assert.equal(meta("name", "twitter:image"), image);
  assert.ok(image.startsWith(ORIGIN + "/"), "og:image is absolute (crawlers don't resolve relative URLs)");
  const [w, h] = pngSize(join(out, image.slice(ORIGIN.length)));
  assert.deepEqual([w, h], [1200, 630]);
  assert.deepEqual([Number(meta("property", "og:image:width")), Number(meta("property", "og:image:height"))], [w, h]);
  const href = (rel) => new RegExp(`<link rel="${rel}" href="([^"]*)"`).exec(html)?.[1];
  assert.deepEqual(pngSize(join(out, href("apple-touch-icon"))), [180, 180]);
  assert.ok(existsSync(join(out, href("icon"))), "favicon ships");
});
