// P0.5 – Versand-Warteschlange: Telegram, Bestätigung und Rechnung werden bei Ausfall automatisch wiederholt
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWorker, memD1, memKV, api, menuJson } from "./helpers.mjs";

const CHAT = "111";
// Gemeinsamer Zustand über mehrere "Zeitpunkte": gleiche KV-Daten, gleiche D1, Dienste an-/abschaltbar
function world() {
  const store = memKV();
  const W = { kv: store.m, DB: memD1(), down: { tg: false, mail: false }, calls: [] };
  W.at = (iso) => {
    const w = loadWorker({
      now: iso, kvStore: store, env: { TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: CHAT, RESEND_API_KEY: "test", DB: W.DB },
      respond: async (u, init) => {
        W.calls.push({ url: u, init });
        if (W.down.tg && u.includes("api.telegram.org")) return new Response("{\"ok\":false}", { status: 502 });
        if (W.down.mail && u.includes("api.resend.com")) return new Response("{}", { status: 503 });
        return null;
      },
    });
    return w;
  };
  W.jobs = () => W.DB.sql.prepare("SELECT kind, ref, tries, status FROM outbox ORDER BY id").all().map((r) => ({ ...r }));
  W.order = (id) => JSON.parse(W.kv.get("o:" + id));
  W.due = () => W.DB.sql.prepare("UPDATE outbox SET next_at = 0 WHERE status = 'open'").run();
  W.mails = () => W.calls.filter((c) => c.url.includes("api.resend.com"));
  W.tgTexts = () => W.calls.filter((c) => c.url.includes("api.telegram.org") && c.init && c.init.body).map((c) => JSON.parse(c.init.body).text || "");
  return W;
}
const T0 = "2026-12-07T10:00:00+01:00";

async function vorOrt(W, iso = T0) {
  const w = W.at(iso);
  const p = w.fns.priceCart(JSON.parse(menuJson), {}, "e", [{ key: "getraenke|0|0", qty: 1 }]);
  const r = await api(w, "/checkout", { cart: [{ key: "getraenke|0|0", qty: 1 }], payMode: "vorort", fulfil: "Abholung", name: "Test Person", email: "test@example.com", phone: "0172 1234567", clientTotal: p.sum });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

test("Telegram gestört: Bestellung kommt in die Warteschlange und wird später zugestellt", async () => {
  const W = world();
  W.down.tg = true;
  const { id } = await vorOrt(W);
  assert.deepEqual(W.jobs().map((j) => j.kind + ":" + j.status), ["tg:open"]);
  assert.ok(!W.order(id).tgDone);
  assert.ok(W.order(id).confMail, "Bestätigungsmail ging trotzdem raus");
  // 2 Minuten später, Telegram wieder da
  W.down.tg = false;
  await W.at("2026-12-07T10:03:00+01:00").fns.runOutbox(W.at("2026-12-07T10:03:00+01:00").env);
  assert.equal(W.order(id).tgDone, true);
  assert.deepEqual(W.jobs().map((j) => j.kind + ":" + j.status), ["tg:done"]);
});

test("Noch nicht fällig: Cron wartet die Pause ab", async () => {
  const W = world();
  W.down.tg = true;
  const { id } = await vorOrt(W);
  W.down.tg = false;
  const w = W.at("2026-12-07T10:01:00+01:00"); // erst 1 Minute später
  await w.fns.runOutbox(w.env);
  assert.ok(!W.order(id).tgDone);
  assert.equal(W.jobs()[0].tries, 0);
});

test("Dauerhaft gestört: nach 8 Versuchen „failed“ und Warnung", async () => {
  const W = world();
  W.down.mail = true;
  const { id } = await vorOrt(W);
  assert.deepEqual(W.jobs().map((j) => j.kind), ["confirm"]);
  for (let i = 0; i < 8; i++) { W.due(); const w = W.at(T0); await w.fns.runOutbox(w.env); }
  const j = W.jobs()[0];
  assert.equal(j.status, "failed");
  assert.equal(j.tries, 8);
  assert.ok(W.tgTexts().some((t) => t.startsWith("⚠️ Bestellbestätigung an den Kunden") && t.includes("8 Versuchen")));
  // weitere Cron-Läufe tun nichts mehr
  const n = W.mails().length;
  W.due(); const w = W.at(T0); await w.fns.runOutbox(w.env);
  assert.equal(W.mails().length, n);
  assert.ok(!W.order(id).confMail);
});

test("Doppelter Eintrag wird verhindert, abgeschlossener Auftrag kann neu geöffnet werden", async () => {
  const W = world();
  W.down.tg = true;
  const { id } = await vorOrt(W);
  const w = W.at(T0);
  await w.fns.queueOpen(w.env, id, ["tg"]);
  await w.fns.queueOpen(w.env, id, ["tg"]);
  assert.equal(W.jobs().length, 1);
});

// online bezahlte Bestellung herstellen (aus einer eingegangenen Bestellung)
async function bezahlt(W) {
  const { id, no } = await vorOrt(W);
  W.kv.set("o:" + id, JSON.stringify({ ...W.order(id), paid: true, pay: "stripe", paidAt: new Date(T0).getTime() }));
  return { id, no };
}

test("Online-Rechnung bei gestörter Mail: später gleiche Rechnungsnummer zugestellt", async () => {
  const W = world();
  const { id } = await bezahlt(W);
  W.down.mail = true;
  const w = W.at("2026-12-07T10:20:00+01:00");
  await w.fns.sendInvoice(w.env, W.order(id));
  await w.fns.queueOpen(w.env, id, ["invoice"]);
  const invNo = W.order(id).invNo;
  assert.ok(invNo, "Rechnungsnummer vergeben");
  assert.ok(!W.order(id).invBiz);
  W.down.mail = false;
  W.due();
  const w2 = W.at("2026-12-07T10:25:00+01:00");
  await w2.fns.runOutbox(w2.env);
  assert.equal(W.order(id).invBiz, true);
  assert.equal(W.order(id).invNo, invNo, "keine neue Rechnungsnummer");
  assert.equal(W.jobs().find((j) => j.kind === "invoice").status, "done");
});

test("Bot: „rechnung 12“ schickt die Rechnung erneut, gleiche Nummer", async () => {
  const W = world();
  const { id, no } = await bezahlt(W);
  const w = W.at("2026-12-07T10:20:00+01:00");
  await w.fns.sendInvoice(w.env, W.order(id));
  const invNo = W.order(id).invNo, before = W.mails().length;
  const w2 = W.at("2026-12-07T11:00:00+01:00");
  await w2.fns.tgProcess(w2.env, [CHAT], [{ update_id: 1, message: { chat: { id: CHAT }, text: "rechnung " + no, date: 1 } }]);
  assert.equal(W.mails().length, before + 1);
  assert.equal(W.order(id).invNo, invNo);
  assert.match(W.tgTexts().at(-1), new RegExp("Rechnung " + invNo + " zu Nr. " + no + " wurde erneut verschickt\\.$"));
  await w2.fns.tgProcess(w2.env, [CHAT], [{ update_id: 2, message: { chat: { id: CHAT }, text: no + " rechnung", date: 1 } }]);
  assert.equal(W.mails().length, before + 2);
});

test("Bot: „rechnung“ für eine Zahlung vor Ort erklärt, dass es keine gibt", async () => {
  const W = world();
  const { no } = await vorOrt(W);
  const w = W.at(T0);
  const n = W.mails().length;
  await w.fns.tgProcess(w.env, [CHAT], [{ update_id: 1, message: { chat: { id: CHAT }, text: "rechnung " + no, date: 1 } }]);
  assert.match(W.tgTexts().at(-1), /keine Rechnung vom System/);
  assert.equal(W.mails().length, n);
});

test("Tagesbericht: gilt erst als erledigt, wenn er angekommen ist", async () => {
  const W = world();
  W.down.tg = true;
  let w = W.at("2026-12-07T23:31:00+01:00");
  await w.fns.dailyReport(w.env);
  assert.equal(W.kv.get("dayrep:2026-12-07"), undefined);
  assert.equal(W.kv.get("dayreplk:2026-12-07"), undefined, "Sperre wieder frei");
  W.down.tg = false;
  w = W.at("2026-12-07T23:33:00+01:00");
  await w.fns.dailyReport(w.env);
  assert.equal(W.kv.get("dayrep:2026-12-07"), "1");
  assert.ok(W.tgTexts().some((t) => t.startsWith("📊 Tagesbericht")));
  const n = W.tgTexts().length;
  w = W.at("2026-12-07T23:35:00+01:00");
  await w.fns.dailyReport(w.env);
  assert.equal(W.tgTexts().length, n, "nicht doppelt");
});
