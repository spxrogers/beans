# Refried Index in production on Vercel

Date: 2026-12-08. Status: draft for owner approval.

## Intent

Put the Refried Index live at **beans.spxrogers.com** as one shared bean
leaderboard. Anyone can look at it. Only Steven (GitHub `spxrogers`) can
change it, and he does that from his phone in the kitchen, often
mid-burrito. The data lives in the repo as a plain JSON file, so every
rating is a commit and the history of the bean list is the git history.

Today every browser keeps its own private copy in `localStorage`, so the
list on Steven's phone and the list a visitor sees are unrelated. That is
what this change fixes.

## Goals

- One source of truth: `data/beans.json` on `main`.
- Visitors get a read-only leaderboard: podium, ticker, cards and table.
- Steven edits by signing in with GitHub. Tapping **Add a can** while
  signed out goes to the GitHub login and comes back to the page with
  the new-can sheet open.
- No secret is ever readable by page JavaScript or stored in the repo.
- Every change Steven saves is a commit on `main`, and the live site
  shows it.
- The page stays one static `index.html` with no build step.

## Non-goals

- Ratings from anyone but the owner.
- A database. Git is the store.
- The other polish items in `CLAUDE.md` (mobile footer overlap, table
  truncation, quick-rate mode, sodium badge). They stay on the list for
  later. The exception is item 2 (import replaces every row), which this
  work fixes because import now writes to the shared list.
- Offline saving. A failed save says so and keeps the edits on screen;
  there is no background retry queue.

## Anti-goals (a failure even if it works)

- A GitHub token, client secret or session key readable from the page.
- A visitor able to change the shared list, or a "Clear all" that wipes it.
- Losing ratings already saved in `localStorage` on Steven's phone.
- Any drift from the Fiesta theme or changes to the dancing bean.
- Saving that is slower or fussier than today's sheet: score five
  pips, done.

## Constraints

- Hosting: Vercel, the whole site, on a project linked to
  `spxrogers/beans`, production branch `main`. GitHub Pages is not used.
  (The owner ruled out splitting a static host from a separate function
  host: "all or nothing".)
- No framework preset and no build command. Vercel serves the repo root
  statically and runs the function(s) in `api/`.
- Functions use only Node built-ins, `fetch` and Web Crypto. No npm
  dependencies, so no `package-lock` to maintain.
- The page's only cross-origin requests remain Google Fonts. Everything
  else is same-origin (`/data/beans.json`, `/api/*`).
- Steven owns the DNS for spxrogers.com and adds the record himself.

## Approaches considered

1. **GitHub Pages plus a token pasted on the phone.** The page opens PRs
   straight from the browser. No server, but a long-lived key lives in
   the phone's browser. The owner flagged that as too risky.
2. **GitHub Pages plus a pre-filled GitHub issue and an Action.** No
   server and no key, but each save leaves the page for a GitHub form,
   and the iPhone GitHub app may drop the pre-filled text.
3. **GitHub App sign-in.** Tap Add, log in with GitHub, come back
   signed in. This needs one server-side step to swap GitHub's login code
   for a token, because that swap needs the App's client secret. The
   owner chose this, and chose to host the whole site on Vercel instead
   of pairing GitHub Pages with a lone function.
4. **A Claude artifact as the source of truth, with Claude syncing it
   into PRs.** Rejected: two copies of the data, a delay before the live
   site catches up, and publishing depends on a Claude session running.

**Picked: 3, with everything on Vercel.**

## Design

### Data file

`data/beans.json`:

```json
{
  "version": 1,
  "weights": { "flavor": 3, "seasoning": 2, "texture": 2, "finish": 2, "doctor": 1 },
  "rows": [ { "id": "heb-charro", "brand": "H-E-B", "...": "...", "s": { "flavor": 4 } } ]
}
```

- Rows keep exactly today's shape (`blank()` and `SEED_ROWS` in
  `index.html`). The two seed rows move into this file, and `SEED_ROWS`
  is deleted from the page.
- `weights` here are the owner's weights, which set the official
  ranking.
- The page loads it with `fetch("/data/beans.json")` on start, showing
  the dancing bean while it loads.

### Sign-in (GitHub App)

- A GitHub App named for the site, installed **only** on `spxrogers/beans`,
  with repository permission **Contents: read and write** (plus the
  metadata read GitHub always adds). No webhooks.
  Callback URL: `https://beans.spxrogers.com/api/auth/callback`.
- `GET /api/auth/login?return=<path>`: makes a random `state`, puts it in a
  short-lived HttpOnly cookie, redirects to GitHub's authorize page.
  `return` must be a same-site path (starts with `/`, not `//`).
- `GET /api/auth/callback`: checks `state`, exchanges the code for a user
  token using the client secret, calls `GET /user`.
  - If the login is not in `OWNER_LOGINS`: no session is created.
    Redirect back with `?readonly=1`. The page shows a toast in the
    Fiesta voice, e.g. "This is Steven's bean list. Look, don't touch."
  - Otherwise: set the session cookie and redirect to `return`.
- **Session cookie:** the user token, refresh token, login and expiry,
  encrypted with AES-GCM under `SESSION_SECRET`. Flags `HttpOnly`,
  `Secure`, `SameSite=Lax`, `Path=/api`, `Max-Age` about 180 days. Page
  JavaScript can never read it.
- **Token refresh:** GitHub App user tokens are short-lived and come
  with a longer-lived refresh token. (Builder: confirm the current
  lifetimes in GitHub's docs.) When the token has expired, the function
  refreshes it server-side and rewrites the cookie. So Steven signs in
  once per phone, not once per burrito. If refresh fails, the API
  answers 401 and the page sends him through login again with the same
  return path.
- `POST /api/auth/logout` clears the cookie. A small "Sign out" link
  sits in the footer when signed in.
- `GET /api/me` returns `{ login, canEdit }` or `{ canEdit: false }`.

### Write API

One function, `api/index.js`, using the Web-standard `fetch` export, with
`vercel.json` rewrites sending `/api/*` to it. Endpoints:

| Method | Path | Does |
|---|---|---|
| PUT | `/api/rows/:id` | Insert or replace one row |
| DELETE | `/api/rows/:id` | Remove one row |
| PUT | `/api/weights` | Set the owner's weights |
| POST | `/api/import` | Merge rows by `id` (incoming wins on a clash) |

Each write:

1. Checks the session and that the login is in `OWNER_LOGINS`.
2. Checks `Origin` equals the site origin and the body is JSON
   (CSRF guard on top of `SameSite=Lax`).
3. Validates the payload:
   - `id` matches `^[a-z0-9-]{1,40}$`.
   - Each score is an integer 1 to 5, or absent.
   - Weights are integers 0 to 5.
   - Known fields only, with string length caps.
   - Numbers are non-negative or `""`.
4. Reads `data/beans.json` and its `sha` from the GitHub contents API
   with the user's token, applies the one change, and writes it back
   with that `sha`. A conflict (someone else committed first) re-reads
   and retries, at most twice.
5. Commit message says what happened, e.g.
   `Rate H-E-B Texas Style Refried Charro Beans: 4.67`,
   `Edit Amy's Organic Traditional`, `Remove …`, `Import 3 cans`.
6. Returns the new file, so the page re-renders at once instead of
   waiting for the redeploy.

**Commits go straight to `main`, not through a PR.** This is a call made
for the owner to check: the PR was a stand-in for review when there was no
server. The function now validates every write and only the owner can
write, so a PR would be an extra tap with nothing to review. Each commit
triggers a Vercel production deploy. `main` has no branch protection
today (checked 2026-12-08; the repo is private), so direct commits work.
If protection is ever added, the App needs a bypass.

Commits are made with Steven's user token, so GitHub shows him as the
author, with the App noted.

### Page changes (`index.html`)

- **Source of truth:** state comes from `/data/beans.json`, not
  `localStorage`. `localStorage` keeps only:
  - the visitor's sort choice;
  - the visitor's own weight tweaks (below);
  - a marker that local data was already migrated.
- **Visitor mode** (not signed in):
  - Cards open the sheet read-only (pips and fields disabled, no delete).
  - Table cells render as text, not inputs.
  - Import and Clear all are hidden. Export JSON and CSV stay.
  - **Add a can** stays visible. Tapping it goes to
    `/api/auth/login?return=/%23add`, and on return the `#add` hash opens
    a new-can sheet.
- **Weights tab for visitors** (a call for the owner to check): the sliders
  still move and re-rank the list in that browser only, labelled "Your
  weights (just for you)" with a "Back to Steven's weights" reset. They
  are never sent anywhere. The owner sees the same sliders labelled as
  the official weights, and moving them saves through `PUT /api/weights`.
- **Owner mode:**
  - Mobile sheet: pip taps update the header score live, as now. Closing
    the sheet ("Done") sends one `PUT /api/rows/:id`, with the existing
    "Refrying…" overlay. On failure the sheet stays open, a toast says
    it didn't save, and a retry is one tap.
  - Desktop table: inline edits save per row, debounced about one second
    after the last change. The existing `#saved` indicator shows
    "Saving…", "Saved 3:41 PM" or "Didn't save, retry".
  - Delete a row: confirm, then `DELETE`.
  - **Clear all is removed.** It's too dangerous against the shared list.
  - Import JSON merges by `id` via `/api/import`.
- **No browser-storage migration.** The only ratings outside the seed are
  in an Apple Notes file (shared 2026-12-09 as a screen recording):
  La Preferida, Ortega and Rosarita Vegetarian, with notes but no
  numeric scores. They go into the initial `beans.json` as unscored rows
  carrying their notes and can facts, and Steven scores them on the live
  site. Unscored rows already show as "unranked". Notes as written:
  - La Preferida (fat free): creamy without milk; good ingredients (bean,
    water, salt only); good bean flavor.
  - Ortega (fat free, 16 oz): fine bean flavor; needed to be thinned out;
    not bad but not great; would get again but forgettable; high salt
    content.
  - Rosarita Vegetarian (16 oz, 470 mg sodium per 128 g, canola oil, 12
    ingredients): no milk needed; good bean flavor; creamy; fun: whole
    pintos in for texture; did not add seasoning; color: warm brown; can
    taste: none.
- **Escaping:** all row text already goes through `esc()`. Extend `esc` to
  also escape `'` and `>`, and pass `r.id` through it too, even though the
  server validates ids.

### Security headers

Set in `vercel.json` for all routes:

- A `Content-Security-Policy` limiting scripts to self plus the page's
  inline script, styles to self and Google Fonts CSS, fonts to Google
  Fonts, images to self and `data:`, and connections to self.
- `X-Content-Type-Options: nosniff`.
- `Referrer-Policy: same-origin`.

The session is HttpOnly, so even a script injection could not steal the
token. It could only act while Steven has the page open, and the CSP
keeps that hard.

### Configuration

Vercel environment variables (production):

| Name | Value |
|---|---|
| `GITHUB_CLIENT_ID` | from the App |
| `GITHUB_CLIENT_SECRET` | from the App. Steven pastes it into Vercel himself; it never passes through chat |
| `SESSION_SECRET` | 32+ random bytes, base64 |
| `OWNER_LOGINS` | `spxrogers` |
| `DATA_REPO` | `spxrogers/beans` |
| `DATA_BRANCH` | `main` |
| `DATA_PATH` | `data/beans.json` |

### Owner's manual steps

Steven does these by hand. The plan gives each one with exact values:

1. Create the GitHub App, generate a client secret, and install the App
   on `spxrogers/beans` only.
2. Link the Vercel project to the repo, or approve its creation via
   the Vercel tools, and set the env vars.
3. Add the domain in Vercel and create the DNS record Vercel shows for
   `beans` (a CNAME).
4. Merge the branch to `main`.

### Docs

Update `CLAUDE.md`. Its hard constraints still say GitHub Pages and
`localStorage`-only, and must now describe Vercel, `data/beans.json`, the
API and owner-only edits. Update `README.md`'s run and deploy sections and
replace its standings table with a pointer to the live site.

## Left to the builder

- Module layout outside `api/` (shared helpers such as crypto, GitHub
  client and validation).
- Exact cookie encoding and key derivation.
- Exact CSP string. Prefer a hash for the inline script over
  `'unsafe-inline'` if it stays practical with no build step.
- Wording of toasts and banners, in the existing Fiesta voice.
- How to run locally: a second callback URL on the App for
  `vercel dev` is fine.
- Tests: zero-dependency `node:test` for validation, row merge, the
  score formula and cookie round-trip. Plus the visual checks in
  `CLAUDE.md` at 1400×900 and 390×844 in both visitor and (stubbed)
  owner mode.
