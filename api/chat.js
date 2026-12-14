import { BACKENDS, getEnv, authed, needAuth, backendBase, backendKey, backendApiBase, jsonError, clientIp, rateLimited, validateModel } from "./_backends.js";

export const config = { runtime: "edge" };

const MAX_MESSAGES = 50;
const MAX_MESSAGE_CHARS = 12000;
const MAX_TOTAL_CHARS = 60000;
const ROLES = { system: true, user: true, assistant: true };

function validMessages(msgs) {
  if (!Array.isArray(msgs) || msgs.length === 0 || msgs.length > MAX_MESSAGES) return null;
  let total = 0;
  const out = [];
  for (const m of msgs) {
    if (!m || typeof m !== "object") return null;
    if (!ROLES[m.role]) return null;
    if (typeof m.content !== "string" || m.content.length > MAX_MESSAGE_CHARS) return null;
    total += m.content.length;
    if (total > MAX_TOTAL_CHARS) return null;
    out.push({ role: m.role, content: m.content });
  }
  return out;
}

export default async function handler(req) {
  const env = getEnv();
  const ip = clientIp(req);
  if (!authed(req, env)) {
    // Slow down credential guessing per source IP.
    if (rateLimited("auth:" + ip, 10, 60000)) return jsonError(429, "too many attempts");
    return needAuth();
  }
  if (req.method !== "POST") return jsonError(405, "method not allowed");
  // CSRF guard: a cross-site form cannot send application/json without a
  // CORS preflight, and a present Origin must match our own host.
  const ctype = (req.headers.get("Content-Type") || "").toLowerCase();
  if (ctype.indexOf("application/json") !== 0) return jsonError(415, "expected application/json");
  const origin = req.headers.get("Origin");
  if (origin) {
    let originHost = "";
    try { originHost = new URL(origin).host; } catch (e) { return jsonError(403, "bad origin"); }
    if (originHost !== (req.headers.get("Host") || "")) return jsonError(403, "bad origin");
  }
  if (rateLimited("chat:" + ip, 30, 60000)) return jsonError(429, "rate limited");
  let body;
  try { body = await req.json(); } catch (e) { return jsonError(400, "bad json"); }
  const cfg = BACKENDS.find(function (b) { return b.id === body.backend; });
  if (!cfg) return jsonError(400, "unknown backend");
  const messages = validMessages(body.messages);
  if (!messages) return jsonError(400, "invalid messages");
  const base = backendBase(cfg, env);
  if (cfg.urlEnv && !base) return jsonError(400, "session not running");
  const key = backendKey(cfg, env);
  if (!cfg.noKey && !key) return jsonError(400, "backend not configured");
  let model = env[cfg.modelEnv] || cfg.model;
  if (typeof body.model === "string" && body.model.trim()) {
    model = validateModel(cfg, body.model);
    if (!model) return jsonError(400, "model not allowed");
  }
  const headers = { "Content-Type": "application/json" };
  if (key) headers["Authorization"] = "Bearer " + key;
  const payload = {
    model: model,
    messages: messages,
    temperature: 0.7,
    max_tokens: 800,
    stream: true,
  };
  // Ollama (kaggle/colab tunnels) unloads the model after 5 min idle by default;
  // a cold 29GB load takes ~50s and the tunnel cuts the reply first. Keep it loaded 24h.
  if (cfg.urlEnv) payload.keep_alive = "24h";
  let upstream;
  try {
    upstream = await fetch(backendApiBase(cfg, env) + "/chat/completions", {
      method: "POST",
      headers: headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(55000),
    });
  } catch (e) {
    console.error("chat upstream fetch failed", cfg.id, String(e && e.message || e));
    return jsonError(502, "backend unreachable");
  }
  if (!upstream.ok) {
    // Log provider detail server-side only; never echo it to the client
    // (it can carry quota/key details).
    const text = await upstream.text().catch(function () { return ""; });
    console.error("chat upstream error", cfg.id, upstream.status, text.slice(0, 500));
    return jsonError(upstream.status >= 500 ? 502 : upstream.status, "backend error");
  }
  return new Response(upstream.body, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "Connection": "keep-alive" },
  });
}
