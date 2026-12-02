// Datenbank (Cloudflare D1) und atomare Zähler (Bestell-/Rechnungsnummern)
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { ORDER_TTL_S } from "./basis.js";

// Fortlaufende Bestellnummern: online bezahlt O1, O2 ...; Zahlung vor Ort und WhatsApp-Anfragen 1, 2 ...
// Zähler (Bestell- und Rechnungsnummern) atomar in D1: zwei gleichzeitige Bestellungen bekommen nie dieselbe Nummer.
// Beim ersten Aufruf übernimmt D1 den bisherigen Stand aus KV und zählt nahtlos weiter. KV bleibt als Spiegel/Rückfall.
export async function nextSeq(env, name, start) {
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

export async function setOrderNo(env, rec, online) {
  const kv = env.DATA;
  if (rec.no) return rec.no;
  const n = await nextSeq(env, online ? "ordseq_o" : "ordseq", 0);
  rec.no = (online ? "O" : "") + n;
  await kv.put("on:" + rec.no, rec.id, { expirationTtl: ORDER_TTL_S });
  return rec.no;
}

let dbInit = false;

export async function db(env) {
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
      env.DB.prepare("CREATE TABLE IF NOT EXISTS reminders (ref TEXT PRIMARY KEY, due INTEGER NOT NULL, target INTEGER NOT NULL, sent INTEGER NOT NULL DEFAULT 0)"),
      env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(sent, due)"),
    ]);
    dbInit = true;
  }
  return env.DB;
}
