// P0.4 – Stripe-Webhook idempotent, Betrag/Währung geprüft, Erstattungen erfasst, Nummern atomar (D1)
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWorker, memD1 } from "./helpers.mjs";

const NOW = "2026-12-07T12:00:00+01:00";
const SECRET = "whsec_test_nur_fuer_tests";
const ENV = { TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: "111", RESEND_API_KEY: "", STRIPE_WEBHOOK_SECRET: SECRET };
const mk = (kv = {}, env = {}) => loadWorker({ now: NOW, kv, env: { ...ENV, DB: memD1(), ...env } });
const keys = (w, p) => [...w.kv.m.keys()].filter((k) => k.startsWith(p));
const get = (w, k) => JSON.parse(w.kv.m.get(k));
const tg = (w) => w.calls.filter((c) => c.url.includes("api.telegram.org") && c.init && c.init.body).map((c) => JSON.parse(c.init.body).text || "");

async function hook(w, ev) {
  const raw = JSON.stringify(ev), t = Math.floor(new Date(NOW).getTime() / 1000);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(t + "." + raw)))].map((x) => x.toString(16).padStart(2, "0")).join("");
  const r = await w.mod.fetch(new Request("https://pizzeria-koenigspalast.de/api/stripe-webhook", { method: "POST", headers: { "stripe-signature": "t=" + t + ",v1=" + sig }, body: raw }), w.env);
  return { status: r.status, body: await r.json() };
}
const OID = "1796641200000:test01";
const pending = { id: OID, t: 1796641200000, name: "Test Person", type: "Abholung", total: 10, fee: 0, tip: 0, items: [{ key: "pizza|0|0", name: "Pizza Test", qty: 1, unit: 10, cat: "pizza" }], lines: ["1x Pizza Test"], paid: false, pay: "stripe" };
const paidEv = (evId, extra = {}) => ({ id: evId, type: "checkout.session.completed", data: { object: { id: "cs_test_1", payment_status: "paid", amount_total: 1000, currency: "eur", payment_intent: "pi_test_1", metadata: { order_id: OID }, customer_details: { name: "Test Person" }, ...extra } } });
const refundEv = (evId, refunded, full = false) => ({ id: evId, type: "charge.refunded", data: { object: { id: "ch_test_1", payment_intent: "pi_test_1", amount_refunded: refunded, refunded: full, currency: "eur" } } });

test("Nummern: D1 übernimmt den bisherigen KV-Stand und zählt nahtlos weiter", async () => {
  const w = mk({ ordseq: "41", ordseq_o: "7", invseq: "1005" });
  assert.equal(await w.fns.nextSeq(w.env, "ordseq", 0), 42);
  assert.equal(await w.fns.nextSeq(w.env, "ordseq_o", 0), 8);
  assert.equal(await w.fns.nextSeq(w.env, "invseq", 1000), 1006);
  assert.equal(w.kv.m.get("ordseq"), "42", "KV-Spiegel aktuell");
  assert.equal(w.env.DB.sql.prepare("SELECT val FROM counters WHERE name='ordseq'").get().val, 42);
});

test("Nummern: erste Rechnungsnummer ohne Vorgeschichte ist 1001", async () => {
  const w = mk();
  assert.equal(await w.fns.nextSeq(w.env, "invseq", 1000), 1001);
});

test("Nummern: 25 gleichzeitige Bestellungen bekommen 25 verschiedene Nummern", async () => {
  const w = mk({ ordseq: "100" });
  const ns = await Promise.all(Array.from({ length: 25 }, () => w.fns.nextSeq(w.env, "ordseq", 0)));
  assert.equal(new Set(ns).size, 25);
  assert.equal(Math.max(...ns), 125);
});

test("Nummern: ohne D1 weiter über KV (Rückfall)", async () => {
  const w = loadWorker({ now: NOW, kv: { ordseq: "9" }, env: ENV });
  assert.equal(await w.fns.nextSeq(w.env, "ordseq", 0), 10);
});

test("Nummern: KV-Stand höher als D1 (nach Rückfall) -> D1 springt nach, nie doppelt", async () => {
  const w = mk({ ordseq: "50" });
  assert.equal(await w.fns.nextSeq(w.env, "ordseq", 0), 51);
  w.kv.m.set("ordseq", "60");
  assert.equal(await w.fns.nextSeq(w.env, "ordseq", 0), 61);
});

test("Webhook: Zahlung wird verbucht, dieselbe Meldung nochmal wird ignoriert", async () => {
  const w = mk({ ["p:" + OID]: pending });
  const a = await hook(w, paidEv("evt_1"));
  assert.equal(a.status, 200);
  const o = get(w, "o:" + OID);
  assert.equal(o.paid, true);
  assert.equal(o.no, "O1");
  assert.equal(o.payCheck, undefined);
  assert.equal(w.kv.m.get("pi:pi_test_1"), OID);
  assert.equal(keys(w, "led:").length, 1);
  const tgBefore = tg(w).length;
  const b = await hook(w, paidEv("evt_1"));
  assert.equal(b.status, 200);
  assert.equal(b.body.duplicate, true);
  assert.equal(tg(w).length, tgBefore, "keine zweite Telegram-Nachricht");
  assert.equal(keys(w, "led:").length, 1);
  // anderes Ereignis zur selben Zahlung (async_payment_succeeded): keine zweite Nummer, keine zweite Buchung
  await hook(w, { ...paidEv("evt_2"), type: "checkout.session.async_payment_succeeded" });
  assert.equal(get(w, "o:" + OID).no, "O1");
  assert.equal(keys(w, "led:").length, 1);
});

test("Webhook: falsche Signatur wird abgelehnt", async () => {
  const w = mk({ ["p:" + OID]: pending });
  const r = await w.mod.fetch(new Request("https://pizzeria-koenigspalast.de/api/stripe-webhook", { method: "POST", headers: { "stripe-signature": "t=1,v1=abc" }, body: JSON.stringify(paidEv("evt_x")) }), w.env);
  assert.equal(r.status, 400);
  assert.equal(keys(w, "o:").length, 0);
});

test("Webhook: abweichender Betrag wird markiert und sofort gemeldet", async () => {
  const w = mk({ ["p:" + OID]: pending });
  await hook(w, paidEv("evt_3", { amount_total: 900 }));
  const o = get(w, "o:" + OID);
  assert.match(o.payCheck, /bezahlt 9,00 €, erwartet 10,00 €/);
  assert.ok(tg(w).some((t) => t.startsWith("⚠️ Achtung") && t.includes("O1")));
});

test("Webhook: falsche Währung wird markiert", async () => {
  const w = mk({ ["p:" + OID]: pending });
  await hook(w, paidEv("evt_4", { currency: "usd" }));
  assert.match(get(w, "o:" + OID).payCheck, /USD statt EUR/);
});

test("Webhook: Fehler bei der Verarbeitung -> 500, Stripe darf erneut senden und es klappt dann", async () => {
  const w = mk({ ["p:" + OID]: pending });
  const orig = w.kv.get;
  let fail = true;
  w.kv.get = async (k, o) => { if (fail && k.startsWith("p:")) { fail = false; throw new Error("KV kurz weg"); } return orig.call(w.kv, k, o); };
  const a = await hook(w, paidEv("evt_5"));
  assert.equal(a.status, 500);
  const b = await hook(w, paidEv("evt_5"));
  assert.equal(b.status, 200);
  assert.notEqual(b.body.duplicate, true);
  assert.equal(get(w, "o:" + OID).paid, true);
});

test("Erstattung: teilweise, dann vollständig, Wiederholungen zählen nicht doppelt", async () => {
  const w = mk({ ["p:" + OID]: pending });
  await hook(w, paidEv("evt_6"));
  await hook(w, refundEv("evt_r1", 300));
  await hook(w, refundEv("evt_r1", 300)); // gleiche Meldung nochmal
  await hook(w, refundEv("evt_r2", 300)); // neue Meldung, gleicher Stand
  await hook(w, refundEv("evt_r3", 1000, true));
  const refs = keys(w, "ref:2026-12:").map((k) => get(w, k)).sort((a, b) => a.amount - b.amount);
  assert.deepEqual(refs.map((e) => e.amount), [300, 700]);
  assert.equal(refs[1].full, true);
  assert.equal(refs[0].no, "O1");
  assert.equal(get(w, "o:" + OID).refunded, 1000);
  assert.equal(keys(w, "led:").length, 1, "Umsatzbuch bleibt unverändert");
  assert.equal(tg(w).filter((t) => t.startsWith("↩️")).length, 2);
});

test("Tagesbericht zeigt Erstattungen getrennt", async () => {
  const w = mk({ ["p:" + OID]: pending });
  await hook(w, paidEv("evt_7"));
  await hook(w, refundEv("evt_r4", 400));
  w.kv.m.set("dayrep_last", String(new Date("2026-12-07T00:00:00+01:00").getTime()));
  const late = loadWorker({ now: "2026-12-07T23:40:00+01:00", kv: Object.fromEntries(w.kv.m), env: { ...ENV } });
  await late.fns.dailyReport(late.env);
  const txt = tg(late).find((t) => t.startsWith("📊"));
  assert.match(txt, /Bezahlter Umsatz über die Website: 10,00 €/);
  assert.match(txt, /Erstattungen über Stripe: −4,00 € \(1\)/);
  assert.match(txt, /Nach Erstattungen: 6,00 €/);
});

test("Monatsbericht listet Erstattungen getrennt", async () => {
  const w = mk({ ["p:" + OID]: pending });
  await hook(w, paidEv("evt_8"));
  await hook(w, refundEv("evt_r5", 1000, true));
  const m = loadWorker({ now: "2027-01-01T08:00:00+01:00", kv: Object.fromEntries(w.kv.m), env: { ...ENV, RESEND_API_KEY: "test" } });
  await m.fns.monthlyReport(m.env, "2026-12");
  const body = JSON.parse(m.calls.find((c) => c.url.includes("api.resend.com")).init.body);
  assert.match(body.text, /Erstattungen über Stripe in diesem Monat: 1, zusammen 10,00 €/);
  assert.match(body.text, /\(vollständig\), Bestellung O1/);
});
