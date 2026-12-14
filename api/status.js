import { BACKENDS, getEnv, authed, needAuth, backendBase, backendKey, backendApiBase, jsonError, clientIp, rateLimited } from "./_backends.js";

export const config = { runtime: "edge" };

// Short per-instance cache so refresh bursts don't fan out to every provider.
let cache = { at: 0, body: "" };
const CACHE_MS = 15000;

async function probeBackend(b, env) {
  const def = env[b.modelEnv] || b.model;
  const base = backendBase(b, env);
  if (b.urlEnv && !base) return { name: b.name, ok: false, reason: "no session", models: [def] };
  const key = backendKey(b, env);
  if (!b.noKey && !key) return { name: b.name, ok: false, reason: "no key", models: [def] };
  let models = [def];
  let probed = false;
  let httpStatus = 0;
  try {
    const r = await fetch(backendApiBase(b, env) + "/models", {
      headers: key ? { "Authorization": "Bearer " + key } : {},
      signal: AbortSignal.timeout(5000),
    });
    httpStatus = r.status;
    if (r.ok) {
      probed = true;
      const j = await r.json();
      let data = j.data || [];
      // OpenRouter lists paid models too: keep only the free ones (price 0).
      if (b.id === "openrouter") {
        data = data.filter(function (m) { return m.pricing && m.pricing.prompt === "0" && m.pricing.completion === "0"; });
      }
      const ids = data.map(function (m) { return m.id; }).filter(Boolean);
      if (ids.length) models = [def].concat(ids.filter(function (id) { return id !== def; })).slice(0, 60);
    }
  } catch (e) { /* timeout / network: probed stays false */ }
  if (b.probe === "key") {
    // These providers may not support /models; a set key means "configured",
    // and we say so honestly instead of claiming verified health.
    return { name: b.name, ok: true, reason: probed ? "" : "key set (not verified)", models: models };
  }
  return {
    name: b.name,
    ok: probed,
    reason: probed ? "" : (httpStatus ? ("HTTP " + httpStatus) : "timeout"),
    models: models,
  };
}

export default async function handler(req) {
  const env = getEnv();
  const ip = clientIp(req);
  if (!authed(req, env)) {
    if (rateLimited("auth:" + ip, 10, 60000)) return jsonError(429, "too many attempts");
    return needAuth();
  }
  if (rateLimited("status:" + ip, 60, 60000)) return jsonError(429, "rate limited");
  const now = Date.now();
  if (cache.body && now - cache.at < CACHE_MS) {
    return new Response(cache.body, {
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  const results = await Promise.all(BACKENDS.map(function (b) { return probeBackend(b, env); }));
  const out = {};
  BACKENDS.forEach(function (b, i) { out[b.id] = results[i]; });
  const body = JSON.stringify(out);
  cache = { at: now, body: body };
  return new Response(body, {
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}
