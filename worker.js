// Cloudflare Worker for the Peach site energy tracker.
// It keeps your Tuya secret on Cloudflare's server, so the public dashboard never sees it.
//
//   GET  /            live power for every plug (no PIN)
//   GET  /schedules   the on/off schedule set on each plug in Tuya (no PIN)
//   POST /schedule    set or clear a plug's schedule   {plug, on, from, to, days}   needs X-Pin
//   POST /switch      turn a plug on or off now        {plug, on}                   needs X-Pin
//
// Settings (Cloudflare > your worker > Settings > Variables and Secrets):
//   TUYA_ACCESS_ID      (secret)  Access ID from the Tuya IoT Platform
//   TUYA_ACCESS_SECRET  (secret)  Access Secret from the Tuya IoT Platform
//   TUYA_REGION         (text)    eu, us, ue, we, sg or in
//   DEVICES             (text)    plugs as  Site Office=ID;Kitchen=ID
//   CONTROL_PIN         (secret)  PIN needed to change schedules or switch plugs (6+ digits)
//   TIMEZONE            (text)    optional, defaults to Australia/Melbourne

const HOSTS = {
  us: "openapi.tuyaus.com", az: "openapi.tuyaus.com",
  ue: "openapi-ueaz.tuyaus.com",
  eu: "openapi.tuyaeu.com",
  we: "openapi-weaz.tuyaeu.com",
  in: "openapi.tuyain.com",
  sg: "openapi-sg.iotbing.com",
  cn: "openapi.tuyacn.com",
};
// also allows the team site, e.g. https://innovator.<subdomain>.workers.dev
const okOrigin = o => !!o && (ORIGINS.includes(o) || /^https:\/\/innovator\.[a-z0-9-]+\.workers\.dev$/.test(o));
const ORIGINS = ["https://peach.construction", "https://www.peach.construction", "https://peach-innovator.pages.dev", "https://soulfire1.github.io"];
const CATEGORY = "peach_sched";

let token = null, tokenExpiry = 0;
const scales = {};

const enc = new TextEncoder();
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
async function sha256(s) { return hex(await crypto.subtle.digest("SHA-256", enc.encode(s))); }
async function hmac(key, s) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, enc.encode(s))).toUpperCase();
}

async function tuya(env, path, { method = "GET", body = null, useToken = true } = {}) {
  const host = HOSTS[(env.TUYA_REGION || "us").toLowerCase()] || HOSTS.us;
  const t = Date.now().toString();
  const payload = body ? JSON.stringify(body) : "";
  const stringToSign = [method, await sha256(payload), "", path].join("\n");
  const signStr = env.TUYA_ACCESS_ID + (useToken ? token : "") + t + stringToSign;
  const headers = {
    client_id: env.TUYA_ACCESS_ID,
    sign: await hmac(env.TUYA_ACCESS_SECRET, signStr),
    t, sign_method: "HMAC-SHA256",
  };
  if (useToken) headers.access_token = token;
  if (body) headers["Content-Type"] = "application/json";
  const r = await fetch("https://" + host + path, { method, headers, body: payload || undefined });
  const j = await r.json();
  if (!j.success) throw new Error(`Tuya ${j.code}: ${j.msg}`);
  return j.result;
}

async function ensureToken(env) {
  if (token && Date.now() < tokenExpiry) return;
  const r = await tuya(env, "/v1.0/token?grant_type=1", { useToken: false });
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
  return { ok: true, power_w: val("cur_power"), current_ma: val("cur_current"), voltage_v: val("cur_voltage"), on: sw ? !!sw.value : null, sw: sw ? sw.code : "switch_1" };
}

function plugList(env) {
  // DEVICES = "Site Office=id1;Kitchen=id2"  (falls back to the old single DEVICE_ID)
  const raw = (env.DEVICES || (env.DEVICE_ID ? "Site Office=" + env.DEVICE_ID : "")).trim();
  return raw.split(";").filter(p => p.includes("=")).map(p => p.split("=").map(x => x.trim()));
}
const plugId = (env, name) => (plugList(env).find(([n]) => n === name) || [])[1];

// ---- schedules: two Tuya cloud timers per plug (on + off), tagged with our own category ----
// Dashboard days are 0=Mon ... 6=Sun. Tuya "loops" is 7 digits starting with Sunday.
const toLoops = days => [6, 0, 1, 2, 3, 4, 5].map(d => (days.includes(d) ? "1" : "0")).join("");
const fromLoops = l => [1, 2, 3, 4, 5, 6, 0].map((c, i) => (l[c] === "1" ? i : -1)).filter(i => i >= 0);
const today = tz => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()).replace(/-/g, "");
const listTimers = async (env, id) => {
  const r = await tuya(env, `/v2.0/cloud/timer/device/${id}?category=${CATEGORY}`);
  return Array.isArray(r) ? r : (r && (r.list || r.timers)) || [];
};

async function getSchedule(env, id) {
  const ts = (await listTimers(env, id)).filter(t => !t.category || t.category === CATEGORY);
  const val = t => (t.functions || []).some(f => f.value === true || f.value === "true");
  const on = ts.find(val), off = ts.find(t => !val(t));
  if (!on || !off) return { on: false, from: "06:30", to: "17:30", days: [0, 1, 2, 3, 4] };
  return { on: on.enable !== false, from: on.time, to: off.time, days: fromLoops(on.loops || "0000000") };
}

async function setSchedule(env, id, s, sw) {
  const old = await listTimers(env, id);
  const ids = old.filter(t => !t.category || t.category === CATEGORY).map(t => t.timer_id || t.time_id || t.id).filter(Boolean);
  if (ids.length) await tuya(env, `/v2.0/cloud/timer/device/${id}/batch?timer_ids=${ids.join(",")}`, { method: "DELETE" });
  if (!s.on) return;
  const tz = env.TIMEZONE || "Australia/Melbourne", loops = toLoops(s.days || []), date = today(tz);
  for (const [alias, time, value] of [["Peach on", s.from, true], ["Peach off", s.to, false]]) {
    await tuya(env, `/v2.0/cloud/timer/device/${id}`, {
      method: "POST",
      body: { alias_name: alias, category: CATEGORY, time, timezone_id: tz, date, loops, functions: [{ code: sw, value }] },
    });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = {
      "Access-Control-Allow-Origin": okOrigin(request.headers.get("Origin")) ? request.headers.get("Origin") : ORIGINS[0],
      "Vary": "Origin",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Pin",
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
    };
    const send = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: cors });
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });

    try {
      await ensureToken(env);

      if (url.pathname === "/schedules") {
        const schedules = {};
        for (const [name, id] of plugList(env)) {
          try { schedules[name] = await getSchedule(env, id); } catch (e) { schedules[name] = { error: String(e.message || e) }; }
        }
        return send({ ok: true, schedules });
      }

      if (request.method === "POST" && (url.pathname === "/schedule" || url.pathname === "/switch")) {
        if (!env.CONTROL_PIN) return send({ ok: false, error: "plug control isn't set up yet (no CONTROL_PIN)" }, 403);
        if ((request.headers.get("X-Pin") || "") !== env.CONTROL_PIN) {
          await new Promise(r => setTimeout(r, 800));           // slows down guessing
          return send({ ok: false, error: "wrong PIN" }, 401);
        }
        const b = await request.json();
        const id = plugId(env, b.plug);
        if (!id) return send({ ok: false, error: "unknown plug " + b.plug }, 400);
        const sw = (await readPlug(env, id)).sw;
        if (url.pathname === "/switch") {
          await tuya(env, `/v1.0/iot-03/devices/${id}/commands`, { method: "POST", body: { commands: [{ code: sw, value: !!b.on }] } });
          return send({ ok: true, plug: b.plug, on: !!b.on });
        }
        const days = (b.days || []).map(Number).filter(d => d >= 0 && d <= 6);
        const hhmm = v => (/^\d{2}:\d{2}$/.test(v || "") ? v : null);
        if (b.on && (!hhmm(b.from) || !hhmm(b.to) || !days.length)) return send({ ok: false, error: "pick days and on/off times" }, 400);
        await setSchedule(env, id, { on: !!b.on, from: b.from, to: b.to, days }, sw);
        return send({ ok: true, plug: b.plug, schedule: await getSchedule(env, id) });
      }

      // default: live readings
      const plugs = {};
      const only = url.searchParams.get("plug");   // ?plug=Kitchen reads just that one
      for (const [name, id] of plugList(env).filter(([n]) => !only || n === only)) {
        try { const p = await readPlug(env, id); delete p.sw; plugs[name] = p; }
        catch (e) { plugs[name] = { ok: false, error: String(e.message || e) }; }
      }
      const total = Object.values(plugs).reduce((a, p) => a + (p.ok ? (p.power_w || 0) : 0), 0);
      return send({ ok: true, total_w: total, plugs, at: new Date().toISOString() });
    } catch (e) {
      token = null;
      return send({ ok: false, error: String(e.message || e) }, 502);
    }
  },
};
