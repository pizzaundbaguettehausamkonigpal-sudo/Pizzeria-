// Öffnungszeiten, Wunschzeit/Vorbestellung
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { berlinDate, berlinEpoch, berlinNow, getJSON } from "./basis.js";

// Wunschzeit: leer (= so schnell wie möglich, nur heute) oder "HH:MM" an einem Tag bis 7 Tage im Voraus (Vorbestellung),
// jeweils innerhalb der Öffnungszeiten (regulär Mo–Fr 07:30–15:30, an Eventtagen ab Öffnung). Gleiche Regeln wie die Seite.
export async function checkWish(env, t, date) {
  t = String(t || "").trim();
  date = String(date || "").trim();
  const now = Date.now(), bn = berlinNow(), today = berlinDate(now);
  if (!date) date = today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "time" };
  const days = Math.round((Date.parse(date + "T12:00:00Z") - Date.parse(today + "T12:00:00Z")) / 86400000);
  if (!(days >= 0 && days <= 7)) return { error: "time" };
  if (!t) return days === 0 ? { ok: true, time: "", date: "" } : { error: "time" };
  const m = t.match(/^(\d{1,2}):(\d{2})$/);
  if (!m || Number(m[2]) > 59) return { error: "time" };
  const tm = Number(m[1]) * 60 + Number(m[2]);
  if (tm >= 1440) return { error: "time" };
  const win = [];
  if (days === 0) {
    if (tm < bn.m - 5) return { error: "time" };
    const st = await getJSON(env.DATA, "status");
    if (st && st.state && st.expires > now) { if (st.state === "closed") return { error: "time" }; win.push([0, 1440]); }
  }
  const dow = new Date(date + "T12:00:00Z").getUTCDay();
  if (dow >= 1 && dow <= 5) win.push([REG_OPEN_M, REG_CLOSE_M]);
  const evs = await eventsList(env);
  for (const e of evs) if (e.date === date && /^\d{1,2}:\d{2}$/.test(e.open || "")) { const [h, mi] = e.open.split(":").map(Number); win.push([h * 60 + mi, 1440]); }
  if (!win.some((x) => tm >= x[0] && tm < x[1])) return { error: "time" };
  return { ok: true, time: m[1].padStart(2, "0") + ":" + m[2], date: days === 0 ? "" : date };
}

// Reguläre Öffnungszeit Mo–Fr 07:30–15:30 (Minuten ab Mitternacht, Europe/Berlin) – gleiche Werte wie HOURS in index.html
export const REG_OPEN_M = 450, REG_CLOSE_M = 930;

// Eventtermine aus KV, ersatzweise aus public/events.json
export async function eventsList(env) {
  let evs = ((await getJSON(env.DATA, "events")) || {}).events || [];
  if (!evs.length) { try { evs = (await (await env.ASSETS.fetch(new URL("/events.json", "https://pizzeria-koenigspalast.de"))).json()).events || []; } catch (e) { evs = []; } }
  return evs;
}

// Ist der Laden JETZT geöffnet? Maßgeblich für Sofortbestellungen (ohne Wunschzeit).
// Gleiche Regeln wie computeStatus() in index.html:
// 1. Ein gültiger Status von Hand (Website-PIN, Telegram, Rückfrage „Habt ihr noch geöffnet?“) entscheidet allein.
// 2. Sonst: Mo–Fr 07:30–15:30, an Eventtagen ab Öffnung (4 Std. vor Beginn) bis Mitternacht und nach einem Eventtag bis 04:00.
//    Wann an Eventabenden wirklich geschlossen wird, setzt die stündliche Rückfrage im Bot als Status von Hand.
export async function openNow(env) {
  const now = Date.now();
  const st = await getJSON(env.DATA, "status");
  if (st && (st.state === "open" || st.state === "closed") && st.expires > now) return st.state === "open";
  const bn = berlinNow();
  if (bn.dow >= 1 && bn.dow <= 5 && bn.m >= REG_OPEN_M && bn.m < REG_CLOSE_M) return true;
  const evs = await eventsList(env), today = berlinDate(now), yest = berlinDate(berlinEpoch(today, "12:00") - 86400000);
  const minOf = (hm) => { const [h, mi] = String(hm).split(":").map(Number); return h * 60 + mi; };
  if (evs.some((e) => e.date === today && /^\d{1,2}:\d{2}$/.test(e.open || "") && bn.m >= minOf(e.open))) return true;
  if (bn.m < 240 && evs.some((e) => e.date === yest)) return true;
  return false;
}

// "Sa., 29.11., 18:30 Uhr" bzw. "18:30 Uhr"
export const wishStr = (r) => (r && r.time ? (r.date ? new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "UTC" }).format(new Date(r.date + "T12:00:00Z")) + ", " : "") + String(r.time).replace(/\s*uhr$/i, "") + " Uhr" : "");
