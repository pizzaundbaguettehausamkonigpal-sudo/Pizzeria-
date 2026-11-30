// Grundbausteine: Konstanten, JSON/KV-Helfer, Zeit (Berlin), Formatierung
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.

export const H = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

export const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: H });

export const GUELTIG_MS = 16 * 3600 * 1000;        // Status "geöffnet/geschlossen" gilt höchstens 16 Stunden

export const ORDER_TTL_S = 30 * 24 * 3600;         // Bestellanfragen werden nach 30 Tagen automatisch gelöscht

export const ORDER_LIMIT = 5;                      // höchstens 5 Anfragen pro IP in 10 Minuten

export const OFFEN_VOR_BEGINN_STUNDEN = 4;         // der Laden öffnet so viele Stunden vor Veranstaltungsbeginn

// Lieferkosten nach Fahrstrecke (Google Routes API): bis 1 km / 3 km / 5 km / darüber
export const SHOP_ADDR = "Westparkstraße 102, 47803 Krefeld, Germany";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const str = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");

export const getJSON = (kv, key) => kv.get(key, { type: "json" });

export const setJSON = (kv, key, val, opts) => kv.put(key, JSON.stringify(val), opts);

export function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function shortHash(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("pizzeria:" + s));
  return [...new Uint8Array(d)].slice(0, 8).map((x) => x.toString(16).padStart(2, "0")).join("");
}

export const okMail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || ""));

// Statuswerte (tgstatus, mailstatus …) nur schreiben, wenn sich der Zustand ändert – spätestens alle 6 Stunden,
// damit die Zeitangabe aktuell bleibt. Spart KV-Schreibvorgänge (Cloudflare Free: 1.000 pro Tag, siehe docs/KOSTEN.md).
export async function putStatus(kv, key, val) {
  try {
    const old = await kv.get(key);
    const st = (x) => String(x || "").split(" ")[0];
    const ts = (x) => { const m = String(x || "").match(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/); return m ? Date.parse(m[0]) : 0; };
    if (old !== null && st(old) === st(val) && (!ts(val) || Date.now() - ts(old) < 6 * 3600000)) return false;
    await kv.put(key, val);
    return true;
  } catch (e) { return false; }
}

export const rndHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => x.toString(16).padStart(2, "0")).join("");

// ---------- Online-Zahlung (Stripe Checkout: Apple Pay, Karte u. a.) ----------
export const eurS = (n) => n.toFixed(2).replace(".", ",") + " €";

export function berlinNow() {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const get = (t) => p.find((x) => x.type === t).value;
  const dow = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[get("weekday")];
  return { dow, m: Number(get("hour")) * 60 + Number(get("minute")) };
}

// d = Schulzeit-Preise (Mo–Fr 07:00–14:30), e = Eventzeit-Preise (sonst)
export function autoMode() {
  const { dow, m } = berlinNow();
  return dow >= 1 && dow <= 5 && m >= 7 * 60 && m < 14 * 60 + 30 ? "d" : "e";
}

export const eurC = (c) => ((Number(c) || 0) / 100).toFixed(2).replace(".", ",") + " €";

// Erwarteter Betrag einer Bestellung in Cent (Warenwert + Liefergebühr + Aufstockung)
export const orderCents = (r) => Math.round(((r.total || 0) + (r.fee || 0) + (r.tip || 0)) * 100);

export const sha256Hex = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(s))))].map((x) => x.toString(16).padStart(2, "0")).join("");

// ---------- Eventtage der YAYLA Arena ----------
export const dec = (s) =>
  s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));

export const pad = (n) => String(n).padStart(2, "0");

export function tzOffsetMs(ts) {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(ts));
  const g = (t) => Number(p.find((x) => x.type === t).value);
  return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - ts;
}

export function berlinEpoch(date, hm) {
  const [y, mo, d] = date.split("-").map(Number), [h, mi] = hm.split(":").map(Number);
  const base = Date.UTC(y, mo - 1, d, h, mi);
  let ts = base - tzOffsetMs(base);
  ts = base - tzOffsetMs(ts);
  return ts;
}

export const berlinDate = (ts) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date(ts));

export function nextMorning(now) {
  let t = berlinEpoch(berlinDate(now), "06:00");
  if (t <= now) t = berlinEpoch(berlinDate(now + 86400000), "06:00");
  return t;
}

export const ymOf = (ts) => berlinDate(ts).slice(0, 7);
