// Cloudflare Worker: returns the Site Office plug's live power reading.
// It keeps your Tuya secret on Cloudflare's server, so the public dashboard never sees it.
//
// Settings (Cloudflare > your worker > Settings > Variables and Secrets):
//   TUYA_ACCESS_ID      (secret)  Access ID from the Tuya IoT Platform
//   TUYA_ACCESS_SECRET  (secret)  Access Secret from the Tuya IoT Platform
//   TUYA_REGION         (text)    eu, us, ue, we, sg or in
//   DEVICES             (text)    plugs as  Site Office=ID;Kitchen=ID

const HOSTS = {
  us: "openapi.tuyaus.com", az: "openapi.tuyaus.com",
  ue: "openapi-ueaz.tuyaus.com",
  eu: "openapi.tuyaeu.com",
  we: "openapi-weaz.tuyaeu.com",
  in: "openapi.tuyain.com",
  sg: "openapi-sg.iotbing.com",
  cn: "openapi.tuyacn.com",
};
const ALLOWED_ORIGIN = "https://soulfire1.github.io";

let token = null, tokenExpiry = 0;
const scales = {};

const enc = new TextEncoder();
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
async function sha256(s) { return hex(await crypto.subtle.digest("SHA-256", enc.encode(s))); }
async function hmac(key, s) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, enc.encode(s))).toUpperCase();
}

async function tuya(env, path, useToken = true) {
  const host = HOSTS[(env.TUYA_REGION || "us").toLowerCase()] || HOSTS.us;
  const t = Date.now().toString();
  const stringToSign = ["GET", await sha256(""), "", path].join("\n");
  const signStr = env.TUYA_ACCESS_ID + (useToken ? token : "") + t + stringToSign;
  const headers = {
    client_id: env.TUYA_ACCESS_ID,
    sign: await hmac(env.TUYA_ACCESS_SECRET, signStr),
    t, sign_method: "HMAC-SHA256",
  };
  if (useToken) headers.access_token = token;
  const r = await fetch("https://" + host + path, { headers });
  const j = await r.json();
  if (!j.success) throw new Error(`${j.code}: ${j.msg}`);
  return j.result;
}

async function ensureToken(env) {
  if (token && Date.now() < tokenExpiry) return;
  const r = await tuya(env, "/v1.0/token?grant_type=1", false);
  token = r.access_token;
  tokenExpiry = Date.now() + (r.expire_time - 120) * 1000;
}

async function readPlug(env, id) {
  if (!scales[id]) {
    scales[id] = {};
    try {
      const spec = await tuya(env, `/v1.0/devices/${id}/specifications`);
      for (const s of spec.status || []) scales[id][s.code] = (JSON.parse(s.values || "{}").scale) || 0;
    } catch (e) {}
  }
  const sc = scales[id];
  const status = await tuya(env, `/v1.0/devices/${id}/status`);
  const val = code => {
    const s = status.find(x => x.code === code);
    if (!s) return null;
    const scale = code in sc ? sc[code] : ({ cur_power: 1, cur_voltage: 1 }[code] || 0);
    return s.value / Math.pow(10, scale);
  };
  const sw = status.find(x => x.code === "switch_1" || x.code === "switch");
  return { ok: true, power_w: val("cur_power"), current_ma: val("cur_current"), voltage_v: val("cur_voltage"), on: sw ? !!sw.value : null };
}

function plugList(env) {
  // DEVICES = "Site Office=id1;Kitchen=id2"  (falls back to the old single DEVICE_ID)
  const raw = (env.DEVICES || (env.DEVICE_ID ? "Site Office=" + env.DEVICE_ID : "")).trim();
  return raw.split(";").filter(p => p.includes("=")).map(p => p.split("=").map(x => x.trim()));
}

export default {
  async fetch(request, env) {
    const cors = {
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
    };
    try {
      await ensureToken(env);
      const plugs = {};
      const only = new URL(request.url).searchParams.get("plug");   // ?plug=Kitchen reads just that one
      for (const [name, id] of plugList(env).filter(([n]) => !only || n === only)) {
        try { plugs[name] = await readPlug(env, id); }
        catch (e) { plugs[name] = { ok: false, error: String(e.message || e) }; }
      }
      const total = Object.values(plugs).reduce((a, p) => a + (p.ok ? (p.power_w || 0) : 0), 0);
      return new Response(JSON.stringify({ ok: true, total_w: total, plugs, at: new Date().toISOString() }), { headers: cors });
    } catch (e) {
      token = null;
      return new Response(JSON.stringify({ ok: false, error: String(e.message || e) }), { status: 502, headers: cors });
    }
  },
};
