// P1.9 – Rechnungsarchiv in R2 (nie überschreiben) und Storno mit Stornorechnung + Gegenbuchung
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadWorker, memKV, memD1, memR2 } from "./helpers.mjs";

const OWNER = "111", STAFF = "222";
const T_ORDER = new Date("2026-12-07T11:00:00+01:00").getTime();
const order = (extra = {}) => ({ id: T_ORDER + ":aa11bb", t: T_ORDER, no: "12", name: "Test Person", type: "Abholung", pay: "vorort", paid: false, total: 20, fee: 0, tip: 0, items: [{ key: "pizza|0|0", name: "Pizza Margherita (24 cm)", det: [], qty: 2, unit: 10, cat: "pizza" }], lines: ["2x Pizza"], ...extra });

function world(env = {}) {
  const store = memKV({ ["o:" + order().id]: order(), "on:12": order().id });
  const W = { store, DB: memD1(), R2: memR2(), mails: [], tg: [] };
  W.at = (iso) => loadWorker({
    now: iso, kvStore: store,
    env: { TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: OWNER + "," + STAFF, RESEND_API_KEY: "test", DB: W.DB, ARCHIVE: W.R2, ...env },
    respond: async (u, init) => {
      if (u.includes("api.resend.com")) W.mails.push(JSON.parse(init.body));
      if (u.includes("api.telegram.org") && init && init.body) W.tg.push(JSON.parse(init.body));
      return null;
    },
  });
  W.order = () => JSON.parse(store.m.get("o:" + order().id));
  W.keys = (p) => [...W.R2.m.keys()].filter((k) => k.startsWith(p)).sort();
  W.text = (k) => new TextDecoder().decode(W.R2.m.get(k).body);
  return W;
}
const NOW = "2026-12-07T12:00:00+01:00";
const online = () => order({ paid: true, pay: "stripe", paidAt: T_ORDER, amount: 2000 });
const bill = async (w, W) => { await w.fns.sendInvoice(w.env, W.order()); await w.fns.queueOpen(w.env, order().id, ["invoice"]); };
// früher (vor der Umstellung) ausgestellte Rechnung für eine Barzahlung
async function alt(w, W) {
  W.store.m.set("o:" + order().id, JSON.stringify(order({ cashPaid: true, payMethod: "bar", paidAt: T_ORDER, invNo: "O-1001", invDate: T_ORDER })));
  await w.fns.sendInvoice(w.env, W.order());
  await w.fns.addLedger(w.env, W.order());
}
const worldOnline = (env) => { const W = world(env); W.store.m.set("o:" + order().id, JSON.stringify(online())); return W; };

test("Online bezahlt: Rechnung liegt als PDF + Datenblatt im Archiv (Monatsordner)", async () => {
  const W = worldOnline();
  const w = W.at(NOW);
  await w.fns.sendInvoice(w.env, W.order());
  const o = W.order();
  assert.equal(o.invNo, "O-1001");
  assert.equal(o.invArch, "rechnungen/2026/12/O-1001.pdf");
  assert.deepEqual(W.keys("rechnungen/"), ["rechnungen/2026/12/O-1001.json", "rechnungen/2026/12/O-1001.pdf"]);
  assert.match(W.text("rechnungen/2026/12/O-1001.pdf"), /^%PDF/);
  const data = JSON.parse(W.text("rechnungen/2026/12/O-1001.json"));
  assert.equal(data.nummer, "O-1001");
  assert.equal(data.bestellung.paid, true);
  assert.equal(W.R2.m.get("rechnungen/2026/12/O-1001.pdf").customMetadata.bestellung, "12");
  assert.equal(W.mails.length, 1, "Geschäftsmail wie bisher");
});

test("Archiv überschreibt nie eine vorhandene Datei", async () => {
  const W = world();
  const w = W.at(NOW);
  const k1 = await w.fns.archiveInvoice(w.env, order(), new TextEncoder().encode("%PDF-erste"), "O-5000", Date.now(), {});
  const k2 = await w.fns.archiveInvoice(w.env, order(), new TextEncoder().encode("%PDF-zweite"), "O-5000", Date.now(), {});
  assert.equal(k1, k2);
  assert.equal(W.text(k1), "%PDF-erste");
});

test("R2 kurz gestört: Mail geht raus, Archiv wird über die Warteschlange nachgeholt (gleiche Nummer)", async () => {
  const W = worldOnline();
  W.R2.opts.failPut = () => true;
  let w = W.at(NOW);
  await bill(w, W);
  assert.equal(W.order().invBiz, true);
  assert.ok(!W.order().invArch);
  assert.equal(W.DB.sql.prepare("SELECT kind, status FROM outbox").get().kind, "invoice");
  W.R2.opts.failPut = null;
  W.DB.sql.prepare("UPDATE outbox SET next_at = 0").run();
  w = W.at("2026-12-07T12:05:00+01:00");
  await w.fns.runOutbox(w.env);
  assert.equal(W.order().invArch, "rechnungen/2026/12/O-1001.pdf");
  assert.equal(W.order().invNo, "O-1001");
  assert.equal(W.mails.length, 1, "keine zweite Mail");
  assert.equal(W.DB.sql.prepare("SELECT status FROM outbox").get().status, "done");
});

test("Ohne Mailversand wird trotzdem archiviert", async () => {
  const W = worldOnline({ RESEND_API_KEY: "" });
  const w = W.at(NOW);
  await w.fns.sendInvoice(w.env, W.order());
  assert.equal(W.order().invArch, "rechnungen/2026/12/O-1001.pdf");
  assert.equal(W.mails.length, 0);
});

test("Storno: nur Inhaber, mit Rückfrage; erzeugt Stornorechnung S-1, Archiv, Gegenbuchung", async () => {
  const W = world();
  let w = W.at(NOW);
  await alt(w, W);
  // Mitarbeiter darf nicht
  await w.fns.tgProcess(w.env, [OWNER, STAFF], [{ update_id: 1, message: { chat: { id: STAFF }, text: "storno 12", date: 1 } }]);
  assert.ok(!W.tg.at(-1).reply_markup, "keine Storno-Knöpfe für Mitarbeiter");
  // Inhaber bekommt Rückfrage
  await w.fns.tgProcess(w.env, [OWNER, STAFF], [{ update_id: 2, message: { chat: { id: OWNER }, text: "storno 12", date: 1 } }]);
  const ask = W.tg.at(-1);
  assert.match(ask.text, /wirklich stornieren/);
  assert.deepEqual(ask.reply_markup.inline_keyboard[0].map((b) => b.callback_data), ["sto:ok:12", "sto:no:12"]);
  assert.ok(!W.order().storno, "noch nichts passiert");
  // Abbrechen
  await w.fns.tgProcess(w.env, [OWNER, STAFF], [{ update_id: 3, callback_query: { id: "q", data: "sto:no:12", message: { chat: { id: OWNER } } } }]);
  assert.ok(!W.order().storno);
  // Bestätigen (im Januar -> Gegenbuchung im Januar)
  w = W.at("2027-01-03T10:00:00+01:00");
  await w.fns.tgProcess(w.env, [OWNER, STAFF], [{ update_id: 4, callback_query: { id: "q", data: "sto:ok:12", message: { chat: { id: OWNER } } } }]);
  const o = W.order();
  assert.equal(o.storno.no, "S-1");
  assert.equal(o.storno.of, "O-1001");
  assert.ok(W.keys("rechnungen/2027/01/").includes("rechnungen/2027/01/S-1.pdf"));
  const pdf = W.text("rechnungen/2027/01/S-1.pdf");
  assert.match(pdf, /STORNORECHNUNG/);
  assert.match(pdf, /O-1001/);
  assert.equal(W.R2.m.get("rechnungen/2027/01/S-1.pdf").customMetadata.storniert, "O-1001");
  // Original bleibt unverändert im Archiv
  assert.ok(W.R2.m.has("rechnungen/2026/12/O-1001.pdf"));
  // Gegenbuchung
  const rev = JSON.parse(W.store.m.get("led:2027-01:" + order().id + ":storno"));
  assert.equal(rev.items[0].qty, -2);
  assert.equal(rev.method, "bar");
  assert.match(W.tg.at(-1).text, /ist storniert/);
  // doppelt geht nicht
  await w.fns.tgProcess(w.env, [OWNER, STAFF], [{ update_id: 5, callback_query: { id: "q", data: "sto:ok:12", message: { chat: { id: OWNER } } } }]);
  assert.match(W.tg.at(-1).text, /schon storniert/);
  assert.equal(W.keys("rechnungen/").filter((k) => /S-\d+\.pdf$/.test(k)).length, 1);
});

test("Online bezahlte Bestellung: kein Storno im Bot, Hinweis auf Stripe", async () => {
  const W = world();
  W.store.m.set("o:" + order().id, JSON.stringify(order({ paid: true, pay: "stripe", invNo: "O-7", paidAt: T_ORDER })));
  const w = W.at(NOW);
  await w.fns.stornoAsk(w.env, OWNER, "12");
  assert.match(W.tg.at(-1).text, /in Stripe erstatten/);
});

test("Bot „archiv“ zeigt den Stand", async () => {
  const W = worldOnline();
  const w = W.at(NOW);
  await w.fns.sendInvoice(w.env, W.order());
  assert.match(await w.fns.archiveInfo(w.env), /2026-12: 1 Belege/);
  const w2 = loadWorker({ now: NOW, env: {} });
  assert.match(await w2.fns.archiveInfo(w2.env), /nicht verbunden/);
});

test("wrangler.toml bindet den R2-Speicher (EU)", () => {
  const t = fs.readFileSync(fileURLToPath(new URL("../wrangler.toml", import.meta.url)), "utf8");
  assert.match(t, /\[\[r2_buckets\]\]\s*\nbinding = "ARCHIVE"\s*\nbucket_name = "pizzeria-rechnungen"\s*\njurisdiction = "eu"/);
});
