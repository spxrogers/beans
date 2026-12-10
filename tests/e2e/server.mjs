// Test server for the e2e checks: serves a built public/ dir statically and
// answers /api/* from an in-memory stub. Static responses carry the
// `headers` entries from vercel.json, so header problems (CSP) show up here.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsonl": "application/x-ndjson; charset=utf-8",
  ".svg": "image/svg+xml",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
};

// vercel.json `source` patterns, enough of path-to-regexp for what we use:
// literal paths, "(.*)" groups, ":name*" and ":name".
function sourceToRegExp(source) {
  let re = "";
  for (let i = 0; i < source.length; ) {
    const rest = source.slice(i);
    let m;
    if (rest.startsWith("(.*)")) { re += ".*"; i += 4; }
    else if ((m = /^:[A-Za-z_]\w*\*/.exec(rest))) { re += ".*"; i += m[0].length; }
    else if ((m = /^:[A-Za-z_]\w*/.exec(rest))) { re += "[^/]+"; i += m[0].length; }
    else { re += source[i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); i++; }
  }
  return new RegExp(`^${re}$`);
}

function loadVercelHeaders() {
  const cfg = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8"));
  return (cfg.headers ?? []).map((h) => ({ re: sourceToRegExp(h.source), headers: h.headers ?? [] }));
}

// The API stub. Set `me` to a login to sign in. POST/PUT bodies collect in
// `requests` (with the response sent). Writes answer like api/index.mjs: 201
// with a fake PR, and for ratings the server-stamped `entry`. Put
// {status, body, delay?} in `responses["METHOD /path"]` to answer a route
// differently (delay in ms), or {hang: true} to never answer it, and set `pendingStatus` for GET
// /api/ratings/pending; `pendingAsks` counts those GETs.
export function createApiStub({ owner = "spxrogers" } = {}) {
  let prNumber = 100;
  let lastTs = 0;
  // Whole seconds, strictly increasing, like submit()'s nextTs.
  const nextTs = () => {
    lastTs = Math.max(Math.floor(Date.now() / 1000) * 1000, lastTs + 1000);
    return new Date(lastTs).toISOString().replace(".000Z", "Z");
  };
  const slug = (c) => `${c?.brand ?? ""} ${c?.product ?? ""}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "can";
  const stub = {
    me: null,
    requests: [],
    responses: {},
    pendingStatus: { state: "pending" },
    pendingAsks: 0,
    reset() {
      stub.pendingAsks = 0;
      stub.me = null;
      stub.requests = [];
      stub.responses = {};
      stub.pendingStatus = { state: "pending" };
    },
    async handle(req, res, url) {
      const send = (status, body) => {
        res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify(body));
      };
      if (req.method === "GET" && url.pathname === "/api/me") {
        return send(200, stub.me ? { login: stub.me, isOwner: stub.me === owner } : { login: null });
      }
      if (req.method === "GET" && url.pathname === "/api/auth/login") {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        return res.end("stub sign-in");
      }
      if (req.method === "GET" && url.pathname === "/api/ratings/pending") {
        stub.pendingAsks++;
        return stub.me ? send(200, stub.pendingStatus) : send(401, { error: "signin" });
      }
      if (req.method === "POST" || req.method === "PUT") {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const text = Buffer.concat(chunks).toString("utf8");
        let body = text;
        try { body = JSON.parse(text); } catch { /* keep raw text */ }
        const key = `${req.method} ${url.pathname}`;
        const record = { method: req.method, path: url.pathname, body, origin: req.headers.origin ?? null };
        stub.requests.push(record);
        if (key === "POST /api/auth/logout") {
          stub.me = null;
          res.writeHead(204, { "Cache-Control": "no-store" });
          return res.end();
        }
        const canned = stub.responses[key];
        if (canned) {
          if (canned.hang) return;
          if (canned.delay) await new Promise((ok) => setTimeout(ok, canned.delay));
          record.response = canned.body;
          return send(canned.status, canned.body);
        }
        if (!stub.me) return send(401, { error: "signin" });
        prNumber++;
        const out = { pr: { number: prNumber, url: `https://github.com/example/beans/pull/${prNumber}` } };
        if (key === "POST /api/ratings" && body && typeof body === "object") {
          const can = typeof body.can === "string" ? body.can : slug(body.newCan);
          out.entry = { ts: nextTs(), can, s: body.s ?? {} };
          if (body.notes) out.entry.notes = body.notes;
          if (body.tasted) out.entry.tasted = body.tasted;
          if (body.newCan) out.canId = can;
        } else if (key === "POST /api/ratings/retract" && body && typeof body === "object") {
          out.entry = { ts: nextTs(), can: body.can, retract: true };
        }
        record.response = out;
        return send(201, out);
      }
      return send(404, { error: "not-found" });
    },
  };
  return stub;
}

export async function startServer({ publicDir, api = createApiStub() }) {
  const base = resolve(publicDir);
  const extraHeaders = loadVercelHeaders();

  async function serveStatic(req, res, url) {
    let path;
    try { path = decodeURIComponent(url.pathname); } catch { path = null; }
    if (path === null || path.includes("\0")) { res.writeHead(400); return res.end(); }
    if (path.endsWith("/")) path += "index.html";
    const file = resolve(base, "." + path);
    if (file !== base && !file.startsWith(base + sep)) { res.writeHead(403); return res.end(); }
    try {
      if (!(await stat(file)).isFile()) throw new Error("not a file");
      const body = await readFile(file);
      const headers = { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-cache" };
      for (const { re, headers: hs } of extraHeaders) {
        if (re.test(url.pathname)) for (const { key, value } of hs) headers[key] = value;
      }
      res.writeHead(200, headers);
      res.end(req.method === "HEAD" ? undefined : body);
    } catch {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("not found");
    }
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    // Full Chrome (not Playwright's headless shell) asks for /favicon.ico on its own. The
    // site has none, and that 404 would show up as a console error in the first check.
    if (url.pathname === "/favicon.ico") { res.writeHead(204); return res.end(); }
    const done = url.pathname.startsWith("/api/") ? api.handle(req, res, url) : serveStatic(req, res, url);
    Promise.resolve(done).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", ok);
  });
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    api,
    close: () => new Promise((ok) => { server.closeAllConnections?.(); server.close(() => ok()); }),
  };
}
