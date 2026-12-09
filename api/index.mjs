import crypto from "node:crypto";
import { json, requireSameOrigin } from "../lib/http.mjs";
import { LOGIN_RE } from "../lib/schema.mjs";
import {
  SESSION_COOKIE, SESSION_MAX_AGE, SESSION_PATH, STATE_COOKIE, STATE_MAX_AGE, STATE_PATH,
  signSession, verifySession, readCookie, setCookie,
} from "../lib/session.mjs";
import { createGitHub, GitHubError } from "../lib/github.mjs";
import { submit, pendingStatus, SubmitError } from "../lib/submit.mjs";

// Only same-site absolute paths; "//host" and backslash tricks fall back to "/".
const safeReturn = (r) =>
  typeof r === "string" && r.startsWith("/") && !r.startsWith("//") && !r.includes("\\") && /^[\x21-\x7e]+$/.test(r) ? r : "/";

const clearCookie = (name, path) => setCookie(name, "x", { maxAge: 0, path });

function redirect(location, cookies = []) {
  const h = new Headers({ Location: location, "Cache-Control": "no-store" });
  for (const c of cookies) h.append("Set-Cookie", c);
  return new Response(null, { status: 302, headers: h });
}

const secretOk = (s) => typeof s === "string" && Buffer.byteLength(s) >= 32;

function safeEqual(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

class ConfigError extends Error {}

const missing = (env, keys) => keys.some((k) => !env[k]);
const LOGIN_ENV = ["GITHUB_CLIENT_ID", "SITE_ORIGIN"];
const CALLBACK_ENV = [...LOGIN_ENV, "GITHUB_CLIENT_SECRET", "DATA_REPO", "DATA_BRANCH", "GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY"];
const WRITE_ENV = ["SITE_ORIGIN", "DATA_REPO", "DATA_BRANCH", "GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "OWNER_LOGIN", "BOT_LOGIN"];

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Request body -> submit() change, per write route. null means a bad body.
const CHANGES = {
  rate: (b) => ({ type: "rate", can: b.can, newCan: b.newCan, s: b.s, notes: b.notes, tasted: b.tasted }),
  retract: (b) => ({ type: "retract", can: b.can }),
  weights: (b) => ({ type: "weights", weights: b }),
  moderate: (b) =>
    b.action === "remove" ? { type: "remove", who: b.who, ts: b.ts }
      : b.action === "block" ? { type: "block", who: b.who } : null,
};

function decodeSegment(s) {
  try { return decodeURIComponent(s); } catch { return null; }
}

export function createHandler({ env, fetch, now }) {
  let client = null; // one installation-token cache per handler instance
  const github = () => (client ??= createGitHub({
    appId: env.GITHUB_APP_ID, privateKey: env.GITHUB_APP_PRIVATE_KEY, repo: env.DATA_REPO, fetch, now,
  }));

  // Fails closed: any read or parse problem throws; the caller refuses the sign-in.
  async function blockedLogins() {
    const { json: f } = await github().gh("GET", `/repos/${env.DATA_REPO}/contents/data/blocked.json?ref=${encodeURIComponent(env.DATA_BRANCH)}`);
    let list;
    try {
      list = JSON.parse(Buffer.from(f.content, "base64").toString("utf8"));
    } catch {
      throw new ConfigError();
    }
    if (!Array.isArray(list)) throw new ConfigError();
    return new Set(list.map((l) => String(l).toLowerCase()));
  }

  function login(url) {
    const ret = safeReturn(url.searchParams.get("return"));
    const state = `${crypto.randomBytes(24).toString("base64url")}.${Buffer.from(ret).toString("base64url")}`;
    const q = new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID,
      redirect_uri: `${env.SITE_ORIGIN}/api/auth/callback`,
      state,
    });
    return redirect(`https://github.com/login/oauth/authorize?${q}`, [
      setCookie(STATE_COOKIE, state, { maxAge: STATE_MAX_AGE, path: STATE_PATH }),
    ]);
  }

  async function callback(request, url) {
    const cookieState = readCookie(request, STATE_COOKIE);
    const state = url.searchParams.get("state");
    const code = url.searchParams.get("code");
    const clear = clearCookie(STATE_COOKIE, STATE_PATH);
    if (!secretOk(env.SESSION_SECRET) || missing(env, CALLBACK_ENV)) return json(500, { error: "config" }, { "Set-Cookie": clear });
    if (!cookieState || !state || !code || !safeEqual(state, cookieState)) {
      return json(400, { error: "state" }, { "Set-Cookie": clear });
    }
    const dot = cookieState.indexOf(".");
    const ret = safeReturn(dot < 0 ? "/" : Buffer.from(cookieState.slice(dot + 1), "base64url").toString("utf8"));

    let who;
    try {
      const tr = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "refried-index" },
        body: JSON.stringify({
          client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code,
          redirect_uri: `${env.SITE_ORIGIN}/api/auth/callback`,
        }),
      });
      const tj = await tr.json().catch(() => null);
      if (!tj?.access_token) return json(400, { error: "oauth" }, { "Set-Cookie": clear });
      const ur = await fetch("https://api.github.com/user", {
        headers: {
          Accept: "application/vnd.github+json", "User-Agent": "refried-index",
          Authorization: `Bearer ${tj.access_token}`, // used once, then dropped
        },
      });
      if (!ur.ok) return json(400, { error: "oauth" }, { "Set-Cookie": clear });
      who = (await ur.json())?.login;
    } catch {
      return json(502, { error: "github" }, { "Set-Cookie": clear });
    }
    const name = typeof who === "string" ? who.toLowerCase() : "";
    if (!LOGIN_RE.test(name)) return json(400, { error: "oauth" }, { "Set-Cookie": clear });

    let blocked;
    try {
      blocked = await blockedLogins();
    } catch (e) {
      if (e instanceof ConfigError) return json(500, { error: "config" }, { "Set-Cookie": clear });
      return json(502, { error: "github" }, { "Set-Cookie": clear });
    }
    if (blocked.has(name)) return redirect("/?blocked=1", [clear, clearCookie(SESSION_COOKIE, SESSION_PATH)]);

    const exp = Math.floor(now().getTime() / 1000) + SESSION_MAX_AGE;
    return redirect(ret, [
      clear,
      setCookie(SESSION_COOKIE, signSession({ login: name, exp }, env.SESSION_SECRET), { maxAge: SESSION_MAX_AGE, path: SESSION_PATH }),
    ]);
  }

  const owner = () => String(env.OWNER_LOGIN || "").toLowerCase();
  const writeConfigOk = () => secretOk(env.SESSION_SECRET) && !missing(env, WRITE_ENV);
  const session = (request) => verifySession(readCookie(request, SESSION_COOKIE), env.SESSION_SECRET, now());

  async function githubCall(status, fn) {
    try {
      return json(status, await fn(github()));
    } catch (e) {
      if (e instanceof SubmitError) return json(e.status, e.details ? { error: e.code, details: e.details } : { error: e.code });
      if (e instanceof GitHubError) return json(502, { error: "github" });
      throw e;
    }
  }

  // Session, then same-origin JSON, then owner check, then the body.
  async function write(request, { ownerOnly = false, toChange }) {
    if (!writeConfigOk()) return json(500, { error: "config" });
    const s = session(request);
    if (!s) return json(401, { error: "signin" });
    const refused = requireSameOrigin(request, env.SITE_ORIGIN);
    if (refused) return refused;
    if (ownerOnly && s.login !== owner()) return json(403, { error: "owner-only" });
    let body;
    try {
      body = await request.json();
    } catch {
      return json(400, { error: "invalid", details: ["body must be JSON"] });
    }
    if (!isObj(body)) return json(400, { error: "invalid", details: ["body must be a JSON object"] });
    const change = toChange(body);
    if (!change) return json(400, { error: "invalid", details: ["unknown action"] });
    return githubCall(201, ({ gh, graphql }) => submit({
      gh, graphql, repo: env.DATA_REPO, base: env.DATA_BRANCH, login: s.login, owner: owner(),
      botLogin: env.BOT_LOGIN, now: now(), change,
    }));
  }

  // A read: no Origin check (browsers don't send Origin on same-origin GETs).
  function pending(request) {
    if (!writeConfigOk()) return json(500, { error: "config" });
    const s = session(request);
    if (!s) return json(401, { error: "signin" });
    return githubCall(200, ({ gh }) => pendingStatus({ gh, repo: env.DATA_REPO, login: s.login, botLogin: env.BOT_LOGIN }));
  }

  function me(request) {
    const s = verifySession(readCookie(request, SESSION_COOKIE), env.SESSION_SECRET, now());
    if (!s) return json(200, { login: null });
    return json(200, { login: s.login, isOwner: s.login === String(env.OWNER_LOGIN || "").toLowerCase() });
  }

  return {
    async fetch(request) {
      const url = new URL(request.url);
      const { pathname } = url;
      const m = request.method;
      const needsSecret = ["/api/auth/login", "/api/auth/callback", "/api/me"].includes(pathname);
      if (pathname === "/api/auth/callback" && m === "GET") return callback(request, url);
      if (needsSecret && (!secretOk(env.SESSION_SECRET) || (pathname === "/api/auth/login" && missing(env, LOGIN_ENV)))) {
        return json(500, { error: "config" });
      }

      if (pathname === "/api/auth/login" && m === "GET") return login(url);
      if (pathname === "/api/auth/logout" && m === "POST") {
        if (request.headers.get("origin") !== env.SITE_ORIGIN || !env.SITE_ORIGIN) return json(403, { error: "origin" });
        return new Response(null, {
          status: 204,
          headers: { "Set-Cookie": clearCookie(SESSION_COOKIE, SESSION_PATH), "Cache-Control": "no-store" },
        });
      }
      if (pathname === "/api/me" && m === "GET") return me(request);

      if (pathname === "/api/ratings" && m === "POST") return write(request, { toChange: CHANGES.rate });
      if (pathname === "/api/ratings/retract" && m === "POST") return write(request, { toChange: CHANGES.retract });
      if (pathname === "/api/ratings/pending" && m === "GET") return pending(request);
      if (pathname === "/api/weights" && m === "PUT") return write(request, { ownerOnly: true, toChange: CHANGES.weights });
      if (pathname === "/api/moderate" && m === "POST") return write(request, { ownerOnly: true, toChange: CHANGES.moderate });
      const can = /^\/api\/cans\/([^/]+)$/.exec(pathname);
      if (can && m === "PUT") {
        const id = decodeSegment(can[1]);
        return write(request, { ownerOnly: true, toChange: (b) => ({ type: "editCan", id, facts: b.facts }) });
      }
      return json(404, { error: "not-found" });
    },
  };
}

export default createHandler({ env: process.env, fetch: globalThis.fetch, now: () => new Date() });
