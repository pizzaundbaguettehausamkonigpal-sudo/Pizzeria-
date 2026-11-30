// Bestellliste im Inhaberbereich: schont die Tagesgrenzen von Cloudflare KV (Lesezugriffe, Listenabfragen)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadWorker, memKV, api } from "./helpers.mjs";

const html = fs.readFileSync(fileURLToPath(new URL("../public/index.html", import.meta.url)), "utf8");
const NOW = "2026-12-07T12:00:00+01:00", now = Date.parse(NOW);
const ENV = { OWNER_PIN: "test-inhaber-1111", STAFF_PIN: "test-team-2222", TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: "111" };

// 400 Bestellungen, gleichmäßig über 30 Tage verteilt; Lesezugriffe werden gezählt
function shop() {
  const kv = memKV();
  for (let i = 0; i < 400; i++) {
    const t = now - Math.floor((i / 400) * 30 * 86400000) - 1000, id = t + ":" + i.toString(16).padStart(6, "0");
    kv.m.set("o:" + id, JSON.stringify({ id, t, name: "Kunde " + i, type: "Abholung", pay: "vorort" }));
  }
  let reads = 0;
  const get = kv.get.bind(kv);
  kv.get = (...a) => { if (String(a[0]).startsWith("o:")) reads++; return get(...a); };
  return { kv, reads: () => reads, reset: () => { reads = 0; } };
}

test("listOrders: liest nur den gewünschten Zeitraum, neueste zuerst, höchstens max", () => {
  const S = shop();
  const w = loadWorker({ now: NOW, kvStore: S.kv });
  return (async () => {
    const recent = await w.fns.listOrders(S.kv, now - 3 * 86400000, 100);
    assert.ok(recent.length > 30 && recent.length <= 41, "nur ca. 3 von 30 Tagen: " + recent.length);
    assert.equal(S.reads(), recent.length, "keine unnötigen Lesezugriffe");
    assert.ok(recent.every((o, i) => i === 0 || recent[i - 1].t >= o.t), "neueste zuerst");
    S.reset();
    const all = await w.fns.listOrders(S.kv, 0, 300);
    assert.equal(all.length, 300);
    assert.equal(S.reads(), 300);
    assert.equal(all[0].name, "Kunde 0", "die neuesten 300, nicht die ältesten");
  })();
});

test("/orders/list: standardmäßig 3 Tage, auf Wunsch 30 Tage; nur Inhaber", { timeout: 20000 }, async () => {
  const S = shop();
  const w = loadWorker({ now: NOW, kvStore: S.kv, env: ENV });
  const owner = (await api(w, "/login", { pin: ENV.OWNER_PIN })).body.token;
  S.reset();
  const r = await api(w, "/orders/list", { sess: owner });
  assert.equal(r.status, 200);
  assert.equal(r.body.days, 3);
  assert.ok(r.body.orders.length <= 41 && S.reads() <= 41, "nur letzte 3 Tage gelesen");
  const r30 = await api(w, "/orders/list", { sess: owner, days: 30 });
  assert.equal(r30.body.days, 30);
  assert.equal(r30.body.orders.length, 300);
  const rx = await api(w, "/orders/list", { sess: owner, days: 9999 });
  assert.equal(rx.body.days, 30, "höchstens 30 Tage");
  const staff = (await api(w, "/login", { pin: ENV.STAFF_PIN })).body.token;
  assert.equal((await api(w, "/orders/list", { sess: staff })).status, 403);
});

test("Website: Bestellfenster lädt nur sichtbar, jede Minute, pausiert nach 30 Minuten, ältere nur auf Knopfdruck", () => {
  assert.doesNotMatch(html, /setInterval\(\(\)=>\{if\(odlg\.open\)loadOrders\(\)\},20000\)/, "alte 20-Sekunden-Abfrage ist weg");
  assert.match(html, /document\.visibilityState!=="visible"/);
  assert.match(html, /Date\.now\(\)-ordTouch>30\*60000/);
  assert.match(html, /\},60000\);/);
  assert.match(html, /post\("\/orders\/list",\{sess:OPIN,days:ORD_DAYS\}\)/);
  assert.match(html, /id="ord-older">Ältere anzeigen<\/button>/);
});
