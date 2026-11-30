// P0.3 – Speisekarte aus einer Quelle (public/menu.json), Prüfung des Aufbaus, Cent-Rechnung
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadWorker, menuJson } from "./helpers.mjs";
import { syncHtml } from "../scripts/sync-menu.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const html = fs.readFileSync(root + "public/index.html", "utf8");
const menu = JSON.parse(menuJson);
const w = loadWorker({ now: "2026-12-07T10:00:00+01:00" });
const clone = () => JSON.parse(menuJson);

test("menu.json besteht die Prüfung", () => {
  assert.deepEqual(w.fns.validateMenu(menu), []);
});

test("Prüfung findet typische Fehler", () => {
  let m = clone(); m.MENU.pizza.items[0][2] = [5.5]; // nur ein Preis bei zwei Größen
  assert.match(w.fns.validateMenu(m).join(), /Margherita: Preise Mo–Fr brauchen 2/);
  m = clone(); m.MENU.getraenke.items[0][3] = [2.999];
  assert.match(w.fns.validateMenu(m).join(), /ungültiger Preis/);
  m = clone(); m.MENU.getraenke.items[0][3] = ["3"];
  assert.match(w.fns.validateMenu(m).join(), /ungültiger Preis/);
  m = clone(); m.ORDER.push("desserts");
  assert.match(w.fns.validateMenu(m).join(), /„desserts“, die es nicht gibt/);
  m = clone(); m.ORDER = m.ORDER.filter((c) => c !== "bowl");
  assert.match(w.fns.validateMenu(m).join(), /„bowl“ fehlt in ORDER/);
  m = clone(); m.TOPS.push(["Trüffel", "x"]);
  assert.match(w.fns.validateMenu(m).join(), /Trüffel.*unbekannte Preisgruppe/);
  m = clone(); m.MENU.salate.items.push(m.MENU.salate.items[0]);
  assert.match(w.fns.validateMenu(m).join(), /Name doppelt/);
  assert.deepEqual(w.fns.validateMenu(null), ["menu.json ist kein Objekt"]);
});

test("Die Kopie in index.html ist aus menu.json erzeugt und aktuell (sonst: npm run menu)", () => {
  assert.equal(syncHtml(html, menu), html);
  const a = html.indexOf("/* ===== SPEISEKARTE (automatisch"), b = html.indexOf("/* ===== ENDE SPEISEKARTE");
  const page = new Function(html.slice(a, b) + "\nreturn {SAUCES,TOPS,ADDON,MENU,ORDER};")();
  assert.deepEqual(page, { SAUCES: menu.SAUCES, TOPS: menu.TOPS, ADDON: menu.ADDON, MENU: menu.MENU, ORDER: menu.ORDER });
});

test("Die Website lädt menu.json beim Start und übernimmt Abweichungen", () => {
  assert.match(html, /fetch\("\/menu\.json",\{cache:"no-cache"\}\)/);
  assert.match(html, /SAUCES=j\.SAUCES;TOPS=j\.TOPS;ADDON=j\.ADDON;MENU=j\.MENU;ORDER=j\.ORDER;/);
  // keine zweite, von Hand gepflegte Speisekarte mehr
  assert.doesNotMatch(html, /const MENU=/);
  assert.equal((html.match(/let MENU=/g) || []).length, 1);
});

test("Warenkorb-Schlüssel bleiben stabil: bestehende Artikel dürfen ihre Position nicht ändern", () => {
  const snap = JSON.parse(fs.readFileSync(root + "test/menu-keys.snapshot.json", "utf8"));
  for (const [key, name] of Object.entries(snap)) {
    const [c, i, s] = key.split("|");
    const C = menu.MENU[c], it = C && C.items[+i];
    assert.ok(it, key + " (" + name + ") fehlt – Artikel nie löschen/verschieben, nur hinten anfügen");
    assert.equal(it[0] + (C.sizes ? " (" + C.sizes[+s] + ")" : ""), name, "Schlüssel " + key + " zeigt jetzt auf einen anderen Artikel");
  }
});

test("Preise werden in Cent gerechnet (keine Rundungsfehler)", () => {
  const m = clone();
  m.MENU.getraenke.items[0][3] = [0.1];
  m.MENU.getraenke.items[1][3] = [0.2];
  const p = w.fns.priceCart(m, {}, "e", [{ key: "getraenke|0|0", qty: 3 }, { key: "getraenke|1|0", qty: 1 }]);
  assert.equal(p.sum, 0.5);
  assert.equal(p.lines[0].unit, 0.1);
  // Extras: Pizza mit Zutaten
  const q = w.fns.priceCart(menu, {}, "e", [{ key: "pizza|0|1", qty: 3, sel: { tops: ["Salami", "Mais"] } }]);
  assert.equal(q.lines[0].unit, 7.5 + 1.5 + 1);
  assert.equal(q.sum, 30);
});

test("Geänderte Preise des Inhabers (KV) gelten weiterhin", () => {
  const p = w.fns.priceCart(menu, { "getraenke|0|0": { e: 3.3, d: 3.3 } }, "e", [{ key: "getraenke|0|0", qty: 3 }]);
  assert.equal(p.sum, 9.9);
});
