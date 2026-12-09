# Refried Index in production on Vercel, with community ratings

Date: 2026-12-08, revised 2026-12-09. Status: approved by the owner 2026-12-09.

## Intent

Put the Refried Index live at **beans.spxrogers.com**. It has two views
of the same cans:

```
Ratings:  spx (x|o) community
```

- **spx** (the default) is Steven's own leaderboard. Steven is GitHub
  `spxrogers`. This is the site as it works today.
- **community** counts every submission from anyone who signs in with
  GitHub, Steven's included.

Steven mostly rates on his phone in the kitchen, often mid-burrito, so
rating has to stay as quick as it is today: score five pips, done.

The data lives in the repo, and every rating arrives as a PR that merges
itself once automated checks pass. So the bean list's history is the git
history, and nobody needs to run a database. The repo goes public at
launch.

## Goals

- Anyone can view both modes. Anyone with a GitHub account can rate a can
  or add a can, and the rating is credited to their username.
- **Add a can**, tapped while signed out, goes to GitHub's login and comes
  back to the page with the new-can sheet open.
- Every submission is a new entry. A re-review doesn't overwrite anything;
  the newest entry per person per can is the one that counts.
- Every submission arrives as a PR. A PR that passes the checks merges
  automatically, the owner's and everyone else's alike. The site
  updates about a minute later.
- The checks stop people from submitting as someone else, touching other
  people's entries, editing can facts that aren't theirs to edit, or
  sneaking in anything other than well-formed ratings.
- No secret is readable by page JavaScript or stored in git.
- The page stays one hand-written `index.html` with no framework.

## Non-goals

- Tools for merging duplicate cans. Steven fixes duplicates by hand.
- Photos, comments, notifications, user profiles.
- Offline saving. A failed submit says so and keeps the sheet open.
- The other polish items in `CLAUDE.md` (mobile footer overlap, table
  truncation, quick-rate mode, sodium badge). They stay on the list for
  later.

## Anti-goals (a failure even if it works)

- A GitHub token, client secret, private key or session key readable from
  the page, or committed to the public repo.
- A submission showing up under someone else's name.
- Anyone but Steven changing can facts, the official weights, or another
  person's entries.
- One stuck PR blocking other people's submissions.
- Rating that is slower or fussier than today's sheet.
- Any drift from the Fiesta theme, or any change to the dancing bean.
- Losing Steven's existing ratings: the two seeded cans plus the three in
  his Notes file.

## Constraints

- **Hosting:** Vercel serves the whole site, from a project linked to
  `spxrogers/beans` with `main` as the production branch. GitHub Pages is
  not used. (Steven ruled out pairing a static host with a separate
  function host: "all or nothing".)
- **Build:** the page has no build. The only build step is one
  zero-dependency Node script that compiles the data folder into a
  single JSON file for the page. This loosens the old "no build step" rule
  in `CLAUDE.md`, which must be updated.
- **Dependencies:** the function and scripts use only Node built-ins,
  `fetch` and Web Crypto. No npm dependencies.
- **Requests:** the page's only cross-origin requests stay Google Fonts.
- **DNS:** Steven owns the DNS for spxrogers.com and adds the record
  himself.
- **Repo:** public since 2026-12-09, and a scan of the history found
  no secrets. See "Repo settings" for the ruleset.

## Approaches considered

### Hosting and sign-in

1. **GitHub Pages plus a token pasted on the phone.** The page opens PRs
   straight from the browser. A long-lived key would live in the phone's
   browser, which Steven flagged as too risky.
2. **GitHub Pages plus a pre-filled GitHub issue and an Action.** No server
   and no key, but every save leaves the page for a GitHub form.
3. **GitHub App sign-in.** The login needs one server-side step that uses
   the App's secret. Steven chose this, with everything hosted on Vercel.
4. **A Claude artifact as the source of truth, with Claude syncing it into
   PRs.** Rejected: two copies of the data, and publishing would depend on
   a Claude session running.

**Picked: 3, all on Vercel.**

### Storing ratings so that PRs that merge themselves don't collide

1. **One shared `beans.json`.** Any two PRs open at the same time conflict.
2. **One shared append-only JSONL file.** Also conflicts. Tested locally:
   two branches each appending one line, the second merge fails. Git's
   "union" merge setting would fix it, but GitHub's PR check reportedly
   ignores it. GitHub's "update branch" merges `main` in and hits the same
   conflict.
3. **One file per submission.** Never conflicts, but it means many tiny
   files.
4. **One append-only JSONL file per person.** A conflict needs the same
   person to have two submissions open at once. The server removes even
   that case for site submissions (see "Submitting").

**Picked: 4.**

## Design

### Data layout (in git)

```
data/
  cans/<can-id>.json           one file per can: facts
  ratings/<github-login>.jsonl  one per person, append-only
  weights.json                  official weights (Steven only)
  blocked.json                  logins whose entries are ignored (Steven only)
```

**Can file** (`data/cans/heb-charro.json`): `id`, `brand`, `product`,
`beanType`, `fatType`, `sodium`, `serving`, `ingredients`, `netWt`,
`price`, `store`, plus `addedBy` (a login) and `addedAt` (an ISO
timestamp). These are today's can facts from `REC` in `index.html`.

- `id` matches `^[a-z0-9-]{1,48}$`. For a new can it is made from the
  brand and product.
- Whoever adds a can supplies its facts. After that only Steven can edit
  them.

**Rating entry**, one JSON object per line in
`data/ratings/<login>.jsonl`:

```json
{"ts":"2026-12-09T01:04:22Z","can":"heb-charro","s":{"flavor":4,"seasoning":5,"texture":5,"finish":5},"notes":"OMG fantastic.","tasted":"2026-12-08"}
```

- `s` holds scores from 1 to 5 **in steps of 0.5** (half points allowed,
  owner's decision 2026-12-09) for any of the five categories from `CATS`.
  A blank category is left out, as today.
- A line may have an empty `s` if it has `notes`. That makes a note-only
  entry, which shows as unranked.
- `{"ts":…, "can":…, "retract":true}` withdraws that person's rating of
  that can.
- The newest line per person per can wins.

### Data build (Vercel build command)

`node scripts/build-data.mjs` reads `data/` and writes one generated file
for the page, `/data/beans.json`. The file is gitignored. The builder
picks the output location that Vercel will serve for a no-framework
project with a build command. The script:

1. Loads cans, weights and the blocked list.
2. Reads every `ratings/*.jsonl` and drops blocked logins.
3. Keeps the newest line per (login, can). A retraction removes that
   person's rating.
4. Writes `{ weights, cans, ratings }`, where `ratings` holds only the
   latest entries, each tagged with `by`.
5. Also writes `/data/submissions.jsonl`, every submission ever, for anyone
   who wants the full history.
6. Re-runs the same validation the checks use, and fails the build on bad
   data, so a broken file never replaces a working site.

### Sign-in

A GitHub App, installed **only** on `spxrogers/beans`:

- Repository permissions: **Contents: read and write**, **Pull requests:
  read and write**, Metadata: read. No webhooks.
- Callback URL: `https://beans.spxrogers.com/api/auth/callback`. A second
  one for local `vercel dev` is fine.

Flow:

- `GET /api/auth/login?return=<path>` makes a random `state`, stores it in
  a short-lived HttpOnly cookie, and redirects to GitHub's authorize page.
  `return` must be a same-site path: it starts with `/` and not `//`.
- `GET /api/auth/callback` checks `state`, exchanges the code (using the
  client secret), and calls `GET /user` **only to learn the login**.
  - The user's GitHub token is then thrown away. It is never stored and
    never used to write.
  - Blocked logins get no session.
- **Session cookie:** `{ login, exp }`, signed with HMAC-SHA256 under
  `SESSION_SECRET`.
  - Flags: `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`.
  - Lifetime about 180 days, so Steven signs in once per phone.
  - There is no token in it to steal.
- `POST /api/auth/logout` clears it. `GET /api/me` returns
  `{ login, isOwner }` or `{ login: null }`. A small "Sign out" link sits
  in the footer.

### Submitting (one function, `api/index.js`)

The function uses the Web-standard `fetch` export, with `vercel.json`
rewrites sending `/api/*` to it.

All writes go through the **App's bot identity**, using an installation
token minted from the App's private key. The bot is needed because
outsiders can't push branches to the repo, so their own tokens couldn't
open PRs here. The server has already confirmed who is signed in, and the
PR says so.

| Method | Path | Who | Does |
|---|---|---|---|
| POST | `/api/ratings` | signed in | Append one rating line. If `newCan` facts are included, also add `data/cans/<id>.json` |
| POST | `/api/ratings/retract` | signed in | Append a retraction for one of your own cans |
| PUT | `/api/cans/:id` | owner | Edit a can's facts |
| PUT | `/api/weights` | owner | Set the official weights |
| POST | `/api/moderate` | owner | Remove a given line from someone's file, or add a login to `blocked.json` |

Every write:

1. Checks the session, then `Origin` equals the site origin and the body
   is JSON (a CSRF guard on top of `SameSite=Lax`).
2. Validates with the **same module** the PR checks use (`lib/validate.mjs`).
3. If the user already has an open bot PR, adds a commit to that PR's
   branch. Otherwise it creates a branch from `main`, commits, and opens a
   PR. So one person never has two of their own open PRs from the site.
   - Branch: `rating/<login>/<ts>`.
   - Title example: `@spxrogers rates H-E-B Texas Style Refried Charro
     Beans: 4.67`.
   - The body records the signed-in login.
4. Turns on auto-merge for the PR.

   **A stuck PR never blocks the next rating** (builder's call, made for
   the owner to check). The server only adds to an open PR if it is still
   mergeable and its checks haven't failed. Otherwise:
   - It closes the stuck PR with a comment.
   - It opens a fresh one from `main`.
   - It re-validates the stuck PR's lines against the current `main`,
     carries over the ones that still pass, and drops the rest.
   - If a new can's id now already exists (two people added the same can),
     it drops that can file and points the rating at the existing can.
5. Returns the new entry. The page shows it right away as
   "pending · refrying", then keeps polling `/data/beans.json` (about every
   20 seconds, for up to 3 minutes) until it appears.
   - If it hasn't appeared by then, the page asks `GET /api/ratings/pending`
     for the state of the submitter's open PR.
   - If the PR failed, the sheet shows why and offers a one-tap retry.
   - If it's just slow, the entry keeps its pending badge.

### Checks on every PR (GitHub Action `validate`)

The Action runs on every PR, whether opened by the bot or directly from a
fork. It uses `pull_request_target`, reads the changed files through the
GitHub API, and **never checks out or runs the PR's code**. The validator
comes from `main`.

A **data PR** (one that only touches `data/`) passes if all of these hold:

1. **Paths:**
   - It changes exactly one `data/ratings/<login>.jsonl`, by adding or
     modifying it.
   - It may also add new files under `data/cans/`.
   - It changes nothing else.
2. **Attribution:**
   - For a bot PR, `<login>` matches the login the server recorded.
   - For any other PR, `<login>` equals the PR author.
3. **Append-only:** the old file is an exact prefix of the new one.
4. **Each new line:**
   - It is valid JSON with known fields only.
   - Scores are from 1 to 5 in steps of 0.5.
   - `notes` is at most 500 characters.
   - `ts` is later than the file's previous line.
   - `ts` is no more than 5 minutes in the future and no more than 7 days
     in the past, measured when the check runs, not when the PR was
     opened. That way a PR that stays open a while doesn't fail forever.
   - `can` exists on `main` or is added in this PR.
5. **New cans:**
   - The id pattern holds and the id doesn't already exist.
   - Known fields only, with length caps.
   - `addedBy` equals `<login>`.
6. **Limits:**
   - At most 20 new lines and 5 new cans per PR.
   - The author's GitHub account is at least 7 days old.
   - The login is not in `blocked.json`.

Steven's own data PRs, his bot PRs and the ones he opens himself, may
also edit `data/cans/*`, `weights.json` and `blocked.json`, and remove
lines (moderation).

A PR that passes is merged automatically by GitHub's auto-merge, with a
branch rule on `main` that requires the `validate` check. If a fork PR
passes, the Action turns on auto-merge itself. A PR that touches anything
outside `data/` is never auto-merged; it is an ordinary PR for Steven to
review.

### Page changes (`index.html`)

**Loading:** state comes from `/data/beans.json`, with the dancing bean
showing while it loads. `SEED_ROWS` and `localStorage` as the data store
are removed. `localStorage` keeps only:

- the sort choice;
- the visitor's own weight tweaks;
- pending submissions not yet merged.

**Ratings toggle:** `Ratings: spx (x|o) community`, styled to match
Fiesta, sitting by the podium.

- It defaults to **spx** on every visit. `?view=community` links to
  community mode.
- **spx:** scores are `spxrogers`' latest entries. Cans he hasn't rated
  don't appear.
- **community:** a can's score is the average of each rater's weighted
  score, shown with a count, e.g. `4.21 · 7 ratings`.
- Podium, ticker, cards and table work the same in both modes.

**Weights:** the official weights in `weights.json` drive both modes.

- Visitors can move the sliders to re-rank in their own browser only,
  labelled "Your weights (just for you)", with a reset back to Steven's.
- Steven's sliders save the official weights through `PUT /api/weights`.
  The save goes as a single PR once he stops moving them.

**Can sheet:** the existing full-screen sheet on mobile, opened as a
centred dialog on desktop.

- It shows the can facts, the current score in the current mode, and the
  list of raters, each with their score and notes.
- Signed in, the sheet adds "Your rating": five pips, notes, and a
  tasted date that defaults to today. **Half points:** tap a pip once for
  a whole point, and tap the same pip again to make it a half (3, then
  3.5, then back to 3). A half pip shows half-filled. The score shown
  anywhere keeps two decimals, as now. Pip taps update the header score
  live, as now.
- "Done" submits, using the existing "Refrying…" overlay.
- You can retract your own rating.
- Steven can also edit the facts and remove anyone's entry.

**Desktop table:** it becomes read-only. Clicking a row opens the sheet. A
change per keystroke would mean a PR per keystroke. This changes the
"editable table" line in `CLAUDE.md`.

**Add a can:**

- Signed out, it goes to `/api/auth/login?return=/%23add`.
- Signed in, it opens the sheet with a search over existing cans, so
  duplicates are less likely, and a "new can" form: brand and product
  required, other facts optional, plus the pips.

**Removed:** Import JSON and Clear all. Export JSON and CSV stay, and
export the current mode.

**Escaping:** community notes are shown to every visitor, so escaping is
now critical.

- Extend `esc()` to also escape `'` and `>`.
- Run every value from the data through it, ids included.
- Add a test that renders a hostile note and confirms nothing executes.

### Starting data

- Can files for the five cans: H-E-B Charro and Amy's from `SEED_ROWS`
  (keeping ids `heb-charro` and `amys-trad`), plus La Preferida, Ortega
  and Rosarita Vegetarian.
- `data/ratings/spxrogers.jsonl`:
  - The H-E-B and Amy's ratings, with timestamps from their tasted dates.
  - Ratings for the three cans from Steven's Notes file. He gave the
    scores on 2026-12-09, `tasted` is 2026-08-13 (the note's date), and
    the notes are carried over as written:

    | Can | Flavor | Seasoning | Texture | Finish | Doctor | Score |
    |---|---|---|---|---|---|---|
    | La Preferida | 4 | 3 | 4 | 3 | 4 | 3.60 |
    | Ortega | 3 | 3 | 3 | 2 | 3 | 2.80 |
    | Rosarita Vegetarian | 3.5 | 4 | 5 | 4 | — (needed none) | 4.06 |

  - The spx leaderboard at launch: H-E-B 4.67, Rosarita 4.06, La Preferida
    3.60, Ortega 2.80, Amy's 2.70.
- His notes, as written:
  - **La Preferida** (fat free): creamy without milk; good ingredients
    (bean, water, salt only); good bean flavor.
  - **Ortega** (fat free, 16 oz): fine bean flavor; needed to be thinned
    out; not bad but not great; would get again but forgettable; high
    salt content.
  - **Rosarita Vegetarian** (16 oz, 470 mg sodium per 128 g, canola oil, 12
    ingredients): no milk needed; good bean flavor; creamy; fun: whole
    pintos in for texture; did not add seasoning; color: warm brown; can
    taste: none.
- `weights.json`: today's defaults, which are 3, 2, 2, 2, 1.

### Security headers

Set in `vercel.json` for every route:

- A `Content-Security-Policy`:
  - scripts: self plus the page's inline script;
  - styles: self, the inline styles, and Google Fonts CSS;
  - fonts: Google Fonts;
  - images: self and `data:`;
  - connections: self.
- `X-Content-Type-Options: nosniff`.
- `Referrer-Policy: same-origin`.

### Configuration

Vercel environment variables (production). Steven pastes the secret
values into Vercel himself, so they never pass through chat or git.

| Name | Value |
|---|---|
| `GITHUB_APP_ID` | from the App |
| `GITHUB_APP_PRIVATE_KEY` | from the App (secret) |
| `GITHUB_CLIENT_ID` | from the App |
| `GITHUB_CLIENT_SECRET` | from the App (secret) |
| `SESSION_SECRET` | 32+ random bytes (secret) |
| `OWNER_LOGIN` | `spxrogers` |
| `DATA_REPO` | `spxrogers/beans` |
| `DATA_BRANCH` | `main` |

### Repo settings (as of 2026-12-09)

These are already set:
- "Allow auto-merge" is on.
- An active ruleset named `main` covers the default branch:
  - Every change needs a PR, with 0 approvals required.
  - Squash merges only.
  - It requires the status check `validate`, but not "up to date"
    (strict is off).
  - There is one bypass actor: Repository admin, for pull requests only
    (added 2026-12-09).

What follows from that:
- **Bootstrapping needs a bypass.** The PR that first adds the
  `validate` workflow can't get a `validate` result, because
  `pull_request_target` runs the workflow from `main`, and `main` doesn't
  have it yet. Steven's admin bypass (pull requests only, done
  2026-12-09) is how that PR merges, and how he merges his own code
  changes later.
- `validate` must report **success** on PRs that aren't data PRs. Its
  job is to check data, not to block code. It just doesn't turn on
  auto-merge for them, so only Steven can merge them.
- With squash-only, a bot PR that collects several commits merges as a
  single commit. The checks look at the PR's overall change, so that's
  fine.
- The ruleset has "require extra approval for unattributed changes"
  turned on. What that does to bot-authored PRs is unconfirmed. If it
  holds bot PRs for approval, turn it off.

### Launch order (no sandbox: Steven declined a test App and repo)

There is no test App or repo, so the write side gets two kinds of
coverage before anything goes live.

**Before merge:**
- Thorough `node:test` coverage using a fake GitHub API. The fake covers
  branch, commit and PR creation, the "add to an open PR" path, the
  "stuck PR" path, and turning on auto-merge.
- The `validate` logic runs against fixture PRs:
  - a good rating;
  - a forged login;
  - an edit to someone else's line;
  - a deleted line;
  - a stale or future timestamp;
  - an unknown can;
  - a hostile note;
  - a code-touching PR.

**On the real repo, before DNS:** a rehearsal on Vercel's own production
URL (`*.vercel.app`), with that URL as the App's first callback URL.
Steven's real first actions are the test:
- He adds and rates a new can, including a half point.
- He re-rates one existing can.
- He retracts and re-adds one.

Each produces a real bot PR that should pass `validate`, merge itself
and redeploy. If Steven has a second GitHub account, it rates one can to
test the outsider path. Otherwise that path is covered by fixtures only.

**Rollback:**
- The site: Vercel's instant rollback to the previous deployment.
- Submissions: turn off "Allow auto-merge" to pause them.
- Bad data: revert the commits.

The plan gives Steven exact values for every manual step. In order:
1. Build and test on the branch. Check the read side on a Vercel preview
   deployment.
2. Steven creates the GitHub App and installs it on `spxrogers/beans`
   only.
3. Steven links the Vercel project and sets the environment variables.
4. ~~Add the ruleset bypass.~~ Done 2026-12-09. Steven merges the branch to
   `main` with his bypass.
5. ~~Audit git history for secrets, then make the repo public.~~ Done
   2026-12-09: the scan was clean and the repo is public. From here on,
   `.env*` is gitignored and secrets live only in Vercel.
6. ~~Turn on auto-merge and add the `main` ruleset.~~ Done 2026-12-09.
7. Rehearse on the `*.vercel.app` URL, as above.
8. Steven adds the domain in Vercel and the `beans` DNS record, then adds
   the production callback URL to the App.
9. A final check on beans.spxrogers.com: Steven signs in from his phone
   and rates one can.

### Docs

- **`CLAUDE.md`:** rewrite its hard constraints. Replace GitHub Pages,
  `localStorage`-only, no build step, and the editable desktop table with
  this design, and describe the data layout and checks.
- **`README.md`:** replace the standings table with the live link, and
  add "How to rate": on the site, or by PR to your own
  `data/ratings/<you>.jsonl`.

## Left to the builder

- Module layout outside `api/`. The validator must be shared by the
  function, the Action and the data build.
- How to mint installation tokens with no dependencies: a JWT signed with
  RS256 using Node's built-in crypto.
- The exact mechanism for turning on auto-merge, and the exact CSP string.
  For the CSP, prefer hashes over `'unsafe-inline'` where practical.
- Wording of toasts, banners and PR text, in the Fiesta voice.
- Visual styling of the toggle, within the Fiesta theme.
- Tests:
  - Zero-dependency `node:test` for the validator, the latest-per-person
    grouping, the community score, cookie signing, and the hostile-note
    render.
  - The visual checks in `CLAUDE.md` at 1400×900 and 390×844, in both
    modes, signed out and with a stubbed signed-in user.
