// Ausverkaufte Zutaten sperren jedes Gericht, das sie enthält; Umsatz-Ansicht für die Inhaber-App
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWorker, api, memD1, memKV, memR2, menuJson } from "./helpers.mjs";

const menu = JSON.parse(menuJson);
const names = (w, term) => w.fns.outList(menu, [term]).dishes.map((d) => d.name);

test("Zutat aus: auch Gerichte, die sie nur in der Zutatenliste haben, sind gesperrt", () => {
  const w = loadWorker();
  for (const n of ["Pizza Monte", "Pizza Saporito", "Pizza Hawaii", "Pizza Tutto", "Pizza Schinken", "Baguette Schinken", "Pizzabrötchen Schinken + Ananas"]) assert.ok(names(w, "schinken").includes(n), n);
  assert.ok(!names(w, "schinken").includes("Pizza Margherita"));
  assert.deepEqual(names(w, "gekochtes ei").sort(), ["Baguette Ei", "Pizza Vegetale", "Salate Ei Salat"].map((n) => n.replace("Salate ", "")).sort());
  assert.ok(names(w, "zwiebel").includes("Pizza Cipolla") && names(w, "zwiebel").includes("Basic Salat"));
  assert.ok(names(w, "frische tomaten").includes("Basic Salat") && names(w, "frische tomaten").includes("Königs Bowl"));
  assert.ok(names(w, "champignons").includes("Pizza Funghi"));
  for (const t of ["champignons", "zwiebel", "paprika", "frische tomaten", "mais"]) assert.ok(names(w, t).includes("Baguette Veggie"), t);
  for (const t of ["chicken", "hähnchen"]) for (const n of ["König Salat", "Pizza Chicken", "Baguette Chicken", "Pomm Chicken"]) assert.ok(names(w, t).includes(n), t + " " + n);
  assert.ok(!names(w, "chicken").includes("6er Nuggets"));
});

test("Gericht von Hand aus: es zählt nur der Name, nicht die Beschreibung", () => {
  const w = loadWorker();
  assert.deepEqual(names(w, "hawaii"), ["Pizza Hawaii"]);
  assert.deepEqual(names(w, "tonno"), ["Pizza Tonno", "Tonno Salat"]);
});

test("Website bekommt die gesperrten Gerichte, und die Bestellung wird abgelehnt", async () => {
  const w = loadWorker({ now: "2026-12-07T12:00:00+01:00", kv: { ops: { out: ["schinken"] } }, env: { DB: memD1() } });
  const ops = await (await w.mod.fetch(new Request("https://pizzeria-koenigspalast.de/api/ops"), w.env)).json();
  const hawaii = menu.MENU.pizza.items.findIndex((i) => i[0] === "Hawaii");
  assert.ok(ops.blocked.includes("pizza|" + hawaii));
  assert.deepEqual(ops.tops, ["Schinken"]);
  const r = await api(w, "/checkout", { cart: [{ key: "pizza|" + hawaii + "|0", qty: 1 }], payMode: "vorort", fulfil: "Abholung", name: "Test", email: "test@example.com", phone: "0172 1234567", clientTotal: 7.5 });
  assert.equal(r.status, 409);
  assert.equal(r.body.item, "Hawaii");
});

test("Bot nennt alle betroffenen Gerichte", async () => {
  const w = loadWorker();
  const t = await w.fns.opsCommand(w.env, "champignons aus");
  for (const n of ["Pizza Funghi", "Pizza Capri", "Pizza Vegetale", "Champignons (Zutat)"]) assert.ok(t.includes(n), n);
});

const DAY = Date.parse("2026-12-03T18:00:00+01:00");
const entry = (id, pay, unit) => ({ id: "1:" + id, no: id, t: DAY, pay, type: "Lieferung", invNo: pay === "online" ? "O-" + id : "", items: [{ name: "Pizza " + id, qty: 2, unit, cat: "pizza" }], fee: 0, tip: 0 });

async function owner(now, kv, env = {}) {
  const store = memKV(kv), R2 = memR2();
  const w = loadWorker({ now, kvStore: store, env: { OWNER_PIN: "4711", STAFF_PIN: "1111", DB: memD1(), ARCHIVE: R2, ...env } });
  const login = async (pin) => (await api(w, "/login", { pin })).body.token;
  const sess = await login("4711");
  return { w, R2, login, call: (p, b = {}) => api(w, "/app/" + p, { sess, ...b }) };
}

test("Umsatz-Ansicht: nur Online-Einnahmen, nur Inhaber", async () => {
  const s = await owner("2026-12-07T12:00:00+01:00", { "led:2026-12:a": entry("a", "online", 10.7), "led:2026-12:b": entry("b", "vorort", 99) });
  const r = (await s.call("revenue")).body;
  assert.equal(r.ym, "2026-12");
  assert.equal(r.current, true);
  assert.deepEqual([r.total.n, r.total.total, r.net.g7, r.net.n7], [1, 2140, 2140, 2000]);
  assert.deepEqual(r.days, [{ date: "2026-12-03", n: 1, total: 2140 }]);
  assert.deepEqual(r.articles, [{ name: "Pizza a", qty: 2, total: 2140 }]);
  assert.equal(r.orders.length, 1);
  assert.equal(r.stripe.ok, false);
  assert.equal((await s.call("revenue", { ym: "2027-01" })).status, 400, "Zukunft");
  assert.equal((await s.call("revenue", { ym: "../x" })).status, 400);
  assert.equal((await api(s.w, "/app/revenue", { sess: await s.login("1111") })).status, 403);
  const f = (await s.call("revenue/file", { ym: "2026-12", kind: "pdf" })).body;
  assert.equal(f.name, "Zwischenstand-2026-12.pdf");
  assert.match(Buffer.from(f.data, "base64").toString("latin1"), /Zwischenstand Online-Einnahmen 12\/2026/);
  assert.equal(s.R2.m.size, 0, "der laufende Monat wird nicht abgelegt");
  assert.equal((await s.call("revenue/file", { ym: "2026-12", kind: "kunden" })).status, 400);
});

test("Abgeschlossener Monat: Datei kommt unverändert aus dem Archiv, sonst wird sie erzeugt", async () => {
  const s = await owner("2027-01-10T12:00:00+01:00", { "led:2026-12:a": entry("a", "online", 10.7) });
  const fresh = (await s.call("revenue/file", { ym: "2026-12", kind: "orders" })).body;
  assert.equal(fresh.name, "Abrechnung-2026-12-Bestellungen.csv");
  assert.equal(fresh.archived, false);
  await s.R2.put("abrechnungen/2026/Abrechnung-2026-12.pdf", "%PDF-Original");
  const f = (await s.call("revenue/file", { ym: "2026-12", kind: "pdf" })).body;
  assert.equal(Buffer.from(f.data, "base64").toString(), "%PDF-Original");
  assert.equal(f.archived, true);
  assert.equal((await s.call("revenue", { ym: "2026-12" })).body.archived, true);
});
