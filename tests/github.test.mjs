import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { appJwt, createGitHub, GitHubError } from "../lib/github.mjs";

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const pkcs8 = privateKey.export({ type: "pkcs8", format: "pem" });
const pkcs1 = privateKey.export({ type: "pkcs1", format: "pem" });
const b64 = (s) => Buffer.from(s, "base64url");

test("appJwt verifies, header and claims", () => {
  const now = new Date("2026-12-09T12:00:00Z");
  for (const pem of [pkcs8, pkcs1, pkcs8.replace(/\n/g, "\\n")]) {
    const jwt = appJwt("123", pem, now);
    const [h, p, s] = jwt.split(".");
    assert.equal(b64(h).toString(), '{"alg":"RS256","typ":"JWT"}');
    const claims = JSON.parse(b64(p));
    const t = now.getTime() / 1000;
    assert.deepEqual(claims, { iat: t - 60, exp: t + 540, iss: "123" });
    assert.ok(crypto.verify("RSA-SHA256", Buffer.from(`${h}.${p}`), publicKey, b64(s)));
  }
});

function fakeFetch(clock) {
  const calls = [];
  const f = async (url, opts = {}) => {
    calls.push({ url, ...opts });
    const res = (status, body) => ({ status, ok: status < 400, json: async () => body, text: async () => JSON.stringify(body) });
    if (url.endsWith("/installation")) return res(200, { id: 77 });
    if (url.endsWith("/access_tokens")) {
      return res(201, { token: "tok" + calls.length, expires_at: new Date(clock.t.getTime() + 3600e3).toISOString() });
    }
    if (url.endsWith("/graphql")) return res(200, JSON.parse(opts.body).query === "bad" ? { errors: [{ message: "boom" }] } : { data: { ok: 1 } });
    if (url.endsWith("/gone")) return res(204, null);
    if (url.endsWith("/unauth")) return res(401, { message: "Bad credentials" });
    if (url.endsWith("/html")) return { status: 200, ok: true, json: async () => { throw new Error("x"); }, text: async () => "<html>" };
    if (url.endsWith("/missing")) return res(404, { message: "Not Found" });
    return res(200, { hello: "world" });
  };
  f.calls = calls;
  return f;
}

test("installation token cached, refreshed within 5 minutes of expiry", async () => {
  const clock = { t: new Date("2026-12-09T12:00:00Z") };
  const fetch = fakeFetch(clock);
  const { gh } = createGitHub({ appId: "1", privateKey: pkcs8, repo: "o/r", fetch, now: () => clock.t });
  const count = () => fetch.calls.filter((c) => c.url.endsWith("/access_tokens")).length;
  const r = await gh("GET", "/repos/o/r/pulls");
  assert.deepEqual(r, { status: 200, json: { hello: "world" } });
  await gh("POST", "/repos/o/r/pulls", { a: 1 });
  assert.equal(count(), 1);
  const last = fetch.calls.at(-1);
  assert.equal(last.method, "POST");
  assert.equal(last.body, '{"a":1}');
  assert.equal(last.headers.Authorization, "Bearer tok2");
  assert.equal(last.headers["User-Agent"], "refried-index");
  assert.equal(last.headers["X-GitHub-Api-Version"], "2022-11-28");
  clock.t = new Date(clock.t.getTime() + 54 * 60e3);
  await gh("GET", "/repos/o/r/pulls");
  assert.equal(count(), 1);
  clock.t = new Date(clock.t.getTime() + 2 * 60e3); // 4 min left
  await gh("GET", "/repos/o/r/pulls");
  assert.equal(count(), 2);
});

test("204 gives null json; >=400 throws GitHubError; graphql errors throw", async () => {
  const clock = { t: new Date("2026-12-09T12:00:00Z") };
  const { gh, graphql } = createGitHub({ appId: "1", privateKey: pkcs8, repo: "o/r", fetch: fakeFetch(clock), now: () => clock.t });
  assert.deepEqual(await gh("DELETE", "/gone"), { status: 204, json: null });
  await assert.rejects(gh("GET", "/missing"), (e) => e instanceof GitHubError && e.status === 404 && e.message.includes("Not Found"));
  assert.deepEqual(await graphql("q", {}), { ok: 1 });
  await assert.rejects(graphql("bad", {}), GitHubError);
});

test("401 clears cached token so the next call re-mints", async () => {
  const clock = { t: new Date("2026-12-09T12:00:00Z") };
  const fetch = fakeFetch(clock);
  const { gh } = createGitHub({ appId: "1", privateKey: pkcs8, repo: "o/r", fetch, now: () => clock.t });
  const count = () => fetch.calls.filter((c) => c.url.endsWith("/access_tokens")).length;
  await assert.rejects(gh("GET", "/unauth"), (e) => e.status === 401 && e.json.message === "Bad credentials");
  assert.equal(count(), 1);
  await gh("GET", "/ok");
  assert.equal(count(), 2);
});

test("concurrent first calls mint once", async () => {
  const clock = { t: new Date("2026-12-09T12:00:00Z") };
  const fetch = fakeFetch(clock);
  const { gh } = createGitHub({ appId: "1", privateKey: pkcs8, repo: "o/r", fetch, now: () => clock.t });
  await Promise.all([gh("GET", "/a"), gh("GET", "/b"), gh("GET", "/c")]);
  assert.equal(fetch.calls.filter((c) => c.url.endsWith("/access_tokens")).length, 1);
});

test("non-JSON success body gives json null", async () => {
  const clock = { t: new Date("2026-12-09T12:00:00Z") };
  const { gh } = createGitHub({ appId: "1", privateKey: pkcs8, repo: "o/r", fetch: fakeFetch(clock), now: () => clock.t });
  assert.deepEqual(await gh("GET", "/html"), { status: 200, json: null });
});
