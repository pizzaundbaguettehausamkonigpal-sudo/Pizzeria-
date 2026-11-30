// Kundenkonten (D1), Anmeldung Kunden, Roboter-Prüfung (Turnstile)
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { getJSON, json, okMail, rndHex, same, setJSON, shortHash, sleep, str } from "./basis.js";
import { db } from "./datenbank.js";
import { sendMail } from "./versand.js";
import { addrPartsOf } from "./bestellung.js";

// ---------- Kundenkonten: Datenbank Cloudflare D1 ("pizzeria-kunden", Speicherort EU), Anmeldung mit E-Mail und Passwort ----------
// Tabellen: customers (Konten), sessions (Anmeldungen), cust_orders (Bestellverlauf je Konto).
// Konten, die 2 Jahre nicht genutzt werden, löscht die Zeitsteuerung automatisch.
export const ACC_INACTIVE_MS = 730 * 86400000, SESS_MS = 180 * 86400000;

// Passwort nur als PBKDF2-Prüfwert (SHA-256, 100.000 Runden, eigenes Salz) speichern
export async function pwHash(pw, saltHex) {
  const salt = saltHex ? new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16))) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(String(pw)), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
  const hex = (u) => [...u].map((x) => x.toString(16).padStart(2, "0")).join("");
  return { hash: hex(new Uint8Array(bits)), salt: hex(salt) };
}

export const okPw = (p) => typeof p === "string" && p.length >= 8 && p.length <= 200;

export async function newSession(D, cid) {
  const token = rndHex(24);
  await D.prepare("INSERT INTO sessions (token, cid, expires) VALUES (?, ?, ?)").bind(token, cid, Date.now() + SESS_MS).run();
  return token;
}

export async function acctFromToken(env, token) {
  try {
    if (!env.DB || typeof token !== "string" || !/^[a-f0-9]{48}$/.test(token)) return null;
    const D = await db(env);
    return (await D.prepare("SELECT c.* FROM sessions s JOIN customers c ON c.id = s.cid WHERE s.token = ? AND s.expires > ?").bind(token, Date.now()).first()) || null;
  } catch (e) { return null; }
}

export const pubProfile = (c) => ({ email: c.email, name: c.name || "", phone: c.phone || "", street: c.street || "", hnr: c.hnr || "", plz: c.plz || "", city: c.city || "", fulfil: c.fulfil || "" });

// Treue-Aktion: jede 10. Bestellung mit Kundenkonto ist 10 % günstiger (WhatsApp-Anfragen zählen nicht)
export async function loyalCount(D, cid) { const r = await D.prepare("SELECT COUNT(*) AS n FROM cust_orders WHERE cid = ? AND pay != 'wa'").bind(cid).first(); return (r && r.n) || 0; }

export async function custOrders(D, cid, n) {
  const r = await D.prepare("SELECT no, t, type, pay, total, lines, cart FROM cust_orders WHERE cid = ? ORDER BY t DESC LIMIT ?").bind(cid, n).all();
  const pj = (s, d) => { try { return JSON.parse(s); } catch (e) { return d; } };
  return (r.results || []).map((o) => ({ no: o.no, t: o.t, type: o.type, pay: o.pay, total: o.total, lines: pj(o.lines, []), cart: pj(o.cart, null) }));
}

export async function addCustOrder(env, cid, rec, cart) {
  try {
    const D = await db(env);
    const total = typeof rec.amount === "number" ? rec.amount / 100 : (rec.total || 0) + (rec.fee || 0) + (rec.tip || 0);
    await D.prepare("INSERT OR IGNORE INTO cust_orders (cid, order_id, no, t, type, pay, total, lines, cart) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(cid, rec.id, String(rec.no || ""), rec.t, rec.type || "", rec.pay === "wa" ? "wa" : rec.paid ? "online" : "vorort", Math.round(total * 100) / 100, JSON.stringify(rec.lines || []), JSON.stringify(cart || null)).run();
  } catch (e) { console.log("Kundenbestellung", String(e)); }
}

// Bei einer Bestellung mit Anmeldung: Angaben im Konto aktualisieren und die Bestellung in den Verlauf schreiben
export async function saveAcctFromOrder(env, token, d, rec) {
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

export async function deleteCustomer(D, id) {
  await D.batch([D.prepare("DELETE FROM cust_orders WHERE cid = ?").bind(id), D.prepare("DELETE FROM sessions WHERE cid = ?").bind(id), D.prepare("DELETE FROM customers WHERE id = ?").bind(id)]);
}

export async function cleanupAccounts(env) {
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
export const TS_SITEKEY = "0x4AAAAAAGWW3n4r2lnV1yYk";

export async function humanOk(env, token) {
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

export async function handleAcct(path, b, req, env) {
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
