// P0.1 – Umsatz erst nach Zahlung, mit Zahlzeitpunkt und Zahlart (bar/Karte), ohne Doppelbuchung
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWorker, api, menuJson } from "./helpers.mjs";

const CHAT = "111";
const ENV = { TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: CHAT, RESEND_API_KEY: "" }; // keine Mails
const ledKeys = (w) => [...w.kv.m.keys()].filter((k) => k.startsWith("led:"));
const led = (w, k) => JSON.parse(w.kv.m.get(k));
const tgTexts = (w) => w.calls.filter((c) => c.url.includes("api.telegram.org")).map((c) => JSON.parse(c.init.body));

// Vor-Ort-Bestellung Nr. 12, eingegangen am 30.11.2026 22:00
const T_ORDER = new Date("2026-11-30T22:00:00+01:00").getTime();
const order = (extra = {}) => ({ id: T_ORDER + ":abc123", t: T_ORDER, no: "12", name: "Test Person", type: "Abholung", pay: "vorort", paid: false, total: 20, fee: 0, tip: 0, items: [{ key: "pizza|0|0", name: "Pizza Test", qty: 2, unit: 10, cat: "pizza" }], lines: ["2x Pizza Test"], ...extra });
const withOrder = (now, extra, kv = {}) => { const o = order(extra); return loadWorker({ now, env: ENV, kv: { ["o:" + o.id]: o, "on:12": o.id, ...kv } }); };

test("Vor-Ort-Bestellung: beim Eingang KEIN Umsatz, aber Knöpfe Bar/Karte in Telegram", async () => {
  const w = loadWorker({ now: "2026-12-07T10:00:00+01:00", env: ENV });
  const p = w.fns.priceCart(JSON.parse(menuJson), {}, "e", [{ key: "getraenke|0|0", qty: 1 }]);
  const r = await api(w, "/checkout", { cart: [{ key: "getraenke|0|0", qty: 1 }], payMode: "vorort", fulfil: "Abholung", name: "Test Person", email: "test@example.com", phone: "0172 1234567", clientTotal: p.sum });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.ok);
  assert.deepEqual(ledKeys(w), [], "nichts im Umsatzbuch");
  const msg = tgTexts(w).find((b) => b.reply_markup);
  const btns = msg.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
  assert.ok(btns.includes("pay:" + r.body.no + ":bar"));
  assert.ok(btns.includes("pay:" + r.body.no + ":karte"));
});

test("Bar bezahlt: Buchung mit Zahlzeitpunkt und Zahlart, im Monat der Zahlung", async () => {
  const w = withOrder("2026-12-01T00:30:00+01:00"); // bestellt im November, bezahlt im Dezember
  await w.fns.markPaid(w.env, "12", CHAT, "bar");
  const keys = ledKeys(w);
  assert.equal(keys.length, 1);
  assert.ok(keys[0].startsWith("led:2026-12:"), keys[0]);
  const e = led(w, keys[0]);
  assert.equal(e.t, new Date("2026-12-01T00:30:00+01:00").getTime());
  assert.equal(e.ordered, T_ORDER);
  assert.equal(e.method, "bar");
  assert.equal(w.fns.payGroup(e), "bar");
  const o = JSON.parse(w.kv.m.get("o:" + order().id));
  assert.equal(o.cashPaid, true);
  assert.equal(o.payMethod, "bar");
});

test("Doppelt bezahlt markiert: keine zweite Buchung", async () => {
  const w = withOrder("2026-12-01T10:00:00+01:00");
  await w.fns.markPaid(w.env, "12", CHAT, "karte");
  await w.fns.markPaid(w.env, "12", CHAT, "karte");
  await w.fns.markPaid(w.env, "12", CHAT, "bar");
  await w.fns.addLedger(w.env, JSON.parse(w.kv.m.get("o:" + order().id)));
  assert.equal(ledKeys(w).length, 1);
  assert.equal(led(w, ledKeys(w)[0]).method, "karte", "Zahlart wird nicht überschrieben");
  assert.match(tgTexts(w).at(-1).text, /schon als bezahlt/);
});

test("„12 bezahlt“ ohne Zahlart, später Zahlart nachtragen", async () => {
  const w = withOrder("2026-12-01T10:00:00+01:00");
  await w.fns.markPaid(w.env, "12", CHAT);
  assert.equal(led(w, ledKeys(w)[0]).method, "");
  assert.equal(w.fns.payGroup(led(w, ledKeys(w)[0])), "vorort");
  await w.fns.markPaid(w.env, "12", CHAT, "karte");
  assert.equal(ledKeys(w).length, 1);
  assert.equal(led(w, ledKeys(w)[0]).method, "karte");
});

test("Altbuchung (vor der Umstellung beim Eingang gebucht) bleibt unverändert, keine Doppelbuchung", async () => {
  const legacyKey = "led:2026-11:" + order().id;
  const legacy = { id: order().id, no: "12", t: T_ORDER, pay: "vorort", type: "Abholung", invNo: "", items: order().items, fee: 0, tip: 0 };
  const w = withOrder("2026-12-01T10:00:00+01:00", {}, { [legacyKey]: legacy });
  await w.fns.markPaid(w.env, "12", CHAT, "bar");
  assert.deepEqual(ledKeys(w), [legacyKey]);
  assert.deepEqual(led(w, legacyKey), legacy, "Altbuchung unverändert");
  assert.equal(w.fns.payGroup(legacy), "vorort");
});

test("Online-Zahlung: mehrfacher Aufruf (Stripe wiederholt Webhook) bucht nur einmal", async () => {
  const w = loadWorker({ now: "2026-12-07T10:00:00+01:00", env: ENV });
  const rec = { ...order({ pay: "stripe", no: "O5" }), paid: true, paidAt: Date.now() };
  await w.fns.addLedger(w.env, rec);
  await w.fns.addLedger(w.env, { ...rec, paidAt: rec.paidAt + 60000 });
  assert.equal(ledKeys(w).length, 1);
  assert.equal(led(w, ledKeys(w)[0]).pay, "online");
});

test("Unbezahlte Vor-Ort-Bestellung und WhatsApp-Anfrage werden nie gebucht", async () => {
  const w = loadWorker({ now: "2026-12-07T10:00:00+01:00", env: ENV });
  await w.fns.addLedger(w.env, order());
  await w.fns.addLedger(w.env, order({ pay: "wa" }));
  await w.fns.addLedger(w.env, order({ pay: "wa", cashPaid: true }));
  assert.deepEqual(ledKeys(w), []);
});

test("Telegram: Knopf „Karte bezahlt“ und Text „12 bar“ markieren als bezahlt", async () => {
  const a = withOrder("2026-12-01T10:00:00+01:00");
  await a.fns.tgProcess(a.env, [CHAT], [{ update_id: 1, callback_query: { id: "q", data: "pay:12:karte", message: { chat: { id: CHAT }, message_id: 5 } } }]);
  assert.equal(led(a, ledKeys(a)[0]).method, "karte");
  const b = withOrder("2026-12-01T10:00:00+01:00");
  await b.fns.tgProcess(b.env, [CHAT], [{ update_id: 1, message: { chat: { id: CHAT }, text: "12 bar", date: 1 } }]);
  assert.equal(led(b, ledKeys(b)[0]).method, "bar");
  // fremder Chat darf nichts markieren
  const c = withOrder("2026-12-01T10:00:00+01:00");
  await c.fns.tgProcess(c.env, [CHAT], [{ update_id: 1, callback_query: { id: "q", data: "pay:12:bar", message: { chat: { id: "999" } } } }]);
  assert.deepEqual(ledKeys(c), []);
});

test("Tagesbericht: getrennt nach online, bar, Karte; offene Posten und WhatsApp kein Umsatz", async () => {
  const day = new Date("2026-12-07T12:00:00+01:00").getTime();
  const e = (id, pay, method, unit) => ({ id, no: id, t: day, pay, method, type: "Abholung", items: [{ name: "X", qty: 1, unit, cat: "pizza" }], fee: 0, tip: 0 });
  const kv = {
    dayrep_last: String(day - 3600000),
    "led:2026-12:a": e("a", "online", "online", 10),
    "led:2026-12:b": e("b", "vorort", "bar", 20),
    "led:2026-12:c": e("c", "vorort", "karte", 30),
    "led:2026-12:d": { ...e("d", "vorort", undefined, 5), method: undefined }, // Altbuchung ohne Zahlart
    "o:x": { id: "x", t: day, pay: "vorort", total: 15, fee: 1, tip: 0, no: "20" },
    "o:y": { id: "y", t: day, pay: "wa", total: 99, no: "21" },
  };
  const w = loadWorker({ now: "2026-12-07T23:35:00+01:00", env: ENV, kv });
  await w.fns.dailyReport(w.env);
  const txt = tgTexts(w).map((b) => b.text).find((t) => t && t.startsWith("📊"));
  assert.ok(txt, "Bericht verschickt");
  assert.match(txt, /Bezahlter Umsatz über die Website: 65,00 € \(4 Bestellungen\)/);
  assert.match(txt, /online bezahlt: 10,00 €/);
  assert.match(txt, /vor Ort bar: 20,00 €/);
  assert.match(txt, /vor Ort Karte: 30,00 €/);
  assert.match(txt, /Zahlart nicht angegeben: 5,00 €/);
  assert.match(txt, /Offen: 1 Vor-Ort-Bestellung\(en\) über 16,00 €/);
  assert.match(txt, /WhatsApp-Anfragen: 1 \(kein Umsatz/);
});

test("Monatsbericht: Blöcke und CSV-Zahlart nach bar/Karte getrennt", async () => {
  const day = new Date("2026-12-07T12:00:00+01:00").getTime();
  const e = (id, pay, method, unit) => ({ id: "1:" + id, no: id, t: day, pay, method, type: "Abholung", items: [{ name: "X", qty: 1, unit, cat: "pizza" }], fee: 0, tip: 0 });
  const w = loadWorker({ now: "2027-01-01T08:00:00+01:00", env: { ...ENV, RESEND_API_KEY: "test" }, kv: { "led:2026-12:a": e("a", "online", "online", 10), "led:2026-12:b": e("b", "vorort", "bar", 20), "led:2026-12:c": e("c", "vorort", "karte", 30) } });
  await w.fns.monthlyReport(w.env, "2026-12");
  const mail = w.calls.find((c) => c.url.includes("api.resend.com"));
  assert.ok(mail, "Mail an Mock");
  const body = JSON.parse(mail.init.body);
  assert.match(body.text, /Vor Ort bar bezahlt: 1 Bestellungen, Umsatz brutto 20,00/);
  assert.match(body.text, /Vor Ort mit Karte bezahlt: 1 Bestellungen, Umsatz brutto 30,00/);
  assert.doesNotMatch(body.text, /Zahlart nicht angegeben/);
  const csv = Buffer.from(body.attachments[0].content, "base64").toString("utf8");
  assert.match(csv, /;Vor Ort bar;/);
  assert.match(csv, /;Vor Ort Karte;/);
  assert.match(csv, /;Online \(Stripe\);/);
});
