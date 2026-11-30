// Grundtests Preisberechnung, Ausverkauft und Liefergebühr (Sicherheitsnetz für spätere Umbauten)
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWorker, menuJson } from "./helpers.mjs";

const menu = JSON.parse(menuJson);
const w = loadWorker({ now: "2026-12-07T10:00:00+01:00" });

test("menu.json ist gültig und hat die erwarteten Kategorien", () => {
  for (const c of ["pizza", "baguette", "getraenke"]) assert.ok(menu.MENU[c], c);
  assert.ok(Array.isArray(menu.TOPS) && menu.TOPS.length > 5);
});

test("Getränk: Preis wird serverseitig berechnet", () => {
  const p = w.fns.priceCart(menu, {}, "e", [{ key: "getraenke|0|0", qty: 2 }]);
  assert.ok(!p.error);
  assert.ok(p.sum > 0);
  assert.equal(p.lines[0].qty, 2);
});

test("Pizza 24 cm und 28 cm haben unterschiedliche Preise", () => {
  const a = w.fns.priceCart(menu, {}, "e", [{ key: "pizza|0|0", qty: 1 }]);
  const b = w.fns.priceCart(menu, {}, "e", [{ key: "pizza|0|1", qty: 1 }]);
  assert.ok(!a.error && !b.error);
  assert.ok(b.sum > a.sum);
});

test("unbekanntes Produkt wird abgelehnt", () => {
  assert.ok(w.fns.priceCart(menu, {}, "e", [{ key: "pizza|999|0", qty: 1 }]).error);
  assert.ok(w.fns.priceCart(menu, {}, "e", [{ key: "gibtsnicht|0|0", qty: 1 }]).error);
});

test("Ausverkauft: Teig 28 cm sperrt nur die große Pizza, Baguettes sperren Baguettes", () => {
  assert.ok(w.fns.soldOutHit(menu, [{ key: "pizza|0|1" }], ["__p28"]));
  assert.equal(w.fns.soldOutHit(menu, [{ key: "pizza|0|0" }], ["__p28"]), "");
  assert.ok(w.fns.soldOutHit(menu, [{ key: "baguette|0|0" }], ["__bag"]));
  assert.equal(w.fns.soldOutHit(menu, [{ key: "getraenke|0|0" }], ["__bag"]), "");
});

test("Lieferzonen", () => {
  assert.deepEqual(w.fns.tierFor(0.8), { min: 20, fee: 0 });
  assert.deepEqual(w.fns.tierFor(2), { min: 25, fee: 1 });
  assert.deepEqual(w.fns.tierFor(4), { min: 30, fee: 2 });
  assert.deepEqual(w.fns.tierFor(9), { min: 35, fee: 3 });
});
