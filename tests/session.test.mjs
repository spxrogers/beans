import { test } from "node:test";
import assert from "node:assert/strict";
import { signSession, verifySession, readCookie, setCookie, SESSION_COOKIE, STATE_COOKIE } from "../lib/session.mjs";

const secret = "s3cret";
const now = new Date("2026-12-09T12:00:00Z");
const future = Math.floor(now.getTime() / 1000) + 3600;

test("round trip", () => {
  const v = signSession({ login: "spxrogers", exp: future }, secret);
  assert.deepEqual(verifySession(v, secret, now), { login: "spxrogers" });
});

test("flipped signature char gives null", () => {
  const v = signSession({ login: "a", exp: future }, secret);
  const bad = v.slice(0, -1) + (v.endsWith("A") ? "B" : "A");
  assert.equal(verifySession(bad, secret, now), null);
});

test("wrong secret, malformed, and expired give null", () => {
  const v = signSession({ login: "a", exp: future }, secret);
  assert.equal(verifySession(v, "other", now), null);
  for (const m of ["", "abc", "a.b.c", ".", null, undefined]) assert.equal(verifySession(m, secret, now), null);
  const old = signSession({ login: "a", exp: future - 7200 }, secret);
  assert.equal(verifySession(old, secret, now), null);
});

test("setCookie attributes and constants", () => {
  const c = setCookie("x", "y", { maxAge: 10, path: "/" });
  assert.match(c, /^x=y; /);
  assert.ok(c.includes("HttpOnly; Secure; SameSite=Lax"));
  assert.ok(c.includes("Max-Age=10") && c.includes("Path=/"));
  assert.equal(SESSION_COOKIE, "ri_session");
  assert.equal(STATE_COOKIE, "ri_state");
});

test("readCookie from Request and from node-style headers", () => {
  const r = new Request("https://x.test/", { headers: { cookie: "a=1; ri_session=abc.def; b=2" } });
  assert.equal(readCookie(r, "ri_session"), "abc.def");
  assert.equal(readCookie(r, "nope"), null);
  assert.equal(readCookie({ headers: { cookie: "a=1" } }, "a"), "1");
  assert.equal(readCookie({ headers: {} }, "a"), null);
});
