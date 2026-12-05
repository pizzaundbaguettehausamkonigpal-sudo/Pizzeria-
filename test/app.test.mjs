// Schnittstelle für die A-Intdesign App: gleiche Funktionen wie im Telegram-Bot, nur mit Inhaber-Sitzung
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWorker, api, memD1, memR2 } from "./helpers.mjs";

const NOW = "2026-12-07T10:00:00+01:00";
const ENV = { OWNER_PIN: "4711", STAFF_PIN: "1111", TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "100", RESEND_API_KEY: "r" };

async function setup(extra = {}) {
  const w = loadWorker({ now: NOW, env: { ...ENV, DB: memD1(), ARCHIVE: memR2(), ...extra } });
  const login = async (pin) => (await api(w, "/login", { pin })).body.token;
  const sess = await login("4711");
  const call = (path, body = {}) => api(w, "/app/" + path, { sess, ...body });
  const order = (no, more = {}) => {
    const id = "1796634000000:ab" + no;
    w.kv.m.set("on:" + no, id);
    w.kv.m.set("o:" + id, JSON.stringify({ id, no, t: Date.parse(NOW), name: "Testgast", email: "gast@example.com", type: "Abholung", pay: "vorort", lines: ["1x Margherita"], items: [{ name: "Pizza Margherita (24 cm)", qty: 1, unit: 6, cat: "pizza" }], total: 6, ...more }));
  };
  const rec = (no) => JSON.parse(w.kv.m.get("o:" + w.kv.m.get("on:" + no)));
  const telegram = () => w.calls.filter((c) => c.url.includes("api.telegram.org"));
  return { w, call, order, rec, login, telegram };
}

test("Nur mit Inhaber-Sitzung", async () => {
  const s = await setup();
  assert.equal((await api(s.w, "/app/shop", {})).status, 401);
  assert.equal((await api(s.w, "/app/shop", { sess: await s.login("1111") })).status, 403);
  assert.equal((await s.call("gibtsnicht")).status, 404);
});

test("Laden: Lieferung, Wartezeit, Ausverkauft wie im Bot", async () => {
  const s = await setup();
  const shop = (await s.call("shop")).body;
  assert.ok(shop.tops.includes("Sucuk") && shop.dishes.includes("Hawaii"));
  assert.deepEqual(shop.ops, { wait: null, delOff: false, out: [] });
  await s.call("delivery", { on: false });
  await s.call("wait", { minutes: 45 });
  await s.call("soldout", { term: "__p28", out: true });
  await s.call("soldout", { term: "Sucuk", out: true });
  assert.deepEqual((await s.call("shop")).body.ops, { wait: 45, delOff: true, out: ["__p28", "sucuk"] });
  await s.call("wait", { minutes: 0 });
  await s.call("soldout", { term: "sucuk", out: false });
  await s.call("delivery", { on: true });
  assert.deepEqual((await s.call("shop")).body.ops, { wait: null, delOff: false, out: ["__p28"] });
  assert.equal((await s.call("soldout", { all: true })).body.ops.out.length, 0);
  for (const [p, b] of [["delivery", {}], ["wait", { minutes: 5 }], ["wait", { minutes: "x" }], ["soldout", { term: "gibt es nicht", out: true }]]) assert.equal((await s.call(p, b)).status, 400, p);
});

test("Bestellung: Stand, bezahlt, Rechnung, Storno; Antworten kommen in die App statt in Telegram", async () => {
  const s = await setup();
  s.order("12");
  let r = await s.call("order/status", { no: "12", status: "f" });
  assert.equal(r.status, 200);
  assert.match(r.body.message, /Nr\. 12 \(Testgast\): Fertig\. Kunde per E-Mail informiert/);
  assert.equal(s.rec("12").status, "f");
  r = await s.call("order/paid", { no: "12", method: "bar" });
  assert.match(r.body.message, /als bezahlt markiert \(bar\)/);
  assert.ok(s.rec("12").cashPaid && !s.rec("12").invNo, "vor Ort keine Rechnung vom System");
  assert.match((await s.call("order/invoice", { no: "12" })).body.message, /keine Rechnung vom System/);
  // früher ausgestellte Rechnung für eine Barzahlung: weiter abrufbar und stornierbar
  const key = "o:" + s.w.kv.m.get("on:12");
  s.w.kv.m.set(key, JSON.stringify({ ...s.rec("12"), invNo: "O-1001", invDate: Date.parse(NOW) }));
  assert.match((await s.call("order/invoice", { no: "12" })).body.message, /Rechnung O-1001/);
  assert.match((await s.call("order/storno", { no: "12" })).body.message, /wirklich stornieren/);
  assert.ok(!s.rec("12").storno, "ohne Bestätigung wird nichts storniert");
  assert.match((await s.call("order/storno", { no: "12", confirm: true })).body.message, /ist storniert/);
  assert.ok(s.rec("12").storno);
  assert.match((await s.call("order/paid", { no: "99", method: "bar" })).body.message, /nicht gefunden/);
  for (const [p, b] of [["order/status", { no: "12", status: "x" }], ["order/paid", { no: "12", method: "gold" }], ["order/invoice", { no: "../x" }]]) assert.equal((await s.call(p, b)).status, 400, p);
  assert.ok(!s.telegram().some((c) => String(c.init && c.init.body).includes('"chat_id":"app"')), "nichts an einen Chat namens app");
});

test("Mehr: Archiv, Website-Prüfung, Zugänge ohne Passwörter", async () => {
  const s = await setup();
  assert.match((await s.call("archive")).body.message, /Rechnungsarchiv/);
  assert.match((await s.call("check")).body.message, /Website-Prüfung/);
  const a = (await s.call("access")).body.services;
  assert.ok(a.length >= 8 && a.every((x) => x.name && x.url && !("password" in x)));
});

test("Der Telegram-Bot antwortet weiter in Telegram", async () => {
  const s = await setup();
  s.order("12");
  await s.w.fns.tgProcess(s.w.env, ["100"], [{ message: { text: "12 bar", chat: { id: 100 } } }]);
  assert.ok(s.telegram().some((c) => String(c.init.body).includes("als bezahlt markiert")));
});
