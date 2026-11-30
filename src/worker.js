// Cloudflare Worker: Status, Preisumschaltung, Preise des Inhabers und Bestellanfragen (Workers KV)
// plus zeitgesteuert (alle 6 Stunden) die Eventtage der YAYLA Arena.
// Die PIN steht NICHT im Code, sondern im Cloudflare-Secret OWNER_PIN.
//   GET  /api/status        -> Status + manuell umgestellte Preisliste
//   GET  /api/prices        -> vom Inhaber geänderte Preise
//   GET  /api/events        -> Eventtage
//   POST /api/orders        -> Bestellanfrage speichern (öffentlich, begrenzt, 30 Tage aufbewahrt)
//   POST /api/login         -> { pin }
//   POST /api/status        -> { pin, state: "open"|"closed"|"auto" }  oder  { pin, kind: "pmode", mode: "d"|"e"|null, until }
//   POST /api/prices        -> { pin, prices: {...} }
//   POST /api/orders/list   -> { pin }
//   POST /api/orders/delete -> { pin, id } oder { pin, all: true }

const H = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: H });
const GUELTIG_MS = 16 * 3600 * 1000;        // Status "geöffnet/geschlossen" gilt höchstens 16 Stunden
const ORDER_TTL_S = 30 * 24 * 3600;         // Bestellanfragen werden nach 30 Tagen automatisch gelöscht
const ORDER_LIMIT = 5;                      // höchstens 5 Anfragen pro IP in 10 Minuten
const OFFEN_VOR_BEGINN_STUNDEN = 4;         // der Laden öffnet so viele Stunden vor Veranstaltungsbeginn
// Lieferkosten nach Fahrstrecke (Google Routes API): bis 1 km / 3 km / 5 km / darüber
const SHOP_ADDR = "Westparkstraße 102, 47803 Krefeld, Germany";
function tierFor(km) {
  if (km <= 1) return { min: 20, fee: 0 };
  if (km <= 3) return { min: 25, fee: 1 };
  if (km <= 5) return { min: 30, fee: 2 };
  return { min: 35, fee: 3 };
}
async function routeKm(env, addr) {
  const r = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-Goog-Api-Key": env.GOOGLE_MAPS_KEY,
      "X-Goog-FieldMask": "routes.distanceMeters,routes.duration",
    },
    body: JSON.stringify({
      origin: { address: SHOP_ADDR },
      destination: { address: addr },
      travelMode: "DRIVE",
      regionCode: "DE",
      languageCode: "de",
      units: "METRIC",
    }),
  });
  if (!r.ok) return { error: r.status === 400 || r.status === 404 ? "addr" : "upstream" };
  const j = await r.json();
  if (!j.routes || !j.routes[0]) return { error: "addr" };
  return { km: (j.routes[0].distanceMeters || 0) / 1000, sec: parseInt(String(j.routes[0].duration || "0"), 10) || 0 };
}
// Prüft, ob eine Adresse wirklich existiert (Google Places): Straße mit Hausnummer und PLZ müssen gefunden werden.
async function checkAddr(env, addr) {
  const a = String(addr || "").trim();
  const plz = (a.match(/\b(\d{5})\b/) || [])[1] || "";
  const num = (a.match(/(\d+\s*[a-zA-Z]?)\s*,/) || [])[1] || "";
  if (!plz || !num || !env.GOOGLE_MAPS_KEY) return { error: "addr" };
  // Straßenname muss zum gefundenen Treffer passen (sonst nimmt Google eine ähnliche Straße)
  const sn = (s) => String(s || "").toLowerCase().replace(/ß/g, "ss").replace(/strasse|str\./g, "str").replace(/[^a-z0-9äöü]/g, "");
  const sIn = sn((a.match(/^(.*?)\s*\d/) || [])[1]);
  if (sIn.length < 3) return { error: "addr" };
  const key = "av2:" + (await shortHash(a.toLowerCase()));
  if ((await env.DATA.get(key)) === "ok") return { ok: true };
  const r = await fetch("https://places.googleapis.com/v1/places:searchText", { method: "POST", headers: { "content-type": "application/json", "X-Goog-Api-Key": env.GOOGLE_MAPS_KEY, "X-Goog-FieldMask": "places.addressComponents,places.formattedAddress" }, body: JSON.stringify({ textQuery: a, languageCode: "de", regionCode: "DE" }) });
  if (!r.ok) return { error: "upstream" };
  const j = await r.json().catch(() => ({}));
  const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, "");
  const p = (j.places || []).find((x) => {
    const c = x.addressComponents || [];
    const get = (t) => (c.find((k) => (k.types || []).includes(t)) || {}).longText || "";
    const rt = sn(get("route"));
    return get("postal_code") === plz && norm(get("street_number")) === norm(num) && !!rt && (rt === sIn || rt.startsWith(sIn) || sIn.startsWith(rt));
  });
  if (!p) return { error: "addr" };
  await env.DATA.put(key, "ok", { expirationTtl: 30 * 86400 });
  return { ok: true, formatted: p.formattedAddress || a };
}
async function handleRoute(b, req, env) {
  if (!env.GOOGLE_MAPS_KEY) return json({ error: "nokey" }, 503);
  let addr = str(b.addr, 200);
  if (addr.length < 6) return json({ error: "addr" }, 400);
  if (!/\d{5}/.test(addr) && !addr.includes(",")) addr += ", Krefeld"; // ohne Ort: Krefeld annehmen
  // Missbrauchsschutz: höchstens 15 Berechnungen pro IP in 10 Minuten
  const ipHash = await shortHash(req.headers.get("cf-connecting-ip") || "unbekannt");
  const rlKey = `rr:${ipHash}:${Math.floor(Date.now() / 600000)}`;
  const count = Number((await env.DATA.get(rlKey)) || 0);
  if (count >= 15) return json({ error: "limit" }, 429);
  await env.DATA.put(rlKey, String(count + 1), { expirationTtl: 1200 });
  const v = await checkAddr(env, addr);
  if (v.error) return json({ error: v.error }, v.error === "addr" ? 422 : 502);
  const r = await routeKm(env, addr);
  if (r.error) return json({ error: r.error }, r.error === "addr" ? 422 : 502);
  return json({ km: Math.round(r.km * 10) / 10, ...tierFor(r.km) });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const str = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const getJSON = (kv, key) => kv.get(key, { type: "json" });
const setJSON = (kv, key, val, opts) => kv.put(key, JSON.stringify(val), opts);

function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function shortHash(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("pizzeria:" + s));
  return [...new Uint8Array(d)].slice(0, 8).map((x) => x.toString(16).padStart(2, "0")).join("");
}

const okMail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || ""));
// Fortlaufende Bestellnummern: online bezahlt O1, O2 ...; Zahlung vor Ort und WhatsApp-Anfragen 1, 2 ...
// Zähler (Bestell- und Rechnungsnummern) atomar in D1: zwei gleichzeitige Bestellungen bekommen nie dieselbe Nummer.
// Beim ersten Aufruf übernimmt D1 den bisherigen Stand aus KV und zählt nahtlos weiter. KV bleibt als Spiegel/Rückfall.
async function nextSeq(env, name, start) {
  const kv = env.DATA;
  const kvVal = Number(await kv.get(name)) || start;
  let n = 0;
  if (env.DB) {
    try {
      const D = await db(env);
      await D.prepare("INSERT OR IGNORE INTO counters (name, val) VALUES (?, ?)").bind(name, kvVal).run();
      const r = await D.prepare("UPDATE counters SET val = MAX(val, ?) + 1 WHERE name = ? RETURNING val").bind(kvVal, name).first();
      n = Number(r && r.val) || 0;
    } catch (e) { console.log("Zähler-Fehler (D1), Rückfall auf KV", String(e)); }
  }
  if (!n) n = kvVal + 1;
  await kv.put(name, String(n));
  return n;
}
async function setOrderNo(env, rec, online) {
  const kv = env.DATA;
  if (rec.no) return rec.no;
  const n = await nextSeq(env, online ? "ordseq_o" : "ordseq", 0);
  rec.no = (online ? "O" : "") + n;
  await kv.put("on:" + rec.no, rec.id, { expirationTtl: ORDER_TTL_S });
  return rec.no;
}
// ---------- Versand-Warteschlange (Outbox in D1) ----------
// Telegram-Meldung an den Laden, Bestellbestätigung und Rechnung werden sofort versucht. Klappt das nicht
// (Telegram/Resend kurz gestört), kommt der Auftrag in die Tabelle "outbox" und wird per Cron wiederholt:
// nach 2, 5, 15, 30, 60, 180, 360, 720 Minuten. Danach "failed" und Warnung an den Laden.
// Jeder Versand ist über Merker in der Bestellung abgesichert (tgDone, confMail, invBiz/invCust), doppelt geht nichts raus.
const RETRY_MIN = [2, 5, 15, 30, 60, 180, 360, 720];
const OB_KINDS = { tg: "Telegram-Meldung an den Laden", confirm: "Bestellbestätigung an den Kunden", invoice: "Rechnung" };
function deliveryDone(env, kind, rec) {
  if (!rec) return true;
  if (kind === "tg") return !!rec.tgDone || !env.TELEGRAM_BOT_TOKEN;
  if (kind === "confirm") return !!rec.confMail || !rec.email || !env.RESEND_API_KEY;
  if (kind === "invoice") return !(rec.paid || rec.cashPaid) || rec.pay === "wa" || ((!env.RESEND_API_KEY || (!!rec.invBiz && (!rec.invEmail || !!rec.invCust))) && (!env.ARCHIVE || !!rec.invArch));
  return true;
}
async function deliverOnce(env, kind, rec) {
  if (kind === "tg") { if ((await notifyTelegram(env, rec)) === "ok") { rec.tgDone = true; await setJSON(env.DATA, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S }); } }
  else if (kind === "confirm") await sendConfirm(env, rec);
  else if (kind === "invoice") await sendInvoice(env, rec);
}
// Nach dem ersten Versuch: alles, was noch offen ist, in die Warteschlange
async function queueOpen(env, id, kinds) {
  try {
    const rec = await getJSON(env.DATA, "o:" + id);
    if (!rec || !env.DB) return [];
    const open = kinds.filter((k) => !deliveryDone(env, k, rec));
    const D = await db(env), now = Date.now();
    for (const k of open) await D.prepare("INSERT INTO outbox (kind, ref, tries, next_at, status, created) VALUES (?, ?, 0, ?, 'open', ?) ON CONFLICT(kind, ref) DO UPDATE SET status = 'open', tries = 0, next_at = excluded.next_at WHERE outbox.status <> 'open'").bind(k, id, now + RETRY_MIN[0] * 60000, now).run();
    return open;
  } catch (e) { console.log("Warteschlange-Fehler", String(e)); return []; }
}
// Cron (alle 2 Minuten): fällige Aufträge erneut versuchen
async function runOutbox(env) {
  if (!env.DB) return;
  try {
    const D = await db(env), now = Date.now();
    const due = ((await D.prepare("SELECT id, kind, ref, tries FROM outbox WHERE status = 'open' AND next_at <= ? ORDER BY next_at LIMIT 20").bind(now).all()).results) || [];
    for (const j of due) {
      // Auftrag "reservieren", damit ein parallel laufender Cron ihn nicht zusätzlich bearbeitet
      const claim = await D.prepare("UPDATE outbox SET next_at = ? WHERE id = ? AND status = 'open' AND next_at <= ?").bind(now + 5 * 60000, j.id, now).run();
      if (!(claim && claim.meta && claim.meta.changes)) continue;
      let rec = await getJSON(env.DATA, "o:" + j.ref), err = "";
      if (rec && !deliveryDone(env, j.kind, rec)) {
        try { await deliverOnce(env, j.kind, rec); } catch (e) { err = String((e && e.message) || e).slice(0, 200); }
        rec = await getJSON(env.DATA, "o:" + j.ref);
      }
      if (deliveryDone(env, j.kind, rec)) { await D.prepare("UPDATE outbox SET status = 'done', tries = ?, last_err = '' WHERE id = ?").bind(j.tries + 1, j.id).run(); continue; }
      const tries = j.tries + 1;
      if (tries >= RETRY_MIN.length) {
        await D.prepare("UPDATE outbox SET status = 'failed', tries = ?, last_err = ? WHERE id = ?").bind(tries, err || "nicht zugestellt", j.id).run();
        await tgAll(env, "⚠️ " + OB_KINDS[j.kind] + " zu Bestellung Nr. " + ((rec && rec.no) || "?") + " (" + ((rec && rec.name) || "") + ") konnte nach " + tries + " Versuchen nicht verschickt werden." + (j.kind === "invoice" && rec && rec.no ? "\nSpäter erneut versuchen mit „rechnung " + rec.no + "“." : ""));
      } else await D.prepare("UPDATE outbox SET tries = ?, next_at = ?, last_err = ? WHERE id = ?").bind(tries, now + RETRY_MIN[tries] * 60000, err, j.id).run();
    }
  } catch (e) { console.log("Warteschlange-Cron-Fehler", String(e)); }
}
// Wunschzeit: leer (= so schnell wie möglich, nur heute) oder "HH:MM" an einem Tag bis 7 Tage im Voraus (Vorbestellung),
// jeweils innerhalb der Öffnungszeiten (regulär Mo–Fr 07:30–15:30, an Eventtagen ab Öffnung). Gleiche Regeln wie die Seite.
async function checkWish(env, t, date) {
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
const REG_OPEN_M = 450, REG_CLOSE_M = 930;
// Eventtermine aus KV, ersatzweise aus public/events.json
async function eventsList(env) {
  let evs = ((await getJSON(env.DATA, "events")) || {}).events || [];
  if (!evs.length) { try { evs = (await (await env.ASSETS.fetch(new URL("/events.json", "https://pizzeria-koenigspalast.de"))).json()).events || []; } catch (e) { evs = []; } }
  return evs;
}
// Ist der Laden JETZT geöffnet? Maßgeblich für Sofortbestellungen (ohne Wunschzeit).
// Gleiche Regeln wie computeStatus() in index.html:
// 1. Ein gültiger Status von Hand (Website-PIN, Telegram, Rückfrage „Habt ihr noch geöffnet?“) entscheidet allein.
// 2. Sonst: Mo–Fr 07:30–15:30, an Eventtagen ab Öffnung (4 Std. vor Beginn) bis Mitternacht und nach einem Eventtag bis 04:00.
//    Wann an Eventabenden wirklich geschlossen wird, setzt die stündliche Rückfrage im Bot als Status von Hand.
async function openNow(env) {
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
const wishStr = (r) => (r && r.time ? (r.date ? new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "UTC" }).format(new Date(r.date + "T12:00:00Z")) + ", " : "") + String(r.time).replace(/\s*uhr$/i, "") + " Uhr" : "");
// ---------- Steuerung im Laden per Telegram: Wartezeit, Lieferung pausieren, Ausverkauft ----------
async function getOps(env) { return (await getJSON(env.DATA, "ops")) || {}; }
const SPECIAL_OUT = { __p28: "großer Pizzateig (28 cm)", __p24: "kleiner Pizzateig (24 cm)", __bag: "Baguettes" };
const outLabel = (t) => SPECIAL_OUT[t] || t;
function soldOutHit(menu, cart, out) {
  if (!out || !out.length || !Array.isArray(cart)) return "";
  const hit = (s) => out.some((t) => String(s || "").toLowerCase().includes(t));
  for (const l of cart) {
    const [c, i] = String((l && l.key) || "").split("|");
    const it = menu.MENU[c] && menu.MENU[c].items[Number(i)];
    if (it && hit(it[0])) return it[0];
    const sz = String((l && l.key) || "").split("|")[2];
    if (c === "pizza" && ((out.includes("__p24") && sz === "0") || (out.includes("__p28") && sz === "1"))) return "Pizza " + (sz === "0" ? "24" : "28") + " cm (Teig ausverkauft)";
    if (c === "baguette" && out.includes("__bag")) return "Baguette";
    const tops = l && l.sel && Array.isArray(l.sel.tops) ? l.sel.tops : [];
    for (const tp of tops) if (hit(tp)) return tp;
  }
  return "";
}
async function opsCommand(env, raw) {
  const kv = env.DATA;
  const ops = await getOps(env);
  const save = () => setJSON(kv, "ops", ops);
  const t = raw.replace(/\s+/g, " ").trim();
  const status = () => "Aktueller Stand:\n⏱ Wartezeit: " + (ops.wait ? ops.wait + " Minuten" : "normal") + "\n🛵 Lieferung: " + (ops.delOff ? "PAUSIERT" : "an") + "\n⛔ Ausverkauft: " + ((ops.out || []).map(outLabel).join(", ") || "nichts");
  if (/^(hilfe|befehle|\/start|\/help)$/.test(t)) return "Am einfachsten: „/start“ schreiben oder unten auf „🏠 Menü“ tippen – dann geht alles per Knopf.\n\nOder per Nachricht:\n• „wartezeit 45“ – Zubereitungszeit auf 45 Minuten setzen (gilt für Lieferzeit-Mails)\n• „wartezeit normal“ – zurück auf normal\n• „lieferung aus“ / „lieferung an“ – Lieferung pausieren oder wieder an\n• „sucuk aus“ – alles mit Sucuk ausverkauft\n• „sucuk an“ – wieder verfügbar\n• „alles an“ – nichts mehr ausverkauft\n• „12 bar“ / „12 karte“ – Vor-Ort-Bestellung 12 als bar bzw. mit Karte bezahlt markieren (oder Knopf unter der Bestellung)\n• „12 bezahlt“ – als bezahlt markieren, ohne Zahlart\n• „rechnung 12“ – Rechnung zu Nr. 12 erneut verschicken\n• „storno 12“ – Rechnung zu Nr. 12 stornieren (nur Inhaber, mit Rückfrage)\n• „archiv“ – wie viele Rechnungen im Archiv liegen\n• „status“ – aktueller Stand\n• „check“ – alle Funktionen der Website jetzt prüfen\n• „/start“ – Hauptmenü mit Knöpfen\n• „zugänge“ – alle Dienste und Zugänge (nur Inhaber)\n• „id“ – eigene Chat-ID anzeigen\n• „frage …“ – Claude etwas zur Website fragen, z. B. „frage Wie ändere ich einen Preis?“ (nur Inhaber-Chat)";
  if (t === "status") return status();
  let m = t.match(/^warte?zeit:? (\d{1,3})(?: ?min(?:uten)?)?$/);
  if (m) { const n = Number(m[1]); if (n < 10 || n > 180) return "Bitte eine Wartezeit zwischen 10 und 180 Minuten angeben."; ops.wait = n; await save(); return "⏱ Wartezeit ist jetzt " + n + " Minuten. Kunden sehen das auf der Website und in der Lieferzeit-Mail."; }
  if (/^warte?zeit:? (normal|aus|0|zurück|standard)$/.test(t)) { delete ops.wait; await save(); return "⏱ Wartezeit ist wieder normal."; }
  if (/^lieferung (aus|stopp|stop|pause|pausieren)$/.test(t)) { ops.delOff = true; await save(); return "🛵 Lieferung ist pausiert. Kunden können nur noch abholen (oder für einen anderen Tag vorbestellen). Mit „lieferung an“ wieder einschalten."; }
  if (/^lieferung (an|ein|wieder an)$/.test(t)) { ops.delOff = false; await save(); return "🛵 Lieferung ist wieder an."; }
  if (/^alles (an|wieder da|da|verfügbar)$/.test(t)) { ops.out = []; await save(); return "✅ Nichts mehr ausverkauft."; }
  m = t.match(/^(.{3,30}?) (aus|ausverkauft|alle|leer)$/);
  if (m) {
    const term = m[1].replace(/^(die|der|das) /, "");
    let menu = null;
    try { menu = await (await env.ASSETS.fetch(new URL("/menu.json", "https://pizzeria-koenigspalast.de"))).json(); } catch (e) {}
    const names = [];
    if (menu) { for (const c of Object.values(menu.MENU)) for (const it of c.items) if (it[0].toLowerCase().includes(term)) names.push(it[0]); for (const tp of menu.TOPS) if (tp[0].toLowerCase().includes(term)) names.push(tp[0] + " (Zutat)"); }
    if (menu && !names.length) return "❓ Nichts auf der Karte passt zu „" + term + "“. Bitte so schreiben, wie es auf der Karte steht, z. B. „sucuk aus“.";
    ops.out = [...new Set([...(ops.out || []), term])].slice(0, 30);
    await save();
    return "⛔ Ausverkauft: " + term + "\nBetrifft: " + names.slice(0, 12).join(", ") + (names.length > 12 ? " …" : "") + "\nMit „" + term + " an“ wieder verfügbar.";
  }
  m = t.match(/^(.{3,30}?) (an|wieder da|da|verfügbar)$/);
  if (m) { const term = m[1].replace(/^(die|der|das) /, ""); const before = (ops.out || []).length; ops.out = (ops.out || []).filter((x) => x !== term); await save(); return ops.out.length < before ? "✅ " + term + " ist wieder verfügbar." : "ℹ️ „" + term + "“ war nicht als ausverkauft markiert.\n" + status(); }
  return null;
}
// ---------- Bestellstatus (Knöpfe unter der Telegram-Nachricht) ----------
const ST_NAME = { a: "Angenommen", f: "Fertig", u: "Unterwegs" };
async function setOrderStatus(env, no, st, chat) {
  const kv = env.DATA;
  const reply = (t) => tgApi(env, "sendMessage", { chat_id: chat, text: t });
  const id = await kv.get("on:" + no);
  const rec = id && (await getJSON(kv, "o:" + id));
  if (!rec || !ST_NAME[st]) return reply("❓ Bestellung Nr. " + no + " wurde nicht gefunden.");
  if (rec.status === st) return reply("ℹ️ Nr. " + no + " steht schon auf „" + ST_NAME[st] + "“.");
  rec.status = st;
  rec.statusAt = Date.now();
  await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
  let mailed = false;
  const lief = rec.type === "Lieferung";
  if (env.RESEND_API_KEY && rec.email && ((st === "f" && !lief) || (st === "u" && lief))) {
    const subj = st === "f" ? "Deine Bestellung Nr. " + rec.no + " ist fertig zur Abholung 🍕" : "Deine Bestellung Nr. " + rec.no + " ist unterwegs 🛵";
    const txt = "Hallo " + rec.name + ",\n\n" + (st === "f" ? "deine Bestellung Nr. " + rec.no + " ist fertig. Du kannst sie jetzt bei uns abholen: Westparkstraße 102, 47803 Krefeld." : "deine Bestellung Nr. " + rec.no + " ist jetzt unterwegs zu dir (" + rec.addr + "). Bis gleich!") + (rec.paid || rec.cashPaid ? "" : "\nBitte halte den Betrag bereit (bar oder Karte).") + "\n\nPizza & Baguettehaus am Königspalast · 02151 4546528";
    mailed = await sendMail(env, rec.email, subj, txt);
  }
  return reply((st === "a" ? "✅" : st === "f" ? "🍕" : "🛵") + " Nr. " + no + " (" + rec.name + "): " + ST_NAME[st] + "." + (mailed ? " Kunde per E-Mail informiert." : " Kunde sieht den Stand auf der Website."));
}
// ---------- Beliebte Gerichte (aus dem Umsatzbuch der letzten 60 Tage) ----------
async function computePopular(env) {
  try {
    const kv = env.DATA, now = Date.now(), cnt = {};
    for (const ym of [ymOf(now), ymOf(now - 32 * 86400000), ymOf(now - 62 * 86400000)]) {
      let cursor;
      do {
        const r = await kv.list({ prefix: "led:" + ym + ":", cursor, limit: 1000 });
        for (const k of r.keys) { const e = await getJSON(kv, k.name); if (!e || now - e.t > 60 * 86400000) continue; for (const x of e.items || []) if (x.key && x.cat !== "getraenke") cnt[x.key] = (cnt[x.key] || 0) + x.qty; }
        cursor = r.list_complete ? null : r.cursor;
      } while (cursor);
    }
    const keys = Object.entries(cnt).filter((x) => x[1] >= 3).sort((a, b) => b[1] - a[1]).slice(0, 4).map((x) => x[0]);
    await setJSON(kv, "popular", { keys, updated: now });
  } catch (e) { console.log("Beliebt-Fehler", String(e)); }
}
// ---------- Tagesbericht per Telegram (jeden Abend um 23:30 Uhr) ----------
async function dailyReport(env) {
  try {
    const kv = env.DATA, now = Date.now(), bn = berlinNow(), today = berlinDate(now);
    if (!env.TELEGRAM_BOT_TOKEN || bn.m < 23 * 60 + 30 || (await kv.get("dayrep:" + today)) || (await kv.get("dayreplk:" + today))) return;
    // Sperre nur für diesen Lauf (2 Minuten). Als „erledigt“ gilt der Tag erst, wenn der Bericht wirklich angekommen ist;
    // sonst nächster Versuch beim nächsten Cron (bis 23:59). Fällt der Bericht ganz aus, deckt der nächste die Zeit mit ab.
    await kv.put("dayreplk:" + today, "1", { expirationTtl: 120 });
    const from = Number(await kv.get("dayrep_last")) || berlinEpoch(today, "00:00");
    const S = { n: 0, sum: 0, online: 0, bar: 0, karte: 0, vorort: 0, lief: 0 };
    for (const ym of [...new Set([ymOf(from), ymOf(now)])]) {
      let cursor;
      do {
        const r = await kv.list({ prefix: "led:" + ym + ":", cursor, limit: 1000 });
        for (const k of r.keys) { const e = await getJSON(kv, k.name); if (!e || e.t <= from || e.t > now) continue; const v = vatSplit(e); if (!e.storno) S.n++; S.sum += v.total; S[payGroup(e)] += v.total; if (e.type === "Lieferung") S.lief++; }
        cursor = r.list_complete ? null : r.cursor;
      } while (cursor);
    }
    // Offene Posten: Vor-Ort-Bestellungen der letzten 30 Tage, die noch nicht als bezahlt markiert sind (zählen NICHT zum Umsatz)
    let open = 0, openSum = 0, wa = 0;
    for (const o of await listOrders(kv)) {
      if (o.pay === "wa") { if (o.t > from && o.t <= now) wa++; continue; }
      // Altbestellungen (vor der Umstellung schon beim Eingang gebucht) gelten nicht als offen
      if (o.pay === "vorort" && !o.cashPaid && !o.paid && !(await kv.get("led:" + ymOf(o.t) + ":" + o.id))) { open++; openSum += Math.round(((o.total || 0) + (o.fee || 0) + (o.tip || 0)) * 100); }
    }
    const eu = (c) => (c / 100).toFixed(2).replace(".", ",") + " €";
    const refs = await refundsIn(kv, from, now), refSum = refs.reduce((a, e) => a + (e.amount || 0), 0);
    const text = "📊 Tagesbericht " + new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit" }).format(new Date(now)) + "\n\nBezahlter Umsatz über die Website: " + eu(S.sum) + " (" + S.n + " Bestellungen)\n• online bezahlt: " + eu(S.online) + "\n• vor Ort bar: " + eu(S.bar) + "\n• vor Ort Karte: " + eu(S.karte) + (S.vorort ? "\n• vor Ort, Zahlart nicht angegeben: " + eu(S.vorort) : "") + "\n• davon Lieferungen: " + S.lief + (wa ? "\n\nWhatsApp-Anfragen: " + wa + " (kein Umsatz, werden nicht gezählt)" : "") + (open ? "\n\n🧾 Offen: " + open + " Vor-Ort-Bestellung(en) über " + eu(openSum) + " noch nicht als bezahlt markiert." : "") + (refs.length ? "\n\n↩️ Erstattungen über Stripe: −" + eu(refSum) + " (" + refs.length + "), im Umsatz oben NICHT abgezogen. Nach Erstattungen: " + eu(S.sum - refSum) : "");
    let okN = 0;
    const fromTxt = from < berlinEpoch(today, "00:00") ? "\n\n(Enthält auch die Zeit seit dem letzten zugestellten Bericht.)" : "";
    for (const cid of await tgRecipients(env)) { const r = await tgApi(env, "sendMessage", { chat_id: cid, text: text + fromTxt }); if (r && r.ok) okN++; }
    if (!okN) { await kv.delete("dayreplk:" + today); return; }
    await kv.put("dayrep:" + today, "1", { expirationTtl: 3 * 86400 });
    await kv.put("dayrep_last", String(now));
  } catch (e) { console.log("Tagesbericht-Fehler", String(e)); }
}
// ---------- Bewertungs-Erinnerung (nur mit Häkchen beim Bestellen), am Folgetag um 11 Uhr ----------
async function reviewMails(env) {
  try {
    const kv = env.DATA, now = Date.now(), bn = berlinNow(), today = berlinDate(now);
    if (!env.RESEND_API_KEY || bn.m < 11 * 60 || bn.m > 12 * 60 || (await kv.get("rvday:" + today))) return;
    await kv.put("rvday:" + today, "1", { expirationTtl: 3 * 86400 });
    const yest = berlinDate(now - 86400000);
    const pid = await kv.get("gplace");
    const link = pid ? "https://search.google.com/local/writereview?placeid=" + encodeURIComponent(pid) : "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent("Pizza & Baguettehaus am Königspalast Krefeld");
    for (const o of await listOrders(kv)) {
      if (!o.review || o.reviewSent || !o.email || o.pay === "wa" || berlinDate(o.t) !== yest) continue;
      const mk = "rvm:" + (await shortHash(o.email.toLowerCase()));
      if (await kv.get(mk)) continue;
      const ok = await sendMail(env, o.email, "Hat's geschmeckt? ⭐", "Hallo " + o.name + ",\n\nvielen Dank für deine Bestellung gestern. Wir hoffen, es hat dir geschmeckt!\n\nWenn du magst, bewerte uns kurz bei Google. Das dauert eine Minute und hilft uns sehr:\n" + link + "\n\nDiese E-Mail bekommst du nur einmal, weil du es bei der Bestellung angekreuzt hast.\n\nPizza & Baguettehaus am Königspalast");
      if (ok) { o.reviewSent = true; await setJSON(kv, "o:" + o.id, o, { expirationTtl: ORDER_TTL_S }); await kv.put(mk, "1", { expirationTtl: 60 * 86400 }); }
    }
  } catch (e) { console.log("Bewertungs-Mail-Fehler", String(e)); }
}
const addrPartsOf = (b) => { const a = b && b.addrParts && typeof b.addrParts === "object" ? b.addrParts : {}; return { street: str(a.street, 100), hnr: str(a.hnr, 12), plz: str(a.plz, 5), city: str(a.city, 60) }; };
const cartOf = (c) => {
  if (!Array.isArray(c) || !c.length) return null;
  const o = c.slice(0, 40).map((l) => ({ key: String((l && l.key) || "").slice(0, 30), sel: l && l.sel && typeof l.sel === "object" ? l.sel : {}, note: str(l && l.note, 200), qty: Math.max(1, Math.min(30, Math.floor(Number(l && l.qty)) || 1)) }));
  return JSON.stringify(o).length < 20000 ? o : null;
};

async function saveOrder(b, req, env) {
  const kv = env.DATA;
  const name = str(b.name, 80);
  const lines = Array.isArray(b.lines) ? b.lines.slice(0, 40).map((l) => str(l, 400)).filter(Boolean) : [];
  if (!name || !lines.length) return json({ error: "invalid" }, 400);
  const email = str(b.email, 120);
  if (!okMail(email)) return json({ error: "email" }, 400);
  const wt = await checkWish(env, b.time, b.date);
  if (wt.error) return json({ error: "time" }, 400);
  // Missbrauchsschutz: gekürzter Prüfwert der IP-Adresse, nur für das Zählen
  const ipHash = await shortHash(req.headers.get("cf-connecting-ip") || "unbekannt");
  const rlKey = `rl:${ipHash}:${Math.floor(Date.now() / 600000)}`;
  const count = Number((await kv.get(rlKey)) || 0);
  if (count >= ORDER_LIMIT) return json({ error: "limit" }, 429);
  await kv.put(rlKey, String(count + 1), { expirationTtl: 1200 });
  const t = Date.now();
  const id = t + ":" + rndHex(6);
  const lief = b.type === "Lieferung";
  const addr = lief ? str(b.addr, 200) : "";
  // Preise, Liefergebühr und Entfernung rechnet der Server selbst (P1.4). Die Angaben des Browsers werden nur zum Vergleich gemerkt.
  const sv = await waPricing(env, req, b, lief, addr);
  const clientTotal = Math.max(0, Math.min(5000, Number(b.total) || 0));
  const rec = {
    id,
    t,
    name,
    type: lief ? "Lieferung" : "Abholung",
    addr,
    time: wt.time,
    date: wt.date,
    note: str(b.note, 500),
    lines: sv.lines || lines,
    total: sv.lines ? sv.total : clientTotal,
    fee: sv.fee,
    km: sv.km,
    email,
    phone: str(String(b.phone || "").replace(/[^\d+ ]/g, ""), 20),
    pay: "wa",
  };
  if (sv.items) rec.items = sv.items;
  if (!sv.lines) rec.priceNote = "Preise nicht geprüft (Warenkorb fehlte) – bitte in WhatsApp bestätigen";
  else if (Math.round(clientTotal * 100) !== Math.round(sv.total * 100)) rec.priceNote = "Browser zeigte " + eurS(clientTotal) + ", richtig sind " + eurS(sv.total);
  if (lief && sv.feeOpen) rec.priceNote = (rec.priceNote ? rec.priceNote + "; " : "") + "Liefergebühr konnte nicht berechnet werden – bitte in WhatsApp nennen";
  await setOrderNo(env, rec, false);
  await setJSON(kv, "o:" + id, rec, { expirationTtl: ORDER_TTL_S });
  await sendConfirm(env, rec);
  await queueOpen(env, id, ["confirm"]);
  await saveAcctFromOrder(env, b.token, { name, phone: rec.phone, ...(lief ? addrPartsOf(b) : {}), fulfil: rec.type, cart: cartOf(b.cart) }, rec);
  return json({ ok: true, no: rec.no, total: rec.total, fee: rec.fee });
}
// WhatsApp-Anfrage: Warenkorb mit den gleichen Regeln wie beim Bestellen bepreisen; Liefergebühr über die Fahrstrecke.
// Fehlt der Warenkorb (alte Seite im Browser-Cache) oder ist er ungültig, bleibt die Anfrage möglich, wird aber markiert.
async function waPricing(env, req, b, lief, addr) {
  const out = { lines: null, total: 0, items: null, fee: 0, km: 0, feeOpen: false };
  try {
    const menu = await (await env.ASSETS.fetch(new URL("/menu.json", req.url))).json();
    const PR = ((await getJSON(env.DATA, "prices")) || {}).prices || {};
    const pm = await getJSON(env.DATA, "pmode");
    const mode = lief ? "e" : pm && pm.until > Date.now() && (pm.mode === "d" || pm.mode === "e") ? pm.mode : autoMode();
    const p = priceCart(menu, PR, mode, b.cart);
    if (!p.error) {
      out.lines = p.lines.map((x) => `${x.qty}x ${x.name} – ${eurS(x.unit * x.qty)}` + x.det.map((d) => `\n   ${d}`).join("") + (x.note ? `\n   Anmerkung: ${x.note}` : ""));
      out.total = p.sum;
      out.items = p.lines.map((x) => ({ key: x.key, name: x.name, det: x.det, note: x.note, qty: x.qty, unit: x.unit, cat: x.cat, vat: x.vat }));
    }
  } catch (e) { console.log("WhatsApp-Preisprüfung Fehler", String(e)); }
  if (lief) {
    try {
      if (!env.GOOGLE_MAPS_KEY || addr.length < 6) throw new Error("keine Route");
      let a = addr;
      if (!/\d{5}/.test(a) && !a.includes(",")) a += ", Krefeld";
      const r = await routeKm(env, a);
      if (r.error) throw new Error(r.error);
      out.fee = tierFor(r.km).fee;
      out.km = Math.round(r.km * 10) / 10;
    } catch (e) { out.feeOpen = true; }
  }
  return out;
}

// ---------- Kundenkonten: Datenbank Cloudflare D1 ("pizzeria-kunden", Speicherort EU), Anmeldung mit E-Mail und Passwort ----------
// Tabellen: customers (Konten), sessions (Anmeldungen), cust_orders (Bestellverlauf je Konto).
// Konten, die 2 Jahre nicht genutzt werden, löscht die Zeitsteuerung automatisch.
const ACC_INACTIVE_MS = 730 * 86400000, SESS_MS = 180 * 86400000;
const rndHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => x.toString(16).padStart(2, "0")).join("");
let dbInit = false;
async function db(env) {
  if (!env.DB) throw new Error("nodb");
  if (!dbInit) {
    await env.DB.batch([
      env.DB.prepare("CREATE TABLE IF NOT EXISTS customers (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE COLLATE NOCASE, pw TEXT NOT NULL, salt TEXT NOT NULL, name TEXT DEFAULT '', phone TEXT DEFAULT '', street TEXT DEFAULT '', hnr TEXT DEFAULT '', plz TEXT DEFAULT '', city TEXT DEFAULT '', fulfil TEXT DEFAULT '', created INTEGER NOT NULL, last_seen INTEGER NOT NULL)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, cid INTEGER NOT NULL, expires INTEGER NOT NULL)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS cust_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, cid INTEGER NOT NULL, order_id TEXT NOT NULL UNIQUE, no TEXT, t INTEGER NOT NULL, type TEXT, pay TEXT, total REAL, lines TEXT, cart TEXT)"),
      env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_sess_cid ON sessions(cid)"),
      env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_co_cid ON cust_orders(cid, t)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, val INTEGER NOT NULL)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS stripe_events (id TEXT PRIMARY KEY, type TEXT, t INTEGER NOT NULL)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, ref TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open', last_err TEXT DEFAULT '', created INTEGER NOT NULL, UNIQUE(kind, ref))"),
      env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_outbox_due ON outbox(status, next_at)"),
    ]);
    dbInit = true;
  }
  return env.DB;
}
// Passwort nur als PBKDF2-Prüfwert (SHA-256, 100.000 Runden, eigenes Salz) speichern
async function pwHash(pw, saltHex) {
  const salt = saltHex ? new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16))) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(String(pw)), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
  const hex = (u) => [...u].map((x) => x.toString(16).padStart(2, "0")).join("");
  return { hash: hex(new Uint8Array(bits)), salt: hex(salt) };
}
const okPw = (p) => typeof p === "string" && p.length >= 8 && p.length <= 200;
async function newSession(D, cid) {
  const token = rndHex(24);
  await D.prepare("INSERT INTO sessions (token, cid, expires) VALUES (?, ?, ?)").bind(token, cid, Date.now() + SESS_MS).run();
  return token;
}
async function acctFromToken(env, token) {
  try {
    if (!env.DB || typeof token !== "string" || !/^[a-f0-9]{48}$/.test(token)) return null;
    const D = await db(env);
    return (await D.prepare("SELECT c.* FROM sessions s JOIN customers c ON c.id = s.cid WHERE s.token = ? AND s.expires > ?").bind(token, Date.now()).first()) || null;
  } catch (e) { return null; }
}
const pubProfile = (c) => ({ email: c.email, name: c.name || "", phone: c.phone || "", street: c.street || "", hnr: c.hnr || "", plz: c.plz || "", city: c.city || "", fulfil: c.fulfil || "" });
// Treue-Aktion: jede 10. Bestellung mit Kundenkonto ist 10 % günstiger (WhatsApp-Anfragen zählen nicht)
async function loyalCount(D, cid) { const r = await D.prepare("SELECT COUNT(*) AS n FROM cust_orders WHERE cid = ? AND pay != 'wa'").bind(cid).first(); return (r && r.n) || 0; }
async function custOrders(D, cid, n) {
  const r = await D.prepare("SELECT no, t, type, pay, total, lines, cart FROM cust_orders WHERE cid = ? ORDER BY t DESC LIMIT ?").bind(cid, n).all();
  const pj = (s, d) => { try { return JSON.parse(s); } catch (e) { return d; } };
  return (r.results || []).map((o) => ({ no: o.no, t: o.t, type: o.type, pay: o.pay, total: o.total, lines: pj(o.lines, []), cart: pj(o.cart, null) }));
}
async function addCustOrder(env, cid, rec, cart) {
  try {
    const D = await db(env);
    const total = typeof rec.amount === "number" ? rec.amount / 100 : (rec.total || 0) + (rec.fee || 0) + (rec.tip || 0);
    await D.prepare("INSERT OR IGNORE INTO cust_orders (cid, order_id, no, t, type, pay, total, lines, cart) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(cid, rec.id, String(rec.no || ""), rec.t, rec.type || "", rec.pay === "wa" ? "wa" : rec.paid ? "online" : "vorort", Math.round(total * 100) / 100, JSON.stringify(rec.lines || []), JSON.stringify(cart || null)).run();
  } catch (e) { console.log("Kundenbestellung", String(e)); }
}
// Bei einer Bestellung mit Anmeldung: Angaben im Konto aktualisieren und die Bestellung in den Verlauf schreiben
async function saveAcctFromOrder(env, token, d, rec) {
  try {
    const c = await acctFromToken(env, token);
    if (!c) return null;
    const D = await db(env);
    const v = (f) => (d[f] ? String(d[f]) : c[f] || "");
    await D.prepare("UPDATE customers SET name = ?, phone = ?, street = ?, hnr = ?, plz = ?, city = ?, fulfil = ?, last_seen = ? WHERE id = ?").bind(v("name"), v("phone"), v("street"), v("hnr"), v("plz"), v("city"), d.fulfil || c.fulfil || "", Date.now(), c.id).run();
    if (rec) await addCustOrder(env, c.id, rec, d.cart);
    return c.id;
  } catch (e) { return null; }
}
async function deleteCustomer(D, id) {
  await D.batch([D.prepare("DELETE FROM cust_orders WHERE cid = ?").bind(id), D.prepare("DELETE FROM sessions WHERE cid = ?").bind(id), D.prepare("DELETE FROM customers WHERE id = ?").bind(id)]);
}
async function cleanupAccounts(env) {
  try {
    if (!env.DB) return;
    const D = await db(env);
    const r = await D.prepare("SELECT id FROM customers WHERE last_seen < ?").bind(Date.now() - ACC_INACTIVE_MS).all();
    for (const x of r.results || []) await deleteCustomer(D, x.id);
    await D.prepare("DELETE FROM sessions WHERE expires < ?").bind(Date.now()).run();
  } catch (e) { console.log("Konten-Aufräumen", String(e)); }
}
// Roboter-Prüfung (Cloudflare Turnstile) für Anmelden, Registrieren und "Passwort vergessen".
// Aktiv, sobald das Secret TURNSTILE_SECRET gesetzt ist; vorher wird nicht geprüft.
const TS_SITEKEY = "0x4AAAAAAGWW3n4r2lnV1yYk";
async function humanOk(env, token) {
  if (!env.TURNSTILE_SECRET) return true;
  const note = (s) => env.DATA.put("tsstatus", s + " " + new Date().toISOString(), { expirationTtl: 30 * 86400 }).catch(() => {});
  if (typeof token !== "string" || !token || token.length > 2048) { await note("kein-token"); return false; }
  try {
    const f = new FormData();
    f.append("secret", String(env.TURNSTILE_SECRET).trim());
    f.append("response", token);
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: f });
    const j = await r.json().catch(() => ({}));
    // Ergebnis für die Fehlersuche merken (ohne personenbezogene Daten)
    await note(j.success === true ? "ok" : "fehler " + ((j["error-codes"] || []).join(",") || "http-" + r.status));
    return j.success === true;
  } catch (e) { await note("ausnahme"); return false; }
}
async function handleAcct(path, b, req, env) {
  if (!env.DB) return json({ error: "nodb" }, 503);
  const D = await db(env);
  const kv = env.DATA, now = Date.now();
  const email = str(b.email, 120).toLowerCase();
  const ipHash = await shortHash(req.headers.get("cf-connecting-ip") || "unbekannt");
  const limited = async (k, n) => {
    const key = "acl:" + k + ":" + ipHash + ":" + Math.floor(now / 600000);
    const c = Number((await kv.get(key)) || 0);
    if (c >= n) return true;
    await kv.put(key, String(c + 1), { expirationTtl: 1200 });
    return false;
  };
  const byMail = () => (okMail(email) ? D.prepare("SELECT * FROM customers WHERE email = ?").bind(email).first() : null);
  if (path === "/acct/register") {
    if (await limited("reg", 5)) return json({ error: "limit" }, 429);
    if (!(await humanOk(env, b.cf))) return json({ error: "bot" }, 403);
    const name = str(b.name, 80);
    if (!okMail(email)) return json({ error: "email" }, 400);
    if (!name) return json({ error: "name" }, 400);
    if (!okPw(b.password)) return json({ error: "pw" }, 400);
    if (await byMail()) return json({ error: "exists" }, 409);
    const h = await pwHash(b.password);
    const r = await D.prepare("INSERT INTO customers (email, pw, salt, name, created, last_seen) VALUES (?, ?, ?, ?, ?, ?)").bind(email, h.hash, h.salt, name, now, now).run();
    const cid = r.meta.last_row_id;
    const token = await newSession(D, cid);
    if (env.RESEND_API_KEY) await sendMail(env, email, "Willkommen: Dein Kundenkonto ist eingerichtet", "Hallo " + name + ",\n\ndein Kundenkonto bei pizzeria-koenigspalast.de ist eingerichtet. Ab jetzt sind deine Angaben beim Bestellen schon ausgefüllt, und unter „Mein Konto“ findest du alle deine Bestellungen.\n\nWenn du dieses Konto nicht angelegt hast, antworte bitte auf diese E-Mail. Wir löschen es dann.\n\nPizza & Baguettehaus am Königspalast");
    return json({ token, profile: pubProfile({ email, name }), orders: [], loyal: 0 });
  }
  if (path === "/acct/login") {
    if (await limited("login", 10)) return json({ error: "limit" }, 429);
    if (!(await humanOk(env, b.cf))) return json({ error: "bot" }, 403);
    const c = await byMail();
    const ok = c && same((await pwHash(String(b.password || ""), c.salt)).hash, c.pw);
    if (!ok) { await sleep(600); return json({ error: "login" }, 401); }
    await D.prepare("UPDATE customers SET last_seen = ? WHERE id = ?").bind(now, c.id).run();
    const token = await newSession(D, c.id);
    return json({ token, profile: pubProfile(c), orders: await custOrders(D, c.id, 30), loyal: await loyalCount(D, c.id) });
  }
  if (path === "/acct/reset-code") {
    if (!env.RESEND_API_KEY) return json({ error: "nomail" }, 503);
    if (await limited("rc", 5)) return json({ error: "limit" }, 429);
    if (!(await humanOk(env, b.cf))) return json({ error: "bot" }, 403);
    if (!okMail(email)) return json({ error: "email" }, 400);
    const c = await byMail();
    if (c) {
      const ck = "pwr:" + c.id;
      const old = await getJSON(kv, ck);
      if (old && now - old.at < 60000) return json({ error: "wait" }, 429);
      const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
      await setJSON(kv, ck, { code, at: now, tries: 0 }, { expirationTtl: 900 });
      await sendMail(env, c.email, "Dein Code für ein neues Passwort: " + code, "Hallo " + (c.name || "") + ",\n\nmit diesem Code kannst du auf pizzeria-koenigspalast.de ein neues Passwort festlegen:\n\n" + code + "\n\nDer Code gilt 15 Minuten. Wenn du das nicht angefordert hast, kannst du diese E-Mail ignorieren.\n\nPizza & Baguettehaus am Königspalast");
    }
    return json({ ok: true });
  }
  if (path === "/acct/reset") {
    if (await limited("rs", 10)) return json({ error: "limit" }, 429);
    if (!okPw(b.password)) return json({ error: "pw" }, 400);
    const c = await byMail();
    const ck = c ? "pwr:" + c.id : "";
    const k = c ? await getJSON(kv, ck) : null;
    if (!k || k.tries >= 5) return json({ error: "expired" }, 400);
    if (!same(String(b.code || "").replace(/\D/g, ""), k.code)) { k.tries++; await setJSON(kv, ck, k, { expirationTtl: 900 }); await sleep(500); return json({ error: "code" }, 400); }
    await kv.delete(ck);
    const h = await pwHash(b.password);
    await D.batch([D.prepare("UPDATE customers SET pw = ?, salt = ?, last_seen = ? WHERE id = ?").bind(h.hash, h.salt, now, c.id), D.prepare("DELETE FROM sessions WHERE cid = ?").bind(c.id)]);
    const token = await newSession(D, c.id);
    return json({ token, profile: pubProfile(c), orders: await custOrders(D, c.id, 30), loyal: await loyalCount(D, c.id) });
  }
  const c = await acctFromToken(env, b.token);
  if (!c) return json({ error: "auth" }, 401);
  if (path === "/acct/me") {
    await D.prepare("UPDATE customers SET last_seen = ? WHERE id = ?").bind(now, c.id).run();
    return json({ profile: pubProfile(c), orders: await custOrders(D, c.id, 30), loyal: await loyalCount(D, c.id) });
  }
  if (path === "/acct/update") {
    const p = { name: str(b.name, 80), phone: str(String(b.phone || "").replace(/[^\d+ ]/g, ""), 20), ...addrPartsOf(b) };
    if (!p.name) return json({ error: "name" }, 400);
    await D.prepare("UPDATE customers SET name = ?, phone = ?, street = ?, hnr = ?, plz = ?, city = ?, last_seen = ? WHERE id = ?").bind(p.name, p.phone, p.street, p.hnr, p.plz, p.city, now, c.id).run();
    return json({ profile: pubProfile({ ...c, ...p }) });
  }
  if (path === "/acct/password") {
    if (!same((await pwHash(String(b.old || ""), c.salt)).hash, c.pw)) { await sleep(600); return json({ error: "oldpw" }, 403); }
    if (!okPw(b.password)) return json({ error: "pw" }, 400);
    const h = await pwHash(b.password);
    await D.batch([D.prepare("UPDATE customers SET pw = ?, salt = ?, last_seen = ? WHERE id = ?").bind(h.hash, h.salt, now, c.id), D.prepare("DELETE FROM sessions WHERE cid = ? AND token != ?").bind(c.id, b.token)]);
    return json({ ok: true });
  }
  if (path === "/acct/logout") { await D.prepare("DELETE FROM sessions WHERE token = ?").bind(b.token).run(); return json({ ok: true }); }
  if (path === "/acct/delete") {
    if (!same((await pwHash(String(b.password || ""), c.salt)).hash, c.pw)) { await sleep(600); return json({ error: "oldpw" }, 403); }
    await deleteCustomer(D, c.id);
    return json({ ok: true });
  }
  return json({ error: "not found" }, 404);
}

async function listOrders(kv) {
  const { keys } = await kv.list({ prefix: "o:", limit: 300 });
  const all = await Promise.all(keys.map((k) => getJSON(kv, k.name)));
  return all.filter(Boolean).sort((a, b) => b.t - a.t);
}

// ---------- Online-Zahlung (Stripe Checkout: Apple Pay, Karte u. a.) ----------
const eurS = (n) => n.toFixed(2).replace(".", ",") + " €";
function berlinNow() {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const get = (t) => p.find((x) => x.type === t).value;
  const dow = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[get("weekday")];
  return { dow, m: Number(get("hour")) * 60 + Number(get("minute")) };
}
// d = Schulzeit-Preise (Mo–Fr 07:00–14:30), e = Eventzeit-Preise (sonst)
function autoMode() {
  const { dow, m } = berlinNow();
  return dow >= 1 && dow <= 5 && m >= 7 * 60 && m < 14 * 60 + 30 ? "d" : "e";
}
// Prüft die Speisekarte (public/menu.json) auf Fehler, bevor jemand damit bestellt. Gibt eine Liste von Fehlern zurück (leer = in Ordnung).
// Benutzt von: Selbsttest, Tests (npm test) und scripts/sync-menu.mjs. Die Reihenfolge der Artikel ist Teil der Warenkorb-Schlüssel
// (kategorie|index|größe): neue Artikel nur hinten anfügen, nie mittendrin einfügen oder löschen.
export function validateMenu(m) {
  const E = [];
  const isPrice = (p) => typeof p === "number" && p > 0 && p < 500 && Math.abs(Math.round(p * 100) - p * 100) < 1e-6;
  if (!m || typeof m !== "object") return ["menu.json ist kein Objekt"];
  for (const k of ["SAUCES", "TOPS", "ADDON", "MENU", "ORDER"]) if (!m[k]) E.push("Feld " + k + " fehlt");
  if (E.length) return E;
  if (!Array.isArray(m.SAUCES) || !m.SAUCES.every((s) => typeof s === "string" && s)) E.push("SAUCES muss eine Liste von Namen sein");
  for (const [a, v] of Object.entries(m.ADDON)) if (!v || typeof v.n !== "string" || !isPrice(v.p)) E.push("ADDON." + a + ": Name oder Preis ungültig");
  for (const k of ["m", "o", "sauce", "bake"]) if (!m.ADDON[k]) E.push("ADDON." + k + " fehlt");
  if (!Array.isArray(m.TOPS)) E.push("TOPS muss eine Liste sein");
  else for (const t of m.TOPS) if (!Array.isArray(t) || typeof t[0] !== "string" || !m.ADDON[t[1]]) E.push("Zutat " + JSON.stringify(t) + ": unbekannte Preisgruppe");
  if (!Array.isArray(m.ORDER)) E.push("ORDER muss eine Liste sein");
  else {
    for (const c of m.ORDER) if (!m.MENU[c]) E.push("ORDER nennt die Kategorie „" + c + "“, die es nicht gibt");
    for (const c of Object.keys(m.MENU)) if (!m.ORDER.includes(c)) E.push("Kategorie „" + c + "“ fehlt in ORDER");
  }
  for (const [c, C] of Object.entries(m.MENU)) {
    if (!/^[a-z]+$/.test(c)) E.push("Kategorie-Schlüssel „" + c + "“: nur Kleinbuchstaben a–z erlaubt");
    if (!C || typeof C.title !== "string" || !Array.isArray(C.items) || !C.items.length) { E.push(c + ": Titel oder Artikel fehlen"); continue; }
    const nSizes = C.sizes ? C.sizes.length : 1, names = new Set();
    C.items.forEach((it, i) => {
      const w = c + "[" + i + "] " + (Array.isArray(it) ? it[0] : "?");
      if (!Array.isArray(it) || typeof it[0] !== "string" || !it[0] || typeof it[1] !== "string") { E.push(w + ": Aufbau muss [Name, Beschreibung, Preise Mo–Fr, Preise sonst, Optionen?] sein"); return; }
      if (names.has(it[0])) E.push(w + ": Name doppelt");
      names.add(it[0]);
      for (const k of [2, 3]) {
        if (!Array.isArray(it[k]) || it[k].length !== nSizes) E.push(w + ": " + (k === 2 ? "Preise Mo–Fr" : "Preise sonst") + " brauchen " + nSizes + " Wert(e)");
        else if (!it[k].every(isPrice)) E.push(w + ": ungültiger Preis " + JSON.stringify(it[k]) + " (Euro mit höchstens 2 Nachkommastellen)");
      }
      const o = it[4] !== undefined ? it[4] : C.opt;
      if (o && typeof o === "object") {
        if (o.pick && (!Array.isArray(o.pick.options) || !o.pick.options.length)) E.push(w + ": Auswahl (pick) ohne Optionen");
        if (o.incl && !(o.tops && Number.isInteger(o.incl) && o.incl > 0)) E.push(w + ": incl braucht tops und eine ganze Zahl");
        if (Array.isArray(o.sauces) && !o.sauces.every((s) => typeof s === "string")) E.push(w + ": sauces ungültig");
      }
    });
  }
  // Zusatzangaben je Artikel (P1.5, P1.6, P1.8) – werden von den Inhabern gepflegt, nie erfunden. Fehlt ein Eintrag, gilt „keine Angabe“.
  // INFO["kategorie|index"] = { allergens: ["A","G"], additives: "1, 2", pfand: 0.25, vat: 7 | 19 }
  if (m.ALLERGENS !== undefined && (typeof m.ALLERGENS !== "object" || Array.isArray(m.ALLERGENS))) E.push("ALLERGENS muss ein Objekt {Kürzel: Name} sein");
  if (m.INFO !== undefined) {
    if (typeof m.INFO !== "object" || Array.isArray(m.INFO)) E.push("INFO muss ein Objekt sein");
    else for (const [k, v] of Object.entries(m.INFO)) {
      const [c, i] = k.split("|"), it = /^[a-z]+\|\d+$/.test(k) && m.MENU[c] && m.MENU[c].items[+i];
      const w = "INFO „" + k + "“" + (it ? " (" + it[0] + ")" : "");
      if (!it) { E.push(w + ": diesen Artikel gibt es nicht (Schlüssel kategorie|nummer)"); continue; }
      if (!v || typeof v !== "object") { E.push(w + ": muss ein Objekt sein"); continue; }
      for (const f of Object.keys(v)) if (!["allergens", "additives", "pfand", "vat", "checked"].includes(f)) E.push(w + ": unbekanntes Feld „" + f + "“");
      if (v.allergens !== undefined && (!Array.isArray(v.allergens) || !v.allergens.every((a) => m.ALLERGENS && m.ALLERGENS[a]))) E.push(w + ": Allergene nur als Kürzel aus ALLERGENS, z. B. [\"A\",\"G\"] (leere Liste = keine der 14 Hauptallergene)");
      if (v.additives !== undefined && typeof v.additives !== "string") E.push(w + ": Zusatzstoffe als Text angeben");
      if (v.pfand !== undefined && !(typeof v.pfand === "number" && v.pfand >= 0 && v.pfand < 5 && Math.abs(Math.round(v.pfand * 100) - v.pfand * 100) < 1e-6)) E.push(w + ": Pfand in Euro, z. B. 0.25");
      if (v.pfand !== undefined && c !== "getraenke") E.push(w + ": Pfand nur bei Getränken");
      if (v.vat !== undefined && v.vat !== 7 && v.vat !== 19) E.push(w + ": Steuersatz nur 7 oder 19");
    }
  }
  return E;
}
// Zusatzangaben eines Artikels (oder {} wenn nichts gepflegt ist)
const itemInfo = (menu, c, i) => (menu && menu.INFO && menu.INFO[c + "|" + i]) || {};
// Rechnet den Warenkorb serverseitig nach (gleiche Regeln wie die Seite), damit Preise nicht verändert werden können.
// Intern wird in Cent (ganze Zahlen) gerechnet, damit keine Rundungsfehler entstehen.
function priceCart(menu, PR, mode, cart) {
  const cents = (x) => Math.round(Number(x) * 100);
  const addon = (a) => {
    const o = PR["addon|" + a + "|0"];
    return cents(o && typeof o.d === "number" ? o.d : menu.ADDON[a].p);
  };
  if (!Array.isArray(cart) || !cart.length || cart.length > 40) return { error: "cart" };
  const out = [];
  for (const l of cart) {
    const key = String((l && l.key) || "");
    if (!/^[a-z]+\|\d+\|\d+$/.test(key)) return { error: "cart" };
    const [c, i, s] = key.split("|");
    const C = menu.MENU[c];
    const it = C && C.items[Number(i)];
    const list = it && it[mode === "d" ? 2 : 3];
    if (!list || typeof list[Number(s)] !== "number") return { error: "cart" };
    const qty = Math.floor(Number(l.qty));
    if (!(qty >= 1 && qty <= 30)) return { error: "cart" };
    const sel = l.sel && typeof l.sel === "object" ? l.sel : {};
    const o = (it[4] !== undefined ? it[4] : C.opt) || {};
    const ov = PR[key] && PR[key][mode];
    let unitC = cents(typeof ov === "number" ? ov : list[Number(s)]);
    const tops = Array.isArray(sel.tops) ? sel.tops : [];
    const sauces = Array.isArray(sel.sauces) ? sel.sauces : [];
    if (tops.length > 14 || sauces.length > 12) return { error: "cart" };
    if (tops.length && !o.tops) return { error: "cart" };
    if (sauces.length && o.sauce === undefined) return { error: "cart" };
    const ing = [];
    for (const n of tops) {
      const T = menu.TOPS.find((x) => x[0] === n);
      if (!T) return { error: "cart" };
      ing.push(addon(T[1]));
    }
    const okS = Array.isArray(o.sauces) ? o.sauces : menu.SAUCES;
    for (const n of sauces) if (!okS.includes(n)) return { error: "cart" };
    unitC += Math.max(0, sauces.length - (o.sauce || 0)) * addon("sauce");
    if (sel.bake) {
      if (!o.bake) return { error: "cart" };
      ing.push(addon("bake"));
    }
    // z. B. König-Baguette: "incl" Zutaten inklusive (Überbacken zählt mit), ab der nächsten wird jeweils die teuerste berechnet
    if (o.incl) {
      if (ing.length < o.incl) return { error: "cart" };
      ing.sort((a, b) => b - a);
      unitC += ing.slice(0, Math.max(0, ing.length - o.incl)).reduce((a, b) => a + b, 0);
    } else unitC += ing.reduce((a, b) => a + b, 0);
    if (sel.noSauce === true && (sauces.length || o.sauce === undefined)) return { error: "cart" };
    const pick = o.pick ? (o.pick.options.includes(sel.pick) ? sel.pick : o.pick.options[0]) : "";
    const unit = unitC / 100;
    const pre = C.prefix || "";
    const base = pre && !it[0].toLowerCase().includes(pre.trim().toLowerCase()) ? pre + it[0] : it[0];
    const name = base + (C.sizes ? ` (${C.sizes[Number(s)]})` : "");
    const det = [];
    if (o.pick && pick) det.push(`${o.pick.label}: ${pick}`);
    if (o.fixed) det.push("Inklusive: " + o.fixed.join(", "));
    if (sauces.length) det.push("Soßen: " + sauces.join(", "));
    if (sel.noSauce === true) det.push("Keine Soße");
    if (tops.length) det.push((o.incl ? "Zutaten: " : "Extra: ") + tops.join(", "));
    if (sel.bake) det.push("Überbacken");
    const line = { key, name, det, note: str(l.note, 200), qty, unit, cat: c, desc: String(it[1] || "") };
    const vat = itemInfo(menu, c, i).vat;
    if (vat === 7 || vat === 19) line.vat = vat; // gepflegter Steuersatz je Artikel (P1.8)
    out.push(line);
  }
  return { lines: out, sum: out.reduce((a, x) => a + Math.round(x.unit * 100) * x.qty, 0) / 100 };
}
async function stripePost(env, path, params) {
  const r = await fetch("https://api.stripe.com/v1/" + path, {
    method: "POST",
    headers: { Authorization: "Bearer " + env.STRIPE_SECRET_KEY, "content-type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });
  return { ok: r.ok, status: r.status, j: await r.json().catch(() => ({})) };
}
// Schalter für die Online-Zahlung: auf true setzen, um sie wieder einzuschalten (zusammen mit der Seite, siehe Git-Verlauf)
const PAY_ENABLED = true;
async function handleCheckout(b, req, env) {
  const vorOrt = b.payMode === "vorort"; // Bestellung mit Bezahlung bei Abholung/Lieferung (bar oder Karte)
  if (!PAY_ENABLED || (!vorOrt && (!env.STRIPE_SECRET_KEY || !env.STRIPE_WEBHOOK_SECRET))) return json({ error: "nopay" }, 503);
  const kv = env.DATA;
  // Missbrauchsschutz: höchstens 8 Zahlungsversuche pro IP in 10 Minuten
  const ipHash = await shortHash(req.headers.get("cf-connecting-ip") || "unbekannt");
  const rlKey = `ck:${ipHash}:${Math.floor(Date.now() / 600000)}`;
  const cnt = Number((await kv.get(rlKey)) || 0);
  if (cnt >= 8) return json({ error: "limit" }, 429);
  await kv.put(rlKey, String(cnt + 1), { expirationTtl: 1200 });
  // Hat der Inhaber auf "geschlossen" gestellt?
  const st = await getJSON(kv, "status");
  if (st && st.state === "closed" && st.expires > Date.now() && !String(b.date || "").trim()) return json({ error: "closed" }, 409);
  const name = str(b.name, 80);
  const lief = b.fulfil === "Lieferung";
  if (!name) return json({ error: "name" }, 400);
  const phoneRaw = String(b.phone || "").replace(/[^\d+]/g, "");
  const phoneDigits = phoneRaw.replace(/\D/g, "");
  if (phoneDigits.length < 8 || phoneDigits.length > 15) return json({ error: "phone" }, 400);
  const phone = phoneRaw.slice(0, 20);
  const mailRaw = str(b.email, 120);
  const mail = okMail(mailRaw) ? mailRaw : "";
  if (!mail) return json({ error: "email" }, 400);
  const invEmail = b.invoice || b.invoiceEmail ? mail : ""; // Rechnung geht an die Bestell-E-Mail (auch bei Zahlung vor Ort, dann nach Bezahlung)
  const addr = lief ? str(b.addr, 200) : "";
  if (lief && addr.length < 6) return json({ error: "addr" }, 400);
  const billAddr = !lief && invEmail ? str(b.billAddr, 200) : "";
  if (!lief && invEmail) { const v0 = await checkAddr(env, billAddr); if (v0.error) return json({ error: "billaddr" }, 422); }
  const wt = await checkWish(env, b.time, b.date);
  if (wt.error) return json({ error: "time" }, 400);
  // Sofortbestellung (ohne Wunschzeit) nur, wenn der Laden jetzt wirklich geöffnet ist – auch bei direkten API-Aufrufen
  if (!wt.time && !wt.date && !(await openNow(env))) return json({ error: "closed" }, 409);
  // Preise serverseitig nachrechnen
  const menu = await (await env.ASSETS.fetch(new URL("/menu.json", req.url))).json();
  const PRd = await getJSON(kv, "prices");
  const PR = (PRd && PRd.prices) || {};
  const pm = await getJSON(kv, "pmode");
  const mode = lief ? "e" : pm && pm.until > Date.now() && (pm.mode === "d" || pm.mode === "e") ? pm.mode : autoMode();
  const priced = priceCart(menu, PR, mode, b.cart);
  if (priced.error) return json({ error: "cart" }, 400);
  const ops = await getOps(env);
  if (lief && ops.delOff && !wt.date) return json({ error: "nodelivery" }, 409);
  const so = soldOutHit(menu, b.cart, ops.out);
  if (so) return json({ error: "soldout", item: so }, 409);
  // Treue-Rabatt: 10 % auf Speisen und Getränke bei jeder 10. Bestellung mit Kundenkonto (nicht auf Liefergebühr und Trinkgeld)
  const origSum = priced.sum;
  let loyal = 0;
  try {
    const lc = b.token && env.DB ? await acctFromToken(env, b.token) : null;
    if (lc && (await loyalCount(await db(env), lc.id)) % 10 === 9) {
      for (const x of priced.lines) { const u = Math.round(x.unit * 100), d = Math.round(u * 0.9); if (d < u) { x.det.push("10 % Treue-Rabatt (statt " + eurS(x.unit) + ")"); x.unit = d / 100; } }
      priced.sum = Math.round(priced.lines.reduce((a, x) => a + Math.round(x.unit * 100) * x.qty, 0)) / 100;
      loyal = Math.round((origSum - priced.sum) * 100) / 100;
    }
  } catch (e) {}
  const acctData = { name, phone, ...(lief || invEmail ? addrPartsOf(b) : {}), fulfil: lief ? "Lieferung" : "Abholung", cart: cartOf(b.cart) };
  let fee = 0, km = 0, tip = 0, driveMin = 0;
  if (lief) {
    if (!env.GOOGLE_MAPS_KEY) return json({ error: "route" }, 503);
    let a = addr;
    if (!/\d{5}/.test(a) && !a.includes(",")) a += ", Krefeld";
    const v = await checkAddr(env, a);
    if (v.error) return json({ error: v.error === "addr" ? "addr" : "route" }, v.error === "addr" ? 422 : 502);
    const r = await routeKm(env, a);
    if (r.error) return json({ error: r.error === "addr" ? "addr" : "route" }, r.error === "addr" ? 422 : 502);
    const t = tierFor(r.km);
    if (origSum < t.min) {
      if (!b.tipFill) return json({ error: "min", min: t.min }, 400);
      tip = Math.round((t.min - origSum) * 100) / 100; // Fehlbetrag wird als Trinkgeld aufgefüllt
    }
    fee = t.fee;
    km = Math.round(r.km * 10) / 10;
    driveMin = Math.ceil((r.sec || 0) / 60);
  }
  const total = Math.round((priced.sum + fee + tip) * 100) / 100;
  if (total > 500) return json({ error: "cart" }, 400);
  if (Math.round(Number(b.clientTotal) * 100) !== Math.round(total * 100)) return json({ error: "mismatch", total }, 409);
  // Bestellung bis zur Zahlung zwischenspeichern (2 Stunden)
  const t0 = Date.now();
  const id = `${t0}:${rndHex(6)}`;
  // Geheimer Schlüssel für die Bestellverfolgung auf der Website: nur wer ihn hat, sieht den Stand (P1.3)
  const trk = rndHex(16);
  const lines = priced.lines.map((x) => `${x.qty}x ${x.name} – ${eurS(x.unit * x.qty)}` + x.det.map((d) => `\n   ${d}`).join("") + (x.note ? `\n   Anmerkung: ${x.note}` : ""));
  if (vorOrt) {
    const rec = { id, t: t0, name, type: lief ? "Lieferung" : "Abholung", addr, time: wt.time, date: wt.date, review: !!b.review, loyal, note: str(b.note, 500), lines, total: priced.sum, fee, km, tip, driveMin, email: mail, invEmail, billAddr, phone, items: priced.lines.map((x) => ({ key: x.key, name: x.name, det: x.det, note: x.note, qty: x.qty, unit: x.unit, cat: x.cat, desc: x.desc, vat: x.vat })), paid: false, pay: "vorort", trk };
    await setOrderNo(env, rec, false);
    await setJSON(kv, `o:${id}`, rec, { expirationTtl: ORDER_TTL_S });
    // Kein Umsatz beim Eingang: gebucht wird erst, wenn die Bestellung als bezahlt markiert ist (markPaid)
    if ((await notifyTelegram(env, rec)) === "ok") { rec.tgDone = true; await setJSON(kv, `o:${id}`, rec, { expirationTtl: ORDER_TTL_S }); }
    await sendConfirm(env, rec);
    await queueOpen(env, id, ["tg", "confirm"]);
    await saveAcctFromOrder(env, b.token, acctData, rec);
    return json({ ok: true, no: rec.no, id, trk });
  }
  await setJSON(kv, `p:${id}`, { id, t: t0, name, type: lief ? "Lieferung" : "Abholung", addr, time: wt.time, date: wt.date, review: !!b.review, loyal, note: str(b.note, 500), lines, total: priced.sum, fee, km, tip, driveMin, email: mail, billAddr, phone, items: priced.lines.map((x) => ({ key: x.key, name: x.name, det: x.det, note: x.note, qty: x.qty, unit: x.unit, cat: x.cat, desc: x.desc, vat: x.vat })), invEmail, cid: ((await acctFromToken(env, b.token)) || {}).id || null, cart: acctData.cart, paid: false, pay: "stripe", trk }, { expirationTtl: 7200 });
  // Stripe-Checkout-Sitzung anlegen
  const origin = new URL(req.url).origin;
  const p = new URLSearchParams();
  p.set("mode", "payment");
  p.set("locale", "de");
  p.set("success_url", origin + "/?bezahlt=1&o=" + encodeURIComponent(id) + "&t=" + trk);
  p.set("cancel_url", origin + "/?bezahlt=0");
  p.set("client_reference_id", id.replace(":", "-"));
  p.set("metadata[order_id]", id);
  p.set("payment_intent_data[metadata][order_id]", id);
  p.set("payment_intent_data[description]", `Bestellung ${name} (${lief ? "Lieferung" : "Abholung"})`);
  p.set("custom_text[submit][message]", "Mit Klick auf „Bezahlen“ bestellst du verbindlich und zahlungspflichtig. Bei frisch zubereiteten, schnell verderblichen Speisen besteht kein Widerrufsrecht.");
  p.set("expires_at", String(Math.floor(Date.now() / 1000) + 1860));
  let n = 0;
  const item = (nm, desc, cents, q) => {
    p.set(`line_items[${n}][price_data][currency]`, "eur");
    p.set(`line_items[${n}][price_data][product_data][name]`, nm);
    if (desc) p.set(`line_items[${n}][price_data][product_data][description]`, desc.slice(0, 480));
    p.set(`line_items[${n}][price_data][unit_amount]`, String(cents));
    p.set(`line_items[${n}][quantity]`, String(q));
    n++;
  };
  for (const x of priced.lines) item(x.name, [...x.det, x.note ? "Anmerkung: " + x.note : ""].filter(Boolean).join(" · "), Math.round(x.unit * 100), x.qty);
  if (fee > 0) item("Liefergebühr", `${String(km).replace(".", ",")} km Fahrstrecke`, Math.round(fee * 100), 1);
  if (tip > 0) item("Trinkgeld (Aufrundung auf den Mindestbestellwert)", "", Math.round(tip * 100), 1);
  const r = await stripePost(env, "checkout/sessions", p);
  if (!r.ok || !r.j.url) {
    await kv.delete(`p:${id}`);
    return json({ error: "stripe" }, 502);
  }
  await saveAcctFromOrder(env, b.token, acctData);
  return json({ url: r.j.url });
}
async function verifyStripe(raw, header, secret) {
  const h = String(header || "");
  const t = Number((h.split(",").find((x) => x.startsWith("t=")) || "").slice(2));
  const sigs = h.split(",").filter((x) => x.startsWith("v1=")).map((x) => x.slice(3));
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - t) > 300) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${raw}`));
  const hex = [...new Uint8Array(mac)].map((x) => x.toString(16).padStart(2, "0")).join("");
  return sigs.some((s) => same(s, hex));
}
// Telegram-Nachricht an den Laden bei jeder bezahlten Bestellung.
// Aktiv nur, wenn TELEGRAM_BOT_TOKEN und TELEGRAM_CHAT_ID gesetzt sind. Fehler dürfen die Bestellung nie stören.
async function notifyTelegram(env, rec) {
  try {
    if (!env.TELEGRAM_BOT_TOKEN) { await env.DATA.put("tgstatus", "kein-token"); return "kein-token"; }
    // Chat-ID: fest per Secret gesetzt oder automatisch aus der ersten Nachricht an den Bot ermittelt (und gemerkt)
    let chat = env.TELEGRAM_CHAT_ID || (await env.DATA.get("tgchat"));
    if (!chat) {
      const u = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/getUpdates");
      if (!u.ok) { await env.DATA.put("tgstatus", "getupdates-" + u.status); return "fehler"; }
      const uj = await u.json().catch(() => ({}));
      const first = ((uj && uj.result) || []).find((x) => x.message && x.message.chat && x.message.chat.type === "private");
      if (!first) { await env.DATA.put("tgstatus", "keine-nachricht-am-bot"); return "keine-nachricht"; }
      chat = String(first.message.chat.id);
      await env.DATA.put("tgchat", chat);
    }
    const eurS = (n) => (Number(n) || 0).toFixed(2).replace(".", ",") + " €";
    const total = typeof rec.amount === "number" ? rec.amount / 100 : (rec.total || 0) + (rec.fee || 0) + (rec.tip || 0);
    const text = [
      (rec.paid ? "🍕 Neue bezahlte Bestellung" : "🍕 Neue Bestellung: Zahlung vor Ort (noch NICHT bezahlt)") + (rec.no ? " · Nr. " + rec.no : ""),
      "",
      "Name: " + rec.name,
      rec.type === "Lieferung" ? "Lieferung an: " + rec.addr + (rec.km ? " (" + rec.km + " km)" : "") : "Abholung",
      rec.time ? (rec.date ? "📅 VORBESTELLUNG für " : "⏰ Wunschzeit: ") + wishStr(rec) : "",
      rec.phone ? "Telefon: " + rec.phone : "",
      rec.email ? "E-Mail: " + rec.email : "",
      "",
      ...(rec.lines || []),
      rec.tip ? "Trinkgeld (Aufrundung auf Mindestbestellwert): " + eurS(rec.tip) : "",
      rec.loyal ? "🎁 Treue-Rabatt (10. Bestellung): −" + eurS(rec.loyal) + " (schon abgezogen)" : "",
      rec.note ? "\nAnmerkung: " + rec.note : "",
      "",
      (rec.paid ? "Gesamt bezahlt: " : "Zu zahlen bei Abholung/Lieferung (bar oder Karte): ") + eurS(total) + (rec.fee ? " (inkl. " + eurS(rec.fee) + " Liefergebühr)" : ""),
      !rec.paid && rec.no ? "\n💶 Sobald bezahlt ist, unten auf „Bar bezahlt“ oder „Karte bezahlt“ tippen (oder „" + rec.no + " bezahlt“ schreiben). Erst dann zählt die Bestellung zum Umsatz." + (rec.invEmail ? " Die angeforderte Rechnung geht dann an den Kunden." : "") : "",
    ].filter((x, i, a) => x !== "" || (a[i - 1] !== "" && i > 0)).join("\n").slice(0, 4000);
    // Mehrere Empfänger: TELEGRAM_CHAT_ID darf eine Liste sein (Komma getrennt)
    const ids = String(chat).split(/[\s,;]+/).filter(Boolean);
    let okN = 0, lastErr = 0;
    for (const cid of ids) {
      const r = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: cid, text, reply_markup: rec.no ? { inline_keyboard: [[{ text: "✅ Angenommen", callback_data: "st:" + rec.no + ":a" }, { text: "🍕 Fertig", callback_data: "st:" + rec.no + ":f" }].concat(rec.type === "Lieferung" ? [{ text: "🛵 Unterwegs", callback_data: "st:" + rec.no + ":u" }] : [])].concat(!rec.paid && rec.pay === "vorort" ? [[{ text: "💶 Bar bezahlt", callback_data: "pay:" + rec.no + ":bar" }, { text: "💳 Karte bezahlt", callback_data: "pay:" + rec.no + ":karte" }]] : []) } : undefined }),
      });
      if (r.ok) okN++; else lastErr = r.status;
    }
    await env.DATA.put("tgstatus", okN ? "ok" + (ids.length > 1 ? " (" + okN + "/" + ids.length + ")" : "") : "fehler-" + lastErr);
    return okN ? "ok" : "fehler";
  } catch (e) {
    try { await env.DATA.put("tgstatus", "ausnahme"); } catch (e2) {}
    return "fehler";
  }
}
// Stripe meldet bezahlte Sitzungen: dann wird die Bestellung für den Inhaber sichtbar ("bezahlt")
async function handleStripeWebhook(req, env) {
  if (!env.STRIPE_WEBHOOK_SECRET) return json({ error: "nokey" }, 503);
  const raw = await req.text();
  if (!(await verifyStripe(raw, req.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET))) return json({ error: "sig" }, 400);
  let ev;
  try { ev = JSON.parse(raw); } catch (e) { return json({ error: "json" }, 400); }
  // Jedes Stripe-Ereignis nur einmal verarbeiten (Stripe schickt bei Zeitüberschreitung erneut).
  // Schlägt die Verarbeitung fehl, wird die Markierung zurückgenommen und Stripe bekommt 500 -> erneuter Versuch.
  const claim = await claimStripeEvent(env, ev);
  if (!claim) return json({ received: true, duplicate: true });
  try {
    await processStripeEvent(env, ev);
  } catch (e) {
    console.log("Stripe-Webhook-Fehler", String(e));
    await releaseStripeEvent(env, ev);
    return json({ error: "retry" }, 500);
  }
  return json({ received: true });
}
async function claimStripeEvent(env, ev) {
  if (!ev || !ev.id) return true;
  if (env.DB) {
    try {
      const r = await (await db(env)).prepare("INSERT OR IGNORE INTO stripe_events (id, type, t) VALUES (?, ?, ?)").bind(String(ev.id), String(ev.type || ""), Date.now()).run();
      return !!(r && r.meta && r.meta.changes);
    } catch (e) { console.log("Stripe-Ereignis D1-Fehler, Rückfall auf KV", String(e)); }
  }
  if (await env.DATA.get("sev:" + ev.id)) return false;
  await env.DATA.put("sev:" + ev.id, "1", { expirationTtl: 30 * 86400 });
  return true;
}
async function releaseStripeEvent(env, ev) {
  try { if (env.DB) await (await db(env)).prepare("DELETE FROM stripe_events WHERE id = ?").bind(String(ev.id)).run(); } catch (e) {}
  try { await env.DATA.delete("sev:" + ev.id); } catch (e) {}
}
const eurC = (c) => ((Number(c) || 0) / 100).toFixed(2).replace(".", ",") + " €";
async function tgAll(env, text) {
  try { if (env.TELEGRAM_BOT_TOKEN) for (const cid of await tgRecipients(env)) await tgApi(env, "sendMessage", { chat_id: cid, text }); } catch (e) {}
}
// Erwarteter Betrag einer Bestellung in Cent (Warenwert + Liefergebühr + Aufstockung)
const orderCents = (r) => Math.round(((r.total || 0) + (r.fee || 0) + (r.tip || 0)) * 100);
async function processStripeEvent(env, ev) {
  const kv = env.DATA;
  if (ev.type === "charge.refunded") return handleRefund(env, (ev.data && ev.data.object) || {});
  if (ev.type === "checkout.session.completed" || ev.type === "checkout.session.async_payment_succeeded") {
    const s = (ev.data && ev.data.object) || {};
    const id = s.metadata && s.metadata.order_id;
    const phone = str((s.customer_details && s.customer_details.phone) || "", 40);
    if (id && s.payment_status === "paid" && !(await kv.get(`o:${id}`))) {
      const pend = await getJSON(kv, `p:${id}`);
      const pi = typeof s.payment_intent === "string" ? s.payment_intent : (s.payment_intent && s.payment_intent.id) || "";
      const rec = pend
        ? { ...pend, paid: true, paidAt: Date.now(), amount: s.amount_total, phone: pend.phone || phone }
        : { id, t: Date.now(), name: str((s.customer_details && s.customer_details.name) || "Unbekannt", 80), type: "Abholung", addr: "", time: "", note: "Bestelldetails fehlen, bitte in Stripe prüfen", lines: ["(Bezahlte Bestellung, Details siehe Stripe)"], total: (s.amount_total || 0) / 100, fee: 0, km: 0, paid: true, paidAt: Date.now(), phone };
      rec.currency = String(s.currency || "").toLowerCase();
      if (pi) { rec.pi = pi; await kv.put("pi:" + pi, id, { expirationTtl: 400 * 86400 }); }
      // Betrag und Währung prüfen: Abweichung wird nicht verschwiegen, sondern markiert und sofort gemeldet
      const bad = rec.currency !== "eur" ? "Währung " + (rec.currency || "?").toUpperCase() + " statt EUR" : pend && s.amount_total !== orderCents(pend) ? "bezahlt " + eurC(s.amount_total) + ", erwartet " + eurC(orderCents(pend)) : "";
      if (bad) rec.payCheck = bad;
      await setOrderNo(env, rec, true);
      if (bad) await tgAll(env, "⚠️ Achtung: Online-Zahlung zu Bestellung Nr. " + rec.no + " (" + rec.name + ") passt nicht: " + bad + ".\nBitte in Stripe prüfen, bevor die Bestellung rausgeht.");
      await setJSON(kv, `o:${id}`, rec, { expirationTtl: ORDER_TTL_S });
      if (pend) await kv.delete(`p:${id}`);
      if ((await notifyTelegram(env, rec)) === "ok") { rec.tgDone = true; await setJSON(kv, `o:${id}`, rec, { expirationTtl: ORDER_TTL_S }); }
    } else if (id && s.payment_status === "paid") {
      const ex = await getJSON(kv, `o:${id}`);
      if (ex && !ex.tgDone && (await notifyTelegram(env, ex)) === "ok") { ex.tgDone = true; await setJSON(kv, `o:${id}`, ex, { expirationTtl: ORDER_TTL_S }); }
    }
    if (id && s.payment_status === "paid") {
      await sendInvoice(env, await getJSON(kv, "o:" + id));
      await addLedger(env, await getJSON(kv, "o:" + id));
      await sendConfirm(env, await getJSON(kv, "o:" + id));
      { const fin = await getJSON(kv, "o:" + id); if (fin && fin.cid) await addCustOrder(env, fin.cid, fin, fin.cart); }
      await queueOpen(env, id, ["tg", "invoice", "confirm"]);
    }
  }
}
// Erstattung in Stripe (ganz oder teilweise): wird getrennt erfasst ("ref:<Monat>:…"), das Umsatzbuch bleibt unverändert.
// charge.amount_refunded ist der Gesamtbetrag bisher; gebucht wird nur der neue Teil (mehrfache Meldungen zählen nicht doppelt).
async function handleRefund(env, ch) {
  const kv = env.DATA;
  if (!ch.id) return;
  const pi = typeof ch.payment_intent === "string" ? ch.payment_intent : (ch.payment_intent && ch.payment_intent.id) || "";
  const id = (pi && (await kv.get("pi:" + pi))) || (ch.metadata && ch.metadata.order_id) || "";
  const totalRef = Number(ch.amount_refunded) || 0;
  const prev = Number(await kv.get("refc:" + ch.id)) || 0;
  const delta = totalRef - prev;
  if (delta <= 0) return;
  const rec = id ? await getJSON(kv, "o:" + id) : null;
  const now = Date.now();
  const e = { id, charge: ch.id, no: (rec && rec.no) || "", invNo: (rec && rec.invNo) || "", t: now, amount: delta, total: totalRef, full: !!ch.refunded, currency: String(ch.currency || "").toLowerCase() };
  await setJSON(kv, "ref:" + ymOf(now) + ":" + ch.id + ":" + totalRef, e, { expirationTtl: 400 * 86400 });
  await kv.put("refc:" + ch.id, String(totalRef), { expirationTtl: 400 * 86400 });
  if (rec) { rec.refunded = totalRef; await setJSON(kv, "o:" + id, rec, { expirationTtl: ORDER_TTL_S }); }
  await tgAll(env, "↩️ Erstattung über Stripe: " + eurC(delta) + (e.full ? " (vollständig)" : " (teilweise)") + (e.no ? " zu Bestellung Nr. " + e.no : "") + (rec ? " (" + rec.name + ")" : "") + (e.invNo ? ", Rechnung " + e.invNo : "") + ".\nDie Erstattung erscheint getrennt im Tages- und Monatsbericht." + (e.invNo ? " Für die Rechnung ggf. eine Korrektur/Storno mit dem Steuerberater klären." : ""));
}
// Erstattungen eines Zeitraums (Cent), für Berichte
async function refundsIn(kv, from, to) {
  const out = [];
  for (const ym of [...new Set([ymOf(from), ymOf(to)])]) {
    let cursor;
    do {
      const r = await kv.list({ prefix: "ref:" + ym + ":", cursor, limit: 1000 });
      for (const k of r.keys) { const e = await getJSON(kv, k.name); if (e && e.t > from && e.t <= to) out.push(e); }
      cursor = r.list_complete ? null : r.cursor;
    } while (cursor);
  }
  return out.sort((a, b) => a.t - b.t);
}

// ---------- Anmeldung Inhaber-/Mitarbeiterbereich (P1.1) ----------
// Sperre: 5 falsche PINs je Gerät/IP in 15 Minuten -> 15 Minuten gesperrt. Zusätzlich gesamt 40 Fehlversuche in 15 Minuten
// (Angriff von vielen Adressen) -> Anmeldung für alle 15 Minuten gesperrt; Warnung per Telegram.
// Sitzungsschlüssel: 192 Bit Zufall, im Speicher nur als SHA-256-Prüfwert, 12 Stunden gültig, Abmelden löscht ihn.
const ADM_TTL_S = 12 * 3600, PIN_WIN_S = 15 * 60, PIN_MAX_IP = 5, PIN_MAX_ALL = 40;
const sha256Hex = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(s))))].map((x) => x.toString(16).padStart(2, "0")).join("");
async function adminLogin(b, req, env) {
  const kv = env.DATA;
  const ipKey = "pinf:" + (await shortHash(req.headers.get("cf-connecting-ip") || "unbekannt"));
  const ipFails = Number(await kv.get(ipKey)) || 0, allFails = Number(await kv.get("pinf:all")) || 0;
  if (ipFails >= PIN_MAX_IP || allFails >= PIN_MAX_ALL) return json({ error: "locked", minutes: PIN_WIN_S / 60 }, 429);
  const given = String(b.pin || "").trim();
  const isOwner = !!env.OWNER_PIN && same(given, String(env.OWNER_PIN).trim());
  const isStaff = !isOwner && !!env.STAFF_PIN && same(given, String(env.STAFF_PIN).trim());
  if (!isOwner && !isStaff) {
    await kv.put(ipKey, String(ipFails + 1), { expirationTtl: PIN_WIN_S });
    await kv.put("pinf:all", String(allFails + 1), { expirationTtl: PIN_WIN_S });
    if (allFails + 1 === PIN_MAX_ALL) await tgAll(env, "⚠️ Sehr viele falsche PIN-Eingaben im Inhaberbereich der Website. Die Anmeldung ist für " + PIN_WIN_S / 60 + " Minuten für alle gesperrt. Falls das nicht ihr wart: PINs in Cloudflare ändern (OWNER_PIN / STAFF_PIN).");
    await sleep(1000); // bremst das Ausprobieren von PINs
    return json({ error: "pin", left: Math.max(0, PIN_MAX_IP - ipFails - 1) }, 403);
  }
  await kv.delete(ipKey);
  const role = isOwner ? "owner" : "staff", token = rndHex(24), exp = Date.now() + ADM_TTL_S * 1000;
  await setJSON(kv, "adm:" + (await sha256Hex(token)), { role, exp, t: Date.now() }, { expirationTtl: ADM_TTL_S });
  return json({ ok: true, role, token, exp });
}
async function adminSession(b, env) {
  const tok = String((b && b.sess) || "");
  if (!/^[0-9a-f]{48}$/.test(tok)) return null;
  const s = await getJSON(env.DATA, "adm:" + (await sha256Hex(tok)));
  if (!s || !(s.exp > Date.now()) || (s.role !== "owner" && s.role !== "staff")) return null;
  // PIN in Cloudflare geändert oder entfernt -> Mitarbeiter-Sitzungen enden mit dem fehlenden Secret
  if (s.role === "staff" && !env.STAFF_PIN) return null;
  if (s.role === "owner" && !env.OWNER_PIN) return null;
  return s;
}
async function adminLogout(b, env) {
  const tok = String((b && b.sess) || "");
  if (/^[0-9a-f]{48}$/.test(tok)) await env.DATA.delete("adm:" + (await sha256Hex(tok)));
}

// Für die externe Überwachung (z. B. UptimeRobot, siehe docs/MONITORING.md): GET /api/health
// Antwort 200 = alles in Ordnung, 503 = etwas Wichtiges fehlt. Keine geheimen Daten, nur kurze Prüfungen (Speicher, Datenbank, Archiv,
// Cron läuft, letzter Selbsttest). Nur lesend (keine KV-Schreibvorgänge), Ergebnis 60 Sekunden im Cloudflare-Cache.
async function health(env) {
  const kv = env.DATA, now = Date.now();
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null, ck = new Request("https://pizzeria-koenigspalast.de/__health");
  if (cache) { try { const hit = await cache.match(ck); if (hit) return hit; } catch (e) {} }
  const c = {};
  try { await kv.get("status"); c.speicher = "ok"; } catch (e) { c.speicher = "fehler"; }
  try { if (env.DB) { await (await db(env)).prepare("SELECT 1").first(); c.datenbank = "ok"; } else c.datenbank = "fehlt"; } catch (e) { c.datenbank = "fehler"; }
  try { if (env.ARCHIVE) { await env.ARCHIVE.head("selbsttest/letzter-test.txt"); c.archiv = "ok"; } else c.archiv = "fehlt"; } catch (e) { c.archiv = "fehler"; }
  // Läuft die Zeitsteuerung? Der Cron schreibt alle 10 Minuten "cronlast".
  const cl = Number(await kv.get("cronlast")) || 0;
  c.zeitsteuerung = cl && now - cl < 25 * 60000 ? "ok" : "verzögert";
  const sc = await getJSON(kv, "selfcheck");
  const bad = sc && Array.isArray(sc.res) ? sc.res.filter((x) => !x.ok).map((x) => x.n) : [];
  c.selbsttest = sc ? (bad.length ? bad.length + " Problem(e): " + bad.join(", ") : "ok") + " (" + new Date(sc.t).toISOString().slice(0, 16) + ")" : "noch keiner";
  const ok = c.speicher === "ok" && c.datenbank !== "fehler" && c.archiv !== "fehler" && c.zeitsteuerung === "ok";
  const out = { ok, t: now, pruefungen: c };
  const res = new Response(JSON.stringify(out), { status: ok ? 200 : 503, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "max-age=60" } });
  if (cache) { try { await cache.put(ck, res.clone()); } catch (e) {} }
  return res;
}

async function handleApi(req, env) {
  const kv = env.DATA;
  const path = new URL(req.url).pathname.replace(/\/+$/, "").replace(/^\/api/, "");

  if (req.method === "GET") {
    if (path === "/health") return health(env);
    if (path === "/status") {
      const s = (await getJSON(kv, "status")) || {};
      const m = await getJSON(kv, "pmode");
      if (m && m.until > Date.now()) s.pmode = m;
      return json(s);
    }
    if (path === "/prices") return json((await getJSON(kv, "prices")) || {});
    if (path === "/events") return json((await getJSON(kv, "events")) || {});
    if (path === "/rating") return json((await getJSON(kv, "rating")) || {});
    if (path === "/ops") { const o = await getOps(env); return json({ wait: o.wait || null, delOff: !!o.delOff, out: o.out || [] }); }
    if (path === "/popular") return json((await getJSON(kv, "popular")) || { keys: [] });
    if (path === "/ordno") {
      const sp = new URL(req.url).searchParams, oid = sp.get("id") || "", tk = sp.get("t") || "";
      if (!/^\d+:[a-z0-9]+$/.test(oid)) return json({}, 400);
      const o = await getJSON(kv, "o:" + oid);
      // Stand nur mit passendem geheimem Schlüssel. Bestellungen von vor der Umstellung (ohne Schlüssel) laufen nach 5 Std. aus der Anzeige.
      if (!o || (o.trk && !same(String(tk), String(o.trk)))) return json({});
      return json({ no: o.no || null, paid: !!o.paid, st: o.status || "", type: o.type || "" });
    }
    if (path === "/config") return json({ route: !!env.GOOGLE_MAPS_KEY, pay: PAY_ENABLED && !!env.STRIPE_SECRET_KEY && !!env.STRIPE_WEBHOOK_SECRET, tg: (await kv.get("tgstatus")) || "-", rt: (await kv.get("rtstatus")) || "-", inv: !!env.RESEND_API_KEY, acct: !!env.DB, ts: env.TURNSTILE_SECRET ? TS_SITEKEY : "", tsv: (await kv.get("tsstatus")) || "-", iv: (await kv.get("invstatus")) || "-" });
    return json({ error: "not found" }, 404);
  }

  if (req.method === "POST") {
    if (path === "/stripe-webhook") return handleStripeWebhook(req, env); // braucht den Rohtext
    let b = {};
    try { b = await req.json(); } catch (e) {}

    if (path === "/orders") return saveOrder(b, req, env); // öffentlich (WhatsApp-Anfragen)
    if (path === "/tg-webhook") return tgWebhook(req, b, env); // Telegram-Nachrichten sofort
    if (path === "/claude-reply") return claudeReply(b, env); // Antwort der Claude-Aufgabe, nur mit gültiger Rückmelde-ID
    if (path.startsWith("/acct/")) return handleAcct(path, b, req, env); // Kundenkonto
    if (path === "/route") return handleRoute(b, req, env); // öffentlich, begrenzt
    if (path === "/checkout") return handleCheckout(b, req, env); // öffentlich, begrenzt

    // Anmeldung (P1.1): Der PIN wird nur einmal bei /login geschickt. Danach gilt ein Sitzungsschlüssel (12 Stunden).
    // Zwei PINs: OWNER_PIN sieht alles, STAFF_PIN alles außer Kundenliste und Bestellhistorie (Rechte wie bisher).
    if (path === "/login") return adminLogin(b, req, env);
    if (path === "/logout") { await adminLogout(b, env); return json({ ok: true }); }
    const sess = await adminSession(b, env);
    if (!sess) return json({ error: "session" }, 401);
    const isOwner = sess.role === "owner";
    if (path === "/status") {
      if (b.kind === "pmode") {
        if ((b.mode === "d" || b.mode === "e") && Number(b.until) > Date.now()) {
          await setJSON(kv, "pmode", { mode: b.mode, until: Number(b.until) });
        } else await kv.delete("pmode");
        return json({});
      }
      if (b.state === "open" || b.state === "closed") {
        const v = { state: b.state, set: Date.now(), expires: Date.now() + GUELTIG_MS };
        await setJSON(kv, "status", v);
        return json(v);
      }
      await kv.delete("status"); // "auto"
      return json({});
    }
    if (path === "/prices") {
      const p = b.prices && typeof b.prices === "object" ? b.prices : {};
      if (Object.keys(p).length) await setJSON(kv, "prices", { prices: p });
      else await kv.delete("prices");
      return json({ ok: true });
    }
    if (path === "/rating") {
      if (b.clear) { await kv.delete("rating"); return json({ ok: true }); }
      const score = Number(String(b.score).replace(",", "."));
      const count = Math.floor(Number(b.count));
      if (!(score >= 0 && score <= 10) || !(count >= 1 && count <= 1000000)) return json({ error: "invalid" }, 400);
      await setJSON(kv, "rating", { score: score.toFixed(1).replace(".", ","), count, updated: Date.now() });
      return json({ ok: true });
    }
    if (path === "/customers/list") {
      if (!isOwner) return json({ error: "forbidden" }, 403);
      if (!env.DB) return json({ customers: [] });
      const D = await db(env);
      const r = await D.prepare("SELECT c.id, c.email, c.name, c.phone, c.street, c.hnr, c.plz, c.city, c.created, c.last_seen, COUNT(o.id) AS n, MAX(o.t) AS last_order, COALESCE(SUM(CASE WHEN o.pay != 'wa' THEN o.total ELSE 0 END), 0) AS sum FROM customers c LEFT JOIN cust_orders o ON o.cid = c.id GROUP BY c.id ORDER BY c.created DESC LIMIT 2000").all();
      return json({ customers: r.results || [] });
    }
    if (path === "/customers/delete") {
      if (!isOwner) return json({ error: "forbidden" }, 403);
      const id = Math.floor(Number(b.id));
      if (!env.DB || !(id > 0)) return json({ error: "invalid" }, 400);
      await deleteCustomer(await db(env), id);
      return json({ ok: true });
    }
    if (path === "/orders/list") {
      if (!isOwner) return json({ error: "forbidden" }, 403);
      return json({ orders: await listOrders(kv) });
    }
    if (path === "/orders/delete") {
      if (!isOwner) return json({ error: "forbidden" }, 403);
      if (b.all) {
        const { keys } = await kv.list({ prefix: "o:" });
        await Promise.all(keys.map((x) => kv.delete(x.name)));
      } else if (typeof b.id === "string" && /^\d+:[a-z0-9]+$/.test(b.id)) {
        await kv.delete(`o:${b.id}`);
      }
      return json({ ok: true });
    }
  }
  return json({ error: "not found" }, 404);
}

// ---------- Eventtage der YAYLA Arena ----------
const dec = (s) =>
  s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
const pad = (n) => String(n).padStart(2, "0");

// Texte von fremden Seiten: Tags und spitze Klammern entfernen, Länge begrenzen (Schutz vor eingeschleustem HTML/Script)
const cleanText = (s, n) => dec(String(s || "")).replace(/<[^>]*>/g, " ").replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, n);
export function parseEvents(html) {
  const out = [];
  const items = html.split('class="archive-list__item"').slice(1);
  for (const it of items) {
    const dm = it.match(/(\d{2})\.(\d{2})\.(\d{4})/);
    const sm = it.match(/yayla-arena\.de\/event\/([^/"]+)\//);
    const bm = it.match(/Beginn:\s*(\d{1,2}:\d{2})/) || it.match(/(\d{1,2}:\d{2}) Uhr/);
    if (!dm || !sm || !bm) continue;
    const tm = it.match(/class="title">\s*([^<]+?)\s*</);
    const sub = it.match(/class="short-description">\s*([^<]*?)\s*</);
    const [h, m] = bm[1].split(":").map(Number);
    const open = Math.max(0, h * 60 + m - OFFEN_VOR_BEGINN_STUNDEN * 60);
    out.push({
      date: `${dm[3]}-${dm[2]}-${dm[1]}`,
      title: cleanText(tm ? tm[1] : sm[1], 120) || "Veranstaltung",
      subtitle: cleanText(sub ? sub[1] : "", 160),
      start: `${pad(h)}:${pad(m)}`,
      open: `${pad(Math.floor(open / 60))}:${pad(open % 60)}`,
      url: `https://yayla-arena.de/event/${encodeURIComponent(sm[1])}/`,
      _k: `${dm[3]}-${dm[2]}-${dm[1]}|${sm[1]}`,
    });
  }
  return out;
}

// ---------- Rückfrage "noch geöffnet?" bei Veranstaltungen (per Telegram) ----------
// Eishockey (Krefeld Pinguine): erste Frage 4 Stunden nach Beginn, danach stündlich.
// Alle anderen Veranstaltungen: erste Frage 1 Stunde nach Beginn, danach stündlich.
// Antwort "Ja": nach einer Stunde wieder fragen. "Nein" oder keine Antwort in 20 Minuten: Laden auf der Website schließen.
const ASK_TIMEOUT_MS = 20 * 60000;
const ASK_STEP_MS = 3600000;
const ASK_MAX_AFTER_START_MS = 13 * 3600000;
const isHockey = (e) => /pinguine/i.test((e && e.title) || "");
function tzOffsetMs(ts) {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(ts));
  const g = (t) => Number(p.find((x) => x.type === t).value);
  return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - ts;
}
function berlinEpoch(date, hm) {
  const [y, mo, d] = date.split("-").map(Number), [h, mi] = hm.split(":").map(Number);
  const base = Date.UTC(y, mo - 1, d, h, mi);
  let ts = base - tzOffsetMs(base);
  ts = base - tzOffsetMs(ts);
  return ts;
}
const berlinDate = (ts) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date(ts));
function nextMorning(now) {
  let t = berlinEpoch(berlinDate(now), "06:00");
  if (t <= now) t = berlinEpoch(berlinDate(now + 86400000), "06:00");
  return t;
}
async function tgApi(env, method, body) {
  try {
    const r = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/" + method, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
    return await r.json().catch(() => ({ ok: false }));
  } catch (e) { return { ok: false }; }
}
async function tgRecipients(env) {
  const raw = env.TELEGRAM_CHAT_ID || (await env.DATA.get("tgchat")) || "";
  return String(raw).split(/[\s,;]+/).filter(Boolean);
}
// ---------- Zugänge: /start im Inhaber-Chat zeigt alle Dienste. Absichtlich OHNE Passwörter (die gehören in einen Passwort-Manager). ----------
const ACCESS = [
  { k: "gmail", i: "📧", n: "Gmail", f: "Geschäftsmail – Schlüssel zu allen anderen Diensten", u: "https://mail.google.com", login: "pizzaundbaguettehausamkonigpal@gmail.com", way: "E-Mail + Passwort (Passwort-Manager)", role: "Inhaberin", note: "Fast alle Dienste melden sich mit „Mit Google anmelden“ über dieses Konto an. Unbedingt Zwei-Faktor-Anmeldung einschalten." },
  { k: "cf", i: "☁️", n: "Cloudflare", f: "Website, Kundendatenbank, alle geheimen Schlüssel", u: "https://dash.cloudflare.com", login: "pizzaundbaguettehausamkonigpal@gmail.com", way: "„Mit Google anmelden“", role: "Super Administrator", note: "Website = Worker „pizzeria“. Schlüssel und PINs: Workers & Pages → pizzeria → Settings → Variables and secrets. Kunden: D1 „pizzeria-kunden“." },
  { k: "gh", i: "🐙", n: "GitHub", f: "Quellcode – jede Änderung geht automatisch online", u: "https://github.com/pizzaundbaguettehausamkonigpal-sudo/Pizzeria-", login: "pizzaundbaguettehausamkonigpal-sudo", way: "„Continue with Google“ (Geschäftsmail)", role: "Eigentümer des Repositorys", note: "Commits auf „main“ werden von Cloudflare in ca. 1 Minute veröffentlicht. Vorschläge von Claude kommen als Pull Request." },
  { k: "stripe", i: "💳", n: "Stripe", f: "Online-Bezahlung, Auszahlungen, Rückerstattungen", u: "https://dashboard.stripe.com", login: "pizzaundbaguettehausamkonigpal@gmail.com", way: "E-Mail + Passwort (Passwort-Manager)", role: "Inhaberin (Züleyha Kivanc)", note: "Rückerstattungen: Zahlungen → Zahlung öffnen → Erstatten. Stripe behält dabei seine Gebühr." },
  { k: "gcp", i: "🗺️", n: "Google Cloud", f: "Lieferkosten, Adressprüfung, Google-Bewertung", u: "https://console.cloud.google.com/?project=exemplary-proxy-515811-t3", login: "pizzaundbaguettehausamkonigpal@gmail.com", way: "Google-Konto (Geschäftsmail)", role: "Inhaber + Abrechnungskonto-Administrator", note: "Projekt „pizzeria-koenigspalast“. Abrechnung über das Konto „Pizzeria Königspalast“ (Lastschrift). Ohne aktive Abrechnung keine Lieferkosten-Berechnung." },
  { k: "resend", i: "✉️", n: "Resend", f: "E-Mail-Versand: Bestätigungen, Rechnungen, Warnungen", u: "https://resend.com/login", login: "pizzaundbaguettehausamkonigpal@gmail.com", way: "„Continue with Google“", role: "Inhaber", note: "Verschickt von @pizzeria-koenigspalast.de. Die DNS-Einträge dafür nicht löschen." },
  { k: "ionos", i: "🌐", n: "IONOS", f: "Domain pizzeria-koenigspalast.de (jährlich bezahlen!)", u: "https://login.ionos.de", login: "IONOS-Kundennummer bzw. hinterlegte E-Mail", way: "Kundennummer/E-Mail + Passwort (Passwort-Manager)", role: "Vertragsinhaber", note: "Läuft die Zahlung aus, ist die Website offline. Rechnungs-E-Mail auf die Geschäftsmail stellen. DNS nicht ohne Not ändern." },
  { k: "web", i: "🍕", n: "Website-Inhaberbereich", f: "Öffnen/Schließen, Preise, Bestellungen", u: "https://pizzeria-koenigspalast.de", login: "Inhaber-PIN (Mitarbeiter: Mitarbeiter-PIN)", way: "Ganz unten auf der Website „Inhaber“ antippen", role: "Inhaber", note: "PINs ändern: Cloudflare → pizzeria → Variables and secrets → OWNER_PIN / STAFF_PIN." },
  { k: "tg", i: "🤖", n: "Telegram-Bot", f: "Bestellungen aufs Handy, Befehle wie „status“", u: "https://t.me/BotFather", login: "Telegram-Konto, das den Bot angelegt hat", way: "Telegram-App → @BotFather", role: "Bot-Besitzer", note: "Befehle: „hilfe“. Neuer Bot-Schlüssel: @BotFather → /revoke, dann in Cloudflare TELEGRAM_BOT_TOKEN ersetzen." },
  { k: "claude", i: "🧠", n: "Claude", f: "Automatische Fehlerbehebung per Telegram-Button", u: "https://claude.ai/code/routines", login: "Claude-Konto von Abuzer", way: "claude.ai", role: "Besitzer der Aufgabe „Website-Fehler beheben“", note: "Startlink und Schlüssel stehen in Cloudflare als CLAUDE_FIX_URL / CLAUDE_FIX_TOKEN." },
];
// Inhaber-Chats: erste Empfänger-ID plus TELEGRAM_OWNER_IDS (Komma-Liste in Cloudflare)
function ownerIds(env, ids) {
  const extra = String(env.TELEGRAM_OWNER_IDS || "").split(/[\s,;]+/).filter(Boolean);
  return [...new Set([String((ids && ids[0]) || ""), ...extra].filter(Boolean))];
}
function lockedText(chat) {
  return "🔒 Diese Funktion (Zugänge, Fragen an Claude) ist nur für Inhaber freigeschaltet.\n\nDeine Chat-ID: " + chat + "\n\nZum Freischalten diese Nummer in Cloudflare bei TELEGRAM_OWNER_IDS eintragen (Workers & Pages → pizzeria → Settings → Variables and secrets).";
}
// ---------- Hauptmenü (/start) mit Knöpfen ----------
const ASK_PROMPT = "🧠 Schreib jetzt deine Frage an Claude";
const BACK = [{ text: "🏠 Hauptmenü", callback_data: "m:home" }];
async function tgShow(env, chat, msgId, text, kb) {
  if (msgId) { const r = await tgApi(env, "editMessageText", { chat_id: chat, message_id: msgId, text, reply_markup: kb, disable_web_page_preview: true }); if (r && (r.ok || /not modified/i.test(String(r.description || "")))) return r; }
  return tgApi(env, "sendMessage", { chat_id: chat, text, reply_markup: kb, disable_web_page_preview: true });
}
async function shopText(env) {
  const ops = await getOps(env), st = await getJSON(env.DATA, "status"), now = Date.now();
  const ov = st && st.state && st.expires > now ? st.state : "";
  const bis = ov ? " (bis " + new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", weekday: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(st.expires)) + ")" : "";
  return { ops, ov, text: "🏪 Laden: " + (ov === "open" ? "von Hand GEÖFFNET" + bis : ov === "closed" ? "von Hand GESCHLOSSEN" + bis : "automatisch (normale Zeiten + Eventtage)") + "\n🛵 Lieferung: " + (ops.delOff ? "PAUSIERT" : "an") + "\n⏱ Wartezeit: " + (ops.wait ? ops.wait + " Minuten" : "normal") + "\n⛔ Ausverkauft: " + ((ops.out || []).map(outLabel).join(", ") || "nichts") };
}
async function mainMenu(env, chat, isOwn, msgId) {
  const s = await shopText(env);
  const kb = [
    [{ text: "🏪 Laden & Lieferung", callback_data: "m:shop" }],
    [{ text: "🥫 Ausverkauft / wieder da", callback_data: "m:out" }, { text: "⏱ Wartezeit", callback_data: "m:wait" }],
    [{ text: "🧾 Bestellungen & Rechnungen", callback_data: "m:ord" }, { text: "🔍 Website prüfen", callback_data: "m:chk" }],
  ];
  if (isOwn) kb.push([{ text: "🧠 Claude fragen", callback_data: "m:ask" }, { text: "🔐 Zugangsdaten", callback_data: "m:acc" }]);
  kb.push([{ text: "❓ Alle Befehle", callback_data: "m:help" }]);
  if (!msgId && !(await env.DATA.get("kb:" + chat))) {
    await tgApi(env, "sendMessage", { chat_id: chat, text: "👇 Unten ist jetzt der Knopf „🏠 Menü“ – damit kommst du jederzeit hierher.", reply_markup: { keyboard: [[{ text: "🏠 Menü" }]], resize_keyboard: true, is_persistent: true } });
    await env.DATA.put("kb:" + chat, "1");
    await tgApi(env, "setMyCommands", { commands: [{ command: "start", description: "Hauptmenü mit allen Funktionen" }, { command: "help", description: "Alle Befehle" }] });
  }
  return tgShow(env, chat, msgId, "🍕 Hauptmenü – Pizza & Baguettehaus\n\n" + s.text + "\n\nWas möchtest du tun?", { inline_keyboard: kb });
}
async function menuAction(env, chat, isOwn, p, msgId) {
  const kv = env.DATA, a = p[0];
  const saveOps = (o) => setJSON(kv, "ops", o);
  if (a === "home") return mainMenu(env, chat, isOwn, msgId);
  if (a === "st" || a === "del" || a === "shop") {
    if (a === "st") { if (p[1] === "open" || p[1] === "closed") await setJSON(kv, "status", { state: p[1], set: Date.now(), expires: Date.now() + GUELTIG_MS }); else if (p[1] === "auto") await kv.delete("status"); }
    if (a === "del") { const o = await getOps(env); o.delOff = p[1] === "off"; await saveOps(o); }
    const s = await shopText(env);
    return tgShow(env, chat, msgId, s.text + "\n\nLaden auf der Website:\n• Geöffnet/Geschlossen gilt bis zu 16 Stunden, danach wieder automatisch.", { inline_keyboard: [
      [{ text: (s.ov === "open" ? "✔️ " : "") + "🟢 Jetzt geöffnet", callback_data: "m:st:open" }, { text: (s.ov === "closed" ? "✔️ " : "") + "🔴 Jetzt geschlossen", callback_data: "m:st:closed" }],
      [{ text: (!s.ov ? "✔️ " : "") + "🕒 Automatisch (normale Zeiten)", callback_data: "m:st:auto" }],
      [s.ops.delOff ? { text: "🛵 Lieferung wieder AN", callback_data: "m:del:on" } : { text: "🛵 Lieferung PAUSIEREN", callback_data: "m:del:off" }],
      BACK] });
  }
  if (a === "wait" || a === "w") {
    if (a === "w") { const o = await getOps(env); const n = Number(p[1]); if (n >= 10 && n <= 180) o.wait = n; else delete o.wait; await saveOps(o); }
    const o = await getOps(env), b = (n) => ({ text: (o.wait === n ? "✔️ " : "") + n + " Min", callback_data: "m:w:" + n });
    return tgShow(env, chat, msgId, "⏱ Wartezeit (Zubereitung): " + (o.wait ? o.wait + " Minuten" : "normal") + "\n\nKunden sehen die Wartezeit auf der Website und in der Lieferzeit-Mail.", { inline_keyboard: [[b(20), b(30), b(45)], [b(60), b(75), b(90)], [{ text: (!o.wait ? "✔️ " : "") + "Normal", callback_data: "m:w:0" }], BACK] });
  }
  if (a === "out" || a === "o") {
    let menu = null;
    try { menu = await (await env.ASSETS.fetch(new URL("/menu.json", "https://pizzeria-koenigspalast.de"))).json(); } catch (e) {}
    const tops = ((menu && menu.TOPS) || []).map((t) => t[0]);
    const o = await getOps(env); o.out = o.out || [];
    if (a === "o") {
      if (p[1] === "all") o.out = [];
      else if (/^(p28|p24|bag)$/.test(p[1])) { const t = "__" + p[1]; o.out = o.out.includes(t) ? o.out.filter((x) => x !== t) : [...o.out, t]; }
      else { const name = tops[Number(p[1])]; if (name) { const t = name.toLowerCase(); o.out = o.out.includes(t) ? o.out.filter((x) => x !== t) : [...o.out, t].slice(0, 30); } }
      await saveOps(o);
    }
    const sp = (k, label) => ({ text: (o.out.includes("__" + k) ? "⛔ " : "✅ ") + label, callback_data: "m:o:" + k });
    const rows = [[sp("p28", "🍕 Großer Teig (28 cm)"), sp("p24", "🍕 Kleiner Teig (24 cm)")], [sp("bag", "🥖 Baguettes")]];
    for (let i = 0; i < tops.length; i += 2) rows.push(tops.slice(i, i + 2).map((n, j) => ({ text: (o.out.includes(n.toLowerCase()) ? "⛔ " : "✅ ") + n, callback_data: "m:o:" + (i + j) })));
    rows.push([{ text: "✅ Alles wieder verfügbar", callback_data: "m:o:all" }], BACK);
    return tgShow(env, chat, msgId, "🥫 Ausverkauft\nOben: Teig und Baguettes. Darunter die Zutaten.\nAntippen schaltet um: ✅ = verfügbar, ⛔ = ausverkauft. Was aus ist, kann auf der Website nicht bestellt werden.\n\nAktuell aus: " + (o.out.map(outLabel).join(", ") || "nichts") + "\n\nEinzelne Gerichte per Nachricht, z. B. „hawaii aus“ / „hawaii an“.", { inline_keyboard: rows });
  }
  if (a === "ord") return tgShow(env, chat, msgId, "🧾 Bestellungen & Rechnungen\n\n• Neue Bestellungen kommen automatisch hier rein – mit den Knöpfen ✅ Angenommen, 🍕 Fertig und 🛵 Unterwegs. Der Kunde bekommt dazu eine E-Mail.\n• Vor-Ort-Bestellung bezahlt? Unter der Bestellung auf „💶 Bar bezahlt“ oder „💳 Karte bezahlt“ tippen (oder z. B. „12 bar“ / „12 karte“ schreiben). Erst dann zählt sie zum Umsatz, und die Rechnung geht automatisch raus.\n• Online bezahlte Bestellungen haben schon eine Rechnung.\n• Rechnung nochmal schicken (z. B. Kunde hat sie nicht bekommen): „rechnung 12“ schreiben.\n• Falsch als bezahlt markiert oder Geld zurückgegeben? „storno 12“ (nur Inhaber) erstellt eine Stornorechnung und bucht den Umsatz zurück.\n• Alle Rechnungen werden automatisch im Archiv (Cloudflare R2) abgelegt: „archiv“ zeigt den Stand.\n• Geht eine Nachricht oder Mail mal nicht raus, versucht es das System automatisch erneut. Klappt es nach mehreren Stunden nicht, kommt hier eine Warnung.\n• Jeden Abend um 23:30 kommt der Tagesbericht.", { inline_keyboard: [BACK] });
  if (a === "chk") { await tgShow(env, chat, msgId, "🔍 Website wird geprüft …", { inline_keyboard: [BACK] }); const ct = await selfCheck(env, true); return tgApi(env, "sendMessage", { chat_id: chat, text: ct.slice(0, 4000), reply_markup: isOwn ? fixMarkup(env, ct) : undefined }); }
  if (a === "help") { const t = await opsCommand(env, "hilfe"); return tgShow(env, chat, msgId, t, { inline_keyboard: [BACK] }); }
  if (a === "ask" || a === "acc") {
    if (!isOwn) return tgApi(env, "sendMessage", { chat_id: chat, text: lockedText(chat) });
    if (a === "acc") return accessReply(env, chat, "menu");
    return tgApi(env, "sendMessage", { chat_id: chat, text: ASK_PROMPT + " (einfach antworten):", reply_markup: { force_reply: true, input_field_placeholder: "z. B. Wie ändere ich einen Preis?" } });
  }
}
async function accessReply(env, chat, key, msgId) {
  if (!key || key === "menu") {
    const text = "🔐 Zugänge – Pizza & Baguettehaus am Königspalast\n\nTippe auf einen Dienst, um Login-Adresse, Benutzer und Anmeldeweg zu sehen. Passwörter stehen hier absichtlich nicht – die gehören in einen Passwort-Manager.\n\n" + ACCESS.map((a) => a.i + " " + a.n + " – " + a.f).join("\n");
    const kb = ACCESS.map((a) => [{ text: a.i + " " + a.n + " – " + a.f.split(/[,:–(]/)[0].trim(), callback_data: "acc:" + a.k }]).concat([[{ text: "🏠 Hauptmenü", callback_data: "m:home" }]]);
    return tgApi(env, "sendMessage", { chat_id: chat, text, reply_markup: { inline_keyboard: kb } });
  }
  const a = ACCESS.find((x) => x.k === key);
  if (!a) return;
  const text = a.i + " " + a.n + "\n" + a.f + "\n\n🔗 Anmelden: " + a.u + "\n👤 Login: " + a.login + "\n🔑 Anmeldeweg: " + a.way + "\n🎖 Rolle: " + a.role + "\n\nℹ️ " + a.note;
  return tgApi(env, "sendMessage", { chat_id: chat, text, disable_web_page_preview: true, reply_markup: { inline_keyboard: [[{ text: "🔗 " + a.n + " öffnen", url: a.u }], [{ text: "⬅️ Alle Dienste", callback_data: "acc:menu" }]] } });
}
// ---------- Claude-Fehlerbehebung: startet die Claude-Aufgabe (Abo) über ihren API-Startlink ----------
// Vorführung: sieht aus wie die echte Morgen-Warnung, ist aber als DEMO markiert
async function demoError(env, chat) {
  const res = [
    { n: "Veranstaltungen (YAYLA Arena)", ok: false, d: "Keine Termine gespeichert", fix: "Veranstaltungskalender der Arena erreichbar? Hat sich die Seite der Arena geändert?" },
    { n: "Speicher (Cloudflare KV)", ok: true, d: "ok" }, { n: "Website-Dateien", ok: true, d: "ok" }, { n: "Speisekarte und Preisberechnung", ok: true, d: "7 Kategorien" },
    { n: "Online-Zahlung (Stripe)", ok: true, d: "ok" }, { n: "Telegram-Bot", ok: true, d: "ok" }, { n: "E-Mail-Versand (Resend)", ok: true, d: "ok" },
  ];
  await setJSON(env.DATA, "selfcheck_demo", { t: Date.now(), res }, { expirationTtl: 86400 });
  const when = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date());
  const text = "⚠️ Website-Prüfung " + when + ": 1 Problem gefunden (🎬 DEMO – nur zur Vorführung, die Website läuft normal)\n\n❌ Veranstaltungen (YAYLA Arena)\n   Keine Termine gespeichert\n   Was tun: Veranstaltungskalender der Arena erreichbar? Hat sich die Seite der Arena geändert?\n\nIn Ordnung:\n" + res.filter((x) => x.ok).map((x) => "✅ " + x.n + " (" + x.d + ")").join("\n") + "\n\n👉 Tippe auf „Mit Claude beheben“ – Claude untersucht den Fehler und antwortet hier.";
  const kb = env.CLAUDE_FIX_URL && env.CLAUDE_FIX_TOKEN ? { inline_keyboard: [[{ text: "🔧 Mit Claude beheben", callback_data: "fix:demo" }]] } : undefined;
  return tgApi(env, "sendMessage", { chat_id: chat, text, reply_markup: kb });
}
function fixMarkup(env, text) {
  if (!env.CLAUDE_FIX_URL || !env.CLAUDE_FIX_TOKEN || !/^⚠️/.test(String(text || ""))) return undefined;
  return { inline_keyboard: [[{ text: "🔧 Mit Claude beheben", callback_data: "fix:1" }]] };
}
async function claudeFix(env, chat, demo) {
  const kv = env.DATA, say = (t) => tgApi(env, "sendMessage", { chat_id: chat, text: t, disable_web_page_preview: true });
  if (!env.CLAUDE_FIX_URL || !env.CLAUDE_FIX_TOKEN) return say("ℹ️ Die Claude-Fehlerbehebung ist noch nicht eingerichtet (CLAUDE_FIX_URL / CLAUDE_FIX_TOKEN fehlen in Cloudflare).");
  const sc = await getJSON(kv, demo ? "selfcheck_demo" : "selfcheck");
  const bad = ((sc && sc.res) || []).filter((x) => !x.ok);
  if (!bad.length) return say("✅ Der letzte Check hat keine Fehler gefunden – es gibt nichts zu beheben. Schreib „check“ für einen neuen Check.");
  const last = Number(await kv.get("fixlast")) || 0;
  if (!demo && Date.now() - last < 15 * 60000) return say("⏳ Claude wurde vor weniger als 15 Minuten schon gestartet. Bitte das Ergebnis abwarten.");
  const when = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(sc.t));
  const rid = await newReplyId(env, chat, "fix");
  const text = ("ART: FEHLERBERICHT\nRÜCKMELDE-ID: " + rid + (demo ? "\n\nVORFÜHRUNG (kein echter Fehler, die Website läuft): Erkläre den Inhabern kurz und verständlich, was dieser Fehler bedeuten würde, woran es liegen könnte und was du bzw. sie tun würden. Ändere nichts, lege keinen Branch und keinen Pull Request an. Beginne die Antwort mit „Vorführung:“." : "") + "\n\nSelbsttest der Website pizzeria-koenigspalast.de vom " + when + " (Europe/Berlin).\n\nFEHLER:\n" + bad.map((x) => "- " + x.n + ": " + x.d + "\n  Hinweis aus dem Selbsttest: " + x.fix).join("\n") + "\n\nIN ORDNUNG:\n" + sc.res.filter((x) => x.ok).map((x) => "- " + x.n + (x.d ? " (" + x.d + ")" : "")).join("\n")).slice(0, 8000);
  const f = await fireClaude(env, text);
  if (!f.ok) return say(f.msg);
  if (!demo) await kv.put("fixlast", String(Date.now()));
  return say("🔧 Claude sucht jetzt nach der Ursache (" + bad.map((x) => x.n).join(", ") + ").\n\nDie Antwort kommt hier in Telegram, meist nach 1–5 Minuten. Lässt sich der Fehler im Code beheben, schreibt Claude die Korrektur gleich mit – ihr bekommt dann die Buttons „Freigeben“ und „Verwerfen“. Online geht nichts ohne euer OK.");
}
// Startet die Claude-Aufgabe (Abo) über ihren API-Startlink
async function fireClaude(env, text) {
  const kv = env.DATA;
  try {
    const r = await fetch(env.CLAUDE_FIX_URL, { method: "POST", headers: { authorization: "Bearer " + env.CLAUDE_FIX_TOKEN, "anthropic-beta": "experimental-cc-routine-2026-04-01", "anthropic-version": "2023-06-01", "content-type": "application/json" }, body: JSON.stringify({ text: String(text).slice(0, 9000) }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { await kv.put("fixstatus", "fehler-" + r.status + " " + new Date().toISOString()); return { ok: false, msg: "⚠️ Claude konnte nicht gestartet werden (HTTP " + r.status + (r.status === 401 ? ": Schlüssel CLAUDE_FIX_TOKEN ungültig" : r.status === 429 ? ": zu viele Starts oder Abo-Kontingent aufgebraucht" : "") + "). Bitte später erneut versuchen." }; }
    await kv.put("fixstatus", "ok " + new Date().toISOString());
    return { ok: true, url: j.claude_code_session_url || "" };
  } catch (e) {
    return { ok: false, msg: "⚠️ Claude konnte nicht gestartet werden (" + String((e && e.message) || e).slice(0, 100) + ")." };
  }
}
// Einmalige Rückmelde-ID: nur wer sie kennt (die gestartete Claude-Aufgabe), kann in diesen Chat antworten. Gilt 3 Stunden, höchstens 5 Nachrichten.
// Freigeben / Verwerfen / Rückgängig: startet Claude mit dem passenden Auftrag
async function prDecision(env, chat, act, num) {
  const say = (t) => tgApi(env, "sendMessage", { chat_id: chat, text: t });
  if (!/^(ok|no|undo)$/.test(String(act)) || !/^\d{1,6}$/.test(String(num))) return;
  if (!env.CLAUDE_FIX_URL || !env.CLAUDE_FIX_TOKEN) return say("ℹ️ Claude ist nicht eingerichtet.");
  const lk = "prlock:" + num + ":" + act;
  if (await env.DATA.get(lk)) return say("⏳ Läuft schon – bitte kurz warten.");
  await env.DATA.put(lk, "1", { expirationTtl: 300 });
  const art = act === "ok" ? "FREIGABE" : act === "no" ? "VERWERFEN" : "RÜCKGÄNGIG";
  const rid = await newReplyId(env, chat, "pr");
  const f = await fireClaude(env, "ART: " + art + "\nRÜCKMELDE-ID: " + rid + "\nPULL-REQUEST: #" + num + "\n\nDie Inhaber haben im Telegram-Chat auf „" + (act === "ok" ? "Freigeben" : act === "no" ? "Verwerfen" : "Rückgängig machen") + "“ getippt.");
  if (!f.ok) { await env.DATA.delete(lk); return say(f.msg); }
  return say(act === "ok" ? "✅ Wird freigegeben … Claude stellt die Korrektur online und prüft danach die Website. Meldung kommt hier in 2–4 Minuten." : act === "no" ? "❌ Wird verworfen … Claude schließt den Vorschlag. Online ändert sich nichts." : "↩️ Wird rückgängig gemacht … Claude stellt den vorherigen Stand wieder her. Meldung kommt hier in 2–4 Minuten.");
}
async function newReplyId(env, chat, kind) {
  const id = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  await setJSON(env.DATA, "cr:" + id, { chat: String(chat), kind, n: 0, t: Date.now() }, { expirationTtl: 3 * 3600 });
  return id;
}
async function claudeReply(b, env) {
  const id = String((b && b.id) || ""), text = String((b && b.text) || "").trim();
  if (!/^[a-f0-9]{40}$/.test(id) || !text) return json({ error: "ungültig" }, 400);
  const rec = await getJSON(env.DATA, "cr:" + id);
  if (!rec) return json({ error: "unbekannte oder abgelaufene ID" }, 404);
  if (rec.n >= 5) return json({ error: "zu viele Antworten" }, 429);
  rec.n++;
  await setJSON(env.DATA, "cr:" + id, rec, { expirationTtl: 3 * 3600 });
  const head = rec.kind === "fix" ? "🔧 Claude zur Fehlermeldung:\n\n" : rec.kind === "pr" ? "🛠 Claude:\n\n" : "🧠 Claude:\n\n";
  const prOpen = text.match(/PR-NUMMER:\s*#?(\d{1,6})/i), prDone = text.match(/FREIGEGEBEN:\s*#?(\d{1,6})/i);
  const clean = text.replace(/^.*(PR-NUMMER|FREIGEGEBEN):.*$/gim, "").trim();
  const full = head + clean.slice(0, 12000);
  let kb;
  if (prOpen) kb = { inline_keyboard: [[{ text: "✅ Freigeben (online stellen)", callback_data: "pr:ok:" + prOpen[1] }], [{ text: "❌ Verwerfen", callback_data: "pr:no:" + prOpen[1] }]] };
  else if (prDone) kb = { inline_keyboard: [[{ text: "↩️ Rückgängig machen", callback_data: "pr:undo:" + prDone[1] }]] };
  for (let i = 0; i < full.length; i += 3900) await tgApi(env, "sendMessage", { chat_id: rec.chat, text: full.slice(i, i + 3900), disable_web_page_preview: true, reply_markup: i + 3900 >= full.length ? kb : undefined });
  return json({ ok: true });
}
// Freie Frage an Claude aus dem Inhaber-Chat („frage …“)
async function askClaude(env, chat, q) {
  const kv = env.DATA, say = (t) => tgApi(env, "sendMessage", { chat_id: chat, text: t });
  if (!env.CLAUDE_FIX_URL || !env.CLAUDE_FIX_TOKEN) return say("ℹ️ Claude ist noch nicht eingerichtet (CLAUDE_FIX_URL / CLAUDE_FIX_TOKEN fehlen in Cloudflare).");
  if (q.length < 3) return say("Schreib deine Frage direkt hinter „frage“, zum Beispiel:\nfrage Wie ändere ich den Preis der Pizza Margherita?\nfrage Warum kam heute keine Bestell-Mail?");
  const now = Date.now(), last = Number(await kv.get("asklast")) || 0;
  if (now - last < 60000) return say("⏳ Bitte warte eine Minute bis zur nächsten Frage.");
  const hk = "askcnt:" + Math.floor(now / 3600000), cnt = Number(await kv.get(hk)) || 0;
  if (cnt >= 15) return say("⏳ In dieser Stunde wurden schon 15 Fragen gestellt. Bitte später noch einmal.");
  const rid = await newReplyId(env, chat, "ask");
  const f = await fireClaude(env, "ART: FRAGE\nRÜCKMELDE-ID: " + rid + "\n\nFrage der Inhaber (per Telegram):\n" + q.slice(0, 4000));
  if (!f.ok) return say(f.msg);
  await kv.put("asklast", String(now));
  await kv.put(hk, String(cnt + 1), { expirationTtl: 7200 });
  return say("🧠 Deine Frage ist bei Claude angekommen. Die Antwort kommt hier in Telegram, meist nach 1–3 Minuten.");
}
// Holt neue Telegram-Nachrichten: "12 bezahlt" markiert Bestellung 12 als bezahlt (Rechnung geht raus), Ja/Nein für die Rückfrage
async function tgUpdates(env, kv, ids) {
  // Webhook aktiv: Telegram liefert Nachrichten sofort an /api/tg-webhook; hier nur noch die Ja/Nein-Antworten abholen
  if ((await kv.get("tgwh")) === "1") {
    const lastChk = Number(await kv.get("tgwhchk")) || 0;
    if (Date.now() - lastChk > 30 * 60000) {
      await kv.put("tgwhchk", String(Date.now()));
      const info = await tgApi(env, "getWebhookInfo", {});
      if (info && info.ok && info.result && info.result.url !== TG_WH_URL) await kv.delete("tgwh"); // Webhook verloren -> wieder abfragen
    }
    const q = (await getJSON(kv, "tgq")) || [];
    if (q.length) await kv.delete("tgq");
    return q;
  }
  const off = Number(await kv.get("tgoff")) || 0;
  const r = await tgApi(env, "getUpdates", off ? { offset: off } : {});
  const list = (r && r.result) || [];
  const out = await tgProcess(env, ids, list);
  if (list.length) await kv.put("tgoff", String(Math.max(...list.map((u) => u.update_id)) + 1));
  if (r && r.ok) await ensureWebhook(env, kv);
  return out;
}
const TG_WH_URL = "https://pizzeria-koenigspalast.de/api/tg-webhook";
async function tgWhSecret(env) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(env.TELEGRAM_BOT_TOKEN || "") + ":pizzeria-webhook"));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
}
async function ensureWebhook(env, kv) {
  const r = await tgApi(env, "setWebhook", { url: TG_WH_URL, secret_token: await tgWhSecret(env), allowed_updates: ["message", "callback_query"] });
  if (r && r.ok) { await kv.put("tgwh", "1"); await kv.put("tgwhchk", String(Date.now())); await kv.delete("tgwhstatus"); }
  else await kv.put("tgwhstatus", String(JSON.stringify(r || {})).slice(0, 200) + " " + new Date().toISOString());
}
// Telegram schickt jede Nachricht sofort hierher (nur mit dem geheimen Kopf-Wert)
async function tgWebhook(req, b, env) {
  if (!env.TELEGRAM_BOT_TOKEN || req.headers.get("x-telegram-bot-api-secret-token") !== (await tgWhSecret(env))) return json({ error: "forbidden" }, 403);
  const kv = env.DATA, ids = await tgRecipients(env);
  const out = await tgProcess(env, ids, [b]);
  if (out.length) { const q = (await getJSON(kv, "tgq")) || []; await setJSON(kv, "tgq", q.concat(out).slice(-50), { expirationTtl: 86400 }); }
  return json({ ok: true });
}
async function tgProcess(env, ids, list) {
  const out = [];
  for (const u of list) {
    try {
      if (u.callback_query) {
        const cq = u.callback_query, from = String(cq.message && cq.message.chat && cq.message.chat.id);
        const parts = String(cq.data || "").split(":");
        await tgApi(env, "answerCallbackQuery", { callback_query_id: cq.id });
        if (ids.includes(from) && (parts[0] === "ja" || parts[0] === "nein")) out.push({ ans: parts[0], id: parts[1] });
        if (ids.includes(from) && parts[0] === "st") await setOrderStatus(env, parts[1], parts[2], from);
        if (ids.includes(from) && parts[0] === "pay" && PAY_METHODS[parts[2]]) await markPaid(env, String(parts[1] || "").toUpperCase(), from, parts[2]);
        if (parts[0] === "sto") { const own = ownerIds(env, ids); if (!own.includes(from)) await tgApi(env, "sendMessage", { chat_id: from, text: lockedText(from) }); else if (parts[1] === "ok") await stornoDo(env, from, String(parts[2] || "").toUpperCase()); else await tgApi(env, "sendMessage", { chat_id: from, text: "Abgebrochen, nichts storniert." }); }
        const own = ownerIds(env, ids);
        if ((parts[0] === "acc" || parts[0] === "fix") && !own.includes(from)) await tgApi(env, "sendMessage", { chat_id: from, text: lockedText(from) });
        if (parts[0] === "acc" && own.includes(from)) await accessReply(env, from, parts[1], cq.message && cq.message.message_id);
        if (parts[0] === "fix" && own.includes(from)) await claudeFix(env, from, parts[1] === "demo");
        if (parts[0] === "m" && ids.includes(from)) await menuAction(env, from, own.includes(from), parts.slice(1), cq.message && cq.message.message_id);
        if (parts[0] === "pr") { if (own.includes(from)) await prDecision(env, from, parts[1], parts[2]); else await tgApi(env, "sendMessage", { chat_id: from, text: lockedText(from) }); }
      } else if (u.message && u.message.text && ids.includes(String(u.message.chat.id))) {
        const raw = u.message.text.trim().toLowerCase();
        const pm = raw.match(/^(?:nr\.?\s*|#)?(o?\d{1,6})\s*(?:ist\s+)?bezahlt[.!]?$/) || raw.match(/^bezahlt:?\s*(?:nr\.?\s*|#)?(o?\d{1,6})[.!]?$/);
        if (pm) { await markPaid(env, pm[1].toUpperCase(), String(u.message.chat.id)); continue; }
        // „12 bar“, „12 karte“, „12 bar bezahlt“, „12 mit karte bezahlt“
        const pk = raw.match(/^(?:nr\.?\s*|#)?(o?\d{1,6})\s+(?:ist\s+)?(?:mit\s+)?(bar|karte|ec|ec-karte|ec karte)(?:\s+bezahlt)?[.!]?$/);
        if (pk) { await markPaid(env, pk[1].toUpperCase(), String(u.message.chat.id), pk[2] === "bar" ? "bar" : "karte"); continue; }
        // „rechnung 12“ / „12 rechnung“: Rechnung erneut senden
        const rm = raw.match(/^\/?(?:rechnung|beleg)\s+(?:nr\.?\s*|#)?(o?\d{1,6})(?:\s+(?:erneut|nochmal|neu)(?:\s+senden)?)?[.!]?$/) || raw.match(/^(?:nr\.?\s*|#)?(o?\d{1,6})\s+rechnung(?:\s+(?:erneut|nochmal|neu))?(?:\s+senden)?[.!]?$/);
        if (rm) { await resendInvoice(env, rm[1].toUpperCase(), String(u.message.chat.id)); continue; }
        // „storno 12“ (nur Inhaber, mit Rückfrage) und „archiv“
        const sm = raw.match(/^\/?storno\s+(?:nr\.?\s*|#)?(o?\d{1,6})[.!]?$/);
        if (sm) { const mc0 = String(u.message.chat.id); if (ownerIds(env, ids).includes(mc0)) await stornoAsk(env, mc0, sm[1].toUpperCase()); else await tgApi(env, "sendMessage", { chat_id: mc0, text: lockedText(mc0) }); continue; }
        if (/^\/?(archiv|rechnungsarchiv)$/.test(raw)) { await tgApi(env, "sendMessage", { chat_id: String(u.message.chat.id), text: await archiveInfo(env) }); continue; }
        const mc = String(u.message.chat.id), isOwn = ownerIds(env, ids).includes(mc);
        if (u.message.reply_to_message && String(u.message.reply_to_message.text || "").startsWith(ASK_PROMPT)) { if (isOwn) await askClaude(env, mc, u.message.text.trim()); else await tgApi(env, "sendMessage", { chat_id: mc, text: lockedText(mc) }); continue; }
        if (/^(\/start|\/menu|\/menü|start|menü|menu|🏠 menü|hauptmenü)$/.test(raw)) { await mainMenu(env, mc, isOwn); continue; }
        if (/^\/?(zugänge|zugaenge|zugang|zugangsdaten|dienste)$/.test(raw)) { if (isOwn) await accessReply(env, mc, "menu"); else await tgApi(env, "sendMessage", { chat_id: mc, text: lockedText(mc) }); continue; }
        const fq = u.message.text.trim().match(/^\/?(?:frage|claude|ki)(?:\s*[:,-]\s*|\s+|$)([\s\S]*)$/i);
        if (fq) { if (isOwn) await askClaude(env, mc, fq[1].trim()); else await tgApi(env, "sendMessage", { chat_id: mc, text: lockedText(mc) }); continue; }
        if (/^\/?(id|chatid|meine id)$/.test(raw)) { await tgApi(env, "sendMessage", { chat_id: mc, text: "Deine Chat-ID: " + mc + (isOwn ? " (Inhaber)" : "") }); continue; }
        if (/^(demo ?fehler|demofehler|probefehler|testfehler)$/.test(raw)) { if (isOwn) await demoError(env, mc); else await tgApi(env, "sendMessage", { chat_id: mc, text: lockedText(mc) }); continue; }
        if (/^(check|prüfen|pruefen|test|selbsttest)$/.test(raw)) { const ct = await selfCheck(env, true); await tgApi(env, "sendMessage", { chat_id: String(u.message.chat.id), text: ct.slice(0, 4000), reply_markup: ownerIds(env, ids).includes(String(u.message.chat.id)) ? fixMarkup(env, ct) : undefined }); continue; }
        const oc = await opsCommand(env, raw);
        if (oc) { await tgApi(env, "sendMessage", { chat_id: String(u.message.chat.id), text: oc }); continue; }
        const tx = raw.replace(/[^a-zäöü]/g, "");
        if (tx === "ja" || tx === "nein") out.push({ ans: tx, at: u.message.date * 1000 });
      }
    } catch (e) {}
  }
  return out;
}
// Vor-Ort-Bestellung als bezahlt markieren und Rechnung verschicken (an die Geschäftsmail, bei Anforderung auch an den Kunden)
// method: "bar" | "karte" | "" (Art nicht angegeben, z. B. „12 bezahlt“)
async function markPaid(env, no, chat, method) {
  method = String(method || "");
  const kv = env.DATA;
  const reply = (t) => tgApi(env, "sendMessage", { chat_id: chat, text: t });
  try {
    const id = await kv.get("on:" + no);
    const rec = id && (await getJSON(kv, "o:" + id));
    if (!rec) return reply("❓ Bestellung Nr. " + no + " wurde nicht gefunden (Bestellungen werden nach 30 Tagen gelöscht).");
    if (rec.paid) return reply("ℹ️ Bestellung Nr. " + no + " (" + rec.name + ") wurde schon online bezahlt. Die Rechnung ist bereits verschickt.");
    if (rec.pay !== "vorort") return reply("ℹ️ Nr. " + no + " ist eine WhatsApp-Anfrage. Dafür kann keine Rechnung erstellt werden.");
    if (rec.cashPaid) {
      if (!rec.payMethod && PAY_METHODS[method]) {
        rec.payMethod = method;
        await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
        await setLedgerMethod(env, rec);
        return reply("✅ Bei Nr. " + no + " ist jetzt die Zahlart „" + PAY_METHODS[method] + "“ eingetragen.");
      }
      return reply("ℹ️ Bestellung Nr. " + no + " ist schon als bezahlt markiert" + (rec.payMethod ? " (" + PAY_METHODS[rec.payMethod] + ")" : "") + (rec.invNo ? ", Rechnung " + rec.invNo + "." : "."));
    }
    rec.cashPaid = true;
    rec.paidAt = Date.now();
    if (PAY_METHODS[method]) rec.payMethod = method;
    await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
    await sendInvoice(env, rec);
    await addLedger(env, rec);
    const invQ = (await queueOpen(env, rec.id, ["invoice"])).length > 0;
    return reply("✅ Bestellung Nr. " + no + " (" + rec.name + ") ist als bezahlt markiert" + (rec.payMethod ? " (" + PAY_METHODS[rec.payMethod] + ")." : ".") + (rec.invNo ? "\n🧾 Rechnung " + rec.invNo + (rec.invEmail ? (rec.invCust ? " wurde an " + rec.invEmail + " geschickt." : " konnte NICHT an " + rec.invEmail + " geschickt werden.") : " ging an die Geschäftsmail (der Kunde hat keine Rechnung angefordert).") : "\n⚠️ Die Rechnung konnte nicht erstellt werden.") + (invQ ? "\n🔁 Der Rechnungsversand wird automatisch wiederholt. Sofort neu versuchen: „rechnung " + no + "“." : ""));
  } catch (e) {
    return reply("⚠️ Fehler beim Markieren von Nr. " + no + ".");
  }
}
// „rechnung 12“: Rechnung (gleiche Rechnungsnummer) erneut an die Geschäftsmail und, falls angefordert, an den Kunden schicken
async function resendInvoice(env, no, chat) {
  const kv = env.DATA;
  const reply = (t) => tgApi(env, "sendMessage", { chat_id: chat, text: t });
  try {
    const id = await kv.get("on:" + no);
    const rec = id && (await getJSON(kv, "o:" + id));
    if (!rec) return reply("❓ Bestellung Nr. " + no + " wurde nicht gefunden (Bestellungen werden nach 30 Tagen gelöscht).");
    if (rec.pay === "wa") return reply("ℹ️ Nr. " + no + " ist eine WhatsApp-Anfrage. Dafür gibt es keine Rechnung.");
    if (!(rec.paid || rec.cashPaid)) return reply("ℹ️ Nr. " + no + " ist noch nicht bezahlt. Erst „" + no + " bar“ oder „" + no + " karte“, dann geht die Rechnung automatisch raus.");
    if (!env.RESEND_API_KEY) return reply("⚠️ Der Mailversand ist nicht eingerichtet (RESEND_API_KEY fehlt).");
    rec.invBiz = false;
    rec.invCust = false;
    await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
    await sendInvoice(env, rec);
    const fin = (await getJSON(kv, "o:" + rec.id)) || rec;
    const ok = deliveryDone(env, "invoice", fin);
    if (!ok) await queueOpen(env, rec.id, ["invoice"]);
    return reply(ok
      ? "🧾 Rechnung " + fin.invNo + " zu Nr. " + no + " wurde erneut verschickt: an die Geschäftsmail" + (fin.invEmail ? " und an " + fin.invEmail : "") + "."
      : "⚠️ Rechnung " + (fin.invNo || "") + " zu Nr. " + no + " konnte gerade nicht verschickt werden" + (fin.invBiz && fin.invEmail ? " (Geschäftsmail ok, Kunde " + fin.invEmail + " nicht)" : "") + ". Der Versand wird automatisch wiederholt.");
  } catch (e) {
    return reply("⚠️ Fehler beim erneuten Senden der Rechnung zu Nr. " + no + ".");
  }
}
async function runAsk(env) {
  if (!env.TELEGRAM_BOT_TOKEN) return;
  const kv = env.DATA, now = Date.now();
  const ids = await tgRecipients(env);
  if (!ids.length) return;
  const ups = await tgUpdates(env, kv, ids);
  let evs = ((await getJSON(kv, "events")) || {}).events || [];
  if (!evs.length) {
    try { evs = (await (await env.ASSETS.fetch(new URL("/events.json", "https://pizzeria-koenigspalast.de"))).json()).events || []; } catch (e) { evs = []; }
  }
  let active = null;
  for (const e of evs) {
    if (!e.date || !e.start) continue;
    const start = berlinEpoch(e.date, e.start);
    const first = start + (isHockey(e) ? 4 : 1) * 3600000;
    if (now >= first && now <= start + ASK_MAX_AFTER_START_MS && (!active || start > active.start)) active = { e, start, first, key: e.date + "|" + e.start + "|" + e.title };
  }
  const old = await getJSON(kv, "ask");
  const before = JSON.stringify(old);
  let st = old;
  if (active && (!st || st.ev !== active.key)) st = { ev: active.key, next: active.first, pend: null, done: false };
  if (!st) return;
  const owner = ids[0];
  if (st.pend) {
    const hit = ups.filter((u) => (u.id && u.id === st.pend.id) || (u.at && u.at >= st.pend.at - 5000)).pop();
    const ans = hit ? hit.ans : null;
    if (ans === "ja") {
      await setJSON(kv, "status", { state: "open", set: now, expires: st.next + ASK_TIMEOUT_MS + 300000 });
      st.pend = null;
      await tgApi(env, "sendMessage", { chat_id: owner, text: "✅ Alles klar, ich frage in einer Stunde wieder." });
    } else if (ans === "nein" || now >= st.pend.at + ASK_TIMEOUT_MS) {
      await setJSON(kv, "status", { state: "closed", set: now, expires: nextMorning(now) });
      st.pend = null; st.done = true;
      await tgApi(env, "sendMessage", { chat_id: owner, text: (ans === "nein" ? "⛔ Verstanden. " : "⛔ Keine Antwort innerhalb von 20 Minuten. ") + "Der Laden ist auf der Website bis morgen 06:00 Uhr geschlossen. Mit der Inhaber-PIN auf der Website kannst du ihn jederzeit wieder öffnen." });
    }
  } else if (!st.done && active && st.ev === active.key && now >= st.next) {
    const cur = await getJSON(kv, "status");
    if (cur && cur.state === "closed" && cur.expires > now) st.done = true;
    else {
      const id = String(now), e = active.e;
      const r = await tgApi(env, "sendMessage", { chat_id: owner, text: "🕐 Habt ihr noch geöffnet?\n" + e.title + (e.subtitle ? " – " + e.subtitle : "") + "\nBeginn: " + e.start + " Uhr\n\nAntworte mit Ja oder Nein. Ohne Antwort in 20 Minuten wird der Laden auf der Website geschlossen.", reply_markup: { inline_keyboard: [[{ text: "✅ Ja, noch offen", callback_data: "ja:" + id }, { text: "⛔ Nein, schließen", callback_data: "nein:" + id }]] } });
      if (r && r.ok) { st.pend = { at: now, id }; st.next = now + ASK_STEP_MS; }
    }
  }
  if (JSON.stringify(st) !== before) await setJSON(kv, "ask", st);
}

// ---------- Google-Bewertung (Places API, New) ----------
// Holt Bewertung und Anzahl für den Laden und speichert sie unter "rating". Höchstens einmal in 20 Stunden; bei Fehlern frühestens nach 30 Minuten erneut.
async function refreshRating(env) {
  const kv = env.DATA;
  const fail = async (s) => { await kv.put("rtstatus", s); await kv.put("rtwait", String(Date.now() + 1800000)); };
  try {
    if (!env.GOOGLE_MAPS_KEY) return;
    const cur = await getJSON(kv, "rating");
    if (cur && cur.source === "google" && Date.now() - cur.updated < 20 * 3600000) return;
    if (Date.now() < (Number(await kv.get("rtwait")) || 0)) return;
    const H = { "content-type": "application/json", "X-Goog-Api-Key": env.GOOGLE_MAPS_KEY };
    let pid = await kv.get("gplace");
    if (!pid) {
      const r = await fetch("https://places.googleapis.com/v1/places:searchText", { method: "POST", headers: { ...H, "X-Goog-FieldMask": "places.id,places.formattedAddress" }, body: JSON.stringify({ textQuery: "Pizza & Baguettehaus am Königspalast, Westparkstraße 102, 47803 Krefeld", languageCode: "de", regionCode: "DE" }) });
      if (!r.ok) return fail("suche-" + r.status);
      const j = await r.json().catch(() => ({}));
      const hit = (j.places || []).find((p) => /Westparkstra/i.test(p.formattedAddress || ""));
      if (!hit) return fail("nicht-gefunden");
      pid = hit.id;
      await kv.put("gplace", pid);
    }
    const r2 = await fetch("https://places.googleapis.com/v1/places/" + encodeURIComponent(pid), { headers: { ...H, "X-Goog-FieldMask": "rating,userRatingCount,googleMapsUri" } });
    if (!r2.ok) return fail("details-" + r2.status);
    const d = await r2.json().catch(() => ({}));
    if (typeof d.rating !== "number" || !d.userRatingCount) return fail("keine-bewertung");
    await setJSON(kv, "rating", { score: String(d.rating), count: d.userRatingCount, source: "google", url: d.googleMapsUri || "", updated: Date.now() });
    await kv.put("rtstatus", "ok");
  } catch (e) {
    await fail("ausnahme");
  }
}

// ---------- Rechnung (PDF, DIN A4) und Versand per E-Mail (Resend) ----------
const SELLER = { name: "Pizza & Baguettehaus am Königspalast", owner: "Inhaberin: Züleyha Kivanc (Einzelunternehmen)", street: "Westparkstraße 102", city: "47803 Krefeld", phone: "Telefon: 02151 4546528", mail: "pizzaundbaguettehausamkonigpal@gmail.com", tax: "Steuernummer: 117/5187/2618" };
const INV_COPY_TO = "pizzaundbaguettehausamkonigpal@gmail.com";
const INV_START = 1000; // erste Rechnungsnummer = O-1001
const HW = { r: [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584], b: [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584] };
const UMLAUT = { "ä": "a", "ö": "o", "ü": "u", "Ä": "A", "Ö": "O", "Ü": "U", "ß": "b", "é": "e", "è": "e", "á": "a", "à": "a", "ç": "c", "ñ": "n", "ş": "s", "ı": "i", "ğ": "g" };
function cwid(ch, bold) {
  const t = bold ? HW.b : HW.r;
  const code = ch.charCodeAt(0);
  if (code >= 32 && code <= 126) return t[code - 32];
  if (ch === "€") return 556;
  const m = UMLAUT[ch];
  if (m) return t[m.charCodeAt(0) - 32];
  return 556;
}
function cp1252(ch) {
  const c = ch.charCodeAt(0);
  if (c < 128 || (c >= 160 && c <= 255)) return c;
  const M = { "€": 128, "„": 132, "“": 147, "”": 148, "’": 146, "‘": 145, "–": 150, "—": 151, "•": 149 };
  return M[ch] || 63;
}
function pdfEsc(s) {
  let o = "";
  for (const ch of String(s)) {
    const b = cp1252(ch);
    o += b === 92 || b === 40 || b === 41 ? "\\" + String.fromCharCode(b) : b < 32 || b > 126 ? "\\" + b.toString(8).padStart(3, "0") : String.fromCharCode(b);
  }
  return o;
}
function pdfBuild(pages, logo) {
  const objs = [];
  objs.push("<< /Type /Catalog /Pages 2 0 R >>");
  objs.push("<< /Type /Pages /Kids [" + pages.map((_, i) => (5 + i * 2) + " 0 R").join(" ") + "] /Count " + pages.length + " >>");
  objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  pages.forEach((c, i) => {
    objs.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>" + (logo ? " /XObject << /Im1 " + (5 + pages.length * 2) + " 0 R >>" : "") + " >> /Contents " + (6 + i * 2) + " 0 R >>");
    objs.push("<< /Length " + c.length + " >>\nstream\n" + c + "\nendstream");
  });
  if (logo) objs.push("<< /Type /XObject /Subtype /Image /Width " + logo.w + " /Height " + logo.h + " /ColorSpace /" + logo.cs + " /BitsPerComponent 8 /Filter /DCTDecode /Length " + logo.bin.length + " >>\nstream\n" + logo.bin + "\nendstream");
  let out = "%PDF-1.4\n";
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += (i + 1) + " 0 obj\n" + o + "\nendobj\n"; });
  const xr = out.length;
  out += "xref\n0 " + (objs.length + 1) + "\n0000000000 65535 f \n" + offs.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  out += "trailer\n<< /Size " + (objs.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xr + "\n%%EOF\n";
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 255;
  return bytes;
}
// Steuersatz je Position: gepflegter Wert aus menu.json INFO (vat) hat Vorrang (P1.8).
// Sonst bisherige Regel: Getränke 19 %, Milchgetränke und Speisen 7 % (bitte mit dem Steuerberater bestätigen, siehe docs/LEGAL_REVIEW.md).
const invRate = (x) => (x.vat === 7 || x.vat === 19 ? x.vat : x.cat === "getraenke" && !/milch/i.test(x.name || "") ? 19 : 7);
function buildInvoicePdf(rec, logo) {
  const money = (cents) => (cents / 100).toFixed(2).replace(".", ",") + " €";
  const dfmt = (ts) => new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(ts));
  const tfmt = (ts) => new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(ts));
  const pages = [];
  let c = [];
  let y = 0;
  const W = (s, bold, size) => { let w = 0; for (const ch of String(s)) w += cwid(ch, bold); return (w * size) / 1000; };
  const T = (s, x, yy, size, bold, grey, right, arr) => { (arr || c).push((grey ? "0.4 g" : "0 g") + " BT /" + (bold ? "F2" : "F1") + " " + size + " Tf " + (right ? x - W(s, bold, size) : x).toFixed(2) + " " + yy.toFixed(2) + " Td (" + pdfEsc(s) + ") Tj ET"); };
  const Ln = (x1, y1, x2, y2, w) => c.push((w || 0.5) + " w 0.55 G " + x1 + " " + y1 + " m " + x2 + " " + y2 + " l S");
  const Rect = (x, yy, w, h, g) => c.push(g + " g " + x + " " + yy + " " + w + " " + h + " re f");
  const wrap = (s, bold, size, maxW) => {
    const words = String(s).split(/\s+/).filter(Boolean), lines = [];
    let cur = "";
    for (const w of words) { const t = cur ? cur + " " + w : w; if (!cur || W(t, bold, size) <= maxW) cur = t; else { lines.push(cur); cur = w; } }
    if (cur) lines.push(cur);
    return lines.length ? lines : [""];
  };
  const L = 56, R = 539;
  const no = rec.invNo || "O-0000", inDate = rec.invDate || rec.paidAt || rec.t;
  const rows = (rec.items && rec.items.length ? rec.items : [{ name: "Online-Bestellung (Details siehe Zahlungsbeleg)", det: [], qty: 1, unit: (rec.amount || 0) / 100 - (rec.fee || 0), cat: "" }]).map((x) => ({ name: x.name, det: (x.desc && /pfand/i.test(x.desc) ? [x.desc.charAt(0).toUpperCase() + x.desc.slice(1)] : []).concat(x.det || []).concat(x.note ? ["Anmerkung: " + x.note] : []), qty: x.qty, unitC: Math.round(x.unit * 100), rate: invRate(x) }));
  const gross = { 7: 0, 19: 0 };
  rows.forEach((r) => { r.totC = r.unitC * r.qty; gross[r.rate] += r.totC; });
  const base7 = gross[7], base19 = gross[19];
  const addExtra = (label, cents) => {
    if (cents <= 0) return;
    const g = base7 + base19 || 1;
    const a7 = Math.round((cents * base7) / g), a19 = cents - a7;
    if (a7 > 0) rows.push({ name: label + (a19 > 0 ? ", Anteil 7 %" : ""), det: [], qty: 1, unitC: a7, totC: a7, rate: 7 });
    if (a19 > 0) rows.push({ name: label + (a7 > 0 ? ", Anteil 19 %" : ""), det: [], qty: 1, unitC: a19, totC: a19, rate: 19 });
    gross[7] += a7; gross[19] += a19;
  };
  addExtra("Liefergebühr" + (rec.km ? " (" + String(rec.km).replace(".", ",") + " km)" : ""), Math.round((rec.fee || 0) * 100));
  const tipC = Math.round((rec.tip || 0) * 100);
  if (tipC > 0) { if (TIP_TAXFREE) rows.push({ name: "Trinkgeld (Aufrundung)", det: [], qty: 1, unitC: tipC, totC: tipC, rate: 0 }); else addExtra("Trinkgeld (Aufrundung)", tipC); }
  let totalC = gross[7] + gross[19] + (TIP_TAXFREE ? tipC : 0);
  // Stornorechnung: alle Beträge negativ, Bezug auf die ursprüngliche Rechnung
  const sto = rec.stornoOf || null;
  if (sto) { rows.forEach((r) => { r.unitC = -r.unitC; r.totC = -r.totC; }); gross[7] = -gross[7]; gross[19] = -gross[19]; totalC = -totalC; }
  const tipShown = sto ? -tipC : tipC;
  const header = (first) => {
    c = [];
    if (first) {
      const sl = [SELLER.owner, SELLER.street + ", " + SELLER.city, SELLER.phone, "E-Mail: " + SELLER.mail];
      if (logo) { const lh = 44, lw = (logo.w / logo.h) * lh; c.push("q " + lw.toFixed(2) + " 0 0 " + lh + " " + L + " 768 cm /Im1 Do Q"); sl.forEach((s, i) => T(s, L, 755 - i * 11.5, 8.5, false, true)); }
      else { T(SELLER.name, L, 790, 13, true); sl.forEach((s, i) => T(s, L, 775 - i * 12.5, 9, false, true)); }
      T(sto ? "STORNORECHNUNG" : "RECHNUNG", R, 790, sto ? 18 : 22, true, false, true);
      (sto ? [["Stornonummer", no], ["Datum", dfmt(inDate)], ["Storniert Rechnung", sto.no], ["Rechnung vom", dfmt(sto.date)]] : [["Rechnungsnummer", no], ["Rechnungsdatum", dfmt(inDate)], ["Leistungsdatum", dfmt(inDate)], ["Bestellt am", tfmt(rec.t)]]).forEach((p, i) => { T(p[0], 400, 764 - i * 14, 9, false, true); T(p[1], R, 764 - i * 14, 10, true, false, true); });
      T(SELLER.name + " · " + SELLER.street + " · " + SELLER.city, L, 696, 7, false, true);
      let yy = 681;
      T(rec.name || "Kunde", L, yy, 11, true);
      const cAddr = rec.type === "Lieferung" ? rec.addr : rec.billAddr || "";
      if (cAddr) cAddr.split(/\s*,\s*/).filter(Boolean).slice(0, 3).forEach((s) => { yy -= 13; T(s, L, yy, 10); });
      if (rec.invEmail) { yy -= 13; T(rec.invEmail, L, yy, 10); }
      T((sto ? "Stornorechnung " : "Rechnung ") + no, L, 610, 13, true);
      T(sto ? "Hiermit stornieren wir die Rechnung " + sto.no + " vom " + dfmt(sto.date) + " vollständig:" : "Vielen Dank für deine Bestellung. Wir berechnen dir folgende Leistungen:", L, 593, 10);
      y = 575;
    } else {
      T(SELLER.name, L, 800, 10, true);
      T((sto ? "Stornorechnung " : "Rechnung ") + no + " (Fortsetzung)", R, 800, 10, false, true, true);
      y = 770;
    }
    Rect(L, y - 5, R - L, 18, 0.9);
    T("Pos.", L + 4, y, 9, true); T("Bezeichnung", L + 34, y, 9, true); T("Menge", 335, y, 9, true, false, true); T("Einzelpreis", 405, y, 9, true, false, true); T("MwSt.", 452, y, 9, true, false, true); T("Gesamt", R - 4, y, 9, true, false, true);
    y -= 20;
  };
  header(true);
  rows.forEach((r, i) => {
    const nameL = wrap(r.name, false, 9.5, 225), detL = [];
    r.det.forEach((d) => wrap(d, false, 8, 250).forEach((s) => detL.push(s)));
    const h = nameL.length * 12 + detL.length * 10 + 6;
    if (y - h < 100) { pages.push(c); header(false); }
    T(String(i + 1), L + 4, y, 9.5);
    nameL.forEach((s, k) => T(s, L + 34, y - k * 12, 9.5));
    detL.forEach((s, k) => T(s, L + 40, y - nameL.length * 12 - k * 10 + 2, 8, false, true));
    T(String(r.qty), 335, y, 9.5, false, false, true); if (r.rate) { T(money(r.unitC), 405, y, 9.5, false, false, true); T(r.rate + " %", 452, y, 9.5, false, false, true); } else T("nicht umsatzsteuerbar", 452, y, 8, false, true, true); T(money(r.totC), R - 4, y, 9.5, false, false, true);
    y -= h;
    Ln(L, y + 10, R, y + 10, 0.3);
  });
  if (y < 230) { pages.push(c); header(false); }
  y -= 12;
  [7, 19].forEach((rt) => {
    if (!gross[rt]) return;
    const net = Math.round(gross[rt] / (1 + rt / 100)), vat = gross[rt] - net;
    T("Nettobetrag " + rt + " %", 400, y, 9.5, false, false, true); T(money(net), R - 4, y, 9.5, false, false, true); y -= 13;
    T("enthaltene MwSt. " + rt + " %", 400, y, 9.5, false, false, true); T(money(vat), R - 4, y, 9.5, false, false, true); y -= 15;
  });
  if (TIP_TAXFREE && tipC > 0) { T("Trinkgeld (nicht umsatzsteuerbar)", 400, y, 9.5, false, false, true); T(money(tipShown), R - 4, y, 9.5, false, false, true); y -= 15; }
  Ln(330, y + 6, R, y + 6, 0.8);
  y -= 8;
  T(sto ? "Stornobetrag (brutto)" : "Gesamtbetrag (brutto)", 400, y, 11, true, false, true); T(money(totalC), R - 4, y, 11, true, false, true); y -= 18;
  if (!sto) {
    T((rec.paid ? "Bezahlt per Online-Zahlung am " : "Bezahlt vor Ort am ") + dfmt(rec.paidAt || inDate), 400, y, 9.5, false, false, true); T("-" + money(totalC), R - 4, y, 9.5, false, false, true); y -= 14;
    T("Offener Betrag", 400, y, 9.5, true, false, true); T(money(0), R - 4, y, 9.5, true, false, true);
  }
  y -= 30;
  wrap(sto ? "Diese Stornorechnung hebt die Rechnung " + sto.no + " vom " + dfmt(sto.date) + " vollständig auf. Die Beträge enthalten die gesetzliche Mehrwertsteuer." : "Alle Preise sind Endpreise inklusive der gesetzlichen Mehrwertsteuer (MwSt.). Der Rechnungsbetrag wurde bereits bezahlt. Das Leistungsdatum entspricht dem Rechnungsdatum.", false, 8.5, R - L).forEach((s) => { T(s, L, y, 8.5, false, true); y -= 11; });
  pages.push(c);
  pages.forEach((arr, i) => {
    arr.push("0.8 w 0.55 G " + L + " 62 m " + R + " 62 l S");
    T(SELLER.name + " · " + SELLER.owner, L, 50, 7.5, false, true, false, arr);
    T(SELLER.street + ", " + SELLER.city + " · " + SELLER.phone + " · " + SELLER.mail + " · " + SELLER.tax, L, 40, 7.5, false, true, false, arr);
    T("Seite " + (i + 1) + " von " + pages.length, R, 50, 7.5, false, true, true, arr);
  });
  return pdfBuild(pages.map((a) => a.join("\n")), logo);
}
function b64(bytes) { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); }
// ---------- Selbsttest: prüft täglich um 07:00 Uhr (06:00 UTC) alle Funktionen, bei Problemen Mail an die Geschäftsmail + Telegram ----------
async function selfCheck(env, manual) {
  const kv = env.DATA, res = [], now = Date.now(), H = "https://pizzeria-koenigspalast.de";
  const step = async (n, fix, fn) => { try { const d = await fn(); res.push({ n, ok: true, d: d || "" }); } catch (e) { res.push({ n, ok: false, d: String((e && e.message) || e).slice(0, 200), fix }); } };
  const age = (s) => { const m = String(s || "").match(/(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/); return m ? now - Date.parse(m[1]) : Infinity; };
  await step("Speicher (Cloudflare KV)", "Cloudflare-Status prüfen, KV-Bindung DATA in wrangler.toml prüfen.", async () => { const v = String(now); await kv.put("selftest", v, { expirationTtl: 3600 }); if ((await kv.get("selftest")) !== v) throw new Error("Lesen/Schreiben stimmt nicht überein"); return "ok"; });
  await step("Website-Dateien", "Letzten GitHub-Commit und Cloudflare-Deployment prüfen.", async () => { const r = await env.ASSETS.fetch(new URL("/", H)); const t = await r.text(); if (!r.ok || !t.includes('id="ck-next"') || !t.includes('id="acct"')) throw new Error("Startseite fehlt oder ist unvollständig (HTTP " + r.status + ")"); return "ok"; });
  await step("Speisekarte und Preisberechnung", "public/menu.json prüfen (gültiges JSON, Aufbau und Preise); danach „npm run menu“ und „npm test“.", async () => { const menu = await (await env.ASSETS.fetch(new URL("/menu.json", H))).json(); const errs = validateMenu(menu); if (errs.length) throw new Error("Speisekarte fehlerhaft: " + errs.slice(0, 3).join("; ") + (errs.length > 3 ? " (+" + (errs.length - 3) + " weitere)" : "")); const PR = ((await getJSON(kv, "prices")) || {}).prices || {}; const p = priceCart(menu, PR, "e", [{ key: "getraenke|0|0", qty: 2, sel: {} }]); if (p.error || !(p.sum > 0)) throw new Error("Preis konnte nicht berechnet werden"); return Object.keys(menu.MENU).length + " Kategorien"; });
  await step("Kundenkonten (Datenbank D1)", "Cloudflare D1 „pizzeria-kunden“ und die Bindung DB in wrangler.toml prüfen.", async () => { if (!env.DB) throw new Error("Datenbank nicht verbunden"); const r = await (await db(env)).prepare("SELECT COUNT(*) AS n FROM customers").first(); return ((r && r.n) || 0) + " Konten"; });
  await step("Google Fahrstrecke (Lieferkosten)", "Google Cloud: Abrechnung aktiv? Routes API aktiviert? Schlüssel GOOGLE_MAPS_KEY gültig?", async () => { if (!env.GOOGLE_MAPS_KEY) throw new Error("GOOGLE_MAPS_KEY fehlt"); const r = await routeKm(env, "Westparkstraße 1, 47803 Krefeld"); if (r.error) throw new Error("Routes API antwortet nicht richtig (" + r.error + ")"); return r.km.toFixed(1).replace(".", ",") + " km Testroute"; });
  await step("Google Adressprüfung (Places)", "Google Cloud: Places API (New) aktiviert und für den Schlüssel erlaubt?", async () => { const r = await fetch("https://places.googleapis.com/v1/places:searchText", { method: "POST", headers: { "content-type": "application/json", "X-Goog-Api-Key": env.GOOGLE_MAPS_KEY || "", "X-Goog-FieldMask": "places.id" }, body: JSON.stringify({ textQuery: "Westparkstraße 102, 47803 Krefeld", languageCode: "de", regionCode: "DE" }) }); if (!r.ok) throw new Error("Places API: HTTP " + r.status); const j = await r.json().catch(() => ({})); if (!(j.places || []).length) throw new Error("Places API findet die Testadresse nicht"); return "ok"; });
  await step("Google-Bewertung", "Places API prüfen; die Bewertung wird alle 20 Stunden aktualisiert.", async () => { const st = (await kv.get("rtstatus")) || "-"; const rt = await getJSON(kv, "rating"); if (st !== "ok" && st !== "-") throw new Error("Letzte Aktualisierung fehlgeschlagen: " + st); if (rt && rt.updated && now - rt.updated > 3 * 86400000) throw new Error("Bewertung seit über 3 Tagen nicht aktualisiert"); return rt && rt.score ? rt.score + " Sterne" : "ok"; });
  await step("Online-Zahlung (Stripe)", "Stripe: geheimer Schlüssel STRIPE_SECRET_KEY gültig und mit Berechtigung „Checkout Sessions“?", async () => { if (!env.STRIPE_SECRET_KEY || !env.STRIPE_WEBHOOK_SECRET) throw new Error("Stripe-Schlüssel fehlen"); const r = await fetch("https://api.stripe.com/v1/checkout/sessions?limit=1", { headers: { Authorization: "Bearer " + env.STRIPE_SECRET_KEY } }); if (!r.ok) throw new Error("Stripe antwortet mit HTTP " + r.status + (r.status === 401 ? " (Schlüssel ungültig)" : r.status === 403 ? " (fehlende Berechtigung)" : "")); return "ok"; });
  await step("Telegram-Bot", "Telegram: TELEGRAM_BOT_TOKEN gültig? Haben alle Empfänger den Bot gestartet?", async () => { if (!env.TELEGRAM_BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN fehlt"); const j = await tgApi(env, "getMe", {}); if (!j || !j.ok) throw new Error("Bot-Token wird nicht akzeptiert"); const st = (await kv.get("tgstatus")) || "-"; if (/fehler|ausnahme|kein/.test(st)) throw new Error("Letzte Bestell-Nachricht: " + st); return "@" + ((j.result && j.result.username) || "bot") + (st !== "-" ? ", zuletzt " + st : ""); });
  await step("E-Mail-Versand (Resend)", "Resend: RESEND_API_KEY gültig? Domain pizzeria-koenigspalast.de noch verifiziert (DNS-Einträge)?", async () => { if (!env.RESEND_API_KEY) throw new Error("RESEND_API_KEY fehlt"); const st = (await kv.get("mailstatus")) || ""; if (/^fehler/.test(st)) throw new Error("Letzter Mailversand fehlgeschlagen: " + st); return st ? "zuletzt " + st.split(" ")[0] : "noch kein Versand"; });
  await step("Rechnungen", "Resend und Rechnungs-PDF prüfen.", async () => { const st = (await kv.get("invstatus")) || "-"; if (/fehler|ausnahme/.test(st)) throw new Error("Letzte Rechnung: " + st); return st; });
  await step("Roboter-Prüfung (Turnstile)", "Cloudflare Turnstile: Secret TURNSTILE_SECRET richtig eingetragen (der lange Secret Key)?", async () => { if (!env.TURNSTILE_SECRET) return "ausgeschaltet"; const st = (await kv.get("tsstatus")) || "-"; if (/^(fehler|ausnahme)/.test(st) && age(st) < 2 * 86400000) throw new Error("Letzte Prüfung: " + st); return st === "-" ? "noch nicht benutzt" : st.split(" ")[0]; });
  await step("Veranstaltungen (YAYLA Arena)", "Veranstaltungskalender der Arena erreichbar? Hat sich die Seite der Arena geändert?", async () => { let e = await getJSON(kv, "events"); if (!e || !e.updated || now - Date.parse(e.updated) > 2 * 86400000) { await refreshEvents(env); e = await getJSON(kv, "events"); } if (!e || !e.updated) throw new Error("Keine Termine gespeichert"); if (now - Date.parse(e.updated) > 2 * 86400000) throw new Error("Termine seit über 2 Tagen nicht aktualisiert"); const es = (await kv.get("evstatus")) || ""; if (/^(seite-veraendert|verdaechtig-leer|nicht-erreichbar)/.test(es) && age(es) < 2 * 86400000) { const inf = (await getJSON(kv, "evinfo")) || {}; throw new Error(es.split(" ")[0] === "seite-veraendert" ? "Die Kalenderseite der Arena sieht anders aus als bisher" : es.split(" ")[0] === "verdaechtig-leer" ? "Für einen Monat fehlen plötzlich alle Termine" : "Arena-Kalender zuletzt nicht erreichbar"); } return (e.events || []).length + " Termine"; });
  await step("Öffnungszeiten und Vorbestellung", "Code-Änderung an openNow/checkWish prüfen (npm test).", async () => { const bn = berlinNow(); let d = Date.now() + 86400000; while ([0, 6].includes(new Date(berlinEpoch(berlinDate(d), "12:00")).getUTCDay())) d += 86400000; const w = await checkWish(env, "10:00", berlinDate(d)); if (!w.ok) throw new Error("Vorbestellung für einen normalen Werktag (10:00) wird abgelehnt"); const o = await openNow(env); return "jetzt " + (o ? "geöffnet" : "geschlossen") + " (" + pad(Math.floor(bn.m / 60)) + ":" + pad(bn.m % 60) + " Uhr)"; });
  await step("Rechnungs-PDF erzeugen", "Code-Änderung an buildInvoicePdf prüfen (npm test).", async () => { const pdf = buildInvoicePdf({ id: "selbsttest", no: "0", t: now, name: "Selbsttest", type: "Abholung", invNo: "TEST", invDate: now, paidAt: now, cashPaid: true, items: [{ name: "Testartikel", det: [], qty: 1, unit: 1, cat: "pizza" }], fee: 0, tip: 0 }, null); const head = new TextDecoder().decode(pdf.slice(0, 5)); if (head !== "%PDF-" || pdf.length < 800) throw new Error("PDF fehlerhaft"); return Math.round(pdf.length / 1024) + " KB"; });
  await step("Rechnungsarchiv (Cloudflare R2)", "Cloudflare: R2 im Website-Konto aktiv? Bucket „pizzeria-rechnungen“ (EU) vorhanden? Bindung ARCHIVE in wrangler.toml.", async () => { if (!env.ARCHIVE) throw new Error("Archiv nicht verbunden (Bindung ARCHIVE fehlt)"); await env.ARCHIVE.put("selbsttest/letzter-test.txt", new Date(now).toISOString()); const h = await env.ARCHIVE.head("selbsttest/letzter-test.txt"); if (!h) throw new Error("Testdatei nicht lesbar"); return "erreichbar"; });
  await step("Monatsabrechnung", "Resend prüfen; die Abrechnung kommt am 1. des Monats.", async () => { const st = (await kv.get("repstatus")) || "-"; if (/fehler|ausnahme/.test(st)) throw new Error("Letzte Abrechnung: " + st); return st; });
  await step("Versand-Warteschlange", "Telegram und Resend prüfen. Rechnungen einzeln neu senden mit „rechnung NR“.", async () => { if (!env.DB) return "ohne Datenbank"; const D = await db(env); const r = await D.prepare("SELECT SUM(status = 'open') AS o, SUM(status = 'failed' AND created > ?) AS f FROM outbox").bind(now - 7 * 86400000).first(); const o = Number((r && r.o) || 0), f = Number((r && r.f) || 0); if (f) throw new Error(f + " Nachricht(en)/Rechnung(en) in den letzten 7 Tagen endgültig nicht zugestellt"); return o ? o + " Versand wird gerade wiederholt" : "alles zugestellt"; });
  const badList = res.filter((x) => !x.ok);
  await setJSON(kv, "selfcheck", { t: now, res }, { expirationTtl: 30 * 86400 });
  const when = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(now));
  const text = (badList.length ? "⚠️ Website-Prüfung " + when + ": " + badList.length + " Problem" + (badList.length === 1 ? "" : "e") + " gefunden\n\n" + badList.map((x) => "❌ " + x.n + "\n   " + x.d + "\n   Was tun: " + x.fix).join("\n\n") + "\n\nIn Ordnung:\n" : "✅ Website-Prüfung " + when + ": alle " + res.length + " Funktionen in Ordnung\n\n") + res.filter((x) => x.ok).map((x) => "✅ " + x.n + (x.d ? " (" + x.d + ")" : "")).join("\n");
  if (!manual && badList.length) {
    let mailed = false;
    if (env.RESEND_API_KEY) mailed = await sendMail(env, INV_COPY_TO, "⚠️ Website pizzeria-koenigspalast.de: " + badList.length + " Problem" + (badList.length === 1 ? "" : "e") + " (" + badList.map((x) => x.n).join(", ").slice(0, 120) + ")", text + "\n\nDiese Prüfung läuft jeden Morgen um 7 Uhr automatisch. In Telegram kannst du jederzeit „check“ schreiben, um sofort zu prüfen.");
    const rcp = await tgRecipients(env);
    for (const cid of rcp) await tgApi(env, "sendMessage", { chat_id: cid, text: (text + (mailed ? "" : "\n\n(Die Warn-Mail konnte nicht verschickt werden.)")).slice(0, 4000), reply_markup: ownerIds(env, rcp).includes(cid) ? fixMarkup(env, text) : undefined });
  }
  return text;
}
async function sendMail(env, to, subject, text, filename, pdf) {
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" }, body: JSON.stringify({ from: env.INVOICE_FROM || "Pizza & Baguettehaus am Königspalast <rechnung@pizzeria-koenigspalast.de>", to: [to], reply_to: INV_COPY_TO, subject, text, attachments: pdf ? [{ filename, content: b64(pdf) }] : undefined }) });
  if (!r.ok) console.log("Rechnungs-Mail fehlgeschlagen", r.status, (await r.text()).slice(0, 200));
  try { await env.DATA.put("mailstatus", (r.ok ? "ok " : "fehler-" + r.status + " ") + new Date().toISOString()); } catch (e) {}
  return r.ok;
}
// Bestellbestätigung per E-Mail an den Kunden (jede Bestellung): Bestellnummer, Artikel, Betrag, bei Lieferung voraussichtliche Ankunft.
// Bei einer Wunschzeit wird keine andere Uhrzeit genannt.
async function sendConfirm(env, rec) {
  const kv = env.DATA;
  try {
    if (!env.RESEND_API_KEY || !rec || !rec.email || rec.confMail) return;
    const ops = await getOps(env), prep = ops.wait || 35;
    const eu = (n) => (Number(n) || 0).toFixed(2).replace(".", ",") + " €";
    const lief = rec.type === "Lieferung", wa = rec.pay === "wa";
    const totalN = typeof rec.amount === "number" ? rec.amount / 100 : (rec.total || 0) + (rec.fee || 0) + (rec.tip || 0);
    const wish = String(rec.time || "").trim();
    const hasWish = /\d/.test(wish);
    const wishT = hasWish ? wishStr(rec) : "";
    let when, subj = "";
    if (wa) when = "Das ist eine unverbindliche Anfrage über WhatsApp. Sie gilt erst, wenn wir sie dir in WhatsApp bestätigt haben. Bitte schick dafür die vorbereitete WhatsApp-Nachricht ab.";
    else if (lief && hasWish) { when = "Lieferung zu deiner Wunschzeit: " + wishT + ". Falls das nicht klappt, melden wir uns telefonisch bei dir."; subj = " · Lieferung um " + wishT; }
    else if (lief) {
      const base = rec.paid ? rec.paidAt || Date.now() : rec.t;
      const drive = Math.max(0, Math.ceil(Number(rec.driveMin) || 0));
      const arr = Math.ceil((base + (prep + drive) * 60000) / 300000) * 300000;
      const hm = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" }).format(new Date(arr));
      when = "Voraussichtliche Ankunft: ca. " + hm + " Uhr (ca. " + prep + " Minuten Zubereitung plus ca. " + drive + " Minuten Fahrzeit).";
      subj = " · Lieferung gegen " + hm + " Uhr";
    } else when = hasWish ? "Abholung zu deiner Wunschzeit: " + wishT + "." : (ops.wait ? "Abholung: Deine Bestellung ist in ca. " + ops.wait + " Minuten fertig. Wir schicken dir eine E-Mail, sobald sie bereitliegt." : "Abholung: Wir bereiten deine Bestellung sofort zu. Wir schicken dir eine E-Mail, sobald sie bereitliegt.");
    const pay = wa ? null : rec.paid ? "Bezahlt: online (" + eu(totalN) + ")." : "Bitte bezahle " + eu(totalN) + " bei " + (lief ? "der Lieferung" : "der Abholung") + " bar oder mit Karte.";
    const inv = wa || !rec.invEmail ? null : rec.paid ? "Deine Rechnung bekommst du in einer eigenen E-Mail." : "Deine Rechnung schicken wir dir per E-Mail, sobald du bezahlt hast.";
    const body = [
      "Hallo " + rec.name + ",", "",
      (wa ? "vielen Dank für deine Anfrage." : "vielen Dank für deine Bestellung!") + " Deine Bestellnummer: " + rec.no, "",
      ...(rec.lines || []),
      rec.fee ? "Liefergebühr – " + eu(rec.fee) : null,
      rec.tip ? "Trinkgeld (Aufrundung auf den Mindestbestellwert) – " + eu(rec.tip) : null,
      "Gesamt: " + eu(totalN), "",
      lief ? "Lieferadresse: " + rec.addr : "Abholung bei uns: Westparkstraße 102, 47803 Krefeld",
      when, pay, inv,
      rec.note ? "Deine Anmerkung: " + rec.note : null,
      "", "Bei Fragen erreichst du uns unter 02151 4546528. Bitte nenne dabei deine Bestellnummer " + rec.no + ".", "", "Pizza & Baguettehaus am Königspalast",
    ].filter((x) => x !== null).join("\n");
    const subject = (wa ? "Deine Anfrage Nr. " : "Bestellbestätigung Nr. ") + rec.no + subj + " – Pizza & Baguettehaus am Königspalast";
    if (await sendMail(env, rec.email, subject, body)) {
      rec.confMail = true;
      await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
    }
  } catch (e) {
    console.log("Bestätigungs-Mail Fehler", String(e));
  }
}
// Rechnung nach jeder bezahlten Online-Bestellung: PDF an die Geschäftsmail, auf Wunsch auch an den Kunden.
async function sendInvoice(env, rec) {
  const kv = env.DATA;
  try {
    if (!rec || !(rec.paid || rec.cashPaid) || rec.pay === "wa") return;
    const mailDone = !env.RESEND_API_KEY || (rec.invBiz && (!rec.invEmail || rec.invCust));
    const archDone = !env.ARCHIVE || !!rec.invArch;
    if (mailDone && archDone) return;
    if (!rec.invNo) {
      const n = await nextSeq(env, "invseq", INV_START);
      rec.invNo = "O-" + n;
      rec.invDate = rec.paidAt || Date.now();
      await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
    }
    const pdf = buildInvoicePdf(rec, await loadLogo(env)), fn = "Rechnung-" + rec.invNo + ".pdf";
    const total = ((typeof rec.amount === "number" ? rec.amount : Math.round(((rec.total || 0) + (rec.fee || 0) + (rec.tip || 0)) * 100)) / 100).toFixed(2).replace(".", ",") + " €";
    // Archiv zuerst (P1.9): die Rechnung liegt dann sicher in R2, auch wenn der Mailversand gerade gestört ist
    if (!archDone) { const key = await archiveInvoice(env, rec, pdf, rec.invNo, rec.invDate || rec.paidAt || Date.now(), {}); if (key) { rec.invArch = key; await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S }); } }
    if (!env.RESEND_API_KEY) { await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S }); return; }
    if (!rec.invBiz) {
      const body = (rec.paid ? "Neue bezahlte Online-Bestellung" : "Bestellung mit Zahlung vor Ort, als bezahlt markiert") + (rec.no ? " (Bestellnummer " + rec.no + ")" : "") + ". Die Rechnung " + rec.invNo + " liegt als PDF an.\n\nKunde: " + rec.name + (rec.phone ? "\nTelefon: " + rec.phone : "") + "\nArt: " + rec.type + (rec.addr ? " (" + rec.addr + ")" : "") + "\nBetrag: " + total + "\nRechnung an Kunde: " + (rec.invEmail ? "ja, an " + rec.invEmail : "nein, nicht angefordert") + "\n\nBitte diese E-Mail als Buchhaltungsbeleg aufbewahren.";
      if (await sendMail(env, INV_COPY_TO, "Rechnung " + rec.invNo + ": " + (rec.paid ? "Online-Bestellung" : "Zahlung vor Ort") + (rec.no ? " Nr. " + rec.no : "") + " von " + rec.name + " (" + total + ")", body, fn, pdf)) rec.invBiz = true;
    }
    if (rec.invEmail && !rec.invCust) {
      const body = "Hallo " + rec.name + ",\n\nvielen Dank für deine Bestellung beim Pizza & Baguettehaus am Königspalast. Im Anhang findest du deine Rechnung " + rec.invNo + " über " + total + ".\n\nBei Fragen erreichst du uns telefonisch unter 02151 4546528 oder per Antwort auf diese E-Mail.\n\nGuten Appetit!\nPizza & Baguettehaus am Königspalast";
      if (await sendMail(env, rec.invEmail, "Deine Rechnung " + rec.invNo + " – Pizza & Baguettehaus am Königspalast", body, fn, pdf)) rec.invCust = true;
    }
    await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
    await kv.put("invstatus", rec.invBiz && (!rec.invEmail || rec.invCust) ? "ok" : "fehler");
  } catch (e) {
    try { await kv.put("invstatus", "ausnahme"); } catch (e2) {}
  }
}

// ---------- Rechnungsarchiv (Cloudflare R2, Bucket „pizzeria-rechnungen“, Speicherort EU) – P1.9 ----------
// Ablage: rechnungen/JJJJ/MM/<Nummer>.pdf plus <Nummer>.json (Bestelldaten). Eine abgelegte Datei wird NIE überschrieben
// oder gelöscht – Korrekturen nur über eine Stornorechnung mit eigener Nummer (S-…). Aufbewahrungsfristen siehe docs/LEGAL_REVIEW.md.
async function archiveInvoice(env, rec, pdf, no, date, extra) {
  if (!env.ARCHIVE) return null;
  try {
    const key = "rechnungen/" + berlinDate(date).slice(0, 7).replace("-", "/") + "/" + no + ".pdf";
    if (!(await env.ARCHIVE.head(key))) {
      const meta = { nummer: no, datum: new Date(date).toISOString(), bestellung: String(rec.no || ""), bestellId: String(rec.id || ""), ...(extra || {}) };
      await env.ARCHIVE.put(key, pdf, { httpMetadata: { contentType: "application/pdf" }, customMetadata: meta });
      const data = { ...meta, archiviert: new Date().toISOString(), bestellung: { id: rec.id, no: rec.no, t: rec.t, name: rec.name, type: rec.type, addr: rec.addr, billAddr: rec.billAddr, invEmail: rec.invEmail, items: rec.items, fee: rec.fee, km: rec.km, tip: rec.tip, total: rec.total, amount: rec.amount, currency: rec.currency, paid: !!rec.paid, cashPaid: !!rec.cashPaid, payMethod: rec.payMethod || "", paidAt: rec.paidAt, invNo: rec.invNo, invDate: rec.invDate } };
      await env.ARCHIVE.put(key.replace(/\.pdf$/, ".json"), JSON.stringify(data, null, 1), { httpMetadata: { contentType: "application/json" } });
    }
    return key;
  } catch (e) {
    console.log("Archiv-Fehler", String(e));
    return null;
  }
}
// Storno (nur Inhaber, nur Vor-Ort-Zahlungen): „storno 12“ -> Rückfrage mit Knopf -> Stornorechnung S-… mit negativen Beträgen,
// Ablage im Archiv, Mail an Geschäftsmail (und Kunde, falls Rechnung angefordert), Gegenbuchung im Umsatzbuch.
// Online-Zahlungen werden in Stripe erstattet (Erstattung wird dort erfasst, siehe Paket 4); die Rechnungskorrektur dafür klärt der Steuerberater.
async function stornoAsk(env, chat, no) {
  const say = (t, m) => tgApi(env, "sendMessage", { chat_id: chat, text: t, reply_markup: m });
  const id = await env.DATA.get("on:" + no), rec = id && (await getJSON(env.DATA, "o:" + id));
  if (!rec) return say("❓ Bestellung Nr. " + no + " wurde nicht gefunden.");
  if (rec.paid) return say("ℹ️ Nr. " + no + " wurde online bezahlt. Bitte in Stripe erstatten (die Erstattung wird automatisch erfasst). Eine Stornorechnung dafür bitte mit dem Steuerberater abstimmen.");
  if (!rec.cashPaid || !rec.invNo) return say("ℹ️ Nr. " + no + " hat noch keine Rechnung (nicht als bezahlt markiert). Ein Storno ist nicht nötig.");
  if (rec.storno) return say("ℹ️ Rechnung " + rec.invNo + " ist schon storniert (Stornorechnung " + rec.storno.no + ").");
  return say("Rechnung " + rec.invNo + " zu Nr. " + no + " (" + rec.name + ", " + eurC(orderCents(rec)) + ") wirklich stornieren?\nEs wird eine Stornorechnung mit eigener Nummer erstellt und der Umsatz zurückgebucht. Das lässt sich nicht rückgängig machen.", { inline_keyboard: [[{ text: "↩️ Ja, stornieren", callback_data: "sto:ok:" + no }, { text: "Abbrechen", callback_data: "sto:no:" + no }]] });
}
async function stornoDo(env, chat, no) {
  const kv = env.DATA, say = (t) => tgApi(env, "sendMessage", { chat_id: chat, text: t });
  const id = await kv.get("on:" + no), rec = id && (await getJSON(kv, "o:" + id));
  if (!rec || rec.paid || !rec.cashPaid || !rec.invNo) return say("ℹ️ Nr. " + no + " kann nicht storniert werden.");
  if (rec.storno) return say("ℹ️ Rechnung " + rec.invNo + " ist schon storniert (" + rec.storno.no + ").");
  // gegen Doppelklick: Sperre für diese Bestellung
  if (await kv.get("stolk:" + id)) return;
  await kv.put("stolk:" + id, "1", { expirationTtl: 120 });
  const t = Date.now(), sNo = "S-" + (await nextSeq(env, "stornoseq", 0));
  rec.storno = { no: sNo, t, of: rec.invNo };
  await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
  const pdf = buildInvoicePdf({ ...rec, stornoOf: { no: rec.invNo, date: rec.invDate || rec.paidAt || rec.t }, invNo: sNo, invDate: t }, await loadLogo(env));
  const arch = await archiveInvoice(env, rec, pdf, sNo, t, { storniert: rec.invNo });
  if (arch) rec.storno.arch = arch;
  await addStornoLedger(env, rec, sNo, t);
  const fn = "Stornorechnung-" + sNo + ".pdf", amount = eurC(orderCents(rec));
  if (env.RESEND_API_KEY) {
    if (await sendMail(env, INV_COPY_TO, "Stornorechnung " + sNo + " zu Rechnung " + rec.invNo + " (Nr. " + no + ", " + rec.name + ", −" + amount + ")", "Die Rechnung " + rec.invNo + " wurde storniert. Die Stornorechnung " + sNo + " liegt als PDF an.\n\nBitte diese E-Mail als Buchhaltungsbeleg aufbewahren.", fn, pdf)) rec.storno.biz = true;
    if (rec.invEmail && (await sendMail(env, rec.invEmail, "Stornorechnung " + sNo + " zu deiner Rechnung " + rec.invNo, "Hallo " + rec.name + ",\n\ndeine Rechnung " + rec.invNo + " wurde storniert. Im Anhang findest du die Stornorechnung " + sNo + ".\n\nBei Fragen erreichst du uns unter 02151 4546528.\n\nPizza & Baguettehaus am Königspalast", fn, pdf))) rec.storno.cust = true;
  }
  await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
  return say("↩️ Rechnung " + rec.invNo + " ist storniert. Stornorechnung " + sNo + " über −" + amount + (arch ? " liegt im Archiv" : " (⚠️ Archiv nicht erreichbar)") + (rec.storno.biz ? " und ging an die Geschäftsmail" : "") + (rec.storno.cust ? " und an " + rec.invEmail : "") + ". Der Umsatz ist zurückgebucht.");
}
// Gegenbuchung: gleiche Positionen mit negativer Menge, Zeitpunkt = Storno (Monat der Stornierung)
async function addStornoLedger(env, rec, sNo, t) {
  const kv = env.DATA;
  const key = (await kv.get("ledi:" + rec.id)) || "led:" + ymOf(rec.t) + ":" + rec.id;
  const e = await getJSON(kv, key);
  if (!e || (await kv.get("ledi:" + rec.id + ":storno"))) return;
  const rev = { ...e, id: rec.id + ":storno", invNo: sNo, storno: e.invNo || rec.invNo, t, items: (e.items || []).map((x) => ({ ...x, qty: -x.qty })), fee: -(e.fee || 0), tip: -(e.tip || 0) };
  const k = "led:" + ymOf(t) + ":" + rec.id + ":storno";
  await setJSON(kv, k, rev, { expirationTtl: 400 * 86400 });
  await kv.put("ledi:" + rec.id + ":storno", k, { expirationTtl: 400 * 86400 });
}
// „archiv“ im Bot: wie viele Rechnungen liegen für diesen und letzten Monat im Archiv
async function archiveInfo(env) {
  if (!env.ARCHIVE) return "🗄 Rechnungsarchiv: nicht verbunden (R2-Bindung ARCHIVE fehlt).";
  const count = async (ym) => { let n = 0, s = 0, cursor; do { const r = await env.ARCHIVE.list({ prefix: "rechnungen/" + ym.replace("-", "/") + "/", cursor }); for (const o of r.objects || []) if (o.key.endsWith(".pdf")) { n++; if (/\/S-\d+\.pdf$/.test(o.key)) s++; } cursor = r.truncated ? r.cursor : null; } while (cursor); return [n, s]; };
  const now = Date.now(), cur = ymOf(now), prev = ymOf(berlinEpoch(cur + "-01", "12:00") - 86400000);
  const [a, as] = await count(cur), [b, bs] = await count(prev);
  return "🗄 Rechnungsarchiv (Cloudflare R2, EU)\n• " + cur + ": " + a + " Belege" + (as ? " (davon " + as + " Stornos)" : "") + "\n• " + prev + ": " + b + " Belege" + (bs ? " (davon " + bs + " Stornos)" : "") + "\n\nDie Dateien liegen im Cloudflare-Konto unter R2 → pizzeria-rechnungen und werden nie überschrieben.";
}

// ---------- Logo für die Rechnung (public/logo-rechnung.jpg) ----------
async function loadLogo(env) {
  try {
    const r = await env.ASSETS.fetch(new URL("/logo-rechnung.jpg", "https://pizzeria-koenigspalast.de"));
    if (!r.ok) return null;
    const u = new Uint8Array(await r.arrayBuffer());
    let i = 2;
    while (i + 9 < u.length) {
      if (u[i] !== 0xff) return null;
      const m = u[i + 1], len = (u[i + 2] << 8) | u[i + 3];
      if (m >= 0xc0 && m <= 0xc2) {
        const h = (u[i + 5] << 8) | u[i + 6], w = (u[i + 7] << 8) | u[i + 8], comps = u[i + 9];
        let bin = "";
        for (let k = 0; k < u.length; k += 0x8000) bin += String.fromCharCode.apply(null, u.subarray(k, k + 0x8000));
        return { w, h, cs: comps === 1 ? "DeviceGray" : comps === 4 ? "DeviceCMYK" : "DeviceRGB", bin };
      }
      i += 2 + len;
    }
  } catch (e) {}
  return null;
}
// ---------- Umsatz-Buch (pro Bestellung) und Monatsabrechnung per E-Mail ----------
const TIP_TAXFREE = true; // Trinkgeld aus der Aufrundung ohne MwSt. (Vorgabe Inhaber, vom Steuerberater prüfen lassen)
const ymOf = (ts) => berlinDate(ts).slice(0, 7);
function vatSplit(e) {
  const g = { 7: 0, 19: 0 };
  for (const x of e.items || []) g[invRate(x)] += Math.round(x.unit * 100) * x.qty;
  const b7 = g[7], b19 = g[19], all = b7 + b19 || 1;
  const feeC = Math.round((e.fee || 0) * 100), tipC = Math.round((e.tip || 0) * 100);
  const f7 = Math.round((feeC * b7) / all);
  g[7] += f7; g[19] += feeC - f7;
  let tip = 0;
  if (TIP_TAXFREE) tip = tipC;
  else { const t7 = Math.round((tipC * b7) / all); g[7] += t7; g[19] += tipC - t7; }
  const n7 = Math.round(g[7] / 1.07), n19 = Math.round(g[19] / 1.19);
  return { g7: g[7], n7, v7: g[7] - n7, g19: g[19], n19, v19: g[19] - n19, tip, fee: feeC, total: g[7] + g[19] + tip };
}
// Umsatz wird erst gebucht, wenn wirklich bezahlt ist (online per Stripe oder vor Ort als bezahlt markiert),
// mit dem Zeitpunkt der Zahlung. Jede Bestellung wird höchstens einmal gebucht (Verweis "ledi:<id>").
// Vor-Ort-Bestellungen vom alten Verfahren (beim Eingang gebucht) bleiben unverändert und werden nicht doppelt gebucht.
const PAY_METHODS = { bar: "bar", karte: "Karte" };
async function addLedger(env, rec) {
  try {
    if (!rec || !rec.id || !(rec.paid || (rec.pay === "vorort" && rec.cashPaid))) return;
    const kv = env.DATA;
    if (await kv.get("ledi:" + rec.id)) return;
    if (!rec.paid) {
      const legacy = "led:" + ymOf(rec.t) + ":" + rec.id;
      if (await kv.get(legacy)) { await kv.put("ledi:" + rec.id, legacy, { expirationTtl: 400 * 86400 }); return; }
    }
    const ts = rec.paidAt || rec.t;
    const e = { id: rec.id, no: rec.no || "", t: ts, ordered: rec.t, pay: rec.paid ? "online" : "vorort", method: rec.paid ? "online" : PAY_METHODS[rec.payMethod] ? rec.payMethod : "", type: rec.type, invNo: rec.invNo || "", items: (rec.items || []).map((x) => ({ key: x.key || "", name: x.name, qty: x.qty, unit: x.unit, cat: x.cat, vat: x.vat })), fee: rec.fee || 0, tip: rec.tip || 0 };
    const key = "led:" + ymOf(ts) + ":" + rec.id;
    await setJSON(kv, key, e, { expirationTtl: 400 * 86400 });
    await kv.put("ledi:" + rec.id, key, { expirationTtl: 400 * 86400 });
  } catch (e) {
    console.log("Ledger-Fehler", String(e));
  }
}
// Zahlart im Umsatzbuch nachtragen (z. B. erst „12 bezahlt“, danach „12 karte“). Nur für neue Buchungen, Altbuchungen bleiben unverändert.
async function setLedgerMethod(env, rec) {
  try {
    const key = await env.DATA.get("ledi:" + rec.id);
    const e = key && (await getJSON(env.DATA, key));
    if (!e || !("method" in e) || e.method) return;
    e.method = rec.payMethod;
    await setJSON(env.DATA, key, e, { expirationTtl: 400 * 86400 });
  } catch (e) {}
}
// Gruppe für Berichte: online · bar · karte · vorort (Art nicht angegeben, auch Altbuchungen)
const payGroup = (e) => (e.pay === "online" ? "online" : e.method === "bar" || e.method === "karte" ? e.method : "vorort");
// Am 1. jedes Monats: Aufstellung des Vormonats an die Geschäftsmail (Zusammenfassung + 2 CSV-Dateien für Excel)
async function monthlyReport(env, forceMonth) {
  const kv = env.DATA;
  try {
    if (!env.RESEND_API_KEY) return;
    const now = Date.now(), today = berlinDate(now);
    let ym = forceMonth;
    if (!ym) {
      if (today.slice(8, 10) !== "01") return;
      ym = berlinDate(berlinEpoch(today.slice(0, 8) + "01", "00:00") - 3600000).slice(0, 7);
      if (await kv.get("rep:" + ym)) return;
    }
    const list = [];
    let cursor;
    do {
      const r = await kv.list({ prefix: "led:" + ym + ":", cursor, limit: 1000 });
      for (const k of r.keys) { const e = await getJSON(kv, k.name); if (e) list.push(e); }
      cursor = r.list_complete ? null : r.cursor;
    } while (cursor);
    list.sort((a, b) => a.t - b.t);
    const eu = (c) => (c / 100).toFixed(2).replace(".", ",");
    const dt = (ts) => new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(ts));
    const tm = (ts) => new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" }).format(new Date(ts));
    const Z = () => ({ n: 0, g7: 0, n7: 0, v7: 0, g19: 0, n19: 0, v19: 0, tip: 0, fee: 0, total: 0 });
    const S = { online: Z(), bar: Z(), karte: Z(), vorort: Z() }, T = Z(), art = {};
    const PAYTXT = { online: "Online (Stripe)", bar: "Vor Ort bar", karte: "Vor Ort Karte", vorort: "Vor Ort (Zahlart nicht angegeben)" };
    const rows = ["Datum;Uhrzeit;Bestellnr.;Rechnungsnr.;Zahlart;Art;Brutto gesamt;darin Liefergebühr;Trinkgeld (nicht umsatzsteuerbar);Brutto 7 %;Netto 7 %;MwSt. 7 %;Brutto 19 %;Netto 19 %;MwSt. 19 %"];
    for (const e of list) {
      const v = vatSplit(e), s = S[payGroup(e)];
      for (const o of [s, T]) { if (!e.storno) o.n++; for (const f of ["g7", "n7", "v7", "g19", "n19", "v19", "tip", "fee", "total"]) o[f] += v[f]; }
      rows.push([dt(e.t), tm(e.t), e.no || e.id.split(":")[1] || e.id, e.invNo || "", PAYTXT[payGroup(e)], e.type, eu(v.total), eu(v.fee), eu(v.tip), eu(v.g7), eu(v.n7), eu(v.v7), eu(v.g19), eu(v.n19), eu(v.v19)].join(";"));
      for (const x of e.items || []) {
        const rt = invRate(x), k = x.name + "|" + rt;
        const a = art[k] || (art[k] = { name: x.name, rate: rt, qty: 0, g: 0 });
        a.qty += x.qty;
        a.g += Math.round(x.unit * 100) * x.qty;
      }
    }
    const arts = ["Artikel;MwSt.-Satz;Menge;Umsatz brutto;Netto;MwSt."].concat(Object.values(art).sort((a, b) => b.g - a.g).map((a) => { const n = Math.round(a.g / (1 + a.rate / 100)); return [a.name, a.rate + " %", a.qty, eu(a.g), eu(n), eu(a.g - n)].join(";"); }));
    const block = (title, s) => title + ": " + s.n + " Bestellungen, Umsatz brutto " + eu(s.total) + " €\n  Speisen und anteilige Liefergebühr 7 %: brutto " + eu(s.g7) + " €, netto " + eu(s.n7) + " €, MwSt. " + eu(s.v7) + " €\n  Getränke und anteilige Liefergebühr 19 %: brutto " + eu(s.g19) + " €, netto " + eu(s.n19) + " €, MwSt. " + eu(s.v19) + " €\n  Liefergebühren gesamt " + eu(s.fee) + " € (in den Steuersätzen enthalten), Trinkgeld (nicht umsatzsteuerbar) " + eu(s.tip) + " €\n  MwSt. gesamt: " + eu(s.v7 + s.v19) + " €";
    const [yy, mm] = ym.split("-");
    const mFrom = berlinEpoch(ym + "-01", "00:00") - 1, mTo = berlinEpoch(berlinDate(berlinEpoch(ym + "-01", "12:00") + 32 * 86400000).slice(0, 8) + "01", "00:00") - 1;
    const refs = (await refundsIn(kv, mFrom, mTo)).filter((e) => ymOf(e.t) === ym), refSum = refs.reduce((a, e) => a + (e.amount || 0), 0);
    const refTxt = refs.length ? "\n\nErstattungen über Stripe in diesem Monat: " + refs.length + ", zusammen " + eu(refSum) + " €. Sie sind in den Beträgen oben NICHT abgezogen (die Steuerkorrektur bitte mit dem Steuerberater klären):\n" + refs.map((e) => "  " + dt(e.t) + "  " + eu(e.amount) + " €" + (e.full ? " (vollständig)" : " (teilweise)") + (e.no ? ", Bestellung " + e.no : "") + (e.invNo ? ", Rechnung " + e.invNo : "") + ", Stripe " + e.charge).join("\n") : "";
    const text = "Umsatzaufstellung " + mm + "/" + yy + " (Bestellungen über die Website)\n\n" + block("GESAMT", T) + "\n\n" + block("Online bezahlt (Stripe)", S.online) + "\n\n" + block("Vor Ort bar bezahlt", S.bar) + "\n\n" + block("Vor Ort mit Karte bezahlt", S.karte) + (S.vorort.n ? "\n\n" + block("Vor Ort bezahlt, Zahlart nicht angegeben (auch ältere Buchungen)", S.vorort) : "") + "\n\nIm Anhang: alle Bestellungen einzeln und alle Artikel mit Steuersatz (CSV-Dateien, mit Excel zu öffnen). Vor-Ort-Zahlungen bitte mit der Kasse abgleichen." + refTxt + "\n\nHinweise: Erstattungen sind getrennt aufgeführt und oben nicht abgezogen. Bestellungen per WhatsApp oder Telefon sind nicht enthalten. Vor-Ort-Bestellungen zählen erst, wenn sie im Telegram-Bot als bezahlt markiert sind, mit dem Datum der Zahlung (Buchungen vor dieser Umstellung wurden noch beim Eingang gezählt). Steuersätze: Speisen 7 %, Getränke 19 %, Liefergebühr anteilig; Trinkgeld als nicht umsatzsteuerbar behandelt (bitte vom Steuerberater prüfen lassen).";
    const csv = (s) => b64(new TextEncoder().encode(String.fromCharCode(65279) + s));
    let custCsv = "";
    try { if (env.DB) { const D = await db(env); const cr = await D.prepare("SELECT id, email, name, phone, street, hnr, plz, city, created, last_seen FROM customers ORDER BY id").all(); const q = (v) => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"'; custCsv = ["Nr.;E-Mail;Name;Telefon;Straße;Nr.;PLZ;Ort;Konto seit;Zuletzt aktiv"].concat((cr.results || []).map((c) => [c.id, c.email, c.name, c.phone, c.street, c.hnr, c.plz, c.city, dt(c.created), dt(c.last_seen)].map(q).join(";"))).join("\r\n"); } } catch (e) {}
    const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" }, body: JSON.stringify({ from: env.INVOICE_FROM || "Pizza & Baguettehaus am Königspalast <rechnung@pizzeria-koenigspalast.de>", to: [INV_COPY_TO], subject: "Umsatzaufstellung " + mm + "/" + yy + ": " + eu(T.total) + " € (" + T.n + " Bestellungen)", text, attachments: [{ filename: "Umsatz-" + ym + "-Bestellungen.csv", content: csv(rows.join("\r\n")) }, { filename: "Umsatz-" + ym + "-Artikel.csv", content: csv(arts.join("\r\n")) }].concat(custCsv ? [{ filename: "Sicherung-Kundenkonten-" + ym + ".csv", content: csv(custCsv) }] : []) }) });
    if (r.ok && !forceMonth) await kv.put("rep:" + ym, String(now), { expirationTtl: 60 * 86400 });
    await kv.put("repstatus", (r.ok ? "ok " : "fehler-" + r.status + " ") + ym);
    return r.ok;
  } catch (e) {
    try { await kv.put("repstatus", "ausnahme"); } catch (e2) {}
  }
}

// Termine der Arena für 7 Monate holen (P2.3, robuster):
// - Monat nicht erreichbar (Fehler/Zeitüberschreitung/HTTP-Fehler) -> die bisher gespeicherten Termine dieses Monats bleiben erhalten
// - Seite erreichbar, aber ohne die bekannte Liste (Aufbau der Arena-Seite geändert) -> ebenso alte Termine behalten + Warnung
// - Seite erreichbar, Liste leer, obwohl vorher Termine in dem Monat bekannt waren -> alte behalten, als „verdächtig“ melden
// Status in KV "evstatus" (Text, für den Selbsttest) und "evinfo" (Details). Warnung per Telegram höchstens einmal am Tag.
async function refreshEvents(env) {
  const kv = env.DATA, now = new Date(), nowIso = now.toISOString(), today = berlinDate(now.getTime());
  const old = (((await getJSON(kv, "events")) || {}).events || []).filter((e) => e && e.date >= today);
  const fresh = new Map(), keep = [], info = { t: nowIso, ok: 0, fail: 0, layout: 0, empty: 0, found: 0, kept: [] };
  for (let k = 0; k < 7; k++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + k, 1));
    const ym = d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1);
    const url = `https://yayla-arena.de/veranstaltungskalender/?_m=${d.getUTCMonth() + 1}&_y=${d.getUTCFullYear()}`;
    let html = null;
    try {
      const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (compatible; pizzeria-koenigspalast.de Veranstaltungskalender)", "accept-language": "de-DE,de;q=0.9" }, signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined });
      if (r.ok) html = await r.text();
    } catch (e) {
      console.log("Fehler bei", url, String(e));
    }
    const oldMonth = old.filter((e) => e.date.startsWith(ym));
    if (html === null) { info.fail++; keep.push(...oldMonth); if (oldMonth.length) info.kept.push(ym + " (nicht erreichbar)"); continue; }
    if (!/archive-list|veranstaltungskalender/i.test(html)) { info.layout++; keep.push(...oldMonth); if (oldMonth.length) info.kept.push(ym + " (Seite verändert)"); continue; }
    const list = parseEvents(html);
    info.ok++;
    if (!list.length && oldMonth.length) { info.empty++; keep.push(...oldMonth); info.kept.push(ym + " (plötzlich leer)"); continue; }
    info.found += list.length;
    for (const e of list) fresh.set(e._k, e);
  }
  const map = new Map();
  for (const e of keep) map.set(e.date + "|" + e.title, e);
  for (const e of fresh.values()) { const { _k, ...x } = e; map.set(x.date + "|" + x.title, x); }
  const events = [...map.values()].sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  await setJSON(kv, "evinfo", info, { expirationTtl: 30 * 86400 });
  const bad = info.layout > 0 || info.empty > 0 || info.ok === 0;
  await kv.put("evstatus", (info.layout ? "seite-veraendert " : info.ok === 0 ? "nicht-erreichbar " : info.empty ? "verdaechtig-leer " : "ok ") + nowIso);
  if (bad && !(await kv.get("evwarn"))) {
    await kv.put("evwarn", "1", { expirationTtl: 86400 });
    await tgAll(env, "⚠️ Arena-Termine: " + (info.layout ? "Die Kalenderseite der YAYLA Arena sieht anders aus als bisher (Aufbau geändert?)." : info.ok === 0 ? "Der Kalender der YAYLA Arena war nicht erreichbar." : "Für einen Monat fehlen plötzlich alle Termine.") + " Die bisher bekannten Termine bleiben erhalten" + (info.kept.length ? " (" + info.kept.join(", ") + ")" : "") + ". Bitte die Eventtage auf der Website kurz prüfen.");
  }
  if (!events.length) {
    console.log("Keine Termine gefunden, alte Daten bleiben erhalten.");
    if (!bad) await kv.put("evstatus", "keine-termine " + nowIso);
    return;
  }
  // „updated“ nur, wenn mindestens ein Monat wirklich frisch gelesen wurde
  if (!info.ok) return;
  await setJSON(kv, "events", { updated: nowIso, events });
  console.log(`${events.length} Termine gespeichert.`);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.hostname.startsWith("www.")) { url.hostname = url.hostname.slice(4); return Response.redirect(url.toString(), 301); }
    const { pathname } = url;
    if (pathname === "/api" || pathname.startsWith("/api/")) return handleApi(req, env);
    return env.ASSETS.fetch(req); // normale Seiten aus dem Ordner "public"
  },
  // Cron: "0 */6 * * *" = 00:00, 06:00, 12:00, 18:00 UTC
  async scheduled(event, env, ctx) {
    // Herzschlag für /api/health: alle 10 Minuten (spart KV-Schreibvorgänge)
    if (new Date().getUTCMinutes() % 10 === 0) ctx.waitUntil(env.DATA.put("cronlast", String(Date.now())).catch(() => {}));
    if (event.cron === "*/2 * * * *") ctx.waitUntil(Promise.all([runAsk(env).catch((e) => console.log("Rückfrage-Fehler", String(e))), refreshRating(env), dailyReport(env), reviewMails(env), runOutbox(env)]));
    else ctx.waitUntil(Promise.all([refreshEvents(env), monthlyReport(env), cleanupAccounts(env), computePopular(env), new Date().getUTCHours() === 6 ? selfCheck(env, false).catch((e) => console.log("Selbsttest-Fehler", String(e))) : null]));
  },
};
