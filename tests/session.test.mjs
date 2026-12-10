import { test } from "node:test";
import assert from "node:assert/strict";
import { signSession, verifySession, readCookie, setCookie, SESSION_COOKIE, STATE_COOKIE } from "../lib/session.mjs";

const secret = "s3cret-s3cret-s3cret-s3cret-s3cret";
const now = new Date("2026-12-09T12:00:00Z");
const future = Math.floor(now.getTime() / 1000) + 3600;

test("round trip", () => {
  const v = signSession({ login: "spxrogers", exp: future }, secret);
  assert.deepEqual(verifySession(v, secret, now), { login: "spxrogers" });
});

test("flipped signature char gives null", () => {
  const v = signSession({ login: "a", exp: future }, secret);
  const i = v.indexOf(".") + 1 + 10;
  const bad = v.slice(0, i) + (v[i] === "A" ? "B" : "A") + v.slice(i + 1);
  assert.equal(verifySession(bad, secret, now), null);
});

test("wrong secret, malformed, and expired give null", () => {
  const v = signSession({ login: "a", exp: future }, secret);
  assert.equal(verifySession(v, "other-".repeat(8), now), null);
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

test("non-canonical encodings of a valid signature are rejected", () => {
  const v = signSession({ login: "a", exp: future }, secret);
  assert.equal(verifySession(v + "==", secret, now), null);
  const [body, sig] = v.split(".");
  const std = Buffer.from(sig, "base64url").toString("base64");
  assert.equal(verifySession(`${body}.${std}`, secret, now), null);
  // trailing bits: last char swapped for another that decodes to the same bytes
  const alt = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const last = alt.indexOf(sig.at(-1));
  const twin = sig.slice(0, -1) + alt[last ^ 1];
  assert.deepEqual(Buffer.from(twin, "base64url"), Buffer.from(sig, "base64url"));
  assert.equal(verifySession(`${body}.${twin}`, secret, now), null);
});

test("short or missing secret throws", () => {
  for (const bad of ["", undefined, "short", "x".repeat(31)]) {
    assert.throws(() => signSession({ login: "a", exp: future }, bad));
    assert.throws(() => verifySession("a.b", bad, now));
  }
});

test("setCookie rejects unsafe names and values", () => {
  for (const [n, v] of [["a b", "x"], ["a", "x;y"], ["a", "x,y"], ["a", "x y"], ["a", ""], ["a;b", "x"], ["a", "x\r\n"], ["é", "x"]]) {
    assert.throws(() => setCookie(n, v, { maxAge: 1 }), undefined, JSON.stringify([n, v]));
  }
});
