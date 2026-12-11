// Page checks: builds tests/fixtures/e2e-data, serves it with the stub API,
// and drives the page in Chromium at desktop and mobile sizes. The server
// sends vercel.json's headers, so every check runs under the real CSP.
// Usage: node tests/e2e/run.mjs [--screenshots <dir>]
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

// Every page records console errors, uncaught exceptions and CSP violations
// (window.__csp, filled by an init script, which CSP does not apply to).
// Contexts are closed by the runner's finally, so a failing check never leaks one.
const opened = [];
// `init` runs in the page before its own script, e.g. to seed localStorage.
async function openPage(browser, opts, path, { ready = true, init = null } = {}) {
  const context = await browser.newContext({ ...opts, acceptDownloads: true });
  opened.push(context);
  await context.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.effectiveDirective} blocked ${e.blockedURI || "inline"}`));
  });
  if (init) await context.addInitScript(init.fn, init.arg);
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.errors = [];
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    // An offline sandbox can't reach Google Fonts. That is a network failure, not a CSP block (a
    // blocked font logs "Refused to load" and fires securitypolicyviolation), so it doesn't count.
    if (/^Failed to load resource: net::/.test(m.text()) && /^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(m.location().url)) return;
    page.errors.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => page.errors.push(`pageerror: ${e.message}`));
  await page.goto(base + path);
  if (ready) await page.waitForSelector("#tab-ratings[data-state=ready]");
  return page;
}

// Zero console errors, zero CSP violations and no horizontal scroll, checked
// on every page state. `allow` skips console errors a state expects (a
// deliberate 400 logs one); CSP violations are never allowed.
async function clean(page, state, allow = null) {
  const errors = allow ? page.errors.filter((e) => !allow.test(e)) : page.errors;
  expect(errors.length === 0, `${state}: console errors: ${errors.join(" | ")}`);
  const csp = await page.evaluate(() => window.__csp);
  expect(Array.isArray(csp), `${state}: the CSP recorder did not run`);
  expect(csp.length === 0, `${state}: CSP violations: ${csp.join(" | ")}`);
  const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  expect(sw === iw, `${state}: scrollWidth ${sw} !== innerWidth ${iw}`);
}

const LS_ALLOWED = ["refried-index-sort", "refried-index-myweights", "refried-index-pending"];
async function lsAllowlist(page, state) {
  const keys = await page.evaluate(() => Object.keys(localStorage));
  expect(keys.length > 0, `${state}: localStorage is empty, so the allowlist proves nothing`);
  expect(keys.every((k) => LS_ALLOWED.includes(k)), `${state}: localStorage keys ${keys}`);
}

const api = () => server.api;
const posts = (path) => api().requests.filter((r) => r.path === path);
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// Open a can's sheet the way each layout does.
async function openCan(page, kind, id) {
  await page.click(kind === "desktop" ? `#grid tbody tr[data-id="${id}"]` : `#cards .card[data-open="${id}"]`);
  await page.waitForSelector("#sheet.on");
}
const pip = (page, cat, n) => page.click(`#shBody .mpick[data-k="${cat}"] button[data-n="${n}"]`);
const pipValue = (page, cat) => page.getAttribute(`#shBody .mpick[data-k="${cat}"]`, "data-v");
const badgeSel = (kind, id) => (kind === "desktop" ? `#grid tbody tr[data-id="${id}"] .pend` : `#cards .card[data-open="${id}"] .pend`);
const toastText = (page) => page.textContent("#toast").then(norm);

// Swap the served beans.json for the length of fn, then put it back.
const beansPath = () => join(outDir, "data", "beans.json");
async function withBeans(text, fn) {
  const orig = readFileSync(beansPath(), "utf8");
  try {
    writeFileSync(beansPath(), text);
    await fn();
  } finally {
    writeFileSync(beansPath(), orig);
  }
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
    expect(await page.getAttribute(".modes", "data-view") === "spx", "switch shows spx");
    expect(await page.getAttribute('.modes [data-mode="spx"]', "aria-checked") === "true", "spx radio not checked");
    expect(norm(await page.textContent("#saved")).startsWith("Data from "), "footer data date");
    if (kind === "desktop") {
      const flavor = await page.$eval('#grid tbody tr[data-id="rosarita-vegetarian"] td[data-k="flavor"]', (e) => e.textContent.trim());
      expect(flavor === "3.5", `Rosarita flavor cell shows ${flavor}`);
      const seasoning = await page.$eval('#grid tbody tr[data-id="rosarita-vegetarian"] td[data-k="seasoning"]', (e) => e.textContent.trim());
      expect(seasoning === "4", `Rosarita seasoning cell shows ${seasoning}`);
    }
    await clean(page, "spx loaded");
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
      expect(await pg.getAttribute(".modes", "data-view") === "community", `${state}: switch shows community`);
      expect(await pg.getAttribute('.modes [data-mode="community"]', "aria-checked") === "true", `${state}: community radio not checked`);
      await clean(pg, state);
    };
    await assertCommunity(page, "toggled to community");
    expect(new URL(page.url()).searchParams.get("view") === "community", "URL keeps ?view=community");
    await page.focus('.modes [data-mode="community"]');
    await page.keyboard.press("ArrowLeft");
    expect(await page.getAttribute(".modes", "data-view") === "spx", "ArrowLeft goes back to spx");
    expect(await page.evaluate(() => document.activeElement?.dataset.mode) === "spx", "focus follows the arrow key");
    expect((await podium(page))[0].sc === "4.67", "spx score after ArrowLeft");
    await page.click(".modes .sw");
    expect(await page.getAttribute(".modes", "data-view") === "community", "clicking the switch flips to community");
    await page.click(".modes .sw");
    expect(await page.getAttribute(".modes", "data-view") === "spx", "clicking the switch again flips back to spx");
    await clean(page, "arrow key back to spx");

    const direct = await openPage(browser, VIEWPORTS[kind], "/?view=community");
    await assertCommunity(direct, "loaded with ?view=community");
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
  }],

  ["signed out: read-only, no Import or Clear all, Add a can signs in", async (kind) => {
    const page = await openPage(browser, VIEWPORTS[kind], "/?view=community");
    expect(await page.locator("#grid input, #grid select, #grid textarea").count() === 0, "table has inputs");
    expect(await page.getByText(/Import|Clear all/).count() === 0, "Import or Clear all is on the page");
    expect(await page.locator("#fileIn").count() === 0, "#fileIn exists");
    expect(norm(await page.textContent(".hero p")).includes("everyone") || norm(await page.textContent(".hero p")).includes("Everyone"), "hero copy promises reweighing to everyone");
    const signIn = await page.getAttribute("#signin", "href");
    expect(signIn === "/api/auth/login?return=" + encodeURIComponent("/?view=community"), `sign-in link ${signIn}`);
    await openCan(page, kind, "heb-charro");
    expect(await page.locator("#sheet input, #sheet select, #sheet textarea, #sheet .mpick").count() === 0, "signed-out sheet has inputs or pips");
    expect(await page.locator("#sheet .ract").count() === 0, "signed-out sheet has owner tools");
    await clean(page, "signed-out sheet");
    await page.keyboard.press("Escape");
    // Sort a column and move a slider, so localStorage has something in it to check.
    if (kind === "desktop") await page.click('#grid thead th[data-k="sodium"]');
    await page.click('.tabs [data-tab="weights"]');
    await page.locator("#w-finish").fill("4");
    await page.click('.tabs [data-tab="ratings"]');
    await lsAllowlist(page, "after sort and slider");
    await clean(page, "signed out");
    await Promise.all([page.waitForURL("**/api/auth/login**"), page.click(kind === "desktop" ? "#btnAdd" : "#fabAdd")]);
    const u = new URL(page.url());
    expect(u.pathname === "/api/auth/login" && u.searchParams.get("return") === "/?view=community#add", `Add a can went to ${page.url()}`);

    const home = await openPage(browser, VIEWPORTS[kind], "/");
    await Promise.all([home.waitForURL("**/api/auth/login**"), home.click(kind === "desktop" ? "#btnAdd" : "#fabAdd")]);
    expect(home.url() === base + "/api/auth/login?return=/%23add", `Add a can on / went to ${home.url()}`);

    const hash = await openPage(browser, VIEWPORTS[kind], "/#add", { ready: false });
    await hash.waitForURL("**/api/auth/login**");
    expect(hash.url() === base + "/api/auth/login?return=/%23add", `/#add signed out went to ${hash.url()}`);
  }],

  ["?blocked=1 shows the toast and drops the flag from the URL", async (kind) => {
    const page = await openPage(browser, VIEWPORTS[kind], "/?blocked=1&view=community");
    await page.waitForSelector("#toast.on");
    expect(await toastText(page) === "This is Steven's bean list. Look, don't touch.", `toast says ${await toastText(page)}`);
    expect(await page.getAttribute("#toast", "aria-live") === "polite", "toast is not a polite live region");
    const u = new URL(page.url());
    expect(!u.searchParams.has("blocked") && u.searchParams.get("view") === "community", `URL is ${page.url()}`);
    await clean(page, "blocked toast");
  }],

  ["?signin=failed shows the toast and drops the flag from the URL", async (kind) => {
    const page = await openPage(browser, VIEWPORTS[kind], "/?signin=failed&view=community");
    await page.waitForSelector("#toast.on");
    expect(await toastText(page) === "Sign-in didn't work. Try again.", `toast says ${await toastText(page)}`);
    const u = new URL(page.url());
    expect(!u.searchParams.has("signin") && u.searchParams.get("view") === "community", `URL is ${page.url()}`);
    expect(!(await page.getAttribute("#signin", "href")).includes("signin%3Dfailed"), "sign-in link would come back to the failure");
    await clean(page, "sign-in failed toast");
  }],

  ["community CSV export", async (kind) => {
    const page = await openPage(browser, VIEWPORTS[kind], "/?view=community");
    const rows = parseCsv(await exportCsv(page, kind));
    const head = rows[0];
    expect(rows.length === 6, `CSV has ${rows.length - 1} data rows`);
    const heb = rows.find((r) => r[head.indexOf("id")] === "heb-charro");
    expect(heb && heb[head.indexOf("score")] === "3.83" && heb[head.indexOf("ratings")] === "2", `H-E-B row ${JSON.stringify(heb)}`);
    await clean(page, "after CSV export");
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
  }],

  ["signed in: footer, #add opens the add sheet, search opens a can", async (kind) => {
    api().me = "beanfriend";
    const page = await openPage(browser, VIEWPORTS[kind], "/#add");
    await page.waitForSelector("#sheet.on #addQ");
    expect(norm(await page.textContent(".foot")).includes("Signed in as @beanfriend · Sign out"), `footer says ${norm(await page.textContent(".foot"))}`);
    expect(await page.locator("#nc-brand").count() === 1 && await page.locator("#nc-product").count() === 1, "new can form is missing");
    expect(await page.locator("#shBody .mpick").count() === 5, "add sheet has no pips");
    await clean(page, "add sheet open");
    await page.fill("#addQ", "orte");
    await page.click('#addHits [data-hit="ortega"]');
    await page.waitForFunction(() => document.querySelector("#shTitle")?.textContent.includes("Ortega"));
    expect(await page.locator("#addQ").count() === 0, "search box still showing after picking a can");
    await clean(page, "picked a can from search");
    await page.keyboard.press("Escape");
    expect(new URL(page.url()).hash === "", `closing the add sheet left ${page.url()}`);
    await page.click(kind === "desktop" ? "#btnAdd" : "#fabAdd");
    await page.waitForSelector("#sheet.on #addQ");
    expect(new URL(page.url()).pathname === "/", "Add a can navigated away while signed in");
  }],

  ["rating Ortega: half pips, live header, Done posts, pending badge", async (kind) => {
    api().me = "beanfriend";
    const page = await openPage(browser, VIEWPORTS[kind], "/?view=community");
    await openCan(page, kind, "ortega");
    expect(norm(await page.textContent("#shScore")) === "2.80", `header before ${norm(await page.textContent("#shScore"))}`);
    expect(await page.inputValue("#fTasted") === today(), "tasted date does not default to today");
    expect(await page.getAttribute("#fNotes", "maxlength") === "500", "notes maxlength");
    await pip(page, "flavor", 4);
    expect(await pipValue(page, "flavor") === "4", `after one tap ${await pipValue(page, "flavor")}`);
    expect(norm(await page.textContent("#shScore")) === "3.40", `header after 4: ${norm(await page.textContent("#shScore"))}`);
    await pip(page, "flavor", 4);
    expect(await pipValue(page, "flavor") === "4.5", `after two taps ${await pipValue(page, "flavor")}`);
    expect(await page.locator('#shBody .mpick[data-k="flavor"] button.on').count() === 4, "4.5 should fill pips 1-4");
    expect(await page.locator('#shBody .mpick[data-k="flavor"] button[data-n="5"].half').count() === 1, "pip 5 is not half-filled at 4.5");
    expect(norm(await page.textContent("#pv-flavor")) === "4.5 of 5", `label ${norm(await page.textContent("#pv-flavor"))}`);
    expect(norm(await page.textContent("#shScore")) === "3.65", `header after 4.5: ${norm(await page.textContent("#shScore"))}`);
    await clean(page, "rating sheet with a half pip");
    await pip(page, "flavor", 4);
    expect(await pipValue(page, "flavor") === "4", `after three taps ${await pipValue(page, "flavor")}`);
    await pip(page, "seasoning", 5);
    await pip(page, "seasoning", 5);
    expect(await pipValue(page, "seasoning") === "5", `pip 5 tapped twice gives ${await pipValue(page, "seasoning")}`);
    await pip(page, "finish", 1);
    await pip(page, "finish", 1);
    expect(await pipValue(page, "finish") === "1.5", `pip 1 tapped twice gives ${await pipValue(page, "finish")}`);
    const geo = await page.evaluate(() => {
      const r = (e) => e.getBoundingClientRect();
      return [...document.querySelectorAll("#shBody .mrow")].map((row) => {
        const pips = [...row.querySelectorAll(".mpick button")].map(r), clr = r(row.querySelector(".clr"));
        return { small: pips.some((b) => b.width < 44 || b.height < 44), sameRow: Math.abs(clr.top + clr.height / 2 - (pips[0].top + pips[0].height / 2)) < 2 };
      });
    });
    expect(geo.every((g) => !g.small), "a pip is smaller than 44×44");
    expect(geo.every((g) => g.sameRow), "clear is not on the pips' row");
    await page.click('#shBody [data-clear="seasoning"]');
    await page.click('#shBody [data-clear="finish"]');
    expect(await pipValue(page, "seasoning") === "", "clear did not blank seasoning");
    await clean(page, "pips and clear");
    await page.click("#shDone");
    await page.waitForSelector("#sheet", { state: "hidden" });
    const sent = posts("/api/ratings");
    expect(sent.length === 1, `${sent.length} POST /api/ratings`);
    expect(sent[0].body.can === "ortega" && JSON.stringify(sent[0].body.s) === JSON.stringify({ flavor: 4 }), `posted ${JSON.stringify(sent[0].body)}`);
    expect(sent[0].origin === base, `Origin header ${sent[0].origin}`);
    await page.waitForSelector(badgeSel(kind, "ortega"));
    expect(norm(await page.textContent(badgeSel(kind, "ortega"))) === "pending · refrying", "badge text");
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("refried-index-pending")));
    expect(stored.length === 1 && stored[0].by === "beanfriend" && stored[0].can === "ortega" && stored[0].ts === sent[0].response.entry.ts, `stored ${JSON.stringify(stored)}`);
    await lsAllowlist(page, "after a submission");
    await clean(page, "pending in the list");
    await openCan(page, kind, "ortega");
    expect(norm(await page.textContent("#shPend")).includes("pending · refrying"), "sheet does not show the pending entry");
    expect(await pipValue(page, "flavor") === "4", "sheet does not prefill from the pending rating");
    await clean(page, "pending in the sheet");
  }],

  ["pending entry survives reload and clears when beans.json contains it", async (kind) => {
    api().me = "beanfriend";
    const page = await openPage(browser, VIEWPORTS[kind], "/?view=community&poll=1");
    await openCan(page, kind, "ortega");
    await pip(page, "flavor", 4);
    await page.click("#shDone");
    await page.waitForSelector(badgeSel(kind, "ortega"));
    const { entry } = posts("/api/ratings")[0].response;
    await page.reload();
    await page.waitForSelector("#tab-ratings[data-state=ready]");
    await page.waitForSelector(badgeSel(kind, "ortega"));
    await sleep(700); // a few polls of the unchanged file
    expect(await page.locator(badgeSel(kind, "ortega")).count() === 1, "badge gone before beans.json has the entry");
    await clean(page, "pending after reload");

    const other = await openPage(browser, VIEWPORTS[kind], "/?view=community");
    expect(await other.locator(".pend").count() === 0, "a second device shows a phantom pending entry");

    const beans = JSON.parse(readFileSync(beansPath(), "utf8"));
    beans.ratings.push({ by: "beanfriend", can: "ortega", ts: entry.ts, s: entry.s, tasted: entry.tasted });
    await withBeans(JSON.stringify(beans), async () => {
      await page.waitForSelector(badgeSel(kind, "ortega"), { state: "detached" });
      expect(await page.evaluate(() => localStorage.getItem("refried-index-pending")) === null, "pending entry still stored");
      expect(norm(await (kind === "desktop" ? rowScore(page, "ortega") : cardScore(page, "ortega"))).startsWith("3.40"), "merged rating not in the score");
      await clean(page, "pending cleared");
    });
  }],

  ["server 400 keeps the sheet open and shows the reason", async (kind) => {
    api().me = "beanfriend";
    api().responses["POST /api/ratings"] = { status: 400, body: { error: "invalid", details: ["flavor must be 1–5 in steps of 0.5"] }, delay: 500 };
    const page = await openPage(browser, VIEWPORTS[kind], "/?view=community");
    await openCan(page, kind, "ortega");
    await pip(page, "flavor", 2);
    // Enter twice on Done, then Escape, while the first request is still in flight.
    await page.focus("#shDone");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    expect(await page.isVisible("#sheet"), "Escape closed the sheet mid-write");
    await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("steps of 0.5"));
    expect(posts("/api/ratings").length === 1, `double Enter sent ${posts("/api/ratings").length} POSTs`);
    expect(await toastText(page) === "flavor must be 1–5 in steps of 0.5", `toast says ${await toastText(page)}`);
    expect(await page.isVisible("#sheet"), "sheet closed on a 400");
    expect(await pipValue(page, "flavor") === "2", "the draft was lost");
    expect(await page.locator(".pend").count() === 0, "a refused rating shows as pending");
    expect(!(await page.isVisible("#refry")), "Refrying overlay stuck on");
    await clean(page, "400 from the server", /Failed to load resource.*400/);
    api().responses["POST /api/ratings"] = { status: 502, body: { error: "github" } };
    await page.click("#shDone");
    await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("Try again"));
    expect(await toastText(page) === "Didn't save. Try again.", `toast says ${await toastText(page)}`);
  }],

  ["beanfriend gets no owner tools, can retract with a confirm", async (kind) => {
    api().me = "beanfriend";
    const page = await openPage(browser, VIEWPORTS[kind], "/?view=community");
    await openCan(page, kind, "heb-charro");
    expect(await page.getByText("Save facts").count() === 0, "Save facts shown to a non-owner");
    expect(await page.locator("#sheet .ract").count() === 0 && await page.getByText(/^Remove$/).count() === 0, "Remove shown to a non-owner");
    expect(await page.locator("#sheet input#ef-brand").count() === 0, "fact inputs shown to a non-owner");
    expect(await pipValue(page, "flavor") === "3", "sheet not prefilled from beanfriend's rating");
    expect(await page.inputValue("#fNotes") === "pretty good", "notes not prefilled");
    await page.click("#shRetract button");
    expect(posts("/api/ratings/retract").length === 0, "retract sent without a confirm");
    await clean(page, "retract confirm");
    await page.getByRole("button", { name: "Yes, retract" }).click();
    await page.waitForSelector("#sheet", { state: "hidden" });
    const sent = posts("/api/ratings/retract");
    expect(sent.length === 1 && JSON.stringify(sent[0].body) === JSON.stringify({ can: "heb-charro" }), `retract sent ${JSON.stringify(sent)}`);
    await page.click('.tabs [data-tab="weights"]');
    expect(norm(await page.textContent("#wLabel")).includes("just for you"), `weights label ${norm(await page.textContent("#wLabel"))}`);
    await clean(page, "after retract");
  }],

  ["spxrogers gets owner tools, one PUT /api/weights per settle", async (kind) => {
    api().me = "spxrogers";
    const page = await openPage(browser, VIEWPORTS[kind], "/?view=community");
    await openCan(page, kind, "heb-charro");
    expect(await page.inputValue("#ef-brand") === "H-E-B", "fact inputs missing or not prefilled");
    expect(await page.locator("#btnFacts").count() === 1, "no Save facts");
    expect(await page.getByRole("button", { name: "Remove" }).count() === 2, "a Remove per rater");
    expect(await page.getByRole("button", { name: "Block @beanfriend" }).count() === 1, "no Block @beanfriend");
    expect(await page.getByRole("button", { name: "Block @spxrogers" }).count() === 0, "the owner can block himself");
    await clean(page, "owner sheet");
    await page.fill("#ef-store", "H-E-B Plus");
    await page.click("#btnFacts");
    await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("Facts"));
    const facts = api().requests.filter((r) => r.method === "PUT" && r.path === "/api/cans/heb-charro");
    expect(facts.length === 1 && facts[0].body.facts.store === "H-E-B Plus" && facts[0].body.facts.brand === "H-E-B", `PUT facts ${JSON.stringify(facts)}`);
    const beanfriendRow = page.locator("#sheet .rater", { hasText: "@beanfriend" });
    await beanfriendRow.getByRole("button", { name: "Remove" }).click();
    expect(posts("/api/moderate").length === 0, "remove sent without a confirm");
    await page.getByRole("button", { name: "Yes, remove" }).click();
    await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("Removed"));
    const mod = posts("/api/moderate");
    expect(mod.length === 1 && JSON.stringify(mod[0].body) === JSON.stringify({ action: "remove", who: "beanfriend", ts: "2026-12-09T10:00:00Z" }), `moderate sent ${JSON.stringify(mod)}`);
    await page.locator("#sheet .rater", { hasText: "@beanfriend" }).getByRole("button", { name: "Block @beanfriend" }).click();
    await page.getByRole("button", { name: "Yes, block" }).click();
    await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("blocked"));
    expect(JSON.stringify(posts("/api/moderate")[1]?.body) === JSON.stringify({ action: "block", who: "beanfriend" }), "block body");
    await page.keyboard.press("Escape");

    await page.click('.tabs [data-tab="weights"]');
    expect(norm(await page.textContent("#wLabel")) === "Official weights", `weights label ${norm(await page.textContent("#wLabel"))}`);
    await page.locator("#w-texture").fill("0");
    await sleep(300);
    await page.locator("#w-texture").fill("1");
    await sleep(1000);
    const puts = () => api().requests.filter((r) => r.method === "PUT" && r.path === "/api/weights");
    expect(puts().length === 0, "PUT sent before the sliders settled");
    await sleep(1500);
    expect(puts().length === 1, `${puts().length} PUT /api/weights after settling`);
    expect(JSON.stringify(puts()[0].body) === JSON.stringify({ flavor: 3, seasoning: 2, texture: 1, finish: 2, doctor: 1 }), `PUT body ${JSON.stringify(puts()[0].body)}`);
    await clean(page, "owner weights saved");
  }],

  ["owner saves with nothing changed: facts say Nothing changed, weights send nothing", async (kind) => {
    api().me = "spxrogers";
    const page = await openPage(browser, VIEWPORTS[kind], "/");
    await openCan(page, kind, "ortega");
    await page.click("#btnFacts");
    await page.waitForSelector("#toast.on");
    expect(await toastText(page) === "Nothing changed.", `toast says ${await toastText(page)}`);
    const facts = () => api().requests.filter((r) => r.method === "PUT" && r.path.startsWith("/api/cans/"));
    expect(facts().length === 0, `PUT sent for unchanged facts: ${JSON.stringify(facts())}`);
    // A real edit is sent, and saving that again is a no-op too.
    await page.fill("#ef-store", "H-E-B");
    await page.click("#btnFacts");
    await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("Facts saved"));
    expect(facts().length === 1, `${facts().length} PUTs after an edit`);
    await page.click("#btnFacts");
    await page.waitForFunction(() => document.querySelector("#toast").textContent === "Nothing changed.");
    expect(facts().length === 1, `${facts().length} PUTs after saving the same edit again`);
    await clean(page, "owner facts unchanged");
    await page.keyboard.press("Escape");

    await page.click('.tabs [data-tab="weights"]');
    await page.locator("#w-texture").fill("0");
    await sleep(300);
    await page.locator("#w-texture").fill("2");
    await sleep(2200);
    const puts = api().requests.filter((r) => r.method === "PUT" && r.path === "/api/weights");
    expect(puts.length === 0, `PUT /api/weights sent for the saved weights: ${JSON.stringify(puts)}`);
    await clean(page, "owner weights unchanged");
  }],

  ["a rating saved while auto-merge is off still shows as pending", async (kind) => {
    api().me = "beanfriend";
    const page = await openPage(browser, VIEWPORTS[kind], "/?view=community");
    api().responses["POST /api/ratings"] = {
      status: 201,
      body: { pr: { number: 7, url: "https://github.com/example/beans/pull/7" }, entry: { ts: "2026-12-09T12:00:00Z", can: "ortega", s: { flavor: 4 } }, autoMerge: false },
    };
    await openCan(page, kind, "ortega");
    await pip(page, "flavor", 4);
    await page.click("#shDone");
    await page.waitForSelector("#sheet", { state: "hidden" });
    await page.waitForSelector(badgeSel(kind, "ortega"));
    expect(norm(await page.textContent(badgeSel(kind, "ortega"))) === "pending · refrying", "badge");
    expect((await toastText(page)).includes("Saved"), `toast says ${await toastText(page)}`);
    await clean(page, "saved without auto-merge");
  }],

  ["new can from the add sheet posts newCan and shows as pending", async (kind) => {
    api().me = "beanfriend";
    const page = await openPage(browser, VIEWPORTS[kind], "/?view=community#add");
    await page.waitForSelector("#sheet.on #nc-brand");
    await page.fill("#nc-brand", "Casa Fresca");
    await pip(page, "flavor", 5);
    await page.click("#shDone");
    expect(await page.isVisible("#sheet"), "sheet closed without a product");
    expect(posts("/api/ratings").length === 0, "posted without a product");
    await page.fill("#nc-product", "Pinto Refritos");
    await page.selectOption("#nc-fatType", "Lard");
    await page.fill("#nc-netWt", "16");
    await page.click("#shDone");
    await page.waitForSelector("#sheet", { state: "hidden" });
    const sent = posts("/api/ratings");
    expect(sent.length === 1, `${sent.length} posts`);
    const b = sent[0].body;
    expect(b.can === undefined && JSON.stringify(b.newCan) === JSON.stringify({ brand: "Casa Fresca", product: "Pinto Refritos", fatType: "Lard", netWt: 16 }) && b.s.flavor === 5, `posted ${JSON.stringify(b)}`);
    await page.waitForSelector(badgeSel(kind, "casa-fresca-pinto-refritos"));
    await clean(page, "new can pending");
    await openCan(page, kind, "casa-fresca-pinto-refritos");
    expect(norm(await page.textContent("#shTitle")).includes("Casa Fresca"), "pending can sheet title");
    await clean(page, "pending new can sheet");
    // Re-rate it before its PR merges: it must stay listed, and keep its facts for a Retry.
    await pip(page, "texture", 3);
    await page.click("#shDone");
    await page.waitForSelector("#sheet", { state: "hidden" });
    const again = posts("/api/ratings")[1]?.body;
    expect(JSON.stringify(again) === JSON.stringify({ can: "casa-fresca-pinto-refritos", s: { flavor: 5, texture: 3 }, tasted: today() }), `re-rate sent ${JSON.stringify(again)}`);
    await page.waitForSelector(badgeSel(kind, "casa-fresca-pinto-refritos"));
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("refried-index-pending")));
    expect(stored.length === 1 && stored[0].newCan?.brand === "Casa Fresca" && stored[0].s.texture === 3, `stored ${JSON.stringify(stored)}`);
    await clean(page, "re-rated pending new can");
  }],

  ["a stuck rating shows the reason and Retry resubmits it", async (kind) => {
    api().me = "beanfriend";
    const page = await openPage(browser, VIEWPORTS[kind], "/?view=community&poll=1");
    await openCan(page, kind, "la-preferida");
    await pip(page, "texture", 2);
    await page.click("#shDone");
    await page.waitForSelector("#sheet", { state: "hidden" });
    await openCan(page, kind, "ortega");
    await pip(page, "texture", 3);
    await page.click("#shDone");
    await page.waitForSelector("#sheet", { state: "hidden" });
    // Only Ortega's PR is stuck.
    api().pendingStatus = { state: "failed", pr: posts("/api/ratings")[1].response.pr, reason: "the validate check failed" };
    await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("stuck"), null, { timeout: 9000 });
    expect((await toastText(page)).includes("the validate check failed"), `toast says ${await toastText(page)}`);
    expect(norm(await page.textContent(badgeSel(kind, "ortega"))) === "stuck · retry", "Ortega's badge");
    expect(norm(await page.textContent(badgeSel(kind, "la-preferida"))) === "pending · refrying", "La Preferida's entry was marked failed too");
    await openCan(page, kind, "ortega");
    expect(norm(await page.textContent("#shPend")).includes("the validate check failed"), "sheet does not say why");
    await clean(page, "stuck rating sheet");
    await page.click("#shRetry");
    await page.waitForSelector("#sheet", { state: "hidden" });
    const sent = posts("/api/ratings");
    expect(sent.length === 3 && JSON.stringify(sent[2].body) === JSON.stringify(sent[1].body), `retry sent ${JSON.stringify(sent.map((r) => r.body))}`);
    expect(norm(await page.textContent(badgeSel(kind, "ortega"))) === "pending · refrying", "badge after retry");
  }],

  ["a pending status keeps the badge, and the slow poll clears it later", async (kind) => {
    api().me = "beanfriend";
    const page = await openPage(browser, VIEWPORTS[kind], "/?view=community&poll=1");
    await openCan(page, kind, "ortega");
    await pip(page, "flavor", 4);
    await page.click("#shDone");
    await page.waitForSelector(badgeSel(kind, "ortega"));
    const { entry } = posts("/api/ratings")[0].response;
    for (let i = 0; i < 40 && api().pendingAsks === 0; i++) await sleep(250);
    expect(api().pendingAsks === 1, `asked /api/ratings/pending ${api().pendingAsks} times`);
    await sleep(1000);
    expect(norm(await page.textContent(badgeSel(kind, "ortega"))) === "pending · refrying", "badge changed on a pending status");
    expect(!(await toastText(page)).includes("stuck"), "a pending status raised the stuck toast");
    await clean(page, "pending status");
    const beans = JSON.parse(readFileSync(beansPath(), "utf8"));
    beans.ratings.push({ by: "beanfriend", can: "ortega", ts: entry.ts, s: entry.s });
    await withBeans(JSON.stringify(beans), async () => {
      await page.waitForSelector(badgeSel(kind, "ortega"), { state: "detached" });
      await clean(page, "cleared by the slow poll");
    });
  }],

  ["malformed and hostile refried-index-pending entries are dropped or shown as text", async (kind) => {
    api().me = "beanfriend";
    const now = Date.now(), ts = "2026-12-09T11:00:00Z";
    const evil = `<img src=x onerror="window.__pwned=1">"'><script>window.__pwned=2</script>`;
    const evilBrand = `<img src=x onerror="window.__pwned=4">`; // brand is capped at 60

    const entries = [
      null, "junk", 42, {}, [],
      { by: "beanfriend", can: "ortega", ts: "yesterday", s: { flavor: 4 }, since: now },
      { by: "someoneelse", can: "rosarita-vegetarian", ts, s: { flavor: 4 }, since: now },
      { by: "beanfriend", can: "Not An Id", ts, s: { flavor: 4 }, since: now },
      { by: "beanfriend", can: "la-preferida", ts, s: { flavor: 4 }, since: now - 8 * 864e5 },
      { by: "beanfriend", can: "amys-trad", ts, s: "4", since: now },
      { by: "beanfriend", can: "ortega", ts, s: { flavor: 4, texture: 7, junk: 3 }, notes: evil, since: now, pr: { number: 3, url: "javascript:window.__pwned=3" } },
      { by: "beanfriend", can: "evil-can", ts, s: { flavor: 2 }, since: now, newCan: { brand: evilBrand, product: "</td><b>bold</b>", fatType: "Bacon", sodium: -5, extra: "x" } },
    ];
    const page = await openPage(browser, VIEWPORTS[kind], "/?view=community", {
      init: { fn: (e) => localStorage.setItem("refried-index-pending", JSON.stringify(e)), arg: entries },
    });
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("refried-index-pending")));
    expect(JSON.stringify(stored.map((p) => p.can).sort()) === JSON.stringify(["evil-can", "ortega"]), `kept ${JSON.stringify(stored)}`);
    const ortega = stored.find((p) => p.can === "ortega"), can = stored.find((p) => p.can === "evil-can");
    expect(JSON.stringify(ortega.s) === JSON.stringify({ flavor: 4 }) && ortega.pr === undefined, `ortega entry ${JSON.stringify(ortega)}`);
    expect(JSON.stringify(can.newCan) === JSON.stringify({ brand: evilBrand, product: "</td><b>bold</b>" }), `new can facts ${JSON.stringify(can.newCan)}`);
    await page.waitForSelector(badgeSel(kind, "evil-can"));
    expect(norm(await page.textContent(kind === "desktop" ? '#grid tbody tr[data-id="evil-can"] td[data-k="brand"]' : '#cards .card[data-open="evil-can"] .t b')) === norm(evilBrand), "hostile brand not shown as text");
    await openCan(page, kind, "ortega");
    expect(await page.$eval("#sheet .rater .rn", (e) => e.textContent) === evil, "hostile note not shown as text");
    expect(await page.locator('a[href^="javascript"]').count() === 0, "a javascript: link made it in");
    expect(await page.evaluate(() => document.querySelectorAll("img").length) === 0, "an <img> from storage was rendered");
    expect(!(await page.evaluate(() => [...document.querySelectorAll("b")].some((b) => b.textContent === "bold"))), "a <b> from storage was rendered");
    expect(await page.evaluate(() => window.__pwned) === undefined, "hostile script ran");
    await clean(page, "hostile pending entries");
  }],

  ["hostile note renders as text in card, table, sheet and podium", async (kind) => {
    // tests/fixtures/e2e-hostile: beanfriend added this can, and both raters gave it 5s with hostile notes.
    const id = "hostile-can";
    const BRAND = `"><img src=x onerror="window.__pwned=1">`;
    const PRODUCT = `<b>bold</b>' onmouseover='window.__pwned=2`;
    const STORE = `=HYPERLINK("https://example.com","x")`;
    const NOTE = "<script>window.__pwned=1</script>";
    const SPX_NOTE = `=HYPERLINK("https://example.com")'><img src=x onerror="window.__pwned=3">`;
    // Only the page's own script, no element or handler made from the data, and nothing ran.
    const untouched = async (page, state) => {
      const r = await page.evaluate(() => ({
        pwned: window.__pwned,
        imgs: document.querySelectorAll("img").length,
        scripts: document.scripts.length,
        bold: [...document.querySelectorAll("b")].some((b) => b.textContent === "bold"),
        handlers: [...document.querySelectorAll("*")].flatMap((el) => [...el.attributes].filter((a) => a.name.startsWith("on")).map((a) => a.name)),
      }));
      expect(r.pwned === undefined, `${state}: hostile script ran`);
      expect(r.imgs === 0, `${state}: an <img> from the data was rendered`);
      expect(r.scripts === 1, `${state}: ${r.scripts} <script> elements`);
      expect(!r.bold, `${state}: a <b> from the data was rendered`);
      expect(r.handlers.length === 0, `${state}: on* attributes in the DOM: ${r.handlers}`);
    };
    const shows = async (page, sel, want, what) => {
      expect(await page.isVisible(sel), `${what} is not visible`);
      const got = await page.$eval(sel, (e) => e.textContent);
      expect(got === want, `${what} shows ${JSON.stringify(got)}`);
    };
    const row = `#grid tbody tr[data-id="${id}"]`, card = `#cards .card[data-open="${id}"]`;
    api().me = "beanfriend";
    await withBeans(hostileBeans, async () => {
      const page = await openPage(browser, VIEWPORTS[kind], "/");
      expect(norm(await page.textContent(".foot")).includes("Signed in as @beanfriend · Sign out"), "login not shown as text");
      // spx: Steven's 5s make it El Campeón, and his note fills the Notes column.
      await shows(page, "#podium .step:nth-child(1) .nm", BRAND, "podium brand");
      await shows(page, "#podium .step:nth-child(1) .pd", PRODUCT, "podium product");
      if (kind === "desktop") {
        await shows(page, `${row} td[data-k="brand"] .txt`, BRAND, "table brand");
        await shows(page, `${row} td[data-k="product"] .txt`, PRODUCT, "table product");
        await shows(page, `${row} td[data-k="store"] .txt`, STORE, "table store");
        await shows(page, `${row} td[data-k="notes"] .txt`, SPX_NOTE, "spx table note");
        expect(await page.getAttribute(`${row} td[data-k="notes"] .txt`, "title") === SPX_NOTE, "note tooltip");
      } else {
        await shows(page, `${card} .t b`, BRAND, "card brand");
        await shows(page, `${card} .t span`, PRODUCT, "card product");
      }
      await untouched(page, "spx");
      await clean(page, "hostile data, spx");

      const csv = parseCsv(await exportCsv(page, kind)), head = csv[0], line = csv.find((r) => r[head.indexOf("id")] === id);
      expect(line[head.indexOf("brand")] === BRAND, `CSV brand ${line[head.indexOf("brand")]}`);
      expect(line[head.indexOf("store")] === "'" + STORE, `CSV store ${line[head.indexOf("store")]}`);
      expect(line[head.indexOf("notes")] === "'" + SPX_NOTE, `CSV notes ${line[head.indexOf("notes")]}`);
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        kind === "desktop" ? page.click("#btnJson") : page.click("#fabMore").then(() => page.click('#menu [data-act="json"]')),
      ]);
      const json = JSON.parse(readFileSync(await download.path(), "utf8")).rows.find((r) => r.id === id);
      expect(json.brand === BRAND && json.product === PRODUCT && json.store === STORE && json.notes === SPX_NOTE, `JSON row ${JSON.stringify(json)}`);
      await clean(page, "hostile data exported");

      // community: beanfriend's note is the latest, so it fills the Latest note column.
      await setMode(page, "community");
      await shows(page, "#podium .step:nth-child(1) .nm", BRAND, "community podium brand");
      if (kind === "desktop") await shows(page, `${row} td[data-k="notes"] .txt`, `@beanfriend: ${NOTE}`, "Latest note");
      else await shows(page, `${card} .t b`, BRAND, "community card brand");

      await openCan(page, kind, id);
      await shows(page, "#shTitle b", BRAND, "sheet title");
      await shows(page, "#shTitle span", PRODUCT, "sheet product");
      const raters = await page.$$eval("#sheet .rater", (els) => els.map((e) => [e.querySelector(".who").textContent, e.querySelector(".rn").textContent]));
      expect(JSON.stringify(raters) === JSON.stringify([["@beanfriend", NOTE], ["@spxrogers", SPX_NOTE]]), `sheet raters ${JSON.stringify(raters)}`);
      expect(await page.inputValue("#fNotes") === NOTE, "beanfriend's note not prefilled as text");
      const facts = await page.$$eval("#sheet .facts div", (els) => Object.fromEntries(els.map((e) => [e.querySelector("dt").textContent, e.querySelector("dd").textContent])));
      expect(facts.Store === STORE && facts["Added by"] === "@beanfriend", `sheet facts ${JSON.stringify(facts)}`);
      await untouched(page, "community sheet");
      await clean(page, "hostile data, community sheet");
    });

    // The build only lets [a-z0-9-] ids through; the page must still keep a hostile one inert.
    const evilId = `x"><img src=x onerror="window.__pwned=5">`;
    const beans = JSON.parse(hostileBeans);
    beans.cans.push({ ...beans.cans.find((c) => c.id === id), id: evilId, brand: "Evil Id" });
    beans.ratings.push({ by: "spxrogers", can: evilId, ts: "2026-12-09T13:00:00Z", s: { flavor: 1 } });
    await withBeans(JSON.stringify(beans), async () => {
      const page = await openPage(browser, VIEWPORTS[kind], "/");
      const attrs = await page.evaluate(() => [...document.querySelectorAll("[data-id],[data-open]")].map((e) => e.dataset.id ?? e.dataset.open));
      expect(attrs.filter((a) => a === evilId).length === 2, `hostile id not kept as a literal data-id and data-open: ${JSON.stringify(attrs)}`);
      await page.locator(kind === "desktop" ? "#grid tbody tr" : "#cards .card", { hasText: "Evil Id" }).click();
      await page.waitForSelector("#sheet.on");
      expect(norm(await page.textContent("#shTitle")).startsWith("Evil Id"), "hostile id did not open its sheet");
      await untouched(page, "hostile can id");
      await clean(page, "hostile can id");
    });
  }],

  ["a write that never answers times out, says so and lets the sheet close", async (kind) => {
    api().me = "beanfriend";
    api().responses["POST /api/ratings"] = { hang: true };
    const page = await openPage(browser, VIEWPORTS[kind], "/?view=community&timeout=1");
    await openCan(page, kind, "ortega");
    await pip(page, "flavor", 2);
    await page.click("#shDone");
    await page.waitForSelector("#refry.on");
    await page.keyboard.press("Escape");
    expect(await page.isVisible("#sheet"), "Escape closed the sheet while the write was in flight");
    await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("Try again"));
    expect(await toastText(page) === "Didn't save. Try again.", `toast says ${await toastText(page)}`);
    expect(posts("/api/ratings").length === 1, `${posts("/api/ratings").length} POSTs`);
    expect(!(await page.isVisible("#refry")), "Refrying overlay stuck on");
    expect(await pipValue(page, "flavor") === "2", "the draft was lost");
    expect(await page.locator(".pend").count() === 0, "a timed-out rating shows as pending");
    await clean(page, "write timed out");
    await page.keyboard.press("Escape");
    expect(!(await page.isVisible("#sheet")), "the sheet still can't close after the timeout");
  }],

  ["malformed beans.json: bad rows skipped, a broken file shows the friendly state", async (kind) => {
    const beans = JSON.parse(readFileSync(beansPath(), "utf8"));
    beans.cans.push(null, { id: 5 }, "can");
    beans.ratings.push(null, "x", { by: "x" }, { ts: 1, can: "ortega", by: "y", s: {} }, { ts: "2026-12-01T00:00:00Z", can: "ortega", by: "z", s: null });
    await withBeans(JSON.stringify(beans), async () => {
      const page = await openPage(browser, VIEWPORTS[kind], "/?view=community");
      expect((await podium(page))[1].sc === "3.83 · 2 ratings", `junk rows changed the scores: ${JSON.stringify(await podium(page))}`);
      await clean(page, "junk rows skipped");
    });
    await withBeans(JSON.stringify({ cans: "nope", ratings: [] }), async () => {
      const page = await openPage(browser, VIEWPORTS[kind], "/", { ready: false });
      await page.waitForSelector("#tab-ratings[data-state=error]");
      expect(norm(await page.textContent("#statusTxt")).includes("didn't make it"), "no friendly error");
      await clean(page, "broken beans.json");
    });
  }],

  ["sign out posts logout and comes back signed out", async (kind) => {
    api().me = "beanfriend";
    const page = await openPage(browser, VIEWPORTS[kind], "/");
    await Promise.all([page.waitForEvent("load"), page.click("#signout")]);
    await page.waitForSelector("#tab-ratings[data-state=ready]");
    expect(posts("/api/auth/logout").length === 1, "no POST /api/auth/logout");
    expect(await page.isVisible("#signin"), "still signed in after sign out");
    await clean(page, "signed out again");
  }],

  ["desktop: the weighted score is in view without scrolling", async (kind) => {
    for (const path of ["/", "/?view=community"]) {
      const page = await openPage(browser, VIEWPORTS[kind], path);
      const inView = () => page.evaluate(() => {
        const w = document.querySelector(".gridwrap").getBoundingClientRect();
        const c = document.querySelector("#grid tbody tr:first-child td[data-k=score]").getBoundingClientRect();
        return { ok: c.left >= w.left && c.right <= w.right && c.width > 0, c: [c.left, c.right], w: [w.left, w.right] };
      });
      let r = await inView();
      expect(r.ok, `${path}: score cell at ${r.c} outside the wrapper ${r.w}`);
      await page.$eval(".gridwrap", (e) => { e.scrollLeft = e.scrollWidth; });
      r = await inView();
      expect(r.ok, `${path}: scrolled right, score cell at ${r.c} outside the wrapper ${r.w}`);
      await clean(page, `score column ${path}`);
    }
  }, ["desktop"]],
];

async function screenshots(dir) {
  const shoot = async (page, name, fullPage) => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(dir, name), fullPage });
    console.log(`screenshot ${join(dir, name)}`);
  };
  try {
    server.api.reset();
    server.api.me = "beanfriend";
    let page = await openPage(browser, { ...VIEWPORTS.mobile, deviceScaleFactor: 2 }, "/?view=community");
    await openCan(page, "mobile", "ortega");
    await pip(page, "flavor", 3);
    await pip(page, "flavor", 3);
    await pip(page, "texture", 4);
    await shoot(page, "task-8-mobile-sheet-half-pip.png", false);

    server.api.me = null;
    page = await openPage(browser, { ...VIEWPORTS.desktop, deviceScaleFactor: 2 }, "/?view=community");
    await shoot(page, "task-8-desktop-score-column.png", true);

    server.api.me = "spxrogers";
    page = await openPage(browser, { ...VIEWPORTS.desktop, deviceScaleFactor: 2 }, "/");
    await openCan(page, "desktop", "ortega");
    await page.$eval("#shBody", (e) => {
      const h4 = [...e.querySelectorAll("h4")].find((x) => x.textContent === "Off the can");
      e.scrollTop = h4.offsetTop - e.offsetTop - 8;
    });
    await shoot(page, "task-8-owner-sheet-facts.png", false);
  } finally {
    for (const c of opened.splice(0)) await c.close().catch(() => {});
  }
}

let browser, server, outDir, base, hostileBeans;
let failed = false;
try {
  outDir = mkdtempSync(join(tmpdir(), "beans-e2e-"));
  const build = spawnSync(process.execPath, [join(root, "scripts/build.mjs"), "--data", join(root, "tests/fixtures/e2e-data"), "--out", outDir], { encoding: "utf8" });
  if (build.status !== 0) throw new Error(`build failed:\n${build.stderr}`);
  // The hostile fixture goes through the same build (and its validator), then is served via withBeans.
  const hostileDir = mkdtempSync(join(tmpdir(), "beans-e2e-hostile-"));
  try {
    const hb = spawnSync(process.execPath, [join(root, "scripts/build.mjs"), "--data", join(root, "tests/fixtures/e2e-hostile"), "--out", hostileDir], { encoding: "utf8" });
    if (hb.status !== 0) throw new Error(`hostile build failed:\n${hb.stderr}`);
    hostileBeans = readFileSync(join(hostileDir, "data", "beans.json"), "utf8");
  } finally {
    rmSync(hostileDir, { recursive: true, force: true });
  }
  server = await startServer({ publicDir: outDir });
  base = server.url;
  // CHROME_PATH points at a Chrome already on the machine (Claude Code cloud sessions set
  // it to their preinstalled Chrome for Testing, and can't download Playwright's browser).
  // Without it, Playwright uses its own Chromium: `npx playwright install chromium-headless-shell`.
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  for (const kind of Object.keys(VIEWPORTS)) {
    for (const [name, fn, kinds] of CHECKS) {
      if (kinds && !kinds.includes(kind)) continue;
      server.api.reset();
      try {
        await fn(kind);
        results.push(`ok   ${kind} ${name}`);
      } catch (e) {
        failed = true;
        results.push(`FAIL ${kind} ${name}\n     ${e.message.split("\n")[0]}`);
      } finally {
        for (const c of opened.splice(0)) await c.close().catch(() => {});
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
