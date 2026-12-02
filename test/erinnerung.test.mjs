// Erinnerungen in Telegram: Lieferungen (immer) und Abholungen mit Wunschzeit, über einen zweiten Bot mit eigenem Ton
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWorker, memD1, memKV, api } from "./helpers.mjs";

const ENV = { TELEGRAM_BOT_TOKEN: "haupt", REMIND_BOT_TOKEN: "erinner", TELEGRAM_CHAT_ID: "111,222" };
const at = (hm) => Date.parse("2026-12-07T" + hm + ":00+01:00");

function world(env = ENV, respond) {
  const DB = memD1(), store = memKV();
  const W = { store, DB };
  W.at = (hm) => loadWorker({ now: "2026-12-07T" + hm + ":00+01:00", kvStore: store, env: { ...env, DB }, respond });
  W.save = (rec) => store.m.set("o:" + rec.id, JSON.stringify(rec));
  return W;
}
const order = (o) => ({ id: at("12:00") + ":aaaaaa", t: at("12:00"), no: "7", name: "Test Person", type: "Abholung", time: "13:00", date: "2026-12-07", phone: "0151 1234567", lines: ["1x Pizza – 9,00 €"], total: 9, fee: 0, tip: 0, driveMin: 0, paid: false, pay: "vorort", ...o });
const sent = (w) => w.calls.filter((c) => /sendMessage/.test(c.url)).map((c) => ({ bot: /bothaupt\//.test(c.url) ? "haupt" : "erinner", ...JSON.parse(c.init.body) }));

async function plan(W, rec) { W.save(rec); const w = W.at("12:00"); await w.fns.planReminder(w.env, rec); }
async function run(W, hm) { const w = W.at(hm); await w.fns.runReminders(w.env); return sent(w); }

test("Abholung mit Wunschzeit: genau 15 Minuten vorher, einmal, an alle, über den Erinnerungs-Bot", async () => {
  const W = world(); await plan(W, order({}));
  assert.equal((await run(W, "12:44")).length, 0);
  const m = await run(W, "12:45");
  assert.deepEqual(m.map((x) => [x.bot, x.chat_id]), [["erinner", "111"], ["erinner", "222"]]);
  assert.match(m[0].text, /ERINNERUNG/);
  assert.match(m[0].text, /Abholung Nr\. 7/);
  assert.match(m[0].text, /13:00 Uhr/);
  assert.match(m[0].text, /noch NICHT bezahlt/);
  assert.equal((await run(W, "12:47")).length, 0, "nur einmal");
});

test("Abholung ohne Wunschzeit bekommt keine Erinnerung", async () => {
  const W = world(); await plan(W, order({ time: "", date: "" }));
  assert.equal((await run(W, "12:30")).length, 0);
  assert.equal((await run(W, "13:30")).length, 0);
});

test("Lieferung mit Wunschzeit: 15 Minuten plus Fahrzeit vorher", async () => {
  const W = world(); await plan(W, order({ type: "Lieferung", addr: "Teststraße 1", driveMin: 10, time: "13:00" }));
  assert.equal((await run(W, "12:34")).length, 0);
  const m = await run(W, "12:35");
  assert.equal(m.length, 2);
  assert.match(m[0].text, /Lieferung Nr\. 7/);
  assert.match(m[0].text, /Teststraße 1/);
});

test("Sofort-Lieferung: Erinnerung vor der voraussichtlichen Ankunft (35 Min. Zubereitung)", async () => {
  const W = world(); await plan(W, order({ type: "Lieferung", addr: "Teststraße 1", driveMin: 5, time: "", date: "" }));
  assert.equal((await run(W, "12:19")).length, 0);
  assert.equal((await run(W, "12:20")).length, 2);
});

test("Keine Erinnerung, wenn schon unterwegs/fertig, gelöscht oder viel zu spät", async () => {
  for (const [o, change] of [
    [{ type: "Lieferung", addr: "x" }, (r) => ({ ...r, status: "u" })],
    [{}, (r) => ({ ...r, status: "f" })],
    [{}, () => null],
  ]) {
    const W = world(), r = order(o); await plan(W, r);
    const n = change(r); if (n) W.save(n); else W.store.m.delete("o:" + r.id);
    assert.equal((await run(W, "12:50")).length, 0);
  }
  const W = world(); await plan(W, order({}));
  assert.equal((await run(W, "14:00")).length, 0);
});

test("Wunschzeit in weniger als 15 Minuten: keine zusätzliche Erinnerung, die Bestellmeldung reicht", async () => {
  const W = world(); await plan(W, order({ time: "12:10" }));
  assert.equal((await run(W, "12:02")).length, 0);
});

test("Hat jemand den zweiten Bot noch nicht gestartet, kommt die Erinnerung dort über den Haupt-Bot", async () => {
  const W = world(ENV, async (u, init) => (/boterinner\//.test(u) && JSON.parse(init.body).chat_id === "222" ? new Response('{"ok":false}', { status: 403 }) : null));
  await plan(W, order({}));
  const m = await run(W, "12:45");
  assert.deepEqual(m.map((x) => [x.bot, x.chat_id]), [["erinner", "111"], ["erinner", "222"], ["haupt", "222"]]);
});

test("Ohne zweiten Bot gehen Erinnerungen über den Haupt-Bot; schlägt alles fehl, wird erneut versucht", async () => {
  const W = world({ TELEGRAM_BOT_TOKEN: "haupt", TELEGRAM_CHAT_ID: "111" });
  await plan(W, order({}));
  assert.deepEqual((await run(W, "12:45")).map((x) => x.bot), ["haupt"]);
  let down = true;
  const F = world(ENV, async (u) => (down && u.includes("telegram") ? new Response("{}", { status: 502 }) : null));
  await plan(F, order({}));
  await run(F, "12:45");
  down = false;
  assert.equal((await run(F, "12:47")).length, 2);
});

test("Echte Bestellung vor Ort mit Wunschzeit plant eine Erinnerung ein", { timeout: 20000 }, async () => {
  const DB = memD1();
  const w = loadWorker({ now: "2026-12-07T10:00:00+01:00", env: { ...ENV, DB } });
  const body = { payMode: "vorort", fulfil: "Abholung", name: "Test Person", email: "test@example.com", phone: "0172 1234567", cart: [{ key: "getraenke|0|0", qty: 1 }], date: "2026-12-07", time: "13:00", clientTotal: 0 };
  let r = await api(w, "/checkout", body);
  if (r.body.error === "mismatch") r = await api(w, "/checkout", { ...body, clientTotal: r.body.total });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rows = DB.sql.prepare("SELECT ref, due, target FROM reminders").all();
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].due), at("12:45"));
});
