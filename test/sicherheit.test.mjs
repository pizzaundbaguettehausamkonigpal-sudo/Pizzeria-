// P1.2 XSS · P1.3 Bestellverfolgung mit geheimem Schlüssel · P1.4 WhatsApp-Preise serverseitig
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadWorker, api, menuJson } from "./helpers.mjs";

const html = fs.readFileSync(fileURLToPath(new URL("../public/index.html", import.meta.url)), "utf8");
const NOW = "2026-12-07T10:00:00+01:00";
const ENV = { TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: "111", RESEND_API_KEY: "" };
const get = (w, k) => JSON.parse(w.kv.m.get(k));
const getRaw = async (w, path) => { const r = await w.mod.fetch(new Request("https://pizzeria-koenigspalast.de/api" + path), w.env); return { status: r.status, body: await r.json().catch(() => ({})) }; };

test("Website: alle Skripte sind syntaktisch gültig", () => {
  // nur echte JavaScript-Blöcke (ohne src, ohne JSON-LD)
  const scripts = [...html.matchAll(/<script(?![^>]*\b(?:src|type)=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length > 0);
  for (const s of scripts) assert.doesNotThrow(() => new Function(s));
});

test("Website: Veranstaltungen werden geschützt (esc) eingefügt", () => {
  assert.match(html, /<b>\$\{esc\(e\.title\)\}<\/b>/);
  assert.match(html, /esc\(e\.subtitle\)/);
  assert.doesNotMatch(html, /<b>\$\{e\.title\}<\/b>/);
  // esc() entschärft alle HTML-Sonderzeichen
  const esc = new Function("return " + html.match(/const esc=(s=>[^\n]+);[ \t]*$/m)[1])();
  assert.equal(esc(`<img src=x onerror="alert(1)">'&`), "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;&amp;");
});

test("Arena-Termine: eingeschleustes HTML wird beim Einlesen entfernt", async () => {
  const w = loadWorker({ now: NOW });
  const src = 'class="archive-list__item"><a href="https://yayla-arena.de/event/test-abend/">06.12.2026</a><span class="title"> &lt;img src=x onerror=alert(1)&gt;Pinguine </span><span class="short-description">&lt;script&gt;x()&lt;/script&gt;Heimspiel</span> Beginn: 16:30';
  const out = w.fns.parseEvents(src);
  assert.equal(out.length, 1);
  assert.doesNotMatch(out[0].title + out[0].subtitle, /[<>]/);
  assert.match(out[0].title, /Pinguine/);
  assert.equal(out[0].start, "16:30");
  assert.equal(out[0].open, "12:30");
});

test("Bestellverfolgung: nur mit geheimem Schlüssel", async () => {
  const w = loadWorker({ now: NOW, env: ENV });
  const p = w.fns.priceCart(JSON.parse(menuJson), {}, "e", [{ key: "getraenke|0|0", qty: 1 }]);
  const r = await api(w, "/checkout", { cart: [{ key: "getraenke|0|0", qty: 1 }], payMode: "vorort", fulfil: "Abholung", name: "Test Person", email: "test@example.com", phone: "0172 1234567", clientTotal: p.sum });
  assert.equal(r.status, 200);
  assert.match(r.body.trk, /^[0-9a-f]{32}$/);
  assert.match(r.body.id, /^\d+:[0-9a-f]{12}$/);
  const ok = await getRaw(w, "/ordno?id=" + encodeURIComponent(r.body.id) + "&t=" + r.body.trk);
  assert.equal(ok.body.no, r.body.no);
  const noKey = await getRaw(w, "/ordno?id=" + encodeURIComponent(r.body.id));
  assert.deepEqual(noKey.body, {});
  const wrong = await getRaw(w, "/ordno?id=" + encodeURIComponent(r.body.id) + "&t=" + "0".repeat(32));
  assert.deepEqual(wrong.body, {});
});

test("Bestellverfolgung: Online-Zahlung bekommt den Schlüssel in der Rücksprung-Adresse", async () => {
  const w = loadWorker({ now: NOW, env: { ...ENV, STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: "whsec_x" } });
  const p = w.fns.priceCart(JSON.parse(menuJson), {}, "e", [{ key: "getraenke|0|0", qty: 1 }]);
  const r = await api(w, "/checkout", { cart: [{ key: "getraenke|0|0", qty: 1 }], payMode: "online", fulfil: "Abholung", name: "Test Person", email: "test@example.com", phone: "0172 1234567", clientTotal: p.sum });
  const call = w.calls.find((c) => c.url.includes("api.stripe.com"));
  assert.ok(call, "Stripe-Mock angesprochen: " + JSON.stringify(r.body));
  const succ = new URLSearchParams(call.init.body).get("success_url");
  const u = new URL(succ);
  const pend = [...w.kv.m.keys()].find((k) => k.startsWith("p:"));
  assert.equal(u.searchParams.get("t"), get(w, pend).trk);
});

test("Bestellverfolgung: alte Bestellungen ohne Schlüssel bleiben während der Umstellung lesbar", async () => {
  const w = loadWorker({ now: NOW, kv: { "o:1:abc": { id: "1:abc", no: "7", status: "a", type: "Abholung" } } });
  const r = await getRaw(w, "/ordno?id=1:abc");
  assert.equal(r.body.no, "7");
});

const waBase = { name: "Test Person", email: "test@example.com", type: "Abholung", lines: ["1x Gefälscht – 0,01 €"], total: 0.01, cart: [{ key: "getraenke|0|0", qty: 2 }] };

test("WhatsApp-Anfrage: Preis kommt vom Server, gefälschter Browser-Preis wird markiert", async () => {
  const w = loadWorker({ now: NOW, env: ENV });
  const p = w.fns.priceCart(JSON.parse(menuJson), {}, "e", waBase.cart);
  const r = await api(w, "/orders", waBase);
  assert.equal(r.status, 200);
  const o = get(w, [...w.kv.m.keys()].find((k) => k.startsWith("o:")));
  assert.equal(o.total, p.sum);
  assert.notEqual(o.total, 0.01);
  assert.doesNotMatch(o.lines.join(""), /Gefälscht/);
  assert.match(o.priceNote, /Browser zeigte 0,01 €/);
  assert.equal(r.body.total, p.sum);
});

test("WhatsApp-Anfrage: Lieferung – Gebühr und Strecke vom Server, nicht vom Browser", async () => {
  const w = loadWorker({ now: NOW, env: { ...ENV, GOOGLE_MAPS_KEY: "test" } });
  const r = await api(w, "/orders", { ...waBase, type: "Lieferung", addr: "Teststraße 1, 47803 Krefeld", fee: 0, km: 0.1 });
  assert.equal(r.status, 200);
  const o = get(w, [...w.kv.m.keys()].find((k) => k.startsWith("o:")));
  assert.equal(o.km, 1.5); // Routen-Mock: 1500 m
  assert.deepEqual(w.fns.tierFor(1.5).fee, o.fee);
});

test("WhatsApp-Anfrage: ohne Warenkorb (alte Seite) weiter möglich, aber als ungeprüft markiert", async () => {
  const w = loadWorker({ now: NOW, env: ENV });
  const { cart, ...noCart } = waBase;
  const r = await api(w, "/orders", noCart);
  assert.equal(r.status, 200);
  const o = get(w, [...w.kv.m.keys()].find((k) => k.startsWith("o:")));
  assert.match(o.priceNote, /nicht geprüft/);
});
