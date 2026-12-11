# beans

**Refried Index**: a leaderboard for canned refried beans, ranked by a weighted 1–5 taste score. The *Nostalgia Wrap* theme (80s/90s taco-joint nostalgia), plus a dancing bean.

**Live at https://beans.spxrogers.com** (once launched; see [docs/setup.md](docs/setup.md)).

> **Yes, this is INTENTIONALLY OVERENGINEERED.** A GitHub App, signed sessions, a serverless API, a PR per rating, auto-merge gated by a CI check, a CSP hash baked in at build time, all to rank cans of refried beans. That's the point. It's built for the love of the bean and for the joke. Please don't open an issue suggesting a spreadsheet.

![Desktop](docs/design/nostalgia-wrap-desktop.png)

The page has two views of the same cans: **spx**, Steven's own scores (the default), and **community**, the average of everyone who has rated.

Score = Σ(score × weight) ÷ Σ(weights of scored categories). A blank category counts as not scored; it doesn't count as zero. Scores go from 1 to 5 in half-point steps. The weights are 3× bean flavor, 2× seasoning, 2× texture, 2× finish, 1× doctorability.

## How to rate

**On the site (easiest).** Open https://beans.spxrogers.com, sign in with GitHub, and tap a can or "Add a can". Score the pips and tap Done. Your rating is credited to your GitHub username. It becomes a pull request that merges itself once the checks pass, and the site updates about a minute later.

**By pull request.** Every rating is a line in a file named after you, so you can also open the PR yourself. Append one line to `data/ratings/<your-github-login>.jsonl` (lowercase login; create the file if it's your first rating). For example, for a user `beanfan`:

```json
{"ts":"2026-12-10T18:30:00Z","can":"heb-charro","s":{"flavor":4,"seasoning":5,"texture":4.5,"finish":5},"notes":"Great with a squeeze of lime.","tasted":"2026-12-09"}
```

- `ts` is when you wrote the line, in UTC as `YYYY-MM-DDTHH:MM:SSZ`. It must be later than the file's previous line, no more than 5 minutes in the future, and no more than 7 days in the past when the check runs.
- `can` is the id of an existing can, which is the filename in `data/cans/` without `.json`.
- `s` holds scores from 1 to 5 in steps of 0.5 for any of `flavor`, `seasoning`, `texture`, `finish`, `doctor`. Leave a category out if you didn't score it. It can be empty if you add `notes`.
- `notes` (optional) is at most 500 characters. `tasted` (optional) is `YYYY-MM-DD`.
- To withdraw a rating, append `{"ts":"2026-12-10T19:00:00Z","can":"heb-charro","retract":true}`.
- Your newest line for a can is the one that counts. Never edit or delete earlier lines: the file must stay append-only.

A new can needs a file `data/cans/<can-id>.json` in the same PR (`<can-id>` is lowercase letters, digits and `-`, up to 48 characters, and must not exist yet):

```json
{"id":"acme-pinto","brand":"Acme","product":"Traditional Refried Pinto Beans","beanType":"Pinto","fatType":"None","sodium":420,"serving":130,"ingredients":5,"netWt":16,"price":1.99,"store":"Corner Market","addedBy":"beanfan","addedAt":"2026-12-10T18:29:00Z"}
```

Only `id`, `brand`, `product`, `addedBy` and `addedAt` are required. `addedBy` must be your login.

The rules the `validate` check enforces on a PR from anyone but Steven:

- It changes exactly one file, `data/ratings/<your-login>.jsonl` (the PR author's login), plus optionally new files in `data/cans/`. Nothing else.
- At most 20 new rating lines and 5 new cans per PR.
- Your GitHub account must be at least 7 days old.
- You can't edit anyone else's file or any existing can. Weights and the blocked list are Steven's.

If the check passes, GitHub merges the PR by itself. A PR that touches anything outside `data/` is never merged automatically; it's an ordinary PR for Steven to review.

## Run it locally

The site is built from the `data/` folder. Building it needs no install and no dependencies, just Node 20 or newer:

```sh
node scripts/build.mjs && python3 -m http.server -d public 8000   # → http://localhost:8000
```

That serves the read side (both views, the sheet, the leaderboard). Signing in and submitting need the API and a GitHub App, so they only work on the deployed site.

## Tests

```sh
node --test              # unit tests: validator, scoring, sign-in, API, the validate check, the build
npm ci                   # once: installs Playwright, the repo's only (dev) dependency
npx playwright install chromium-headless-shell   # once per machine: the browser
npm run test:e2e         # drives the page in headless Chromium at desktop and phone sizes
```

On Node 22, run `node --test` with no directory argument. To use a Chrome that's already installed instead of Playwright's browser, set `CHROME_PATH` to its executable.

## Layout

| Path | What |
|---|---|
| `index.html` | The whole app: HTML, CSS, JS, and the inline bean loader |
| `api/index.mjs` | The one Vercel function: GitHub sign-in and the write routes |
| `lib/` | Shared code: schema, validator, scoring, GitHub client, sessions, submit logic |
| `scripts/build.mjs` | Validates `data/` and writes the deployable site into `public/` |
| `data/` | The beans: `cans/<id>.json`, `ratings/<login>.jsonl`, `weights.json`, `blocked.json` |
| `.github/workflows/validate.yml` | The `validate` check that gates every PR |
| `vercel.json` | Build command, no install step, security headers, the `/api` rewrite |
| `package.json` | Dev dependency only: Playwright, for the e2e page tests |
| `assets/bean-spinner.svg` | Standalone dancing-bean loader (CSS-animated SVG, about 3 KB) |
| `docs/setup.md` | Owner's launch guide (GitHub App, Vercel, DNS, rollback) |
| `docs/design/` | Screenshots of the current Nostalgia Wrap design (`nostalgia-wrap-*`), the retired Fiesta design (`fiesta-*`) and the bean preview |
| `docs/design/variants/` | The five UX directions explored for the site's first (Fiesta) design |
| `CLAUDE.md` | Context and open work for picking this up in Claude Code |
