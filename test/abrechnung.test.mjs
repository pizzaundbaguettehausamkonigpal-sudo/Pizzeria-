// Rechnungen nur bei Online-Zahlung, Aufschlag versteuert, Monatsabrechnung der Online-Einnahmen
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWorker, memD1, memKV, memR2, api, menuJson } from "./helpers.mjs";

const DAY = new Date("2026-12-07T12:00:00+01:00").getTime();
const entry = (id, pay, unit, extra = {}) => ({ id: "1:" + id, no: id, t: DAY, pay, method: pay === "online" ? "online" : "bar", type: "Lieferung", invNo: pay === "online" ? "O-" + id : "", items: [{ name: "Pizza " + id, qty: 1, unit, cat: "pizza" }], fee: 0, tip: 0, ...extra });

function report(kv, env = {}, respond) {
  const mails = [], R2 = memR2();
  const w = loadWorker({
    now: "2027-01-01T08:00:00+01:00", kv, env: { RESEND_API_KEY: "test", STRIPE_SECRET_KEY: "test", ARCHIVE: R2, ...env },
    respond: async (u, init) => { if (u.includes("api.resend.com")) mails.push(JSON.parse(init.body)); return respond ? respond(u) : null; },
  });
  return { w, mails, R2 };
}
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
const file = (mail, re) => Buffer.from(mail.attachments.find((a) => re.test(a.filename)).content, "base64").toString("utf8");

test("Abrechnung enthält nur Online-Einnahmen, mit PDF, CSV und Ablage im Archiv", async () => {
  const { w, mails, R2 } = report({ "led:2026-12:a": entry("a", "online", 10.7), "led:2026-12:b": entry("b", "vorort", 99) });
  await w.fns.monthlyReport(w.env, "2026-12");
  const m = mails[0];
  assert.match(m.subject, /Online-Abrechnung 12\/2026: 10,70 € \(1 Bestellungen\)/);
  assert.match(m.text, /7 %: brutto 10,70 €, netto 10,00 €, MwSt\. 0,70 €/);
  assert.doesNotMatch(m.text, /99,00/);
  assert.match(file(m, /\.pdf$/), /^%PDF/);
  assert.doesNotMatch(file(m, /Bestellungen\.csv$/), /99,00/);
  assert.deepEqual([...R2.m.keys()].sort(), ["abrechnungen/2026/Abrechnung-2026-12-Artikel.csv", "abrechnungen/2026/Abrechnung-2026-12-Bestellungen.csv", "abrechnungen/2026/Abrechnung-2026-12.pdf"]);
});

test("Erstattung wird im Verhältnis 7 % / 19 % der Bestellung abgezogen", async () => {
  const e = entry("a", "online", 10.7, { items: [{ name: "Pizza", qty: 1, unit: 10.7, cat: "pizza" }, { name: "Cola", qty: 1, unit: 11.9, cat: "getraenke" }] });
  const { w, mails } = report({ "led:2026-12:a": e, "ledi:1:a": "led:2026-12:a", "ref:2026-12:ch:1130": { id: "1:a", charge: "ch_1", no: "a", t: DAY + 1000, amount: 1130, full: false } });
  await w.fns.monthlyReport(w.env, "2026-12");
  assert.match(mails[0].text, /davon 7 %: 5,35 €, 19 %: 5,95 €/);
  assert.match(mails[0].text, /Nach Erstattungen: brutto 11,30 €/);
  assert.match(file(mails[0], /Bestellungen\.csv$/), /;Erstattung;-11,30;/);
});

test("Erstattung ohne ursprüngliche Buchung wird nicht geraten, sondern gemeldet", async () => {
  const { w, mails } = report({ "ref:2026-12:ch:500": { id: "weg", charge: "ch_9", t: DAY, amount: 500 } });
  await w.fns.monthlyReport(w.env, "2026-12");
  assert.match(mails[0].text, /nicht auf 7 %\/19 % verteilt/);
  assert.match(mails[0].text, /ohne 5,00 € nicht verteilte Erstattungen/);
});

test("Stripe-Gebühren und Auszahlungen werden aufgeführt, auch über mehrere Seiten", async () => {
  const { w, mails } = report({ "led:2026-12:a": entry("a", "online", 20) }, {}, (u) => {
    if (!u.includes("balance_transactions")) return null;
    return u.includes("starting_after=t1") ? json({ data: [{ id: "t2", type: "payout", amount: -1950, net: -1950, created: DAY / 1000 }], has_more: false }) : json({ data: [{ id: "t1", type: "charge", amount: 2000, fee: 55, net: 1945, created: DAY / 1000 }], has_more: true });
  });
  await w.fns.monthlyReport(w.env, "2026-12");
  assert.match(mails[0].text, /Zahlungseingänge laut Stripe: 20,00 € – stimmt mit der Abrechnung überein/);
  assert.match(mails[0].text, /Stripe-Gebühren: 0,55 €/);
  assert.match(mails[0].text, /Auszahlungen auf das Bankkonto: 19,50 €/);
});

test("Darf der Stripe-Schlüssel nicht lesen, kommt die Abrechnung trotzdem, mit Hinweis", async () => {
  const { w, mails } = report({}, {}, (u) => (u.includes("balance_transactions") ? json({}, 403) : null));
  await w.fns.monthlyReport(w.env, "2026-12");
  assert.match(mails[0].text, /konnten nicht gelesen werden \(der Stripe-Schlüssel darf den Kontostand nicht lesen\)/);
});

test("Zahlung vor Ort: keine Rechnung, kein Archiv, keine Mail, aber Umsatzbuch", async () => {
  const store = memKV(), R2 = memR2(), mails = [], tg = [];
  const w = loadWorker({
    now: "2026-12-07T12:00:00+01:00", kvStore: store, env: { TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: "111", RESEND_API_KEY: "test", DB: memD1(), ARCHIVE: R2 },
    respond: async (u, init) => { if (u.includes("api.resend.com")) mails.push(JSON.parse(init.body)); if (u.includes("api.telegram.org") && init && init.body) tg.push(JSON.parse(init.body).text || ""); return null; },
  });
  const p = w.fns.priceCart(JSON.parse(menuJson), {}, "e", [{ key: "getraenke|0|0", qty: 1 }]);
  const r = await api(w, "/checkout", { cart: [{ key: "getraenke|0|0", qty: 1 }], payMode: "vorort", invoice: true, fulfil: "Abholung", name: "Test Person", email: "test@example.com", phone: "0172 1234567", clientTotal: p.sum });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(mails[0].text, /verlange sie bitte bei uns im Laden/);
  mails.length = 0;
  await w.fns.markPaid(w.env, r.body.no, "111", "karte");
  const o = JSON.parse(store.m.get("o:" + r.body.id));
  assert.ok(o.cashPaid && !o.invNo && !o.invEmail);
  assert.equal(mails.length, 0);
  assert.equal(R2.m.size, 0);
  assert.equal([...store.m.keys()].filter((k) => k.startsWith("led:")).length, 1);
  assert.match(tg.at(-1), /keine Rechnung/);
  // versehentlich markiert: Umsatz lässt sich zurückbuchen, ohne Beleg
  await w.fns.tgProcess(w.env, ["111"], [{ update_id: 1, message: { chat: { id: "111" }, text: "storno " + r.body.no, date: 1 } }]);
  assert.match(tg.at(-1), /wirklich zurücknehmen/);
  await w.fns.tgProcess(w.env, ["111"], [{ update_id: 2, callback_query: { id: "c", data: "sto:ok:" + r.body.no, message: { message_id: 1, chat: { id: "111" } } } }]);
  assert.ok(tg.some((t) => /ist zurückgenommen/.test(t)), tg.join(" | "));
  const led = [...store.m.entries()].filter(([k]) => k.startsWith("led:")).map(([, v]) => JSON.parse(v));
  assert.equal(led.reduce((a, e) => a + w.fns.vatSplit(e).total, 0), 0);
  assert.equal(led.filter((e) => !e.storno).length, 1);
  assert.equal(mails.length, 0);
  assert.equal(R2.m.size, 0);
});

test("Online-Rechnung: Aufschlag wird versteuert, Geschäftsmail nennt keinen Kundenwunsch", async () => {
  const mails = [], R2 = memR2();
  const w = loadWorker({ now: "2026-12-07T12:00:00+01:00", env: { RESEND_API_KEY: "test", ARCHIVE: R2, DB: memD1() }, respond: async (u, init) => { if (u.includes("api.resend.com")) mails.push(JSON.parse(init.body)); return null; } });
  const rec = { id: "1:x", t: DAY, no: "O1", name: "Test", type: "Lieferung", addr: "Teststraße 1, Krefeld", paid: true, paidAt: DAY, amount: 2500, fee: 0, tip: 5, items: [{ name: "Pizza", qty: 1, unit: 20, cat: "pizza" }] };
  await w.fns.sendInvoice(w.env, rec);
  const pdf = new TextDecoder("latin1").decode(R2.m.get("rechnungen/2026/12/O-1001.pdf").body);
  assert.match(pdf, /Aufschlag Mindestbestellwert/);
  assert.doesNotMatch(pdf, /nicht umsatzsteuerbar/);
  assert.equal(mails.length, 1, "nur Geschäftsmail, Kunde hat nichts angefordert");
  assert.doesNotMatch(mails[0].text, /Rechnung an Kunde|angefordert/);
  const v = w.fns.vatSplit(rec);
  assert.equal(v.g7, 2500);
  assert.equal(v.total, 2500);
});
