export function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

// For state-changing JSON endpoints: exact Origin match plus a JSON content type.
export function requireSameOrigin(request, siteOrigin) {
  if (!siteOrigin || request.headers.get("origin") !== siteOrigin) return json(403, { error: "origin" });
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
    return json(415, { error: "content-type" });
  }
  return null;
}
