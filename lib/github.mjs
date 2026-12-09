import crypto from "node:crypto";

const API = "https://api.github.com";
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export class GitHubError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "GitHubError";
    this.status = status;
  }
}

const b64u = (x) => Buffer.from(x).toString("base64url");

// Vercel env vars may carry literal "\n" instead of newlines.
const normalizePem = (pem) => pem.includes("\\n") ? pem.replace(/\\n/g, "\n") : pem;

export function appJwt(appId, privateKeyPem, now) {
  const t = Math.floor(now.getTime() / 1000);
  const head = b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64u(JSON.stringify({ iat: t - 60, exp: t + 540, iss: String(appId) }));
  const sig = crypto.createSign("RSA-SHA256").update(`${head}.${claims}`).sign(normalizePem(privateKeyPem));
  return `${head}.${claims}.${b64u(sig)}`;
}

export function createGitHub({ appId, privateKey, repo, fetch, now }) {
  let cached = null; // { token, expiresAt (ms) }

  async function raw(method, path, headers, body) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "refried-index",
        ...headers,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let json = null;
    if (res.status !== 204) {
      const text = await res.text();
      try { json = text ? JSON.parse(text) : null; } catch { json = { message: text }; }
    }
    if (res.status >= 400) throw new GitHubError(res.status, json?.message || `GitHub ${res.status}`);
    return { status: res.status, json };
  }

  async function token() {
    if (cached && cached.expiresAt - now().getTime() >= REFRESH_MARGIN_MS) return cached.token;
    const auth = { Authorization: `Bearer ${appJwt(appId, privateKey, now())}` };
    const inst = await raw("GET", `/repos/${repo}/installation`, auth);
    const tok = await raw("POST", `/app/installations/${inst.json.id}/access_tokens`, auth);
    cached = { token: tok.json.token, expiresAt: Date.parse(tok.json.expires_at) };
    return cached.token;
  }

  async function gh(method, path, body) {
    return raw(method, path, { Authorization: `Bearer ${await token()}` }, body);
  }

  async function graphql(query, variables) {
    const { json } = await gh("POST", "/graphql", { query, variables });
    if (json?.errors?.length) throw new GitHubError(200, json.errors.map((e) => e.message).join("; "));
    return json.data;
  }

  return { gh, graphql };
}
