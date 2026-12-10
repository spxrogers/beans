import crypto from "node:crypto";

export const SESSION_COOKIE = "ri_session";
export const SESSION_MAX_AGE = 180 * 24 * 3600;
export const SESSION_PATH = "/";
export const STATE_COOKIE = "ri_state";
export const STATE_MAX_AGE = 600;
export const STATE_PATH = "/api/auth";

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const hmac = (data, secret) => crypto.createHmac("sha256", secret).update(data).digest();

function requireSecret(secret) {
  if (!secret || Buffer.byteLength(secret) < 32) throw new Error("session secret must be at least 32 bytes");
}

export function signSession({ login, exp }, secret) {
  requireSecret(secret);
  const body = b64u(JSON.stringify({ login, exp }));
  return `${body}.${b64u(hmac(body, secret))}`;
}

// now is a Date; exp is epoch seconds.
export function verifySession(value, secret, now) {
  requireSecret(secret);
  if (typeof value !== "string") return null;
  const parts = value.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  // Compare canonical encodings so padded / std-alphabet variants are rejected.
  const want = Buffer.from(b64u(hmac(body, secret)));
  const got = Buffer.from(sig);
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  let claims;
  try {
    claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!claims || typeof claims.login !== "string" || typeof claims.exp !== "number") return null;
  if (claims.exp <= now.getTime() / 1000) return null;
  return { login: claims.login };
}

// Accepts a Fetch Request or a Node-style { headers: { cookie } }.
export function readCookie(request, name) {
  const h = request?.headers;
  const header = (typeof h?.get === "function" ? h.get("cookie") : h?.cookie) || "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export function setCookie(name, value, { maxAge, path = "/", httpOnly = true, secure = true, sameSite = "Lax" } = {}) {
  for (const part of [name, value]) {
    if (typeof part !== "string" || !/^[\x21-\x7e]+$/.test(part) || /[;,]/.test(part)) {
      throw new Error("invalid cookie name or value");
    }
  }
  const attrs = [`${name}=${value}`, `Path=${path}`];
  if (maxAge !== undefined) attrs.push(`Max-Age=${maxAge}`);
  if (httpOnly) attrs.push("HttpOnly");
  if (secure) attrs.push("Secure");
  attrs.push(`SameSite=${sameSite}`);
  return attrs.join("; ");
}
