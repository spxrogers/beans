// Renders the link-preview images into assets/ (committed; the build only copies them):
//   assets/og-image.png          1200×630 Open Graph / Twitter card
//   assets/apple-touch-icon.png  180×180 home-screen and iMessage icon
//   assets/favicon.svg           the bean, standing still
// The bean is assets/bean-spinner.svg frozen in one pose, and the palette (colours, stripes,
// display font) is the :root block of index.html and the confetti shapes are the --c-* custom
// properties on .podium there, so none of them is redrawn here. Dev only: needs `npm ci` (Playwright) and the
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

// ---- the palette from index.html ----
const index = readFileSync(join(root, "index.html"), "utf8");
const palette = /:root\{[\s\S]*?\n\}/.exec(index)?.[0];
if (!palette || !palette.includes("--stripes")) throw new Error("could not find the :root palette with --stripes in index.html");

const shapes = /\.podium\{((?:--c-[a-z0-9]+:url\("[^"]*"\);)+)/.exec(index)?.[1];
if (!shapes) throw new Error("could not find the --c-* confetti shapes on .podium in index.html");
// one whole shape per layer, scattered in the space round the copy and the card
const CONFETTI = [
  ["squig", 724, 62, 76], ["plus", 676, 250, 24], ["ring", 1134, 74, 26], ["tri", 1132, 214, 44],
  ["dots", 734, 300, 30], ["bolt", 1140, 388, 40], ["zig", 690, 412, 72], ["dots2", 1128, 520, 28],
  ["arc", 742, 548, 44], ["squig2", 404, 552, 64], ["sq", 1050, 566, 36], ["ring2", 600, 576, 24],
].map(([k, x, y, w]) => `var(--c-${k}) ${x}px ${y}px/${w}px auto no-repeat`).join(",");

const FONTS = "https://fonts.googleapis.com/css2?family=Lilita+One&family=Karla:ital,wght@0,400;0,700;1,400&display=block";
const BASE = `${palette}
  *{box-sizing:border-box}
  html,body{margin:0;background:var(--paper);color:var(--ink);font-family:"Karla",sans-serif;-webkit-font-smoothing:antialiased}`;
const tiles = (word) => `<div class="tiles">${[...word].map((c) => `<i>${c}</i>`).join("")}</div>`;

const card = `<!doctype html><html><head><meta charset="utf-8"><link href="${FONTS}" rel="stylesheet"><style>${BASE}
  body{width:1200px;height:630px;overflow:hidden;position:relative}
  .trim{position:absolute;inset:0 0 auto;height:56px;background:var(--stripes);border-bottom:4px solid var(--ink)}
  .confetti{position:absolute;inset:0;${shapes}background:${CONFETTI}}
  .booth{position:absolute;left:0;right:0;bottom:0;height:28px;border-top:4px solid var(--ink);background:linear-gradient(var(--violet) 0 25%,var(--coral) 25% 50%,var(--cherry) 50% 75%,var(--teal) 75%)}
  .copy{position:absolute;left:72px;top:104px;width:640px}
  h1{font-family:var(--display);font-weight:400;font-size:78px;line-height:1;margin:0;display:flex;flex-direction:column;gap:12px}
  .tiles{display:flex;gap:6px}
  .tiles+.tiles{padding-left:40px}
  .tiles i{--c:var(--grape);--t:-5deg;display:grid;place-items:center;width:82px;height:86px;font-style:normal;color:#fff;background:var(--c);border:4px solid var(--ink);border-radius:5px;box-shadow:5px 5px 0 var(--ink);transform:rotate(var(--t));text-shadow:3px 3px 0 rgba(42,23,72,.35)}
  .tiles i:nth-child(6n+2){--c:var(--coral);--t:4deg}
  .tiles i:nth-child(6n+3){--c:var(--teal);--t:-2deg}
  .tiles i:nth-child(6n+4){--c:var(--gold);--t:6deg;color:var(--ink);text-shadow:none}
  .tiles i:nth-child(6n+5){--c:var(--cherry);--t:-6deg}
  .tiles i:nth-child(6n+6){--c:var(--violet);--t:3deg}
  .tag{margin:30px 0 0;font-style:italic;color:var(--ink2);font-size:28px;line-height:1.3}
  .rate{display:flex;align-items:center;gap:18px;margin-top:28px}
  .pips{display:flex;gap:10px}
  .pips i{display:block;width:40px;height:40px;border-radius:50%;border:3px solid var(--ink);box-shadow:3px 3px 0 var(--ink)}
  .rate b{font-family:var(--display);font-weight:400;font-size:34px;color:var(--grape)}
  .url{position:absolute;left:72px;bottom:56px;font-weight:700;font-size:24px;color:var(--ink2);letter-spacing:.02em}
  .loteria{position:absolute;right:92px;top:124px;width:330px;height:410px;transform:rotate(3deg);background:var(--paper2);border:4px solid var(--ink);border-radius:10px;
    box-shadow:8px 8px 0 var(--ink);outline:2px solid var(--ink);outline-offset:-14px;overflow:hidden}
  .loteria .pos{position:absolute;top:24px;left:24px;width:52px;height:52px;border-radius:50%;background:var(--grape);color:var(--paper2);display:grid;place-items:center;font-family:var(--display);font-size:30px}
  .loteria .sc{position:absolute;top:26px;right:24px;padding:8px 14px;background:var(--gold);border:3px solid var(--ink);border-radius:99px;font-family:var(--display);font-size:24px}
  .loteria svg{position:absolute;left:25px;top:48px;width:280px;height:280px}
  .loteria .cap{position:absolute;left:0;right:0;bottom:0;height:84px;padding-top:10px;border-top:4px solid var(--ink);background:var(--grape) linear-gradient(var(--violet) 0 4px,var(--coral) 4px 8px,var(--cherry) 8px 12px,transparent 12px);color:var(--paper2);display:grid;place-items:center;font-family:var(--display);font-size:38px;letter-spacing:.05em}
</style></head><body>
  <div class="confetti"></div>
  <div class="trim"></div>
  <div class="copy">
    <h1>${tiles("REFRIED")}${tiles("INDEX")}</h1>
    <p class="tag">The canned refried bean leaderboard. Blind-tasted, over-thought, lovingly smeared.</p>
    <div class="rate"><div class="pips">${["s1", "s2", "s3", "s4", "s5"].map((s) => `<i style="background:var(--${s})"></i>`).join("")}</div><b>Score it. Crown it.</b></div>
  </div>
  <div class="url">beans.spxrogers.com</div>
  <div class="loteria"><div class="pos">1</div><div class="sc">5.00</div>${stillBean}<div class="cap">El Frijol</div></div>
  <div class="booth"></div>
</body></html>`;

const icon = `<!doctype html><html><head><meta charset="utf-8"><style>${BASE}
  body{width:180px;height:180px;overflow:hidden;background:var(--gold);display:grid;place-items:center}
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
    if (html.includes(FONTS) && !ok.some((f) => f.includes("Lilita One"))) throw new Error("Lilita One did not load; is fonts.googleapis.com reachable?");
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
