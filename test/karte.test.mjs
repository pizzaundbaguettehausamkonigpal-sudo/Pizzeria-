// Speisekarten-Editor im Inhaberbereich: nur Inhaber, Grundkarte bleibt, Änderungen geprüft, Schlüssel stabil
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadWorker, api, menuJson } from "./helpers.mjs";

const html = fs.readFileSync(fileURLToPath(new URL("../public/index.html", import.meta.url)), "utf8");
const ENV = { OWNER_PIN: "test-inhaber-1111", STAFF_PIN: "test-team-2222", TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: "111", RESEND_API_KEY: "" };
const NOW = "2026-12-07T10:00:00+01:00";
const base = JSON.parse(menuJson);
const nPizza = base.MENU.pizza.items.length, nDrinks = base.MENU.getraenke.items.length;
const mk = () => loadWorker({ now: NOW, env: ENV });
const sess = async (w, pin) => (await api(w, "/login", { pin })).body.token;
const getMenu = async (w) => { const r = await w.mod.fetch(new Request("https://pizzeria-koenigspalast.de/api/menu"), w.env); return r.json(); };
const order = (w, cart) => { const sum = w.fns.priceCart(JSON.parse(JSON.stringify(menuState)), {}, "e", cart); return sum; };
let menuState = null;

test("Zusammenführen: umbenennen, ausblenden, neu anfügen, Allergene – Grundkarte bleibt unverändert", () => {
  const w = mk();
  const before = JSON.stringify(base);
  const m = w.fns.applyMenuOverrides(base, { items: { "pizza|0": { name: "Margherita Classic", hidden: false }, "pizza|1": { hidden: true } }, added: { pizza: [["Pizza Spezial", "Haus-Spezial", [9, 10], [10, 11]]] }, info: { "pizza|0": { allergens: ["A", "G"] } } });
  assert.equal(JSON.stringify(base), before, "Grundkarte unverändert");
  assert.equal(m.MENU.pizza.items[0][0], "Margherita Classic");
  assert.deepEqual(m.HIDDEN, ["pizza|1"]);
  assert.equal(m.MENU.pizza.items[nPizza][0], "Pizza Spezial");
  assert.deepEqual(m.INFO["pizza|0"].allergens, ["A", "G"]);
  assert.deepEqual(w.fns.validateMenu(m), []);
});

test("Prüfung: leere Namen, falsche Preise, Löschen neuer Gerichte und HTML werden abgefangen", () => {
  const w = mk();
  const bad = (ov, old = {}, prices = {}) => w.fns.sanitizeMenuEdit(base, old, { ov, prices }).errors.join(" | ");
  assert.equal(bad({ items: { "pizza|0": { name: "Neu" } } }), "");
  assert.match(bad({ items: { "pizza|0": { name: "   " } } }), /Name darf nicht leer/);
  assert.match(bad({ items: { "pizza|999": { name: "x" } } }), /Unbekanntes Gericht/);
  assert.match(bad({ added: { pizza: [["Neu", "", [9], [10, 11]]] } }), /alle Preise/);
  assert.match(bad({ added: { pizza: [["Neu", "", [9.999, 10], [10, 11]]] } }), /alle Preise/);
  assert.match(bad({ added: { pizza: [] } }, { added: { pizza: [["Alt", "", [9, 10], [10, 11]]] } }), /nicht gelöscht/);
  assert.match(bad({}, {}, { "pizza|0|0": { d: -1 } }), /ungültiger Preis/);
  const r = w.fns.sanitizeMenuEdit(base, {}, { ov: { items: { "pizza|0": { name: "<b>Margherita</b>", desc: "<script>x</script>lecker" } } } });
  assert.doesNotMatch(JSON.stringify(r.ov), /[<>]/);
});

test("Nur der Inhaber darf die Speisekarte bearbeiten (Mitarbeiter und ohne Anmeldung: nein)", { timeout: 20000 }, async () => {
  const w = mk();
  const staff = await sess(w, ENV.STAFF_PIN);
  assert.equal((await api(w, "/menu/admin", { sess: staff })).status, 403);
  assert.equal((await api(w, "/menu/save", { sess: staff, ov: {} })).status, 403);
  assert.equal((await api(w, "/menu/save", { ov: {} })).status, 401);
  const owner = await sess(w, ENV.OWNER_PIN);
  const r = await api(w, "/menu/admin", { sess: owner });
  assert.equal(r.status, 200);
  assert.equal(r.body.base.MENU.pizza.items.length, nPizza);
});

test("Speichern: Website-Karte (/api/menu) zeigt Änderungen, ausgeblendetes Gericht ist nicht bestellbar, neues schon", { timeout: 20000 }, async () => {
  const w = mk();
  const owner = await sess(w, ENV.OWNER_PIN);
  const save = await api(w, "/menu/save", { sess: owner, ov: { items: { "getraenke|0": { name: "Coca-Cola 0,5 l", hidden: false }, "getraenke|1": { hidden: true } }, added: { getraenke: [["Ayran 0,25 l", "", [1.5], [1.8]]] } }, prices: { "getraenke|0|0": { d: 3.2, e: 3.4 } } });
  assert.equal(save.status, 200, JSON.stringify(save.body));
  const m = await getMenu(w);
  assert.equal(m.MENU.getraenke.items[0][0], "Coca-Cola 0,5 l");
  assert.deepEqual(m.HIDDEN, ["getraenke|1"]);
  assert.equal(m.MENU.getraenke.items[nDrinks][0], "Ayran 0,25 l");
  // geänderter Preis gilt (Preisänderung liegt im bekannten Preis-Speicher)
  assert.deepEqual(JSON.parse(w.kv.m.get("prices")).prices["getraenke|0|0"], { d: 3.2, e: 3.4 });
  // Telegram-Hinweis an die Inhaber
  assert.ok(w.calls.some((c) => c.url.includes("api.telegram.org") && /Speisekarte wurde im Inhaberbereich geändert/.test(c.init.body)));
  // ausgeblendet -> Bestellung abgelehnt
  const base1 = { payMode: "vorort", fulfil: "Abholung", name: "Test Person", email: "test@example.com", phone: "0172 1234567" };
  const hid = await api(w, "/checkout", { ...base1, cart: [{ key: "getraenke|1|0", qty: 1 }], clientTotal: 3 });
  assert.equal(hid.body.error, "soldout");
  // neues Gericht bestellbar zum neuen Preis
  const pr = w.fns.priceCart(m, {}, "e", [{ key: "getraenke|" + nDrinks + "|0", qty: 2 }]);
  assert.equal(pr.sum, 3.6);
  // Montag 10 Uhr, Abholung: es gilt der Mo–Fr-Preis 1,50 € -> 3,00 €
  const ok = await api(w, "/checkout", { ...base1, cart: [{ key: "getraenke|" + nDrinks + "|0", qty: 2 }], clientTotal: 3 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
});

test("Ungültige Änderung wird mit verständlicher Meldung abgelehnt und nichts gespeichert", { timeout: 20000 }, async () => {
  const w = mk();
  const owner = await sess(w, ENV.OWNER_PIN);
  const r = await api(w, "/menu/save", { sess: owner, ov: { added: { pizza: [["", "", [9, 10], [10, 11]]] } } });
  assert.equal(r.status, 400);
  assert.match(r.body.errors.join(), /braucht einen Namen/);
  assert.equal(w.kv.m.get("menuov"), undefined);
});

test("Website: Editor nur für Inhaber sichtbar, ausgeblendete Gerichte werden nicht angezeigt, Karte von /api/menu", () => {
  assert.match(html, /id="owner-menu">📖 Speisekarte bearbeiten<\/button>/);
  assert.match(html, /\$\("owner-menu"\)\.hidden=ROLE!=="owner"\|\|!STATUS_API/);
  assert.match(html, /C\.items\.map\(\(it,i\)=>HIDDEN\.includes\(ck\+"\|"\+i\)\?"":/);
  assert.match(html, /fetch\("\/api\/menu",\{cache:"no-cache"\}\)/);
  assert.match(html, /post\("\/menu\/save",\{sess:OPIN,ov,prices\}\)/);
});
