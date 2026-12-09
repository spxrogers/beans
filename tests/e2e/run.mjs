// Page checks: builds tests/fixtures/e2e-data, serves it with the stub API,
// and drives the page in Chromium at desktop and mobile sizes.
// Usage: node tests/e2e/run.mjs [--screenshots <dir>]
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "./server.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const shotDir = args.includes("--screenshots") ? resolve(args[args.indexOf("--screenshots") + 1]) : null;

const VIEWPORTS = {
  desktop: { viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 },
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
};

const results = [];
function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}
const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

// Every page records console errors and uncaught exceptions.
async function openPage(browser, opts, path) {
  const context = await browser.newContext({ ...opts, acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.errors = [];
  page.on("console", (m) => { if (m.type() === "error") page.errors.push(`console: ${m.text()}`); });
  page.on("pageerror", (e) => page.errors.push(`pageerror: ${e.message}`));
  await page.goto(base + path);
  await page.waitForSelector("#tab-ratings[data-state=ready]");
  return page;
}

// Zero console errors and no horizontal scroll, checked on every page state.
async function clean(page, state) {
  expect(page.errors.length === 0, `${state}: console errors: ${page.errors.join(" | ")}`);
  const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  expect(sw === iw, `${state}: scrollWidth ${sw} !== innerWidth ${iw}`);
}

async function podium(page) {
  return page.$$eval("#podium .step", (els) => els.map((e) => ({
    nm: e.querySelector(".nm")?.textContent ?? "",
    sc: (e.querySelector(".sc")?.textContent ?? "").replace(/\s+/g, " ").trim(),
  })));
}
const cardIds = (page) => page.$$eval("#cards .card", (els) => els.map((e) => e.dataset.open));
const cardScore = (page, id) => page.$eval(`#cards .card[data-open="${id}"] .sc`, (e) => e.textContent);
const rowScore = (page, id) => page.$eval(`#grid tbody tr[data-id="${id}"] .score`, (e) => e.textContent);

async function setMode(page, mode) {
  await page.click(`.modes button[data-mode="${mode}"]`);
}

async function exportCsv(page, kind) {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    kind === "desktop" ? page.click("#btnCsv") : page.click("#fabMore").then(() => page.click('#menu [data-act="csv"]')),
  ]);
  return readFileSync(await download.path(), "utf8");
}

function parseCsv(text) {
  return text.trim().split("\n").map((line) => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1].replace(/""/g, '"')));
}

const CHECKS = [
  ["spx podium, card list and half scores", async (kind) => {
    const page = await openPage(browser, VIEWPORTS[kind], "/");
    const p = await podium(page);
    expect(p.length === 3, `podium has ${p.length} steps`);
    expect(p[0].nm === "H-E-B" && p[0].sc === "4.67", `1st is ${JSON.stringify(p[0])}`);
    expect(p[1].nm === "Rosarita" && p[1].sc === "4.06", `2nd is ${JSON.stringify(p[1])}`);
    expect(p[2].nm === "La Preferida" && p[2].sc === "3.60", `3rd is ${JSON.stringify(p[2])}`);
    const ids = await cardIds(page);
    expect(ids.length === 5, `card list has ${ids.length} cans`);
    expect(norm(await cardScore(page, "ortega")).startsWith("2.80"), `Ortega card shows ${norm(await cardScore(page, "ortega"))}`);
    expect(norm(await page.textContent(".modes .sw")) === "(x|o)", "switch text in spx mode");
    expect(await page.getAttribute('.modes [data-mode="spx"]', "aria-checked") === "true", "spx radio not checked");
    expect(norm(await page.textContent("#saved")).startsWith("Data from "), "footer data date");
    if (kind === "desktop") {
      const flavor = await page.$eval('#grid tbody tr[data-id="rosarita-vegetarian"] td[data-k="flavor"]', (e) => e.textContent.trim());
      expect(flavor === "3.5", `Rosarita flavor cell shows ${flavor}`);
      const seasoning = await page.$eval('#grid tbody tr[data-id="rosarita-vegetarian"] td[data-k="seasoning"]', (e) => e.textContent.trim());
      expect(seasoning === "4", `Rosarita seasoning cell shows ${seasoning}`);
    }
    await clean(page, "spx loaded");
    await page.context().close();
  }],

  ["community toggle, arrow keys and ?view=community", async (kind) => {
    const page = await openPage(browser, VIEWPORTS[kind], "/");
    await setMode(page, "community");
    const assertCommunity = async (pg, state) => {
      const p = await podium(pg);
      expect(JSON.stringify(p.map((s) => s.nm)) === JSON.stringify(["Rosarita", "H-E-B", "La Preferida"]), `${state}: podium is ${JSON.stringify(p)}`);
      expect(p[1].sc === "3.83 · 2 ratings", `${state}: H-E-B podium tile shows ${p[1].sc}`);
      expect(norm(await cardScore(pg, "heb-charro")) === "3.83 · 2 ratings", `${state}: card shows ${norm(await cardScore(pg, "heb-charro"))}`);
      if (kind === "desktop") expect(norm(await rowScore(pg, "heb-charro")) === "3.83 · 2 ratings", `${state}: table shows ${norm(await rowScore(pg, "heb-charro"))}`);
      expect(norm(await pg.textContent(".modes .sw")) === "(o|x)", `${state}: switch text`);
      expect(await pg.getAttribute('.modes [data-mode="community"]', "aria-checked") === "true", `${state}: community radio not checked`);
      await clean(pg, state);
    };
    await assertCommunity(page, "toggled to community");
    expect(new URL(page.url()).searchParams.get("view") === "community", "URL keeps ?view=community");
    await page.focus('.modes [data-mode="community"]');
    await page.keyboard.press("ArrowLeft");
    expect(norm(await page.textContent(".modes .sw")) === "(x|o)", "ArrowLeft goes back to spx");
    expect(await page.evaluate(() => document.activeElement?.dataset.mode) === "spx", "focus follows the arrow key");
    expect((await podium(page))[0].sc === "4.67", "spx score after ArrowLeft");
    await clean(page, "arrow key back to spx");
    await page.context().close();

    const direct = await openPage(browser, VIEWPORTS[kind], "/?view=community");
    await assertCommunity(direct, "loaded with ?view=community");
    await direct.context().close();
  }],

  ["H-E-B sheet lists raters, closes on Escape", async (kind) => {
    const page = await openPage(browser, VIEWPORTS[kind], "/?view=community");
    const opener = kind === "desktop" ? '#grid tbody tr[data-id="heb-charro"]' : '#cards .card[data-open="heb-charro"]';
    await page.click(opener);
    await page.waitForSelector("#sheet.on");
    const logins = await page.$$eval("#sheet .rater .who", (els) => els.map((e) => e.textContent.trim()));
    expect(JSON.stringify(logins) === JSON.stringify(["@beanfriend", "@spxrogers"]), `raters newest first: ${JSON.stringify(logins)}`);
    expect((await page.textContent("#sheet")).includes("pretty good"), "sheet shows the note \"pretty good\"");
    expect(norm(await page.textContent("#shScore")) === "3.83", `sheet score ${norm(await page.textContent("#shScore"))}`);
    if (kind === "desktop") {
      const w = await page.$eval("#sheet", (e) => e.getBoundingClientRect().width);
      expect(w <= 640, `desktop sheet is ${w}px wide`);
    }
    await clean(page, "sheet open");
    await page.keyboard.press("Escape");
    expect(!(await page.isVisible("#sheet")), "Escape closes the sheet");
    expect(await page.evaluate((sel) => document.activeElement === document.querySelector(sel), opener), "focus returns to the opener");
    if (kind === "desktop") {
      await page.focus('#grid tbody tr[data-id="ortega"]');
      await page.keyboard.press("Enter");
      await page.waitForSelector("#sheet.on");
      expect((await page.textContent("#shBody")).includes("Ortega"), "Enter opens the focused row");
      await page.keyboard.press("Escape");
    }
    await clean(page, "sheet closed");
    await page.context().close();
  }],

  ["signed out: read-only, no Import or Clear all, Add a can signs in", async (kind) => {
    const page = await openPage(browser, VIEWPORTS[kind], "/?view=community");
    expect(await page.locator("#grid input, #grid select, #grid textarea").count() === 0, "table has inputs");
    expect(await page.locator("#sheet input, #sheet select, #sheet textarea").count() === 0, "sheet has inputs");
    expect(await page.getByText(/Import|Clear all/).count() === 0, "Import or Clear all is on the page");
    expect(await page.locator("#fileIn").count() === 0, "#fileIn exists");
    const keys = await page.evaluate(() => Object.keys(localStorage));
    expect(keys.every((k) => ["refried-index-sort", "refried-index-myweights", "refried-index-pending"].includes(k)), `localStorage keys ${keys}`);
    const signIn = await page.getAttribute("#signin", "href");
    expect(signIn === "/api/auth/login?return=" + encodeURIComponent("/?view=community"), `sign-in link ${signIn}`);
    await clean(page, "signed out");
    await Promise.all([page.waitForURL("**/api/auth/login**"), page.click(kind === "desktop" ? "#btnAdd" : "#fabAdd")]);
    const u = new URL(page.url());
    expect(u.pathname === "/api/auth/login" && u.searchParams.get("return") === "/?view=community", `Add a can went to ${page.url()}`);
    await page.context().close();
  }],

  ["community CSV export", async (kind) => {
    const page = await openPage(browser, VIEWPORTS[kind], "/?view=community");
    const rows = parseCsv(await exportCsv(page, kind));
    const head = rows[0];
    expect(rows.length === 6, `CSV has ${rows.length - 1} data rows`);
    const heb = rows.find((r) => r[head.indexOf("id")] === "heb-charro");
    expect(heb && heb[head.indexOf("score")] === "3.83" && heb[head.indexOf("ratings")] === "2", `H-E-B row ${JSON.stringify(heb)}`);
    await clean(page, "after CSV export");
    await page.context().close();
  }],

  ["visitor weights re-rank, Back to Steven's weights restores", async (kind) => {
    const page = await openPage(browser, VIEWPORTS[kind], "/");
    const before = await cardIds(page);
    await page.click('.tabs [data-tab="weights"]');
    expect(norm(await page.textContent("#tab-weights")).includes("Your weights (just for you)"), "weights label");
    await clean(page, "weights tab");
    await page.locator("#w-texture").fill("0");
    const after = await cardIds(page);
    expect(JSON.stringify(after) !== JSON.stringify(before), `ranking did not change: ${after}`);
    expect((await podium(page))[0].sc === "4.57", `H-E-B with texture 0: ${(await podium(page))[0].sc}`);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("refried-index-myweights")).texture) === 0, "myweights saved");
    await page.reload();
    await page.waitForSelector("#tab-ratings[data-state=ready]");
    expect((await podium(page))[0].sc === "4.57", "visitor weights survive a reload");
    await page.click('.tabs [data-tab="weights"]');
    await page.click("#btnWReset");
    expect((await podium(page))[0].sc === "4.67", `after reset: ${(await podium(page))[0].sc}`);
    expect(JSON.stringify(await cardIds(page)) === JSON.stringify(before), "ranking restored");
    expect(await page.evaluate(() => localStorage.getItem("refried-index-myweights")) === null, "myweights cleared");
    expect(await page.inputValue("#w-texture") === "2", "slider back to Steven's weight");
    await clean(page, "weights reset");
    await page.context().close();
  }],
];

async function screenshots(dir) {
  const shots = [
    ["desktop", "/?view=community", { ...VIEWPORTS.desktop, deviceScaleFactor: 2 }, "task-7-desktop-community.png"],
    ["mobile", "/", { ...VIEWPORTS.mobile, deviceScaleFactor: 2 }, "task-7-mobile-spx.png"],
  ];
  for (const [, path, opts, name] of shots) {
    const page = await openPage(browser, opts, path);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(dir, name), fullPage: true });
    console.log(`screenshot ${join(dir, name)}`);
    await page.context().close();
  }
}

let browser, server, outDir, base;
let failed = false;
try {
  outDir = mkdtempSync(join(tmpdir(), "beans-e2e-"));
  const build = spawnSync(process.execPath, [join(root, "scripts/build.mjs"), "--data", join(root, "tests/fixtures/e2e-data"), "--out", outDir], { encoding: "utf8" });
  if (build.status !== 0) throw new Error(`build failed:\n${build.stderr}`);
  server = await startServer({ publicDir: outDir });
  base = server.url;
  browser = await chromium.launch();
  for (const kind of Object.keys(VIEWPORTS)) {
    for (const [name, fn] of CHECKS) {
      try {
        await fn(kind);
        results.push(`ok   ${kind} ${name}`);
      } catch (e) {
        failed = true;
        results.push(`FAIL ${kind} ${name}\n     ${e.message.split("\n")[0]}`);
      }
    }
  }
  if (shotDir && !failed) await screenshots(shotDir);
} catch (e) {
  failed = true;
  results.push(`FAIL setup: ${e.message}`);
} finally {
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
  if (outDir) rmSync(outDir, { recursive: true, force: true });
}
console.log(results.join("\n"));
const fails = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.length - fails}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
