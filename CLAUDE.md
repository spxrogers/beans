# CLAUDE.md: Refried Index

This repo started as a handover from a Claude chat session. It is set up to deploy to Vercel at https://beans.spxrogers.com, with community ratings; launch steps are in `docs/setup.md`.

## What it is

A canned refried bean leaderboard. Steven (GitHub `spxrogers`) scores each can 1–5 across a few weighted categories, and the page ranks the cans. Anyone with a GitHub account can sign in and rate too. The page has two views of the same cans: **spx** (the default, Steven's own scores) and **community** (the average of everyone's). He mostly uses it on his phone in the kitchen, often mid-burrito, so the mobile flow matters as much as desktop, and rating has to stay quick: five pips, done.

## Hard constraints

- **Vercel hosts everything**, from the project linked to `spxrogers/beans`, with `main` as the production branch. GitHub Pages is not used. `vercel.json` sets the build command (`node scripts/build.mjs`), the output folder (`public/`, generated and gitignored), the security headers, the `/api/:path*` rewrite to the one function, and no deploys for `rating/**` branches.
- **The page is one hand-written `index.html`, no framework, no bundler.** The build copies it into `public/` and injects one thing: the CSP `<meta>` with the hash of the inline script. Keep it to exactly one inline `<script>` and no `on*=` handlers or `javascript:` URLs, or the build fails.
- **No runtime npm dependencies.** The page, the API, the build script and the workflow use only Node built-ins, `fetch` and Web Crypto, so nothing is installed to build, deploy or validate (`vercel.json` sets an empty `installCommand`, and the workflow never runs `npm`). The one exception is the dev dependency `playwright` in `package.json`, pinned with `package-lock.json`, for the e2e page tests. Add runtime dependencies only with Steven's OK.
- **The only cross-origin request the page makes is Google Fonts.**
- **Data lives in git, in `data/`:**
  - `data/cans/<can-id>.json`: one file of facts per can.
  - `data/ratings/<github-login>.jsonl`: one append-only file per person, one JSON object per line. The newest line per person per can counts. `{"ts":…,"can":…,"retract":true}` withdraws a rating.
  - `data/weights.json`: the official weights, owner only.
  - `data/blocked.json`: logins whose entries are ignored, owner only.
  - Schema and limits are in `lib/schema.mjs`; the one shared validator is `lib/validate.mjs`.
  - Don't edit these by hand in code changes. Rating data changes arrive as PRs.
- **Keep the Nostalgia Wrap theme**: 80s/90s taco-joint nostalgia, picked by the owner for 90s-kid nostalgia. Grape, coral and teal soffit stripes across the top, the title on tilted color tiles, a speckled formica-white background, booth-seat stripes on panel tops and podium captions, a little Memphis confetti behind the podium, Lilita One + Karla. The palette lives in `:root` in `index.html`, and screenshots are in `docs/design/nostalgia-wrap-*.png`. It replaced the original Fiesta theme, which is retired (`docs/design/fiesta-*.png`; the five alternatives explored for it are in `docs/design/variants/`). It is *inspired by the era* only: never use a real chain's logo, bell, wordmark, mascot or name. Don't drift toward a generic dashboard look.
- **Keep the dancing bean.** He's used for the loading state, the submit overlay ("Refrying…") and the empty state. The inline copy is in `<template id="beanTpl">`, and the standalone file is `assets/bean-spinner.svg`. The owner calls him "perfect", so don't redesign him.
- Desktop (above 800px) shows a **read-only** table: clicking a row opens the sheet as a dialog. Mobile (800px and below) shows a card list, a full-screen scoring sheet, and a fixed "Add a can" button.
- Community notes show to every visitor, so data must never reach the DOM as markup. Data goes in through `h()` (text nodes and `setAttribute`). `esc()` is only for values interpolated into the few remaining constant HTML template strings. Ids are data too and go through `h()`. Never put data into `innerHTML`.
- Respect `prefers-reduced-motion`.
- **Link previews.** The `<head>` carries Open Graph and Twitter tags with absolute `https://beans.spxrogers.com` URLs, a favicon and an apple-touch-icon. `assets/og-image.png` (1200×630), `assets/apple-touch-icon.png` and `assets/favicon.svg` are committed, rendered by `npm run og` (`scripts/render-og.mjs`, Playwright, dev only) from the bean in `assets/bean-spinner.svg` and the `:root` palette in `index.html`. Re-run it if either changes. The card names no can, so it never goes stale.
- **Secrets never go in git or the page.** They live only in Vercel env vars. The user's GitHub token is thrown away right after `GET /user`; the session cookie holds only `{login, exp}`, HMAC-signed.

## How it works

- **Build (`scripts/build.mjs`):** validates all of `data/` with `lib/validate.mjs` and fails on bad data, so a broken file never replaces a working site. Writes `public/index.html`, `public/data/beans.json` (weights, cans, and the latest rating per person per can) and `public/data/submissions.jsonl` (every submission). Copies `assets/`.
- **API (`api/index.mjs`, a Web-standard `export default { fetch }` handler; helpers in `lib/`):**
  - Sign-in: `GET /api/auth/login`, `GET /api/auth/callback`, `POST /api/auth/logout`, `GET /api/me`.
  - Writes (signed in, same-origin JSON): `POST /api/ratings`, `POST /api/ratings/retract`. Owner only: `PUT /api/cans/:id`, `PUT /api/weights`, `POST /api/moderate`. `GET /api/ratings/pending` reports on your open PR.
  - Every write validates, then commits as the GitHub App's bot to a branch `rating/<login>/<ts>`, opens a PR (or adds to the person's open bot PR), and turns on auto-merge. A stuck PR is closed and its still-valid lines are carried into a fresh one.
  - Write responses: `201 {pr, entry?, canId?}`. `autoMerge: false` is added when the PR exists but GitHub refused auto-merge (for example while "Allow auto-merge" is off); the rating is saved and the next submission tries again. `closed: true` means the change put everything back as it is on `main`, so the open PR was closed. `400 {"error":"unchanged","details":["Nothing changed."]}` means the change (facts or weights) would change nothing.
  - Owner "remove" drops every line that person has for the can of the given line, so their older rating isn't promoted. A retried rating identical to one already pending on the branch isn't appended twice; its ts comes back. A `newCan` with the brand and product of a can already on `main` rates that can.
  - Sign-in failures a person can retry (cancelled on GitHub, bad state, GitHub errors) redirect to `/?signin=failed`; a missing env var is `500 {"error":"config"}`.
  - Env vars it reads are listed in `docs/setup.md`.
- **Checks (`.github/workflows/validate.yml`, `.github/scripts/validate-pr.mjs`):** workflow `validate`, on `pull_request_target`. It never checks out or runs PR code: only the base branch is checked out, and PR files are read through git and parsed as text. It posts the commit status `validate`, which the `main` ruleset requires. A data PR passes if it touches exactly one `data/ratings/<login>.jsonl` (plus new can files), is attributed to the right login, only appends, has valid lines, and stays within the limits. Anything outside `data/` is never auto-merged. It needs repo variables `BOT_LOGIN` and `OWNER_LOGIN`, and a repo Actions policy that allows `pull_request_target` for this workflow (GitHub blocks that event on public repos by default; see `docs/setup.md` step 6).
- **Page:** loads `/data/beans.json`, shows pending submissions from `localStorage` until they appear in the data, and polls for them. `localStorage` holds only the sort choice, the visitor's own weight tweaks and pending submissions. A signed-in user can rate; the owner can also edit facts, set weights, remove entries and block logins.

## Scoring model

Defined in `CATS` in `index.html` (and `lib/schema.mjs`):

| key | Label | Weight | Meaning |
|---|---|---|---|
| `flavor` | Bean flavor | 3 | Does it taste like beans (vs. bland, pasty, sweet) |
| `seasoning` | Seasoning | 2 | Salt, spice, sweetness, aromatics in balance |
| `texture` | Texture | 2 | Creamy and spreadable vs. gritty, gummy, runny |
| `finish` | Finish | 2 | Clean vs. tinny or metallic aftertaste |
| `doctor` | Doctorability | 1 | How much add-ins help. **Blank = didn't need any**, which is not a penalty |

- Scores run 1–5 in steps of 0.5 (tap a pip once for a whole point, again for a half).
- Weighted score = Σ(score × weight) ÷ Σ(weights of *scored* categories). Blanks are excluded.
- Community score of a can = the mean of each rater's weighted score, shown as e.g. `4.21 · 7 ratings`.
- The owner deliberately cut this down from 11 categories ("too over-engineered"). Don't add categories back without asking.
- The official weights (`data/weights.json`, integers 0–5) drive both views. Visitors can move the sliders to re-rank in their own browser only.

Recorded can facts, which don't feed the score: brand, product, bean type, fat type, sodium (mg/serving), serving (g), ingredient count, net weight (oz), price, store. Price per oz is computed. Whoever adds a can supplies its facts; after that only Steven edits them.

## Starting data

Five cans, rated by `spxrogers`. spx leaderboard at launch: H-E-B Charro 4.67, Rosarita Vegetarian 4.06, La Preferida 3.60, Ortega 2.80, Amy's 2.70. Don't change these ratings without asking.

## Commands

```sh
node --test                                  # unit tests: validator, aggregation, auth, API, workflow script, build
npm run test:e2e                             # drives the page in Chromium (node tests/e2e/run.mjs)
npm run og                                   # re-renders the link-preview images in assets/ (needs npm ci + Google Fonts)
node scripts/build.mjs && python3 -m http.server -d public 8000   # preview the read side
```

On Node 22, use `node --test` with no directory argument; `node --test tests/` fails.

Setup for the e2e tests: run `npm ci` first in each checkout (every worktree and cloud session starts without `node_modules`). Browser: on your own machine run `npx playwright install chromium-headless-shell` once. In a Claude Code cloud session, `CHROME_PATH` points at the preinstalled Chrome and the e2e runner uses it, because cloud sessions can't download Playwright's browser on the default network settings.

## Known issues and suggested next steps

Rough priority order. (Done: import/merge, shared data, desktop table truncation, which went away when the table became read-only.)

1. **Mobile footer on notched phones.** The footer clears the fixed "Add a can" button at 96px of bottom padding, but that doesn't include `env(safe-area-inset-bottom)`, so on a phone with a home-indicator inset the last line can sit under the button. Add the inset to `.wrap`'s mobile bottom padding.
2. **Faster rating flow.** The owner's real workflow is snap a photo of the can, then give five numbers. Ideas: a "quick rate" mode that shows just the five pips, defaults to today's date, and leaves facts optional.
3. **Sodium badge or flag**, since 630 vs. 450 mg came up.
4. **Duplicate cans** are fixed by hand. There is no merge tool, on purpose.

## Verifying changes

Run `node --test` and `node tests/e2e/run.mjs`. For anything visual, also look at the built page:

- Load `public/` in a headless browser at 1400×900 and at 390×844 (mobile emulation). There should be **zero console errors** (including CSP violations) and `document.documentElement.scrollWidth` should equal the viewport width (no horizontal scroll).
- In spx mode with the real data, the podium should show H-E-B as El Campeón at 4.67.
- Tapping a card on mobile should open the sheet, and scoring there (signed in) should update the header score live.
- Check both views, spx and community.
