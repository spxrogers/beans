import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createHandler } from "../api/index.mjs";
import { verifySession, readCookie } from "../lib/session.mjs";
import { requireSameOrigin } from "../lib/http.mjs";

const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const SECRET = "s".repeat(40);
const NOW = new Date("2026-12-09T12:00:00Z");
const env = {
  GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }),
  GITHUB_CLIENT_ID: "cid", GITHUB_CLIENT_SECRET: "csec", SESSION_SECRET: SECRET,
  OWNER_LOGIN: "spxrogers", DATA_REPO: "o/r", DATA_BRANCH: "main",
  SITE_ORIGIN: "https://beans.example.com", BOT_LOGIN: "bot[bot]",
};

function makeFetch({ login = "SPXRogers", blocked = [], blockedStatus = 200 } = {}) {
  const calls = [];
  const res = (status, body) => ({ status, ok: status < 400, json: async () => body, text: async () => JSON.stringify(body) });
  const f = async (url, opts = {}) => {
    calls.push({ url, ...opts });
    if (url === "https://github.com/login/oauth/access_token") return res(200, { access_token: "usertok" });
    if (url === "https://api.github.com/user") return res(200, { login });
    if (url.endsWith("/installation")) return res(200, { id: 7 });
    if (url.endsWith("/access_tokens")) return res(201, { token: "inst", expires_at: "2026-12-09T13:00:00Z" });
    if (url.includes("/contents/data/blocked.json")) {
      if (blockedStatus !== 200) return res(blockedStatus, { message: "x" });
      return res(200, { content: Buffer.from(JSON.stringify(blocked)).toString("base64") });
    }
    throw new Error("unexpected " + url);
  };
  f.calls = calls;
  return f;
}
const handler = (o) => createHandler({ env, fetch: makeFetch(o), now: () => NOW });
const req = (path, init = {}) => new Request(`https://beans.example.com${path}`, init);
const setCookies = (r) => r.headers.getSetCookie();
const cookieVal = (r, name) => setCookies(r).find((c) => c.startsWith(name + "="))?.split(";")[0].slice(name.length + 1);

async function startLogin(h, ret) {
  const r = await h.fetch(req("/api/auth/login" + (ret ? `?return=${encodeURIComponent(ret)}` : "")));
  return { r, state: cookieVal(r, "ri_state") };
}
const callback = (h, state, cookie = state) =>
  h.fetch(req(`/api/auth/callback?code=abc&state=${encodeURIComponent(state)}`, { headers: { cookie: `ri_state=${cookie}` } }));

test("login sets ri_state and redirects with that state", async () => {
  const { r, state } = await startLogin(handler());
  assert.equal(r.status, 302);
  const loc = new URL(r.headers.get("location"));
  assert.equal(loc.origin + loc.pathname, "https://github.com/login/oauth/authorize");
  assert.equal(loc.searchParams.get("client_id"), "cid");
  assert.equal(loc.searchParams.get("redirect_uri"), "https://beans.example.com/api/auth/callback");
  assert.equal(loc.searchParams.get("state"), state);
  assert.ok(state);
  assert.match(setCookies(r)[0], /Path=\/api\/auth/);
});

test("return=//evil.com becomes /", async () => {
  for (const bad of ["//evil.com", "/\\evil.com", "https://evil.com"]) {
    const h = handler();
    const { state } = await startLogin(h, bad);
    const r = await callback(h, state);
    assert.equal(r.headers.get("location"), "/", bad);
  }
});

test("callback with mismatched state returns 400 and sets no session", async () => {
  const h = handler();
  const { state } = await startLogin(h);
  const r = await callback(h, state + "x", state);
  assert.equal(r.status, 400);
  assert.equal(cookieVal(r, "ri_session"), undefined);
  assert.match(setCookies(r)[0], /^ri_state=x;.*Max-Age=0/);
});

test("callback sets ri_session, redirects to /#add, and the session verifies as login spxrogers", async () => {
  const f = makeFetch();
  const h = createHandler({ env, fetch: f, now: () => NOW });
  const { state } = await startLogin(h, "/#add");
  const r = await callback(h, state);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), "/#add");
  const v = cookieVal(r, "ri_session");
  assert.deepEqual(verifySession(v, SECRET, NOW), { login: "spxrogers" });
  assert.match(setCookies(r).join("\n"), /ri_state=x;.*Max-Age=0/);
  const userCall = f.calls.find((c) => c.url === "https://api.github.com/user");
  assert.equal(userCall.headers.Authorization, "Bearer usertok");
  assert.ok(!setCookies(r).join().includes("usertok"));
});

test("callback for a blocked login redirects to /?blocked=1 with no session", async () => {
  const h = handler({ login: "BeanFriend", blocked: ["beanfriend"] });
  const { state } = await startLogin(h);
  const r = await callback(h, state);
  assert.equal(r.headers.get("location"), "/?blocked=1");
  assert.equal(cookieVal(r, "ri_session"), undefined);
});

test("missing blocked.json is treated as empty; other GitHub errors give 502 and no session", async () => {
  let h = handler({ blockedStatus: 404 });
  let { state } = await startLogin(h);
  assert.ok(cookieVal(await callback(h, state), "ri_session"));
  h = handler({ blockedStatus: 500 });
  ({ state } = await startLogin(h));
  const r = await callback(h, state);
  assert.equal(r.status, 502);
  assert.deepEqual(await r.json(), { error: "github" });
  assert.equal(cookieVal(r, "ri_session"), undefined);
});

test("me returns isOwner true for spxrogers, false for beanfriend, login null without cookie", async () => {
  const h = handler();
  const sess = async (login) => {
    const { signSession } = await import("../lib/session.mjs");
    return `ri_session=${signSession({ login, exp: NOW.getTime() / 1000 + 60 }, SECRET)}`;
  };
  let r = await h.fetch(req("/api/me", { headers: { cookie: await sess("spxrogers") } }));
  assert.deepEqual(await r.json(), { login: "spxrogers", isOwner: true });
  assert.equal(r.headers.get("cache-control"), "no-store");
  r = await h.fetch(req("/api/me", { headers: { cookie: await sess("beanfriend") } }));
  assert.deepEqual(await r.json(), { login: "beanfriend", isOwner: false });
  r = await h.fetch(req("/api/me"));
  assert.deepEqual(await r.json(), { login: null });
});

test("logout clears the cookie", async () => {
  const r = await handler().fetch(req("/api/auth/logout", { method: "POST" }));
  assert.equal(r.status, 204);
  assert.match(setCookies(r)[0], /^ri_session=x;.*Path=\/;.*Max-Age=0/);
});

test("bad SESSION_SECRET gives 500 config; unknown route 404", async () => {
  const h = createHandler({ env: { ...env, SESSION_SECRET: "short" }, fetch: makeFetch(), now: () => NOW });
  for (const p of ["/api/me", "/api/auth/login", "/api/auth/callback"]) {
    const r = await h.fetch(req(p));
    assert.equal(r.status, 500, p);
    assert.deepEqual(await r.json(), { error: "config" });
  }
  const r = await handler().fetch(req("/api/nope"));
  assert.equal(r.status, 404);
  assert.deepEqual(await r.json(), { error: "not-found" });
});

test("requireSameOrigin", () => {
  const o = "https://beans.example.com";
  const mk = (h) => new Request(o + "/x", { method: "POST", headers: h });
  assert.equal(requireSameOrigin(mk({ origin: o, "content-type": "application/json" }), o), null);
  assert.equal(requireSameOrigin(mk({ origin: "https://evil.com", "content-type": "application/json" }), o).status, 403);
  assert.equal(requireSameOrigin(mk({ "content-type": "application/json" }), o).status, 403);
  assert.equal(requireSameOrigin(mk({ origin: o, "content-type": "text/plain" }), o).status, 415);
});
