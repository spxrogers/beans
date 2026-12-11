# Launch guide: Refried Index on Vercel

This is Steven's checklist for putting the Refried Index live at
**https://beans.spxrogers.com**. Do the steps in order. Every value you need is
written out. A skipped step usually shows up as a failed sign-in or a bot PR
that never merges, so don't skip.

How it fits together:

- Vercel serves the static page and one API function (`api/index.mjs`).
- Signing in with GitHub only tells the site who you are. Every rating is then
  written by a GitHub App bot, which opens a PR on `spxrogers/beans`.
- A workflow named `validate` checks the PR. If it passes, GitHub merges the PR
  by itself, and Vercel redeploys the site about a minute later.

**Secrets rule.** The GitHub client secret, the private key and the session
secret go only into Vercel's environment settings, pasted by you. Never put
them in chat, a commit, a PR or an issue. `.env*` is gitignored.

Already done on the repo, so nothing to do here: the repo is public, "Allow
auto-merge" is on, and a ruleset named `main` requires a PR plus the
`validate` status, with Repository admin as a bypass actor for pull requests
only (2026-12-09). An Actions policy lets the `validate` workflow run on
`pull_request_target` (2026-12-10; see step 6). If you set up a copy of this
repo, you have to do all of these yourself.

## 1. Create the GitHub App

GitHub: Settings, Developer settings, GitHub Apps, New GitHub App.

GitHub's form labels the callback URL **"Redirect URI"**, under "Identifying
and authorizing users". Use "Add redirect URI" for the second one.

| Field | Value |
|---|---|
| GitHub App name | `Refried Index` |
| Homepage URL | `https://beans.spxrogers.com` |
| Callback URL (first) | `https://<project>.vercel.app/api/auth/callback` (use the real project URL from step 3; you can add it after creating the project) |
| Callback URL (second) | `https://beans.spxrogers.com/api/auth/callback` (add this one now or in step 8) |
| Expire user authorization tokens | on |
| Request user authorization (OAuth) during installation | off |
| Webhook, Active | off (untick it; no webhook URL needed) |
| Where can this GitHub App be installed | **Any account** |

**Why "Any account".** GitHub only lets members of the owning account
*authorize* a private App, so with "Only on this account" nobody but you could
sign in. "Any account" makes the App public, which is what lets anyone with a
GitHub account sign in. It does not give anyone access to `spxrogers/beans`.
Someone could install the App on their own repos, but those installs do
nothing: the server only ever asks GitHub for the installation on `DATA_REPO`
(`GET /repos/spxrogers/beans/installation` in `lib/github.mjs`) and only
mints tokens for that one.

Repository permissions (everything else stays "No access"):

| Permission | Level | Why the code needs it |
|---|---|---|
| Contents | Read and write | reads data files, creates branches, commits rating lines |
| Pull requests | Read and write | lists, opens, comments on, closes PRs and turns on auto-merge |
| Commit statuses | **Read-only** | the server reads the `validate` status to spot a stuck PR |
| Metadata | Read-only | GitHub adds this automatically |

Commit statuses is **required by the code** (`lib/submit.mjs` reads
`/commits/<sha>/status`). It is not in the original plan. Without it, every
open-PR lookup would fail with a 403 and submissions would error out.

After you click Create GitHub App:

1. Note the **App ID** (a number) and the **Client ID** (starts with `Iv`).
2. Click **Generate a new client secret**. Copy it straight into a safe place
   for step 3. It is shown once.
3. Click **Generate a private key**. GitHub downloads a `.pem` file. You will
   paste its whole contents into Vercel in step 3, including the
   `-----BEGIN RSA PRIVATE KEY-----` and `-----END RSA PRIVATE KEY-----`
   lines, then delete the file.
4. Find the **app slug**. On the App's settings page, the "Public link" reads
   `https://github.com/apps/<slug>`. If the name `Refried Index` was free, the
   slug is `refried-index`. Your bot's login is then **`refried-index[bot]`**.
   Use whatever slug GitHub really shows, with `[bot]` on the end.
5. **Install App** (left menu), choose your account, then **Only select
   repositories**, then `spxrogers/beans`. Install it on that one repo only.

## 2. Repo variables (GitHub Actions)

`spxrogers/beans`, Settings, Secrets and variables, Actions, **Variables** tab,
New repository variable. These are variables, not secrets.

| Name | Value |
|---|---|
| `BOT_LOGIN` | `<app-slug>[bot]`, for example `refried-index[bot]` |
| `OWNER_LOGIN` | `spxrogers` |

`BOT_LOGIN` must match the slug exactly, brackets included, and it must be the
same string you set in Vercel in step 3. If it is wrong, the check can't tell
which PRs came from the bot, so bot PRs **fail `validate`** (it fails closed).
That is the first thing to check if the first bot PR goes red.

## 3. The Vercel project

Vercel: Add New, Project, import `spxrogers/beans`.

- **Framework Preset:** Other.
- **Build command and output directory:** leave the override toggles off.
  `vercel.json` already sets `node scripts/build.mjs` and the `public` output
  folder. `vercel.json` also sets an empty install command, so Vercel skips
  `npm install`: the `package.json` only holds Playwright, for the e2e tests,
  and nothing the site needs.
- **Root directory:** the repo root.
- **Production Branch:** `main` (Settings, Environments, Production, branch tracking).
- **Node.js version:** nothing in the repo pins one. The scripts use only
  built-ins and need Node 20 or newer. Vercel's default version is fine.
- `rating/**` branches never deploy. `vercel.json` turns that off
  (`git.deploymentEnabled`), so bot PRs don't spend deployments.
- If a visitor sees a Vercel login wall on the `*.vercel.app` URL, turn off
  Vercel Authentication for Production under Settings, Deployment Protection.

### Environment variables (Production)

Settings, Environment Variables. Tick **Production**. Mark the secrets
Sensitive. Env vars only apply to a new deployment, so after adding or changing
any of them, redeploy.

| Name | Value for the rehearsal | Value for production |
|---|---|---|
| `GITHUB_APP_ID` | the App ID from step 1 | same |
| `GITHUB_CLIENT_ID` | the Client ID from step 1 | same |
| `GITHUB_CLIENT_SECRET` | the client secret from step 1 (secret) | same |
| `GITHUB_APP_PRIVATE_KEY` | the whole `.pem` file, `-----BEGIN` line through `-----END` line (secret) | same |
| `SESSION_SECRET` | output of `openssl rand -base64 32` (secret) | same |
| `SITE_ORIGIN` | `https://<project>.vercel.app` | `https://beans.spxrogers.com` |
| `OWNER_LOGIN` | `spxrogers` | same |
| `BOT_LOGIN` | `<app-slug>[bot]` (same as the repo variable) | same |
| `DATA_REPO` | `spxrogers/beans` | same |
| `DATA_BRANCH` | `main` | same |

Notes:

- Generate the session secret on your own machine with
  `openssl rand -base64 32` and paste it into Vercel. It must be at least 32
  bytes; that command's output is 44 characters. Don't reuse it anywhere.
- `SITE_ORIGIN` is an origin: scheme and host, **no trailing slash, no path**.
  The sign-in callback and the same-origin check on every write both compare
  against it exactly. A mismatch gives "origin" errors or a GitHub
  redirect_uri error.
- The private key can be pasted as real multi-line text. A single line with
  literal `\n` between the lines also works.
- Missing variables fail closed: the API answers `500 {"error":"config"}`
  rather than doing anything half-configured.
- `OWNER_LOGIN` is required by the API; the build (`scripts/build.mjs`) also
  reads it, and falls back to `spxrogers` if it is unset.

### Check the read side on the branch preview

`main` doesn't have `vercel.json`, `scripts/` or `api/` until step 4, so don't
expect a working production site yet. Instead, check a **Preview** deployment
of the working branch.

When you import the project, Vercel builds only the production branch. A
branch that was already pushed gets no preview until something starts one, so
do one of these first:

- push any new commit to the working branch (an empty one is fine:
  `git commit --allow-empty -m "Preview" && git push`), or
- in the Vercel dashboard, start a deployment of the branch by hand: on the
  project's Deployments page, use the option to create a new deployment and
  give it the working branch's name (at the time of writing it is "Create
  Deployment" in the menu at the top right; the label may differ).

Then open that Preview: Vercel gives each branch a stable alias like
`https://<project>-git-<branch>-<scope>.vercel.app` (also linked from the
branch's commit or PR on GitHub). The board should load with the five cans, the
spx view by default, and no console errors. Sign-in is **not** expected to work
on the preview, because its origin is not `SITE_ORIGIN` and not an App callback
URL. If the build fails, the Vercel build log shows the data error.

## 4. Merge the code to `main`

Open a PR from the working branch into `main` and merge it with your admin
bypass (the "Merge without waiting for requirements" option on the PR). The
bypass is needed once: the `validate` workflow comes from `main` itself
(`pull_request_target`), and `main` doesn't have it until this PR lands, so
this PR can never get a `validate` result. Only squash merge is allowed.

Check the repo variables from step 2 are set **before** you rehearse. Vercel
deploys `main` automatically once the merge lands, and Production then runs on
`https://<project>.vercel.app`. The rehearsal has to come after this merge: the
`validate` workflow that `pull_request_target` runs is the copy on `main`.

## 5. Rehearsal on the `*.vercel.app` URL (before any DNS)

Use the production URL Vercel shows, `https://<project>.vercel.app`.
`SITE_ORIGIN` must be that URL and the same URL must be an App callback URL.

### Quick checks

1. `https://<project>.vercel.app/api/me` returns JSON: `{"login":null}` when
   signed out. This proves the `/api/:path*` rewrite reaches the function with
   the `/api/...` path intact, and that the function runs on Vercel. If you get
   HTML or a 404, stop and fix this first. `{"error":"config"}` means an env
   var is missing or the session secret is shorter than 32 bytes.
2. Headers on the static page:

   ```sh
   curl -I https://<project>.vercel.app/
   ```

   The response must include `Content-Security-Policy`,
   `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin`.
3. Open the page, open the browser console, reload. There must be no CSP
   errors. Google Fonts still loads.
4. Open the page on your phone too, and look at the striped header and tile title, the podium,
   and the dancing bean while it loads.

### Rate things for real

Sign in with GitHub (the "Sign in with GitHub" link in the footer). Then:

1. **Add a can**, a new one, and rate it with a half point (tap a pip once for a
   whole point, tap it again for a half).
2. **Re-rate** one existing can. The page sends nothing if the scores, notes
   and tasted date end up as they were, so change at least one thing.
3. **Retract** one rating, then rate that can again. Wait for the retraction
   to merge first: until then the can still shows your old rating, and the
   same scores count as unchanged. Once it has merged, the can drops off the
   board if nobody else rated it; find it with "Add a can", "Already on the
   list?".

Each of these must produce a bot PR on `spxrogers/beans`, titled like
`@spxrogers rates ...`, from a branch named `rating/spxrogers/<timestamp>`.
Each PR should get a green `validate` status, merge itself (squash), and
Vercel should redeploy so the "pending · refrying" badge turns into the real
rating within about a minute or two. Three quick submissions in a row should
collect in one open PR, not three.

On the **first** bot PR, also confirm:

- **`validate` ran against the base branch.** In the PR's Checks, open the
  `validate` run, then the `actions/checkout` step. The commit it checked out is
  the tip of `main`, not the PR's head commit. (That is what
  `pull_request_target` does, and it means PR code is never run.)
- The PR was not held for approval. If it says an approval is required, see
  "Ruleset note" below.
- If `validate` is red on a PR the site opened, check `BOT_LOGIN` first: it must
  be exactly `<app-slug>[bot]` in both the repo variable (step 2) and Vercel
  (step 3). Read the status description on the PR for the reason.
- If the PR has no `validate` status at all and the `validate` run shows
  **Startup failure** with no jobs, GitHub blocked `pull_request_target`.
  Check the Actions policy (step 6).
- Never close and reopen a bot PR to re-run `validate`. Closing turns off the
  auto-merge the server set, and GitHub won't turn it back on for a PR that is
  already green. To re-run, rate again on the site (it adds a commit to the
  same PR), or merge a green PR by hand (squash). To throw a test PR away,
  close it and delete its branch.

### Sign in from a second GitHub account (required)

This proves that people other than you can sign in, which is the point of the
site. Use any second GitHub account. It doesn't need to be 7 days old or ever
open a PR; only writes check account age.

1. Open a private (incognito) window, go to `https://<project>.vercel.app`, and
   use "Sign in with GitHub" with the second account. GitHub asks that account
   to authorize the App; approve it.
2. You land back on the page signed in as that login.
3. In the same window open `https://<project>.vercel.app/api/me`. It must show
   `{"login":"<second-login>","isOwner":false}`.

If GitHub refuses to authorize the App for that account, the App is still
private: set "Where can this GitHub App be installed" to **Any account**
(step 1, App settings, Advanced, "Make public"). If you land on the page with
"Sign-in didn't work. Try again.", the sign-in itself failed; try once more,
then check the callback URL and `SITE_ORIGIN`.

### Pause and resume merging once

1. Settings, General, turn off **Allow auto-merge**.
2. Rate a can on the site. It must still say it saved ("Saved. Your rating is
   queued and lands once merging is back on.") and show the pending badge. A
   bot PR opens and `validate` goes green, but the PR does **not** merge.
3. Turn **Allow auto-merge** back on. Rate one more can: that adds to the same
   open PR, turns auto-merge on, and the PR merges with both ratings. (Or merge
   the waiting PR by hand, squash, once `validate` is green.) Before the
   auto-merge retry in `lib/submit.mjs`, this step could leave the PR green but
   unmerged, because right after the push GitHub still saw the PR as "clean"
   and refused auto-merge. If the PR is still open a minute after `validate`
   goes green, merge it by hand.

### Fork-style PR from a second account (optional)

If you have a second GitHub account that is at least 7 days old, test the
outsider path: fork the repo, append one valid line to
`data/ratings/<that-login>.jsonl` (see the README for the format), and open a
PR. It should get a green `validate` and merge itself. A PR that edits someone
else's file should go red. If you don't have a second account, skip this; the
same cases are covered by the automated fixture tests (`node --test`).

## 6. Ruleset and repo settings

These are already set. Verify them (Settings, Rules, Rulesets, `main`).

- Require a pull request before merging, 0 approvals, squash merge only.
- Require status check **`validate`**. Set its source to "any source", or to
  GitHub Actions, not pinned to a particular app. The workflow posts `validate`
  as a commit status with the built-in `GITHUB_TOKEN`; the job itself is named
  `check-data`.
- "Require branches to be up to date" stays off.
- Bypass list: Repository admin, **for pull requests only**. That is how you
  merge your own code changes.
- Settings, General: **Allow auto-merge** on.
- Recommended: **Automatically delete head branches** on. The code works either
  way, but it keeps old `rating/...` branches from piling up.
- Settings, Actions, **Policies**: a policy that allows the
  `pull_request_target` event for `.github/workflows/validate.yml`, with
  enforcement on. GitHub blocks `pull_request_target` on public repos unless
  a policy allows it. Without one, every `validate` run ends in "Startup
  failure" with no jobs, no status is posted, and no PR can merge. In the
  form: target the workflow path `.github/workflows/validate.yml`, add the
  protection **Restrict events**, and allow only `pull_request_target`. The
  workflow has no other triggers. The same through the API:

  ```sh
  gh api -X POST repos/spxrogers/beans/actions/policies \
    -H 'X-GitHub-Api-Version: 2026-03-10' --input - <<'EOF'
  {"name":"Allow pull_request_target for validate","enforcement":"active",
   "conditions":{"workflow_path":{"include":[".github/workflows/validate.yml"],"exclude":[]}},
   "rules":[{"type":"restrict_action_events","parameters":{"allowed_events":["pull_request_target"]}}]}
  EOF
  ```

### Ruleset note: "require extra approval for unattributed changes"

The ruleset has this option on. We don't know for sure what it does to bot
PRs. If the first bot PR sits waiting for an approval it can't get, turn this
option off, then rate again on the site to re-run `validate` (don't close and
reopen the PR; see step 5). Leave it on if the bot PRs merge normally. On the
launch rehearsal (2026-12-10) bot PRs merged normally with it on.

## 7. Safety valves

- **Pause merging:** Settings, General, turn off **Allow auto-merge**. Ratings
  still save: each one lands in the person's bot PR, the page shows it as
  pending and says it lands once merging is back on, and `validate` still runs.
  Nothing merges until you turn it back on. After that, each person's next
  submission turns auto-merge on for their open PR, or you can merge the
  waiting PRs by hand (squash) once `validate` is green. A hand-made PR from a
  fork also waits: its `validate` run goes green but the workflow run shows an
  error, because it can't turn auto-merge on. Don't re-run it: with
  `validate` already green the PR is "clean", and GitHub refuses to turn
  auto-merge on for a clean PR, so the re-run errors the same way. Once
  auto-merge is back on, merge those PRs by hand (squash, or with your admin
  bypass). To stop people signing in at all, roll back or take the site down
  instead.
- **Roll back the site:** Vercel project, Deployments, pick the previous good
  deployment, **Instant Rollback**.
- **Bad data:** `git revert` the offending commit(s) on `main` (a PR with your
  admin bypass is fine). The next build is validated, so a bad data file can't
  replace a working site: a failing build leaves the last good deployment
  serving.
- **Block a spammer:** sign in as `spxrogers`, open a can, and in the raters list
  use **Remove** on a rating (it removes all of that person's lines for that
  can, so an older rating of theirs can't come back), or **Block @login** to
  ignore that person entirely. Each opens a bot PR that merges itself. Or do it by hand with a PR
  that adds the login (lowercase) to the JSON array in `data/blocked.json`, for
  example `["someone"]`. Blocked people can't sign in, and their entries
  stop counting. As the owner, your own PRs can also edit `data/cans/*`,
  `weights.json` and `blocked.json`; anyone else's can't.

## 8. DNS and the real domain

1. Vercel project, Settings, Domains, add `beans.spxrogers.com`.
2. At your DNS host for `spxrogers.com`, add a **CNAME** record: name `beans`,
   value = exactly what Vercel shows for that domain. Wait for Vercel to show
   the domain as valid and issue the certificate.
3. In the GitHub App's settings, add the callback URL
   `https://beans.spxrogers.com/api/auth/callback` (keep the vercel.app one
   until you're happy).
4. In Vercel, change `SITE_ORIGIN` to `https://beans.spxrogers.com`, then
   **redeploy** Production. After this, sign-in and writes only work on
   beans.spxrogers.com. The vercel.app address stays readable but can't sign in.

## 9. Final check on beans.spxrogers.com

1. `curl -I https://beans.spxrogers.com/` shows the three security headers.
2. From your phone: open the site, sign in, rate one can. A bot PR appears,
   `validate` goes green, it merges, and the score shows up on the page.

## Quick reference

| Thing | Where it is configured |
|---|---|
| Env vars the API reads | Vercel Production: `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `SESSION_SECRET`, `SITE_ORIGIN`, `OWNER_LOGIN`, `BOT_LOGIN`, `DATA_REPO`, `DATA_BRANCH` |
| Variables the workflow reads | GitHub repo variables: `BOT_LOGIN`, `OWNER_LOGIN` |
| Build command | `node scripts/build.mjs` (from `vercel.json`) |
| Output folder | `public/` (generated, gitignored) |
| API routes | `/api/me`, `/api/auth/login`, `/api/auth/callback`, `/api/auth/logout`, `/api/ratings`, `/api/ratings/retract`, `/api/ratings/pending`, `/api/cans/:id`, `/api/weights`, `/api/moderate` |
| Required status check | `validate` (workflow file `.github/workflows/validate.yml`) |
| Actions policy | Settings, Actions, Policies: allows `pull_request_target` for `validate.yml` |
