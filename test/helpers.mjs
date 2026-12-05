// Test-Hilfen: lädt src/worker.js mit nachgebauten Diensten (KV, D1, Assets, fetch) und fester Uhrzeit.
// Es wird nie ein echter Dienst angesprochen: jede fetch-Anfrage landet im Mock und wird protokolliert.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = fileURLToPath(new URL("..", import.meta.url));
// Der Server besteht aus src/worker.js (Einstieg) und den Teilen src/lib/*.js.
// Für die Tests werden alle Teile zu einem Skript zusammengesetzt (import-Zeilen entfallen, alle Namen liegen
// dann in einem Bereich). So lassen sich fetch und Date für jeden Test austauschen. Dass die echten Module
// zusammenpassen, prüfen zusätzlich ESLint (keine fehlenden Importe) und der Lade-Test in modul.test.mjs.
function buildSource() {
  const entry = fs.readFileSync(root + "src/worker.js", "utf8");
  const libs = [...entry.matchAll(/^import \{[^}]*\} from "\.\/lib\/([a-z]+)\.js";$/gm)].map((m) => m[1]);
  const all = new Set(libs);
  // auch Teile, die nur indirekt gebraucht werden
  for (const f of fs.readdirSync(root + "src/lib")) if (f.endsWith(".js")) all.add(f.slice(0, -3));
  const strip = (t) => t.replace(/^import \{[^}]*\} from "\.\/(?:lib\/)?[a-z]+\.js";\n/gm, "").replace(/^export \{[^}]*\} from "\.\/lib\/[a-z]+\.js";\n/gm, "");
  return [...all].map((m) => strip(fs.readFileSync(root + "src/lib/" + m + ".js", "utf8"))).join("\n") + "\n" + strip(entry);
}
export const workerSrc = buildSource();
export const menuJson = fs.readFileSync(root + "public/menu.json", "utf8");

// Alle Funktionen/Konstanten, die Tests direkt aufrufen dürfen
const NAMES = ["checkWish", "openNow", "eventsList", "priceCart", "soldOutHit", "handleCheckout", "saveOrder", "berlinNow", "berlinDate", "berlinEpoch", "vatSplit", "addLedger", "setOrderNo", "tierFor", "markPaid", "dailyReport", "monthlyReport", "stripeMonth", "tgProcess", "payGroup", "notifyTelegram", "nextSeq", "handleRefund", "refundsIn", "claimStripeEvent", "runOutbox", "queueOpen", "resendInvoice", "parseEvents", "validateMenu", "archiveInvoice", "stornoAsk", "stornoDo", "archiveInfo", "sendInvoice", "buildInvoicePdf", "refreshEvents", "selfCheck", "routeKm", "applyMenuOverrides", "sanitizeMenuEdit", "loadMenu", "sendMail", "countMail", "mailsToday", "mailsThisMonth", "listOrders", "planReminder", "runReminders", "outList", "opsCommand"];

/** Feste Uhrzeit: iso = Zeitpunkt mit Zeitzone, z. B. "2026-12-07T10:00:00+01:00" */
export function fakeDate(iso) {
  const T = new Date(iso).getTime();
  const R = Date;
  return class extends R {
    constructor(...a) { if (a.length) super(...a); else super(T); }
    static now() { return T; }
  };
}

export function memKV(init = {}) {
  const m = new Map(Object.entries(init).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  return {
    m,
    async get(k, o) { const v = m.has(k) ? m.get(k) : null; if (v === null) return null; return o && o.type === "json" ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, String(v)); },
    async delete(k) { m.delete(k); },
    async list({ prefix = "" } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; },
  };
}

/**
 * Lädt den Worker. Rückgabe: { fns (interne Funktionen), mod (export default), env, calls (alle fetch-Aufrufe), kv }
 * opts.now: ISO-Zeit · opts.kv: KV-Startwerte · opts.kvStore: vorhandener memKV · opts.env: zusätzliche env-Werte · opts.respond(url, init): eigene Mock-Antwort
 */
export function loadWorker(opts = {}) {
  const calls = [];
  const R = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
  const mockFetch = async (u, init) => {
    u = String(u);
    calls.push({ url: u, init });
    if (opts.respond) { const r = await opts.respond(u, init); if (r) return r; }
    if (u.includes("api.telegram.org")) return R({ ok: true, result: { message_id: 1 } });
    if (u.includes("api.resend.com")) return R({ id: "test" });
    if (u.includes("api.stripe.com")) return R({ id: "cs_test", url: "https://checkout.stripe.test/cs_test" });
    if (u.includes("routes.googleapis.com")) return R({ routes: [{ distanceMeters: 1500, duration: "300s" }] });
    if (u.includes("places.googleapis.com")) return R({ places: [{ id: "x", formattedAddress: "Teststraße 1, 47803 Krefeld", addressComponents: [{ types: ["street_number"], longText: "1" }, { types: ["route"], longText: "Teststraße" }, { types: ["postal_code"], longText: "47803" }, { types: ["locality"], longText: "Krefeld" }] }] });
    return new Response("", { status: 404 });
  };
  const D = opts.now ? fakeDate(opts.now) : Date;
  const src = workerSrc.replace(/^export default/m, "const __def =").replace(/^export /gm, "") + "\nreturn { __def, " + NAMES.join(", ") + " };";
  const out = new Function("fetch", "Date", src)(mockFetch, D);
  const kv = opts.kvStore || memKV(opts.kv); // kvStore: denselben Speicher über mehrere Zeitpunkte teilen
  const env = {
    DATA: kv,
    ASSETS: { fetch: async (u) => { const p = new URL(String(u)).pathname; if (p === "/menu.json") return new Response(menuJson); if (p === "/events.json") return new Response('{"events":[]}'); return new Response("", { status: 404 }); } },
    ...(opts.env || {}),
  };
  const { __def, ...fns } = out;
  return { fns, mod: __def, env, calls, kv };
}

/** API-Aufruf wie vom Browser */
export async function api(w, path, body, ip = "1.2.3.4") {
  const r = await w.mod.fetch(new Request("https://pizzeria-koenigspalast.de/api" + path, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body) }), w.env);
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

/** Nachgebaute D1-Datenbank (SQLite im Speicher, gleiche Aufrufe wie Cloudflare D1) */
export function memD1() {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
  const d = new DatabaseSync(":memory:");
  const plain = (r) => (r ? { ...r } : null);
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    async run() { const r = d.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
    async first(col) { const r = plain(d.prepare(sql).get(...args)); return r ? (col ? r[col] : r) : null; },
    async all() { return { results: d.prepare(sql).all(...args).map(plain) }; },
  });
  return { prepare: (sql) => stmt(sql), async batch(list) { const out = []; for (const x of list) out.push(await x.run()); return out; }, sql: d };
}

/** Nachgebauter R2-Speicher (head/put/get/list wie Cloudflare R2). opts.failPut: Funktion -> true = put schlägt fehl */
export function memR2(opts = {}) {
  const m = new Map();
  const toBytes = (v) => (typeof v === "string" ? new TextEncoder().encode(v) : v instanceof Uint8Array ? v : new Uint8Array(v));
  return {
    m,
    opts,
    async head(key) { const o = m.get(key); return o ? { key, size: o.body.length, customMetadata: o.customMetadata, httpMetadata: o.httpMetadata } : null; },
    async put(key, value, o = {}) { if (opts.failPut && opts.failPut(key)) throw new Error("R2 nicht erreichbar (Test)"); m.set(key, { body: toBytes(value), customMetadata: o.customMetadata || {}, httpMetadata: o.httpMetadata || {} }); return { key }; },
    async get(key) { const o = m.get(key); return o ? { key, customMetadata: o.customMetadata, async text() { return new TextDecoder().decode(o.body); }, async arrayBuffer() { return o.body.buffer; } } : null; },
    async list({ prefix = "" } = {}) { return { objects: [...m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key, size: m.get(key).body.length })), truncated: false }; },
  };
}
