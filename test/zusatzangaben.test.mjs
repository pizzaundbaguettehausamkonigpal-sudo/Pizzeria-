// P1.5 Allergene/Zusatzstoffe · P1.6 Pfand · P1.8 Steuersatz je Artikel – nur gepflegte Daten, nie erfundene
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadWorker, api, menuJson } from "./helpers.mjs";

const html = fs.readFileSync(fileURLToPath(new URL("../public/index.html", import.meta.url)), "utf8");
const w = loadWorker({ now: "2026-12-07T10:00:00+01:00" });
const clone = () => JSON.parse(menuJson);

// Anzeige-Funktionen der Website im Test ausführen (gleicher Code wie auf der Seite)
function pageInfo(menu) {
  const pick = (re) => { const m = html.match(re); assert.ok(m, "nicht gefunden: " + re); return m[0]; };
  const code = [
    pick(/const eur=[^\n]+;/), pick(/const esc=[^\n]+;/),
    pick(/function infoOf\([^\n]+/), pick(/function infoHtml\([^\n]+/), pick(/function infoNote\([^\n]+/),
    "return {infoHtml, infoNote};",
  ].join("\n");
  return new Function("MENU", "ORDER", "ALLERGENS", "INFO", code)(menu.MENU, menu.ORDER, menu.ALLERGENS, menu.INFO);
}

test("menu.json: 14 Hauptallergene als Legende, aber keine erfundenen Zuordnungen", () => {
  const m = clone();
  assert.equal(Object.keys(m.ALLERGENS).length, 14);
  assert.deepEqual(w.fns.validateMenu(m), []);
});

test("Ohne gepflegte Daten: kein Allergen-Wert, nur der Hinweis auf Telefon/Laden", () => {
  const P = pageInfo(clone());
  assert.equal(P.infoHtml("pizza", 0), "");
  const n = P.infoNote();
  assert.match(n, /Informationen zu Allergenen und Zusatzstoffen bekommst du vor der Bestellung telefonisch/);
  assert.match(n, /02151 4546528/);
  assert.doesNotMatch(n, /Allergene: <b>/);
});

test("Mit gepflegten Daten: Anzeige am Gericht und Legende, Hinweis nur für Gerichte ohne Angabe", () => {
  const m = clone();
  m.INFO = { "pizza|0": { allergens: ["A", "G"], additives: "mit Konservierungsstoff" }, "salate|0": { allergens: [] }, "getraenke|0": { pfand: 0.25 } };
  const P = pageInfo(m);
  assert.equal(P.infoHtml("pizza", 0), '<small class="info">Allergene: A, G · Zusatzstoffe: mit Konservierungsstoff</small>');
  assert.match(P.infoHtml("salate", 0), /Keine der 14 Hauptallergene/);
  assert.match(P.infoHtml("getraenke", 0), /davon Pfand 0,25 €/);
  const n = P.infoNote();
  assert.match(n, /für Gerichte ohne Angabe/);
  assert.match(n, /<b>A<\/b> Glutenhaltiges Getreide/);
  assert.match(n, /<b>G<\/b> Milch/);
});

test("Alles gepflegt: kein Hinweis mehr, nur Legende", () => {
  const m = clone();
  m.INFO = {};
  for (const c of m.ORDER) m.MENU[c].items.forEach((_, i) => (m.INFO[c + "|" + i] = { allergens: [] }));
  const n = pageInfo(m).infoNote();
  assert.doesNotMatch(n, /telefonisch/);
});

test("Zusatztexte werden geschützt angezeigt (kein HTML aus menu.json)", () => {
  const m = clone();
  m.INFO = { "pizza|0": { additives: "<img src=x onerror=alert(1)>" } };
  assert.doesNotMatch(pageInfo(m).infoHtml("pizza", 0), /<img/);
});

test("Prüfung der Zusatzangaben findet Fehler", () => {
  const bad = (info) => { const m = clone(); m.INFO = info; return w.fns.validateMenu(m).join(" | "); };
  assert.equal(bad({ "pizza|0": { allergens: ["A"], vat: 7 } }), "");
  assert.match(bad({ "pizza|99": { allergens: ["A"] } }), /gibt es nicht/);
  assert.match(bad({ "pizza|0": { allergens: ["Z"] } }), /Allergene nur als Kürzel/);
  assert.match(bad({ "pizza|0": { allergens: "A,G" } }), /Allergene nur als Kürzel/);
  assert.match(bad({ "pizza|0": { pfand: 0.25 } }), /Pfand nur bei Getränken/);
  assert.match(bad({ "getraenke|0": { pfand: 0.255 } }), /Pfand in Euro/);
  assert.match(bad({ "getraenke|0": { vat: 16 } }), /Steuersatz nur 7 oder 19/);
  assert.match(bad({ "getraenke|0": { preis: 3 } }), /unbekanntes Feld „preis“/);
});

test("Steuersatz: gepflegter Wert hat Vorrang, sonst bisherige Regel", () => {
  const m = clone();
  m.INFO = { "getraenke|0": { vat: 7 } };
  const p = w.fns.priceCart(m, {}, "e", [{ key: "getraenke|0|0", qty: 1 }, { key: "getraenke|1|0", qty: 1 }, { key: "pizza|0|0", qty: 1 }]);
  assert.equal(p.lines[0].vat, 7);
  assert.equal(p.lines[1].vat, undefined);
  const v = w.fns.vatSplit({ items: p.lines, fee: 0, tip: 0 });
  // Getränk 0 mit 7 %, Getränk 1 nach Regel 19 %, Pizza 7 %
  assert.equal(v.g19, Math.round(p.lines[1].unit * 100));
  assert.equal(v.g7, Math.round((p.lines[0].unit + p.lines[2].unit) * 100));
});

test("Steuersatz wandert mit der Bestellung bis ins Umsatzbuch", async () => {
  const m = clone();
  m.INFO = { "getraenke|0": { vat: 7 } };
  const w2 = loadWorker({ now: "2026-12-07T10:00:00+01:00", env: { TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: "111", RESEND_API_KEY: "" } });
  const orig = w2.env.ASSETS.fetch;
  w2.env.ASSETS.fetch = async (u) => (new URL(String(u)).pathname === "/menu.json" ? new Response(JSON.stringify(m)) : orig(u));
  const sum = w2.fns.priceCart(m, {}, "e", [{ key: "getraenke|0|0", qty: 1 }]).sum;
  const r = await api(w2, "/checkout", { cart: [{ key: "getraenke|0|0", qty: 1 }], payMode: "vorort", fulfil: "Abholung", name: "Test Person", email: "test@example.com", phone: "0172 1234567", clientTotal: sum });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const o = JSON.parse(w2.kv.m.get("o:" + r.body.id));
  assert.equal(o.items[0].vat, 7);
  await w2.fns.markPaid(w2.env, r.body.no, "111", "bar");
  const led = [...w2.kv.m.keys()].find((k) => k.startsWith("led:"));
  assert.equal(JSON.parse(w2.kv.m.get(led)).items[0].vat, 7);
});

test("docs/LEGAL_REVIEW.md listet jedes Gericht und jedes Getränk zum Ausfüllen", () => {
  const doc = fs.readFileSync(fileURLToPath(new URL("../docs/LEGAL_REVIEW.md", import.meta.url)), "utf8");
  const m = clone();
  for (const c of m.ORDER) m.MENU[c].items.forEach((it, i) => assert.ok(doc.includes("`" + c + "\\|" + i + "`"), c + "|" + i + " fehlt"));
  assert.match(doc, /keine Rechtsberatung/);
});
