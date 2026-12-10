import crypto from "node:crypto";

const API = "https://api.github.com";
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export class GitHubError extends Error {
  constructor(status, message, json = null) {
    super(message);
    this.json = json;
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
  let inflight = null; // promise of the token being minted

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
    let text = "";
    if (res.status !== 204) {
      text = await res.text();
      try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    }
    if (res.status >= 400) throw new GitHubError(res.status, json?.message || text || `GitHub ${res.status}`, json);
    return { status: res.status, json };
  }

  async function mint() {
    const auth = { Authorization: `Bearer ${appJwt(appId, privateKey, now())}` };
    const inst = await raw("GET", `/repos/${repo}/installation`, auth);
    const tok = await raw("POST", `/app/installations/${inst.json.id}/access_tokens`, auth);
    cached = { token: tok.json.token, expiresAt: Date.parse(tok.json.expires_at) };
    return cached.token;
  }

  function token() {
    if (cached && cached.expiresAt - now().getTime() >= REFRESH_MARGIN_MS) return Promise.resolve(cached.token);
    inflight ??= mint().finally(() => { inflight = null; });
    return inflight;
  }

  async function gh(method, path, body) {
    const t = await token();
    try {
      return await raw(method, path, { Authorization: `Bearer ${t}` }, body);
    } catch (e) {
      if (e instanceof GitHubError && e.status === 401) cached = null;
      throw e;
    }
  }

  async function graphql(query, variables) {
    const { json } = await gh("POST", "/graphql", { query, variables });
    if (json?.errors?.length) throw new GitHubError(200, json.errors.map((e) => e.message).join("; "));
    return json.data;
  }

  return { gh, graphql };
}
