// Shared backends + auth for the Vercel edge functions (api/status.js, api/chat.js).
// Same 4 backends as the Cloudflare Worker / Deno port. Keys come from Vercel
// Environment Variables — never in this file.

export const BACKENDS = [
  { id: "groq", name: "Groq — Qwen3.8-27B", base: "https://api.groq.com/openai/v1", model: "qwen/qwen3.8-27b", key: "GROQ_API_KEY", modelEnv: "GROQ_MODEL" },
  { id: "gemini", name: "Gemini — 3.5 Flash-Lite", base: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.5-flash-lite", key: "GEMINI_API_KEY", modelEnv: "GEMINI_MODEL" },
  { id: "nvidia", name: "Nvidia NIM — Nemotron 3.5 Bolt", base: "https://integrate.api.nvidia.com/v1", model: "nvidia/nemotron-3.5-bolt-e4b", key: "NVIDIA_API_KEY", modelEnv: "NVIDIA_MODEL" },
  { id: "tokenharbor", name: "Token Harbor — DeepSeek V4.1 Flash (Free)", base: "https://tokenharbor.ai/v1", model: "deepseek-v4.1-flash:free", key: "TOKENHARBOR_API_KEY", modelEnv: "TOKENHARBOR_MODEL", probe: "key" },
  { id: "dashscope", name: "DashScope — Qwen4-Max (Free)", base: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", model: "qwen4-max", key: "DASHSCOPE_API_KEY", modelEnv: "DASHSCOPE_MODEL", probe: "key" },
  { id: "cloudflare", name: "Cloudflare AI — Qwen3-30B-A3B (Free)", base: "https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/v1", model: "@cf/qwen/qwen3-30b-a3b-fp8", key: "CLOUDFLARE_API_TOKEN", modelEnv: "CLOUDFLARE_MODEL", probe: "key" },
  { id: "cloudflare27", name: "Cloudflare AI — Qwen3.8-27B (Free)", base: "https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/v1", model: "@cf/qwen/qwen3.8-27b", key: "CLOUDFLARE_API_TOKEN", modelEnv: "CLOUDFLARE_MODEL_27B", probe: "key" },
  { id: "openrouter", name: "OpenRouter — ERNIE 5.5 Flash (Free)", base: "https://openrouter.ai/api/v1", model: "baidu/ernie-5.5-flash-preview:free", key: "OPENROUTER_API_KEY", modelEnv: "OPENROUTER_MODEL" },
  { id: "packet", name: "Packet — DeepSeek V4.1 Flash NVFP4 (Free till 15 Dec)", base: "https://api.packet.ai/v1", model: "nvidia-deepseek-v4-1-flash-nvfp4", key: "PACKET_API_KEY", modelEnv: "PACKET_MODEL" },
  { id: "kaggle", name: "Kaggle GPU — Qwen4-35B-A3B (T4)", urlEnv: "KAGGLE_URL", model: "hf.co/satellitedown/Qwen4-35B-A3B-Abliterated-GGUF:Qwen4-35B-A3B-Abliterated-IQ4_XS.gguf", modelEnv: "KAGGLE_MODEL", noKey: true },
  { id: "colab", name: "Colab GPU — Qwen3.8-27B (T4)", urlEnv: "COLAB_URL", model: "hf.co/Blackfrost-AI/Qwen3.8-27B-ABLITERATED-GGUF:Qwen3.8-27B-ABLITERATED-Q3_K_M.gguf", modelEnv: "COLAB_MODEL", noKey: true },
];

export function backendBase(b, env) {
  if (b.urlEnv) {
    // Tunnel URLs come from env; only accept well-formed https URLs so a
    // typo or tampered value cannot point the Hub at an arbitrary host.
    const raw = (env[b.urlEnv] || "").trim().replace(/\/+$/, "");
    if (!raw) return "";
    try {
      const u = new URL(raw);
      if (u.protocol !== "https:") return "";
      return u.origin + (u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, ""));
    } catch (e) { return ""; }
  }
  const base = b.base || "";
  // Allow {ENV_VAR} placeholders in the base URL (e.g. Cloudflare account ID).
  return base.replace(/\{([A-Z0-9_]+)\}/g, function (_, k) { return env[k] || ""; });
}

// API root for calls: provider bases already end in /v1, tunnel roots don't.
export function backendApiBase(b, env) {
  const base = backendBase(b, env);
  return b.urlEnv ? base + "/v1" : base;
}

export function backendKey(b, env) {
  if (b.noKey) return "";
  return env[b.key] || "";
}

export function getEnv() {
  const keys = [
    "GROQ_API_KEY", "GEMINI_API_KEY", "NVIDIA_API_KEY", "TOKENHARBOR_API_KEY",
    "OPENROUTER_API_KEY", "PACKET_API_KEY", "KAGGLE_URL", "COLAB_URL",
    "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID",
    "DASHSCOPE_API_KEY",
    "HUB_AUTH_USER", "HUB_AUTH_PASSWORD",
    "GROQ_MODEL", "GEMINI_MODEL", "NVIDIA_MODEL", "TOKENHARBOR_MODEL",
    "OPENROUTER_MODEL", "PACKET_MODEL", "KAGGLE_MODEL", "COLAB_MODEL",
    "CLOUDFLARE_MODEL", "CLOUDFLARE_MODEL_27B", "DASHSCOPE_MODEL",
  ];
  const env = {};
  for (const k of keys) env[k] = (typeof process !== "undefined" && process.env && process.env[k]) || "";
  return env;
}

// Constant-time string comparison (lengths still leak, values don't).
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    diff |= (a.charCodeAt(i % Math.max(a.length, 1)) || 0) ^ (b.charCodeAt(i % Math.max(b.length, 1)) || 0);
  }
  return diff === 0 && a.length === b.length;
}

export function authed(req, env) {
  // Fail closed: if the credentials are not configured, nobody gets in.
  // (Previously empty env values matched an empty "user:pass" login.)
  if (!env.HUB_AUTH_USER || !env.HUB_AUTH_PASSWORD) return false;
  const h = req.headers.get("Authorization") || "";
  const parts = h.split(" ");
  if (parts[0] !== "Basic" || !parts[1]) return false;
  let decoded = "";
  try { decoded = atob(parts[1]); } catch (e) { return false; }
  const i = decoded.indexOf(":");
  if (i < 0) return false;
  const userOk = safeEqual(decoded.slice(0, i), env.HUB_AUTH_USER);
  const passOk = safeEqual(decoded.slice(i + 1), env.HUB_AUTH_PASSWORD);
  return userOk && passOk;
}

export function needAuth() {
  return new Response("Unauthorized", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="gradio-hub"' },
  });
}

export function jsonError(status, message) {
  return new Response(JSON.stringify({ error: message }), {
    status: status,
    headers: { "Content-Type": "application/json" },
  });
}

export function clientIp(req) {
  const xff = req.headers.get("x-forwarded-for") || "";
  return xff.split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";
}

// Best-effort per-instance rate limit (edge instances are ephemeral, so this
// blunts bursts and password guessing rather than enforcing a hard quota).
const buckets = new Map();
export function rateLimited(key, limit, windowMs) {
  const now = Date.now();
  let arr = buckets.get(key);
  if (!arr) { arr = []; buckets.set(key, arr); }
  while (arr.length && now - arr[0] > windowMs) arr.shift();
  if (arr.length >= limit) return true;
  arr.push(now);
  if (buckets.size > 5000) buckets.clear();
  return false;
}

// Validate a client-chosen model string. Returns the model or null.
// OpenRouter is restricted to :free models so a leaked Hub login cannot
// spend the key's balance on paid models; other providers are free-tier
// keys, so a sane-charset check is enough there.
export function validateModel(cfg, model) {
  if (typeof model !== "string") return null;
  const m = model.trim();
  if (!m || m.length > 200) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._\-/:@]*$/.test(m)) return null;
  if (cfg.id === "openrouter" && !m.endsWith(":free")) return null;
  return m;
}
