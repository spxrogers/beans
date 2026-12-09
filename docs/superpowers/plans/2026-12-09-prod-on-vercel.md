# Refried Index on Vercel, with community ratings: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the Refried Index at beans.spxrogers.com with two rating
modes, spx and community. Ratings are stored as per-person append-only
JSONL files in git. Every submission is a bot PR that merges itself once
the `validate` check passes.

**Architecture:**
- **Page:** a static, hand-written `index.html`.
- **Data build:** a zero-dependency Node script. It validates `data/`,
  compiles it into `public/data/beans.json`, and copies the page into
  `public/`.
- **Function:** one Vercel Function (`api/index.mjs`). It does GitHub App
  sign-in and turns submissions into bot PRs.
- **Check:** a `pull_request_target` workflow. It re-checks every PR with
  the same validator and posts the `validate` commit status that the
  `main` ruleset requires.

**Tech Stack:**
- Node 22, ESM `.mjs`.
- Node built-ins only: `node:crypto`, `node:fs`, `node:test`, `fetch`.
- Vercel Functions, using the Web-standard `fetch` export.
- GitHub REST API, plus one GraphQL mutation.
- GitHub Actions.
- Playwright for page checks. It is a dev-only tool that is
  pre-installed in this environment; it is not a project dependency.

**Spec:** `docs/superpowers/specs/2026-12-08-prod-on-vercel-design.md`
(approved). Read it before starting any task. This plan argues from it.

## Global Constraints

### Page and dependencies

- No framework, no bundler, no npm runtime dependencies, no
  `package.json` dependencies. Vercel framework preset: Other
  (`"framework": null`).
- `index.html` stays one hand-written file. The build copies it and does
  only one thing to the copy: it injects the CSP `<meta>` (Task 9).
- The page's only cross-origin requests are Google Fonts.
- Keep the Fiesta theme and the dancing bean (`<template id="beanTpl">`,
  `assets/bean-spinner.svg`) unchanged. Respect `prefers-reduced-motion`.

### Data

- Scores: categories `flavor`, `seasoning`, `texture`, `finish`,
  `doctor`, from 1 to 5 in steps of 0.5. Blank means not scored and is
  excluded from the average.
- Official default weights: `{flavor:3, seasoning:2, texture:2, finish:2, doctor:1}`.
  Weights are integers from 0 to 5.
- Weighted score = Σ(score × weight) ÷ Σ(weights of scored categories).
- Community score of a can = the mean of each rater's weighted score.
  Shown with two decimals, for example `4.21 · 7 ratings`.
- Owner login: `spxrogers`. Logins are compared and stored lowercase.
- Can id: `^[a-z0-9-]{1,48}$`.
- Login: `^[a-z0-9](?:[a-z0-9-]{0,38})$`, applied after lowercasing.
- Notes: at most 500 characters.
- Per PR: at most 20 new rating lines and 5 new cans.
- Account age: at least 7 days. The owner is exempt.
- `ts` format: `YYYY-MM-DDTHH:MM:SSZ` (UTC, whole seconds). It must be
  strictly greater than the file's previous line. At check time it must
  be no more than 5 minutes in the future and no more than 7 days in the
  past.

### Secrets and security

- Secrets are never committed. They live only in Vercel env vars.
  `.env*` is gitignored.
- The user's GitHub token is discarded right after `GET /user`.
- The session cookie holds only `{login, exp}`, HMAC-signed.
- No PR code is ever checked out into the working tree or executed. The
  workflow reads PR files with `git show` and `JSON.parse` only.

### Copy

- Toasts, banners and PR text are written in the existing Fiesta voice.
  Examples: "Refrying…", "This is Steven's bean list."

## Review Focus

These are the failures most likely to bite real people that no single
task's happy path covers. The test that pins each one is listed in its
owning task.

1. **Two people add the same new can at nearly the same time.** The second
   person's rating must still land on the existing can, not get stuck.
   Pinned by Task 5, `stuck PR with a can id that now exists re-points to the existing can`.
2. **Steven submits three ratings in a row while his first PR is still
   open.** They must collect in one PR, and none may be lost or
   duplicated. Pinned by Task 5,
   `second and third submissions append to the same open PR in order`.
3. **A hostile note is rendered for every visitor** (`<img src=x onerror=…>`,
   a quote that breaks out of an attribute). Nothing must execute.
   Pinned by Task 9, `hostile note renders as text in card, table, sheet and podium`.
4. **A fork PR edits someone else's line, or uses the bot's branch
   naming to pretend to be the bot.** It must fail `validate` and never
   auto-merge. Pinned by Task 6,
   `fork PR on a rating/<login>/ branch is attributed to its author, not the branch`.
5. **The phone reloads while a rating is still pending**, or the page is
   opened on a second device. The pending badge must survive the reload
   on that device and clear once the rating is merged, and the second
   device must show no phantom entry. Pinned by Task 8,
   `pending entry survives reload and clears when beans.json contains it`.

---

## File map

| Path | Responsibility |
|---|---|
| `lib/schema.mjs` | Constants: categories, can-fact fields and caps, regexes, limits. No logic. |
| `lib/validate.mjs` | All validation: a line, a can, weights, a whole dataset, a PR change set. Used by the function, the workflow and the build. |
| `lib/aggregate.mjs` | Parse JSONL, keep the latest entry per (login, can), weighted and community scores, slugify. |
| `lib/session.mjs` | Sign and verify the session cookie. Cookie helpers. |
| `lib/github.mjs` | App JWT, installation token cache, `gh()` REST helper, `ghGraphql()`. |
| `lib/submit.mjs` | Turns one submission into commits on the user's bot PR: find or replace the PR, carry lines over, open the PR, enable auto-merge. |
| `api/index.mjs` | `createHandler({env, fetch, now})` router, plus `export default` wired to `process.env`. |
| `scripts/build.mjs` | Validates `data/`, writes `public/`, injects the CSP meta. |
| `.github/workflows/validate.yml`, `.github/scripts/validate-pr.mjs` | The PR check. |
| `data/cans/*.json`, `data/ratings/spxrogers.jsonl`, `data/weights.json`, `data/blocked.json` | Seed data. |
| `vercel.json` | Build, output, rewrites, headers, preview-deploy filter. |
| `index.html` | Page changes (Tasks 7–9). |
| `tests/*.test.mjs`, `tests/fake-github.mjs`, `tests/fixtures/` | Unit tests. Run with `node --test tests/`. |
| `tests/e2e/run.mjs`, `tests/e2e/server.mjs` | Playwright page checks against `public/`, with a stub API. |
| `docs/setup.md` | Owner's manual steps, launch checklist, rollback. |
| `CLAUDE.md`, `README.md` | Updated docs. |

Run every unit test with `node --test tests/`. Run page checks with
`node tests/e2e/run.mjs`.

---

### Task 1: Schema and validator

**Files:**
- Create: `lib/schema.mjs`, `lib/validate.mjs`
- Test: `tests/validate.test.mjs`

**Interfaces:**
- Produces, from `lib/schema.mjs`:
  - `CATS = ["flavor","seasoning","texture","finish","doctor"]`
  - `DEFAULT_WEIGHTS`
  - `CAN_FIELDS` (below)
  - `CAN_ID_RE`, `LOGIN_RE`, `TS_RE`, `DATE_RE`
  - `LIMITS = {notes:500, linesPerPr:20, cansPerPr:5, accountAgeDays:7, futureMs:300000, pastMs:604800000}`
- Produces, from `lib/validate.mjs`:
  - `validateLine(obj) -> string[]`
  - `validateCan(obj, {id}) -> string[]`
  - `validateWeights(obj) -> string[]`
  - `validateDataset({cans: Map<id,obj>, ratingFiles: Map<login,text>, weights, blocked: string[]}) -> string[]`
  - `validateChange(ctx) -> {ok: boolean, kind: "data"|"code", errors: string[], newLines: object[], newCans: object[]}`

`CAN_FIELDS` maps each field to its rule:

| Field | Rule |
|---|---|
| `id` | can id |
| `brand` | required string, at most 60 characters |
| `product` | required string, at most 100 characters |
| `beanType` | enum `"" Pinto Black Mixed Other` |
| `fatType` | enum `"" Lard "Vegetable oil" None Other` |
| `sodium`, `serving`, `ingredients`, `netWt`, `price` | a number ≥ 0, or `""` |
| `store` | string, at most 60 characters |
| `addedBy` | login |
| `addedAt` | ts |

`validateChange` takes this `ctx`:

```
ctx = {
  files: [{path, status: "added"|"modified"|"removed", before: string|null, after: string|null}],
  login,                 // attributed login, lowercase
  owner,                 // owner login
  now: Date,
  canIds: Set<string>,   // can ids on main
  blocked: Set<string>,
  accountCreatedAt: Date|null
}
```

- [ ] **Step 1: Write the failing tests** in `tests/validate.test.mjs`.
  - Line tests:
    - `{"ts":"2026-12-09T01:04:22Z","can":"heb-charro","s":{"flavor":3.5}}` passes.
    - `flavor: 3.25` fails.
    - `flavor: 0.5` fails.
    - `flavor: 6` fails.
    - An unknown key `"x":1` fails.
    - A `notes` of 501 characters fails.
    - Empty `s` with no notes fails.
    - Empty `s` with notes passes.
    - `{"ts","can","retract":true}` passes.
    - `retract` with `s` fails.
    - A `ts` without a `Z` fails.
  - Can tests: a missing `brand` fails. `beanType:"Kidney"` fails.
    `id` must match the filename id.
  - Weight tests: `{flavor:3,…,doctor:1}` passes. `flavor:2.5` fails.
    `flavor:6` fails. A missing key fails.
  - Dataset test: two lines in one file with the same `ts`, or out of
    order, fail. A line naming an unknown can fails.
  - Change tests, each a named test using `now = 2026-12-09T12:00:00Z`:
    - `append one valid line passes as data`
    - `edit an existing line fails (not append-only)`
    - `delete a line fails for non-owner, passes for owner`
    - `touching another login's ratings file fails`
    - `two ratings files in one PR fails`
    - `new can added with matching addedBy passes; existing id fails; addedBy mismatch fails`
    - `non-owner modifying data/cans, weights.json or blocked.json fails`
    - `ts 6 minutes in the future fails; 8 days old fails; not after previous line fails`
    - `21 new lines fails; 6 new cans fails`
    - `account 6 days old fails; owner with a 1-day-old account passes`
    - `blocked login fails`
    - `any path outside data/ returns ok:true, kind:"code"`
    - `before not ending in newline fails`

- [ ] **Step 2: Run** `node --test tests/validate.test.mjs`.
  Expected: FAIL (module not found).

- [ ] **Step 3: Implement `lib/schema.mjs` and `lib/validate.mjs`.**
  - Every error is a short human-readable string naming the path and
    line number, for example `data/ratings/bob.jsonl line 3: flavor must be 1–5 in steps of 0.5`.
  - The half-step check is `Number.isFinite(v) && v >= 1 && v <= 5 && v * 2 === Math.round(v * 2)`.
  - `validateChange` rules for non-owners:
    - Exactly one file `data/ratings/<login>.jsonl`, status `added` or
      `modified`.
    - Otherwise only `added` files under `data/cans/`.
    - `after.startsWith(before)`, and `before` is `""` or ends in `"\n"`.
  - For the owner, any `data/` change is allowed, as long as each
    touched file's `after` is valid in full.

- [ ] **Step 4: Run** `node --test tests/validate.test.mjs`. Expected: PASS.

- [ ] **Step 5: Commit**: `git add lib tests && git commit -m "Shared schema and validator for ratings, cans, weights and PR changes"`.

---

### Task 2: Seed data, aggregation and the data build

**Files:**
- Create:
  - `lib/aggregate.mjs`
  - `scripts/build.mjs`
  - `data/cans/{heb-charro,amys-trad,la-preferida,ortega,rosarita-vegetarian}.json`
  - `data/ratings/spxrogers.jsonl`
  - `data/weights.json`
  - `data/blocked.json` (`[]`)
  - `vercel.json`
  - `.gitignore` (`public/`, `.env*`, `.vercel/`)
- Test: `tests/aggregate.test.mjs`, `tests/build.test.mjs`

**Interfaces:**
- Consumes (Task 1): `validateDataset`, `CATS`.
- Produces, from `lib/aggregate.mjs`:
  - `parseJsonl(text) -> object[]`
  - `latestPerPerson(entriesByLogin: Map<login, object[]>, blocked: Set) -> rating[]`.
    Each `rating` is `{by, can, ts, s, notes?, tasted?}`. A retraction
    removes that person's rating of that can.
  - `weightedScore(s, weights) -> number|null`
  - `communityScore(ratings, weights) -> {score: number|null, count: number}`
  - `slugify(brand, product, taken: Set) -> string`. It lowercases,
    turns non-alphanumerics into `-`, trims to 48 characters, and adds
    `-2`, `-3`, … when the id is taken.
- Produces: `node scripts/build.mjs [--data data] [--out public]`, which
  writes:
  - `public/index.html`
  - `public/assets/**`
  - `public/data/beans.json` = `{version:1, owner, builtAt, weights, cans: [...], ratings: [...]}`
  - `public/data/submissions.jsonl`: every line plus `by`, sorted by `ts`.

  On any `validateDataset` error it exits with code 1 and prints the
  errors. `owner` comes from `process.env.OWNER_LOGIN`, defaulting to
  `spxrogers`.

Seed values (from the spec's "Starting data"):
- `heb-charro` and `amys-trad`: the facts from today's `SEED_ROWS` in
  `index.html`, plus `addedBy:"spxrogers"`.
- `la-preferida`: `{brand:"La Preferida", product:"Refried Beans (Fat Free)", fatType:"None", ingredients:3}`.
  The other facts are `""`.
- `ortega`: `{brand:"Ortega", product:"Fat Free Refried Beans", fatType:"None", netWt:16}`.
- `rosarita-vegetarian`: `{brand:"Rosarita", product:"Vegetarian Refried Beans", beanType:"Pinto", fatType:"Vegetable oil", sodium:470, serving:128, ingredients:12, netWt:16}`.

`spxrogers.jsonl`, in this order:

| `ts` | Can | `s` | `tasted` |
|---|---|---|---|
| `2026-08-13T14:29:00Z` | la-preferida | 4/3/4/3/4 | `2026-08-13` |
| `2026-08-13T14:30:00Z` | ortega | 3/3/3/2/3 | `2026-08-13` |
| `2026-08-13T14:31:00Z` | rosarita-vegetarian | 3.5/4/5/4, no doctor | `2026-08-13` |
| `2026-11-10T18:00:00Z` | amys-trad | 3/2/2/3/4 | `2026-11-10` |
| `2026-12-08T18:00:00Z` | heb-charro | 4/5/5/5, no doctor | `2026-12-08` |

Scores are flavor/seasoning/texture/finish/doctor. Each line carries
the notes quoted in the spec, joined with `"; "`, or the `SEED_ROWS`
notes. Each can's `addedAt` equals the `ts` of its first line.

`vercel.json` (this task's part):
`{"framework": null, "buildCommand": "node scripts/build.mjs", "outputDirectory": "public", "git": {"deploymentEnabled": {"rating/**": false}}}`.

- [ ] **Step 1: Write the failing tests.**
  - `aggregate.test.mjs`:
    - `weightedScore({flavor:4,seasoning:5,texture:5,finish:5}, DEFAULT_WEIGHTS)` rounds to `4.67`.
    - Rosarita's scores give `4.06`, La Preferida's `3.60`, Ortega's
      `2.80`, Amy's `2.70`.
    - An empty `s` gives `null`.
    - `communityScore` over 4.67 and 3.00 gives `{score≈3.835, count:2}`.
      Note-only ratings count in `count` but not in the mean, and are
      shown as `count` raters.
    - `latestPerPerson` keeps the newer of two entries for the same
      (login, can).
    - A retraction after a rating removes it. A rating after a
      retraction restores it.
    - Blocked logins are dropped.
    - `slugify("H-E-B","Texas Style", new Set(["h-e-b-texas-style"]))` gives `"h-e-b-texas-style-2"`.
  - `build.test.mjs`:
    - Building the real `data/` into a temp dir succeeds.
    - `beans.json` has 5 cans and 5 ratings, all `by:"spxrogers"`, and
      `owner:"spxrogers"`.
    - `submissions.jsonl` has 5 lines.
    - Building `tests/fixtures/bad-data/` (one line with `flavor:7`)
      exits with code 1.

- [ ] **Step 2: Run** `node --test tests/aggregate.test.mjs tests/build.test.mjs`. Expected: FAIL.

- [ ] **Step 3: Implement `lib/aggregate.mjs`, the seed files and
  `scripts/build.mjs`, and add `vercel.json` and `.gitignore`.**
  - The build copies `index.html` and `assets/` only. `docs/`, `lib/`
    and `data/` sources are not published.

- [ ] **Step 4: Run** `node --test tests/` and `node scripts/build.mjs && ls public public/data`.
  Expected: PASS, and `index.html assets data`, then `beans.json submissions.jsonl`.

- [ ] **Step 5: Commit**: `"Seed data, latest-per-person aggregation and the data build"`.

---

### Task 3: Session cookie and GitHub client

**Files:**
- Create: `lib/session.mjs`, `lib/github.mjs`
- Test: `tests/session.test.mjs`, `tests/github.test.mjs`

**Interfaces:**
- Produces, from `lib/session.mjs`:
  - `signSession({login, exp}, secret) -> string`. The format is
    `base64url(json) + "." + base64url(hmacSha256)`.
  - `verifySession(value, secret, now) -> {login}|null`. It returns null
    for a bad signature, a malformed value or an expired session.
  - `readCookie(request, name) -> string|null`
  - `setCookie(name, value, {maxAge, path, httpOnly:true, secure:true, sameSite:"Lax"}) -> string`
  - Constants `SESSION_COOKIE = "ri_session"` (180 days, `Path=/`) and
    `STATE_COOKIE = "ri_state"` (600 seconds, `Path=/api/auth`).
- Produces, from `lib/github.mjs`:
  - `appJwt(appId, privateKeyPem, now) -> string`. RS256 via
    `crypto.createSign("RSA-SHA256")`, with `iat = now-60s` and
    `exp = now+540s`. It accepts PKCS#1 and PKCS#8 PEM.
  - `createGitHub({appId, privateKey, repo, fetch, now}) -> {gh, graphql}`.
    - `gh(method, path, body?) -> Promise<{status, json}>`. It finds the
      installation via `GET /repos/{repo}/installation`, mints a token
      via `POST /app/installations/{id}/access_tokens`, and caches the
      token until 5 minutes before `expires_at`. It throws
      `GitHubError{status, message}` on a status of 400 or more.
    - `graphql(query, variables) -> Promise<data>`

- [ ] **Step 1: Write the failing tests.**
  - Session:
    - A round trip works.
    - Flipping one character of the signature gives `null`.
    - `exp` in the past gives `null`.
    - `setCookie` output contains `HttpOnly; Secure; SameSite=Lax`.
  - GitHub:
    - With a throwaway RSA key generated in the test
      (`crypto.generateKeyPairSync`), `appJwt` verifies with the public
      key and its header is `{"alg":"RS256","typ":"JWT"}`.
    - With a fake `fetch`, the installation token is fetched once across
      two `gh()` calls, and fetched again when the cached
      `expires_at - now < 5 minutes`.

- [ ] **Step 2: Run** `node --test tests/session.test.mjs tests/github.test.mjs`. Expected: FAIL.

- [ ] **Step 3: Implement both modules.**

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit**: `"Session cookie signing and GitHub App client"`.

---

### Task 4: API router and sign-in

**Files:**
- Create: `api/index.mjs`, `lib/http.mjs`
- Modify: `vercel.json`, to add rewrites
- Test: `tests/auth.test.mjs`

**Interfaces:**
- Consumes (Task 3): session and GitHub modules.
- Produces:
  - `createHandler({env, fetch, now}) -> {fetch(request): Promise<Response>}`
  - `export default createHandler({env: process.env, fetch: globalThis.fetch, now: () => new Date()})`
  - `lib/http.mjs`:
    - `json(status, body, headers?) -> Response`
    - `requireSameOrigin(request, siteOrigin) -> Response|null`. It
      returns 403 `{error:"origin"}` unless `Origin === siteOrigin`, and
      415 unless `content-type` starts with `application/json`.

Env vars read:
- `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`
- `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`
- `SESSION_SECRET`
- `OWNER_LOGIN`
- `DATA_REPO`, `DATA_BRANCH`
- `SITE_ORIGIN`: for example `https://beans.spxrogers.com`. A
  builder's addition so the rehearsal can run on the `*.vercel.app` URL.
  The callback URL is `SITE_ORIGIN + "/api/auth/callback"`.
- `BOT_LOGIN`: the App's bot login, `<app-slug>[bot]`.

Routes (this task):

| Route | Behaviour |
|---|---|
| `GET /api/auth/login?return=` | Redirects (302) to `https://github.com/login/oauth/authorize?client_id=…&redirect_uri=…&state=…`. Sets `ri_state`. `return` is kept only if it starts with `/` and not `//`; otherwise it is `/`. |
| `GET /api/auth/callback?code&state` | `state` must equal the cookie. `POST https://github.com/login/oauth/access_token` (with `Accept: application/json`), then `GET https://api.github.com/user`. Blocked logins (from `data/blocked.json` on main) redirect to `/?blocked=1`. Otherwise it sets `ri_session` and redirects to `return`. The user token is not kept. |
| `POST /api/auth/logout` | Clears `ri_session`. Returns 204. |
| `GET /api/me` | `{login, isOwner}`, or `{login:null}`. |

`vercel.json` gets:
`"rewrites": [{"source": "/api/:path*", "destination": "/api/index"}]`.

- [ ] **Step 1: Write the failing tests**, using a fake `fetch` for the
  github.com and api.github.com calls.
  - `login sets ri_state and redirects with that state`.
  - `return=//evil.com becomes /`.
  - `callback with mismatched state returns 400 and sets no session`.
  - `callback sets ri_session, redirects to /#add, and the session verifies as login "spxrogers"`.
  - `callback for a blocked login redirects to /?blocked=1 with no session`.
  - `me returns isOwner true for spxrogers, false for "beanfriend", login null without cookie`.
  - `logout clears the cookie`.

- [ ] **Step 2: Run** `node --test tests/auth.test.mjs`. Expected: FAIL.

- [ ] **Step 3: Implement `createHandler`** with a small path switch. It
  returns 404 `{error:"not-found"}` for unknown routes.

- [ ] **Step 4: Run** `node --test tests/`. Expected: PASS.

- [ ] **Step 5: Commit**: `"API router and GitHub sign-in"`.

---

### Task 5: Submissions become bot PRs

**Files:**
- Create: `lib/submit.mjs`, `tests/fake-github.mjs`
- Modify: `api/index.mjs`, to add the write routes
- Test: `tests/submit.test.mjs`

**Interfaces:**
- Consumes:
  - Task 1: `validateChange`, `validateLine`, `validateCan`, `validateWeights`.
  - Task 2: `slugify`, `weightedScore`, `parseJsonl`.
  - Task 3: `gh`, `graphql`.
- Produces:
  - `submit({gh, graphql, repo, base, login, owner, botLogin, now, change}) -> Promise<{entry?, canId?, pr: {number, url}}>`.
    `change` is one of:
    - `{type:"rate", can?, newCan?, s, notes?, tasted?}`
    - `{type:"retract", can}`
    - `{type:"editCan", id, facts}` (owner only)
    - `{type:"weights", weights}` (owner only)
    - `{type:"remove", who, ts}` (owner only)
    - `{type:"block", who}` (owner only)
  - `pendingStatus({gh, repo, login, botLogin}) -> Promise<{state: "none"|"pending"|"failed"|"merged", pr?, reason?}>`
  - `tests/fake-github.mjs`: `createFakeGitHub(seedFiles: Record<path,string>)`.
    It returns `{fetch, state}`: an in-memory repo with branches, files,
    PRs, commit statuses and auto-merge flags. It implements exactly the
    endpoints `submit` and `pendingStatus` use:
    - `GET /repos/:r/contents/:path?ref=`
    - `PUT /repos/:r/contents/:path`
    - `GET /repos/:r/git/ref/heads/:b`
    - `POST /repos/:r/git/refs`
    - `GET|POST /repos/:r/pulls`
    - `GET|PATCH /repos/:r/pulls/:n`
    - `PUT /repos/:r/pulls/:n/merge`
    - `POST /repos/:r/issues/:n/comments`
    - `GET /repos/:r/commits/:sha/status`
    - `GET /users/:login`
    - GraphQL `enablePullRequestAutoMerge`

Write routes added to `createHandler`. All of them require a session and
pass `requireSameOrigin`. Owner routes return 403 `{error:"owner-only"}`
for anyone else.

| Route | Body | Change |
|---|---|---|
| `POST /api/ratings` | `{can}` or `{newCan}`, plus `{s, notes?, tasted?}` | `rate` |
| `POST /api/ratings/retract` | `{can}` | `retract` |
| `GET /api/ratings/pending` | none | `pendingStatus` |
| `PUT /api/cans/:id` | `{facts}` | `editCan` |
| `PUT /api/weights` | `{flavor, …, doctor}` | `weights` |
| `POST /api/moderate` | `{action:"remove", who, ts}` or `{action:"block", who}` | `remove` / `block` |

Responses:
- Success: 201 with `submit`'s result.
- Validation failure: 400 `{error:"invalid", details: string[]}`.
- GitHub failure: 502 `{error:"github"}`.

`submit` steps:
1. Read from `base`:
   - can ids (list `data/cans`);
   - `data/blocked.json`;
   - the user's ratings file;
   - the user's `created_at` (`GET /users/:login`).
2. Find the user's open bot PR: author `botLogin`, head ref starting with
   `rating/<login>/`.
   - It is **stuck** if the latest commit status for context `validate`
     on its head is `failure`, or the PR's `mergeable === false`.
   - If stuck:
     1. Comment and close the PR.
     2. Take its extra lines (head file minus base file) and new can
        files.
     3. Create a fresh branch from `base`.
     4. Re-add each carried line that still passes `validateLine` and
        the ts window. A can whose id now exists on `base` is dropped,
        and its lines keep the same can id, so they point at the
        existing can. Other lines are dropped.
3. A new PR uses branch `rating/<login>/<ts with : removed>`, created
   from the `base` head.
4. Build the new line, with `ts` set to `now` to whole seconds, so that
   it sorts after the file's last line.
   - If `newCan` is given, `canId = slugify(brand, product, canIds)`.
5. Compute the full change set (branch versus base after this commit)
   and run `validateChange`. Reject before writing anything.
6. Commit via the contents API, with the new can file first. Commit
   message examples:
   - `@{login} rates {brand} {product}: {score to 2dp}`
   - `@{login} adds notes on {brand} {product}`
   - `@{login} retracts {brand} {product}`
   - `Edit can {id}`
   - `Set weights {f}/{s}/{t}/{fi}/{d}`
   - `Remove @{who}'s {ts} entry`
   - `Block @{who}`
7. For a new PR, open it with the first commit message as its title and
   the body `Submitted on the Refried Index by @{login}.\n\nRated-by: {login}`.
   Then call `enablePullRequestAutoMerge(mergeMethod: SQUASH)`. If GitHub
   answers that the PR is already in clean status, call
   `PUT /pulls/:n/merge` with `merge_method: "squash"` instead.

- [ ] **Step 1: Write the failing tests** against `createFakeGitHub`
  seeded with the real `data/`:
  - `rate an existing can opens one PR on rating/spxrogers/…, appends one line, enables auto-merge`.
  - `second and third submissions append to the same open PR in order` (Review Focus 2).
  - `new can creates data/cans/<slug>.json with addedBy and the rating points to it`.
  - `stuck PR (validate failure) is closed with a comment and valid lines are carried to a fresh PR`.
  - `stuck PR with a can id that now exists re-points to the existing can` (Review Focus 1).
  - `invalid payload (flavor 3.25) returns 400 and creates no branch`.
  - `non-owner editCan / weights / remove / block returns 403`.
  - `owner remove deletes exactly that line from the other user's file`.
  - `cross-origin POST returns 403; text/plain body returns 415`.
  - `pendingStatus reports failed with the validate description when the status is failure`.

- [ ] **Step 2: Run** `node --test tests/submit.test.mjs`. Expected: FAIL.

- [ ] **Step 3: Implement `tests/fake-github.mjs`, `lib/submit.mjs`, and
  the routes.**

- [ ] **Step 4: Run** `node --test tests/`. Expected: PASS.

- [ ] **Step 5: Commit**: `"Submissions become bot PRs that merge themselves"`.

---

### Task 6: The `validate` PR check

**Files:**
- Create: `.github/workflows/validate.yml`, `.github/scripts/validate-pr.mjs`
- Test: `tests/validate-pr.test.mjs`, `tests/fixtures/prs/*.json`

**Interfaces:**
- Consumes (Task 1): `validateChange`.
- Produces:
  - `runCheck({pr, files, mainState, now, botLogin, owner, accountCreatedAt}) -> {state: "success"|"failure", description: string, enableAutoMerge: boolean, summary: string}`.
    It is pure and exported for tests.
  - The script's `main()` does the I/O.

Workflow (exact settings):
- **Trigger:** `on: pull_request_target: types: [opened, synchronize, reopened]`.
- **Permissions:** `contents: write`, `pull-requests: write`, `statuses: write`.
- **Concurrency:** `validate-${{ github.event.pull_request.number }}`,
  with `cancel-in-progress: true`.
- **Job:** `check-data` on `ubuntu-latest`.
  - Step `actions/checkout@v4` with no `ref`, so it checks out the base
    branch and never the PR.
  - Step `node .github/scripts/validate-pr.mjs`, with env
    `GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}`,
    `PR_NUMBER: ${{ github.event.pull_request.number }}`,
    `BOT_LOGIN: ${{ vars.BOT_LOGIN }}` and
    `OWNER_LOGIN: ${{ vars.OWNER_LOGIN }}`.

The script:
1. `git fetch origin pull/$PR_NUMBER/head`. Diff merge-base versus head
   with `git diff --name-status`. Read before and after with `git show`
   only.
2. Decide the attributed login:
   - If the PR author is `BOT_LOGIN`, it comes from the head ref
     `^rating/([a-z0-9-]+)/`.
   - Otherwise it is the PR author, lowercased.
3. Load can ids and `blocked.json` from the checked-out base. Get
   `created_at` from `GET /users/:login`.
4. Run `runCheck`.
5. Post the commit status `POST /repos/:r/statuses/:head_sha` with
   `context: "validate"` and the state. The description is at most 140
   characters:
   - `data ok, merging` for a passing data PR;
   - `code change, needs @spxrogers` for a code PR;
   - otherwise the first error.

   Write the full `summary` to `$GITHUB_STEP_SUMMARY`.
6. If `enableAutoMerge` is true (a passing data PR not authored by the
   bot), call GraphQL `enablePullRequestAutoMerge` with `GH_TOKEN`.

Code PRs get `success` but `enableAutoMerge: false`.

- [ ] **Step 1: Write the failing tests**, one fixture each in
  `tests/fixtures/prs/`:
  - `bot PR for spxrogers appending a valid line → success, enableAutoMerge false`.
  - `fork PR by beanfriend appending to data/ratings/beanfriend.jsonl → success, enableAutoMerge true`.
  - `fork PR by beanfriend appending to data/ratings/spxrogers.jsonl → failure`.
  - `fork PR on a rating/<login>/ branch is attributed to its author, not the branch` (Review Focus 4).
  - `fork PR editing an existing line → failure`.
  - `fork PR touching index.html → success "code change, needs @spxrogers", enableAutoMerge false`.
  - `description longer than 140 chars is truncated`.

- [ ] **Step 2: Run** `node --test tests/validate-pr.test.mjs`. Expected: FAIL.

- [ ] **Step 3: Implement the script and the workflow.** Add a top-of-file
  comment in the YAML that names the rule it enforces: never check out
  PR code.

- [ ] **Step 4: Run** `node --test tests/`. Expected: PASS.

- [ ] **Step 5: Commit**: `"validate PR check: same validator, posts the required status, auto-merges fork data PRs"`.

---

### Task 7: Page read side: data loading, modes, read-only views

**Files:**
- Modify: `index.html`
- Create: `tests/e2e/server.mjs`, `tests/e2e/run.mjs`, `tests/fixtures/e2e-data/`
  (a copy of `data/` plus `ratings/beanfriend.jsonl` with one line rating
  heb-charro 3/3/3/3/3 and the note "pretty good")

**Interfaces:**
- Consumes (Task 2): `public/data/beans.json`, in the shape defined above.
- Produces:
  - `tests/e2e/server.mjs`: `startServer({publicDir, api}) -> {url, close}`.
    It serves `publicDir` statically, and routes `/api/*` to an
    in-memory stub with a settable `me` login. The stub records POST
    bodies and returns 201 with a fake PR.
  - `tests/e2e/run.mjs`:
    1. Builds `tests/fixtures/e2e-data` into a temp dir.
    2. Starts the server.
    3. Runs the checks below at 1400×900 and 390×844 (mobile emulation).
    4. Asserts zero console errors and
       `scrollWidth === innerWidth` on every page state.
    5. Exits non-zero on any failure.

Page behaviour (spec, "Page changes"):
- **Loading:** fetch `/data/beans.json` with the dancing bean showing.
  Remove `SEED_ROWS`, the `localStorage` data store, `refried-index-v2`,
  Import, Clear all, `#fileIn` and the menu items.
- **localStorage** keeps only these keys:
  - `refried-index-sort`
  - `refried-index-myweights`
  - `refried-index-pending`
- **Ratings toggle,** placed by the podium:
  `<div class="modes" role="radiogroup" aria-label="Ratings">Ratings: <button role="radio" data-mode="spx">spx</button> <span class="sw" aria-hidden="true">(x|o)</span> <button role="radio" data-mode="community">community</button></div>`.
  - The ASCII switch reads `(x|o)` in spx mode and `(o|x)` in community
    mode.
  - The default is spx. `?view=community` starts in community mode.
  - Style it in the Fiesta look: Alfa Slab, ink border, mari highlight.
- **spx mode:** scores are the owner's latest ratings only. Cans he
  hasn't rated are hidden.
- **community mode:** scores use `communityScore`. Score cells and
  podium tiles add `· N rating(s)`.
- **Same weighted-score formula as `lib/aggregate.mjs`:** copy the two
  functions inline. The e2e values below pin them.
- **Ticker:** "cans rated", "house average" and "best $/oz" follow the
  current mode.
- **Desktop table:** read-only text cells, with half scores shown as
  `3.5`. Clicking a row, or pressing Enter on it, opens the sheet.
- **The sheet:**
  - On desktop (above 800px) it shows as a centred dialog, at most
    640px wide.
  - Read side: the can facts; the score and rank for the current mode;
    and "Ratings", a list of raters (`@login`, their weighted score,
    pips, notes, tasted date), newest first.
- **Export JSON and CSV** stay, and export the current mode's rows: one
  row per can, with the mode's score, the rating count, and the can
  facts. In spx mode the CSV includes Steven's five category scores.
- **Weights tab:** sliders start from the official weights.
  - A visitor's changes go to `refried-index-myweights` only. The label
    is "Your weights (just for you)", and a "Back to Steven's weights"
    button resets them.
- **Footer:**
  - `#saved` becomes "Data from {builtAt, local time}".
  - Add `Sign in with GitHub`, linking to
    `/api/auth/login?return=` plus the current path.
- **Method tab:** the "How this page works" bullets change.
  - Replace the localStorage/export bullet with: ratings live in the
    public repo, and each one is a PR.
  - Replace the pip bullet with the half-point rule from Task 8.

Checks in `run.mjs` (this task):
- spx podium: 1 H-E-B `4.67`, 2 Rosarita `4.06`, 3 La Preferida `3.60`.
  The card list has 5 cans, and Ortega shows `2.80`.
- Toggle to community:
  - H-E-B shows `3.83 · 2 ratings`.
  - The switch text is `(o|x)`.
  - `?view=community` loads straight into this state.
- Opening the H-E-B sheet lists `@spxrogers` and `@beanfriend`, and
  "pretty good".
- Signed out, the table has no inputs, and there is no Import or Clear
  all anywhere.
- Export CSV in community mode downloads 5 data rows, and the H-E-B row
  holds `3.83` and `2`.
- Moving a visitor weight slider changes the ranking, and
  "Back to Steven's weights" restores `4.67`.

- [ ] **Step 1: Write `tests/e2e/server.mjs` and `tests/e2e/run.mjs`**
  with the checks above.
- [ ] **Step 2: Run** `node tests/e2e/run.mjs`. Expected: FAIL (the podium
  still comes from `SEED_ROWS`, and there is no toggle).
- [ ] **Step 3: Make the `index.html` changes above.**
- [ ] **Step 4: Run** `node tests/e2e/run.mjs` and `node --test tests/`.
  Expected: PASS, with zero console errors and no horizontal scroll.
- [ ] **Step 5: Commit**: `"Page: load built data, spx/community toggle, read-only views"`.

---

### Task 8: Page write side: sign-in, rating, adding cans, owner tools, pending

**Files:**
- Modify: `index.html`, `tests/e2e/run.mjs`

**Interfaces:**
- Consumes: the Task 4 and Task 5 routes and bodies, exactly as
  tabled there.

Page behaviour:
- **On load:** `GET /api/me`. The footer then shows
  "Signed in as @login · Sign out" (which calls `POST /api/auth/logout`),
  or "Sign in with GitHub". `?blocked=1` shows the toast
  "This is Steven's bean list. Look, don't touch."
- **Add a can:**
  - Signed out, `#btnAdd` and `#fabAdd` go to
    `/api/auth/login?return=/%23add`.
  - Signed in, they open the add sheet: a search box filtering cans by
    brand or product (picking one opens its sheet), and a "New can" form
    (brand and product required, other `CAN_FIELDS` optional, plus the
    pips).
  - On load, `#add` with a signed-in user opens the add sheet. Signed
    out, it starts sign-in.
- **"Your rating"** section of the sheet, signed in:
  - Five pip rows. Tapping pip n when it isn't set sets n. Tapping pip n
    when the value is n sets n − 0.5. Tapping pip n when the value is
    n − 0.5 sets n again. Each row has a small "clear" control.
  - A half value shows pip n half-filled, using a CSS gradient or a
    clip, not new art.
  - Notes (a textarea, `maxlength=500`) and a tasted date that defaults
    to today.
  - Prefilled from the user's latest rating of that can, if any.
  - The header score updates live.
- **Done:**
  - If something changed, it sends `POST /api/ratings` (or
    `{newCan:…}`) under the "Refrying…" overlay.
  - On 201, it adds a pending entry
    `{by, can, ts, s, notes, tasted, pr}` to `refried-index-pending` and
    shows it in the list with the badge "pending · refrying".
  - On an error, the sheet stays open and a toast shows `details[0]` or
    "Didn't save. Try again."
  - "Retract my rating" sends `POST /api/ratings/retract`, with a confirm
    step.
- **Pending:**
  - Every 20 seconds, for up to 3 minutes after the newest pending
    entry, re-fetch `/data/beans.json`, adding `?t=` to bust the cache.
    Drop each pending entry once a rating with the same `by`, `can` and
    `ts` is present.
  - After 3 minutes, call `GET /api/ratings/pending`. On `failed`, the
    toast shows the reason and the entry's sheet shows "Retry", which
    resubmits the same body. On `pending`, keep the badge.
- **Owner only:**
  - Facts in the sheet become inputs, with "Save facts" sending
    `PUT /api/cans/:id`.
  - Each rater row gets "Remove", with a confirm step, sending
    `POST /api/moderate {action:"remove", who, ts}`. A "Block @login"
    link sends `{action:"block"}`.
  - The weights tab label becomes "Official weights". Slider changes
    are debounced by 1500 ms, then sent as `PUT /api/weights`.

Checks added to `run.mjs`, using the stub API:
- Signed out, clicking "+ Add a can" navigates to
  `/api/auth/login?return=/%23add`.
- With the stub signed in as `beanfriend`, loading `/#add` opens the add
  sheet.
- Rating Ortega:
  - The flavor pip goes 4, then 3.5, then 4 on repeated taps.
  - Done posts `{can:"ortega", s:{flavor:4,…}}`.
  - A "pending · refrying" entry appears.
- `pending entry survives reload and clears when beans.json contains it`
  (Review Focus 5). Reload: still pending. Swap the served
  `beans.json` for one containing the entry, then wait for one poll
  (shorten the interval through `?poll=1` for tests only): the badge
  is gone.
- The stub returning 400 `{details:["flavor must be 1–5 in steps of 0.5"]}`
  keeps the sheet open and shows that text.
- Signed in as `beanfriend`: no "Save facts", no "Remove", and the
  weights label says "just for you".
- Signed in as `spxrogers`, all three owner controls exist, and moving a
  slider sends exactly one `PUT /api/weights` after 1.5 seconds.

- [ ] **Step 1: Add the checks above to `tests/e2e/run.mjs`.**
- [ ] **Step 2: Run** `node tests/e2e/run.mjs`. Expected: FAIL on the new
  checks.
- [ ] **Step 3: Make the `index.html` changes above.**
- [ ] **Step 4: Run** `node tests/e2e/run.mjs` and `node --test tests/`.
  Expected: PASS.
- [ ] **Step 5: Commit**: `"Page: GitHub sign-in, half-point rating, add a can, owner tools, pending submissions"`.

---

### Task 9: Escaping and security headers

**Files:**
- Modify: `index.html`, `scripts/build.mjs`, `vercel.json`, `tests/e2e/run.mjs`
- Test: `tests/build.test.mjs` (add a test)

**Interfaces:**
- Consumes: Tasks 2, 7 and 8.

Requirements:
- `esc()` escapes `& < > " '`. Every value from the data goes through
  it, including ids in `data-id` attributes and logins.
- `vercel.json` sets `headers` for `source: "/(.*)"`:
  - `Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: same-origin`
- `scripts/build.mjs` computes the sha256 of the inline `<script>` in
  `index.html`. It injects
  `<meta http-equiv="Content-Security-Policy" content="script-src 'sha256-…'">`
  into `public/index.html` only.
  - The browser enforces both policies, so in practice only that one
    script runs. That keeps `'unsafe-inline'` in the header harmless.
  - The build fails if `index.html` has anything other than exactly one
    inline `<script>`, or has any `on…=` attribute.

- [ ] **Step 1: Write the failing tests.**
  - Build test: `public/index.html contains a script-src sha256 meta matching the inline script`.
  - Build test: `build fails on an index.html with an onclick attribute`.
  - e2e: `hostile note renders as text in card, table, sheet and podium`
    (Review Focus 3). The fixture rater `beanfriend` adds a can with
    brand `"><img src=x onerror="window.__pwned=1">` and the note
    `<script>window.__pwned=1</script>`. The check asserts
    `window.__pwned === undefined`, and that the literal text is visible
    in each place.
- [ ] **Step 2: Run** `node --test tests/build.test.mjs && node tests/e2e/run.mjs`.
  Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** both commands again. Expected: PASS, with zero CSP
  violations in the console.
- [ ] **Step 5: Commit**: `"Escape all data, CSP with inline-script hash, security headers"`.

---

### Task 10: Docs and owner setup guide

**Files:**
- Create: `docs/setup.md`
- Modify: `CLAUDE.md`, `README.md`

Contents:
- **`docs/setup.md`:** the spec's "Launch order" as a checklist with
  exact values.
  - **The GitHub App.**
    - Name: `Refried Index`.
    - Homepage: the site URL.
    - Callback URLs: `https://<project>.vercel.app/api/auth/callback`,
      then `https://beans.spxrogers.com/api/auth/callback`.
    - "Expire user authorization tokens": on.
    - "Request user authorization (OAuth) during installation": off.
    - Webhook: off.
    - Permissions: Contents read & write, Pull requests read & write,
      Metadata read.
    - "Only on this account".
    - Then: generate a client secret and a private key, and install it
      on `spxrogers/beans` only.
  - **Repo variables:** `BOT_LOGIN = <app-slug>[bot]`,
    `OWNER_LOGIN = spxrogers`.
  - **The Vercel project:** framework Other, with every env var from
    Task 4. `SESSION_SECRET` comes from `openssl rand -base64 32`.
  - **The rehearsal script:** rate a new can with a half point, re-rate
    one, retract and re-add one. Each should produce a bot PR that gets
    `validate` ✓, merges itself, and redeploys.
  - **DNS:** a `beans` CNAME to the value Vercel shows.
  - **The ruleset note** about "require extra approval for unattributed
    changes".
  - **Rollback:** Vercel instant rollback, turning off "Allow
    auto-merge", reverting commits.
- **`CLAUDE.md`:** rewrite "Hard constraints" and the verifying section
  to match this design: Vercel, `data/` layout, the data build, the API,
  `validate`, the read-only table, the e2e command. Remove the done items
  from "Known issues" (1, 2, 6).
- **`README.md`:**
  - Live link.
  - "How to rate": on the site, or by a PR that appends to your own
    `data/ratings/<you>.jsonl`, with one example line.
  - How to run locally: `node scripts/build.mjs && python3 -m http.server -d public 8000`
    for the read side.
  - How to run the tests.
  - Replace the standings table with the live link.

- [ ] **Step 1: Write the three docs.**
- [ ] **Step 2: Check.** Every env var named in `api/index.mjs` appears
  in `docs/setup.md`. Run `grep -o 'env\.[A-Z_]*' -r api lib | sort -u`
  and compare.
- [ ] **Step 3: Run** `node --test tests/ && node tests/e2e/run.mjs`.
  Expected: PASS.
- [ ] **Step 4: Commit**: `"Docs: setup guide, CLAUDE.md and README for the Vercel + community design"`.
