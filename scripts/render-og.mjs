// Renders the link-preview images into assets/ (committed; the build only copies them):
//   assets/og-image.png          1200×630 Open Graph / Twitter card
//   assets/apple-touch-icon.png  180×180 home-screen and iMessage icon
//   assets/favicon.svg           the bean, standing still
// The bean is assets/bean-spinner.svg frozen in one pose, and the bunting is the one in
// index.html, so neither is redrawn here. Dev only: needs `npm ci` (Playwright) and the
// Google Fonts network. Usage: npm run og
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const assets = join(root, "assets");

// ---- the bean, frozen mid-dance (arms up, leaning in) ----
const POSE = `
  .stage{transform-origin:60px 78px;transform:translateY(-4px)}
  .body{transform-origin:60px 62px;transform:rotate(-7deg)}
  .armL{transform-origin:47px 66px;transform:rotate(-55deg)}
  .armR{transform-origin:85px 56px;transform:rotate(-20deg)}
  .legL{transform-origin:52px 92px;transform:rotate(-18deg)}
  .legR{transform-origin:68px 92px;transform:rotate(8deg)}
  .shadow{transform-origin:60px 110px;transform:scale(.85,.85);opacity:.2}`;
const spinner = readFileSync(join(assets, "bean-spinner.svg"), "utf8");
if (!/<style>[\s\S]*?<\/style>/.test(spinner)) throw new Error("bean-spinner.svg has no <style> to replace");
const stillBean = spinner
  .replace(/<style>[\s\S]*?<\/style>/, `<style>${POSE}\n  </style>`)
  .replace(/ width="120" height="120"/, "")
  .replace(/ aria-label="Loading"/, ' aria-label="A dancing pinto bean"');

// ---- the papel picado bunting from index.html ----
const index = readFileSync(join(root, "index.html"), "utf8");
const bunting = /\.bunting\{[^}]*?background-image:(url\("data:image\/svg\+xml;utf8,[^"]+"\))/.exec(index)?.[1];
if (!bunting) throw new Error("could not find the .bunting background-image in index.html");

const FONTS = "https://fonts.googleapis.com/css2?family=Alfa+Slab+One&family=Karla:ital,wght@0,400;0,700;1,400&display=block";
const BASE = `
  :root{--paper:#FBF1DC;--paper2:#FFF8EA;--ink:#2B1A12;--ink2:#5E4634;--terra:#C4472F;--mari:#F5B400;--pink:#E23A7A;--teal:#118C8A;--cobalt:#1E4FA3;
    --s1:#C4472F;--s2:#EE7A2B;--s3:#F5B400;--s4:#6CC1B2;--s5:#118C8A;--display:"Alfa Slab One",serif}
  *{box-sizing:border-box}
  html,body{margin:0;background:var(--paper);color:var(--ink);font-family:"Karla",sans-serif;-webkit-font-smoothing:antialiased}`;

const card = `<!doctype html><html><head><meta charset="utf-8"><link href="${FONTS}" rel="stylesheet"><style>${BASE}
  body{width:1200px;height:630px;overflow:hidden;position:relative}
  .bunting{position:absolute;inset:0 0 auto;height:118px;background-repeat:repeat-x;background-position:center top;background-size:721px 118px;background-image:${bunting}}
  .tiles{position:absolute;left:0;right:0;bottom:0;height:26px;border-top:3px solid var(--ink);background:var(--cobalt) radial-gradient(circle at 13px 13px,var(--paper2) 3.5px,transparent 4.5px) 0 0/26px 26px}
  .copy{position:absolute;left:72px;top:140px;width:640px}
  h1{font-family:var(--display);font-weight:400;font-size:104px;line-height:.98;margin:0;color:var(--terra);text-shadow:7px 7px 0 var(--mari);letter-spacing:.005em}
  .tag{margin:22px 0 0;font-style:italic;color:var(--ink2);font-size:28px;line-height:1.3}
  .rate{display:flex;align-items:center;gap:18px;margin-top:28px}
  .pips{display:flex;gap:10px}
  .pips i{display:block;width:40px;height:40px;border-radius:50%;border:3px solid var(--ink);box-shadow:3px 3px 0 var(--ink)}
  .rate b{font-family:var(--display);font-weight:400;font-size:30px;color:var(--ink)}
  .url{position:absolute;left:72px;bottom:48px;font-weight:700;font-size:24px;color:var(--ink2);letter-spacing:.02em}
  .loteria{position:absolute;right:92px;top:150px;width:330px;height:410px;transform:rotate(3deg);background:var(--paper2);border:4px solid var(--ink);border-radius:10px;
    box-shadow:8px 8px 0 var(--ink);outline:2px solid var(--ink);outline-offset:-14px;overflow:hidden}
  .loteria .pos{position:absolute;top:24px;left:24px;width:52px;height:52px;border-radius:50%;background:var(--pink);color:var(--paper2);display:grid;place-items:center;font-family:var(--display);font-size:30px}
  .loteria .sc{position:absolute;top:26px;right:24px;padding:8px 14px;background:var(--mari);border:3px solid var(--ink);border-radius:99px;font-family:var(--display);font-size:24px}
  .loteria svg{position:absolute;left:25px;top:48px;width:280px;height:280px}
  .loteria .cap{position:absolute;left:0;right:0;bottom:0;height:78px;border-top:4px solid var(--ink);background:var(--pink);color:var(--paper2);display:grid;place-items:center;font-family:var(--display);font-size:38px;letter-spacing:.05em}
</style></head><body>
  <div class="bunting"></div>
  <div class="copy">
    <h1>Refried<br>Index</h1>
    <p class="tag">The canned refried bean leaderboard. Blind-tasted, over-thought, lovingly smeared.</p>
    <div class="rate"><div class="pips">${["s1", "s2", "s3", "s4", "s5"].map((s) => `<i style="background:var(--${s})"></i>`).join("")}</div><b>Score it. Crown it.</b></div>
  </div>
  <div class="url">beans.spxrogers.com</div>
  <div class="loteria"><div class="pos">1</div><div class="sc">5.00</div>${stillBean}<div class="cap">El Frijol</div></div>
  <div class="tiles"></div>
</body></html>`;

const icon = `<!doctype html><html><head><meta charset="utf-8"><style>${BASE}
  body{width:180px;height:180px;overflow:hidden;background:var(--mari);display:grid;place-items:center}
  svg{width:164px;height:164px;margin-top:4px}
</style></head><body>${stillBean}</body></html>`;

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
try {
  const shoot = async (html, size, file) => {
    const page = await browser.newPage({ viewport: size, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: "networkidle" });
    const ok = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family);
    });
    if (html.includes(FONTS) && !ok.some((f) => f.includes("Alfa Slab One"))) throw new Error("Alfa Slab One did not load; is fonts.googleapis.com reachable?");
    await page.screenshot({ path: join(assets, file), clip: { x: 0, y: 0, ...size } });
    await page.close();
    console.log(`wrote assets/${file}`);
  };
  await shoot(card, { width: 1200, height: 630 }, "og-image.png");
  await shoot(icon, { width: 180, height: 180 }, "apple-touch-icon.png");
} finally {
  await browser.close();
}
writeFileSync(join(assets, "favicon.svg"), stillBean.endsWith("\n") ? stillBean : stillBean + "\n");
console.log("wrote assets/favicon.svg");
