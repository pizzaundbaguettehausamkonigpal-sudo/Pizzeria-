// Stripe-Webhook: Zahlung, Idempotenz, Betragsprüfung, Erstattungen
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { planReminder } from "./erinnerung.js";
import { ORDER_TTL_S, eurC, getJSON, json, orderCents, same, setJSON, str, ymOf } from "./basis.js";
import { db, setOrderNo } from "./datenbank.js";
import { queueOpen, sendConfirm } from "./versand.js";
import { addCustOrder } from "./konten.js";
import { notifyTelegram, tgAll } from "./telegram.js";
import { sendInvoice } from "./rechnung.js";
import { addLedger } from "./umsatz.js";

export async function verifyStripe(raw, header, secret) {
  const h = String(header || "");
  const t = Number((h.split(",").find((x) => x.startsWith("t=")) || "").slice(2));
  const sigs = h.split(",").filter((x) => x.startsWith("v1=")).map((x) => x.slice(3));
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - t) > 300) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${raw}`));
  const hex = [...new Uint8Array(mac)].map((x) => x.toString(16).padStart(2, "0")).join("");
  return sigs.some((s) => same(s, hex));
}

// Stripe meldet bezahlte Sitzungen: dann wird die Bestellung für den Inhaber sichtbar ("bezahlt")
export async function handleStripeWebhook(req, env) {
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

export async function claimStripeEvent(env, ev) {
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

export async function releaseStripeEvent(env, ev) {
  try { if (env.DB) await (await db(env)).prepare("DELETE FROM stripe_events WHERE id = ?").bind(String(ev.id)).run(); } catch (e) {}
  try { await env.DATA.delete("sev:" + ev.id); } catch (e) {}
}

export async function processStripeEvent(env, ev) {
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
      await planReminder(env, await getJSON(kv, "o:" + id));
    }
  }
}

// Erstattung in Stripe (ganz oder teilweise): wird getrennt erfasst ("ref:<Monat>:…"), das Umsatzbuch bleibt unverändert.
// charge.amount_refunded ist der Gesamtbetrag bisher; gebucht wird nur der neue Teil (mehrfache Meldungen zählen nicht doppelt).
export async function handleRefund(env, ch) {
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
export async function refundsIn(kv, from, to) {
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
