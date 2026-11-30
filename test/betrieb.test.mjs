// P2.1 Testmodus nur bewusst · P2.2 Selbsttest + /api/health · P2.3 robustere Arena-Termine
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadWorker, memKV, memD1, memR2 } from "./helpers.mjs";

const html = fs.readFileSync(fileURLToPath(new URL("../public/index.html", import.meta.url)), "utf8");
const NOW = "2026-12-07T10:00:00+01:00";

// ---------- P2.1 ----------
test("Testmodus nur mit ?demo=1 oder lokal", () => {
  const expr = html.match(/const DEMO = ([^\n]+);/)[1];
  const demo = (hostname, search) => new Function("location", "return " + expr)({ hostname, search });
  assert.equal(demo("pizzeria-koenigspalast.de", ""), false);
  assert.equal(demo("pizzeria-koenigspalast.de", "?bezahlt=1"), false);
  assert.equal(demo("pizzeria-koenigspalast.de", "?demo=1"), true);
  assert.equal(demo("pizzeria-koenigspalast.de", "?x=1&demo=1"), true);
  assert.equal(demo("pizzeria-koenigspalast.de", "?demo=10"), false);
  assert.equal(demo("localhost", ""), true);
  assert.equal(demo("127.0.0.1", ""), true);
});

test("Ohne Server kein Test-Login und keine lokale Anfrage-Speicherung auf der echten Seite", () => {
  assert.match(html, /if\(!STATUS_API&&!\(await detectApi\(\)\)&&!DEMO\)\{msg\.textContent="Der Server ist gerade nicht erreichbar/);
  assert.match(html, /\}else if\(DEMO\)\{try\{const l=store\.get\("demoOrders"\)/);
  assert.match(html, /🧪 Testmodus: Änderungen gelten nur in diesem Browser/);
});

// ---------- P2.3 Arena-Termine ----------
const page = (items) => '<div class="veranstaltungskalender"><ul class="archive-list">' + items.map((e) => `<li class="archive-list__item"><a href="https://yayla-arena.de/event/${e.slug}/"><span class="title">${e.title}</span></a> ${e.date} Beginn: ${e.start}</li>`).join("") + "</ul></div>";
function arena(byMonth) {
  return async (u) => {
    if (!u.includes("yayla-arena.de")) return null;
    const m = Number(new URL(u).searchParams.get("_m"));
    const v = byMonth[m];
    if (v === "down") throw new Error("Zeitüberschreitung");
    if (v === "500") return new Response("Fehler", { status: 500 });
    if (v === "neu") return new Response("<html><body><div class='events-grid'>ganz neue Seite</div></body></html>");
    return new Response(page(v || []));
  };
}
const OLD = { updated: "2026-12-06T00:00:00Z", events: [
  { date: "2026-12-13", title: "Krefeld Pinguine vs. Alt", start: "18:00", open: "14:00", subtitle: "" },
  { date: "2027-01-10", title: "Eiskunstlauf Gala", start: "17:00", open: "13:00", subtitle: "" },
] };
const mk = (byMonth, kv = {}) => loadWorker({ now: NOW, kv: { events: OLD, ...kv }, env: { TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: "111" }, respond: arena(byMonth) });
const evs = (w) => JSON.parse(w.kv.m.get("events")).events;
const tgTexts = (w) => w.calls.filter((c) => c.url.includes("api.telegram.org") && c.init && c.init.body).map((c) => JSON.parse(c.init.body).text || "");

test("Termine: alles erreichbar -> neue Liste, Status ok", async () => {
  const w = mk({ 12: [{ slug: "a", title: "Pinguine Neu", date: "20.12.2026", start: "19:30" }], 1: [{ slug: "b", title: "Gala Neu", date: "15.01.2027", start: "18:00" }] });
  await w.fns.refreshEvents(w.env);
  assert.deepEqual(evs(w).map((e) => e.title), ["Pinguine Neu", "Gala Neu"]);
  assert.match(w.kv.m.get("evstatus"), /^ok /);
  assert.equal(tgTexts(w).length, 0);
});

test("Termine: ein Monat nicht erreichbar -> alte Termine dieses Monats bleiben", async () => {
  const w = mk({ 12: [{ slug: "a", title: "Pinguine Neu", date: "20.12.2026", start: "19:30" }], 1: "down" });
  await w.fns.refreshEvents(w.env);
  assert.deepEqual(evs(w).map((e) => e.title), ["Pinguine Neu", "Eiskunstlauf Gala"]);
  assert.deepEqual(JSON.parse(w.kv.m.get("evinfo")).kept, ["2027-01 (nicht erreichbar)"]);
});

test("Termine: Kalenderseite verändert -> nichts geht verloren, eine Warnung pro Tag", async () => {
  const all = Object.fromEntries([...Array(12)].map((_, i) => [i + 1, "neu"]));
  const w = mk(all);
  await w.fns.refreshEvents(w.env);
  assert.deepEqual(evs(w).map((e) => e.title), OLD.events.map((e) => e.title));
  assert.equal(JSON.parse(w.kv.m.get("events")).updated, OLD.updated, "nicht als frisch markiert");
  assert.match(w.kv.m.get("evstatus"), /^seite-veraendert /);
  assert.equal(tgTexts(w).filter((t) => t.startsWith("⚠️ Arena-Termine")).length, 1);
  assert.match(tgTexts(w).find((t) => t.startsWith("⚠️ Arena-Termine")), /sieht anders aus/);
  await w.fns.refreshEvents(w.env);
  assert.equal(tgTexts(w).filter((t) => t.startsWith("⚠️ Arena-Termine")).length, 1, "keine zweite Warnung am selben Tag");
});

test("Termine: Monat plötzlich leer, obwohl Termine bekannt -> behalten und als verdächtig melden", async () => {
  const w = mk({ 12: [], 1: [{ slug: "b", title: "Gala Neu", date: "15.01.2027", start: "18:00" }] });
  await w.fns.refreshEvents(w.env);
  assert.ok(evs(w).some((e) => e.title === "Krefeld Pinguine vs. Alt"));
  assert.match(w.kv.m.get("evstatus"), /^verdaechtig-leer/);
});

test("Termine: vergangene Termine fallen weg, gestörte Monate bleiben erhalten", async () => {
  const w = mk({ 12: "down", 1: "down" }, { events: { updated: "x", events: [{ date: "2026-12-01", title: "Vorbei", start: "18:00", open: "14:00" }, ...OLD.events] } });
  await w.fns.refreshEvents(w.env);
  const titles = evs(w).map((e) => e.title);
  assert.ok(!titles.includes("Vorbei"));
  assert.deepEqual(titles, ["Krefeld Pinguine vs. Alt", "Eiskunstlauf Gala"]);
});

test("Termine: alle Monate gestört -> gespeicherte Termine bleiben unverändert", async () => {
  const all = Object.fromEntries([...Array(12)].map((_, i) => [i + 1, "500"]));
  const w = mk(all);
  await w.fns.refreshEvents(w.env);
  assert.deepEqual(JSON.parse(w.kv.m.get("events")), OLD);
  assert.match(w.kv.m.get("evstatus"), /^nicht-erreichbar/);
});

// ---------- P2.2 /api/health + Selbsttest ----------
async function health(w) {
  const r = await w.mod.fetch(new Request("https://pizzeria-koenigspalast.de/api/health"), w.env);
  return { status: r.status, body: await r.json() };
}

test("/api/health: 200 wenn Speicher, Datenbank, Archiv und Zeitsteuerung laufen", async () => {
  const t = new Date(NOW).getTime();
  const w = loadWorker({ now: NOW, kv: { cronlast: String(t - 5 * 60000) }, env: { DB: memD1(), ARCHIVE: memR2() } });
  const r = await health(w);
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.deepEqual(Object.keys(r.body.pruefungen).sort(), ["archiv", "datenbank", "selbsttest", "speicher", "zeitsteuerung"]);
  assert.ok(![...w.kv.m.keys()].some((k) => k.startsWith("health")), "schreibt nichts in den Speicher");
  assert.doesNotMatch(JSON.stringify(r.body), /sk_|whsec|token|pin/i);
});

test("/api/health: 503 wenn die Zeitsteuerung seit 25 Minuten steht", async () => {
  const t = new Date(NOW).getTime();
  const w = loadWorker({ now: NOW, kv: { cronlast: String(t - 30 * 60000) }, env: { DB: memD1(), ARCHIVE: memR2() } });
  const r = await health(w);
  assert.equal(r.status, 503);
  assert.equal(r.body.pruefungen.zeitsteuerung, "verzögert");
});

test("Selbsttest: neue Prüfungen für Öffnungszeiten, Rechnungs-PDF und Archiv", async () => {
  const w = loadWorker({ now: NOW, kv: { events: { updated: new Date(NOW).toISOString(), events: [] } }, env: { DB: memD1(), ARCHIVE: memR2() } });
  await w.fns.selfCheck(w.env, true);
  const res = JSON.parse(w.kv.m.get("selfcheck")).res;
  const by = Object.fromEntries(res.map((x) => [x.n, x]));
  assert.equal(by["Öffnungszeiten und Vorbestellung"].ok, true, JSON.stringify(by["Öffnungszeiten und Vorbestellung"]));
  assert.equal(by["Rechnungs-PDF erzeugen"].ok, true, JSON.stringify(by["Rechnungs-PDF erzeugen"]));
  assert.equal(by["Rechnungsarchiv (Cloudflare R2)"].ok, true);
  const w2 = loadWorker({ now: NOW, env: {} });
  await w2.fns.selfCheck(w2.env, true);
  const r2 = Object.fromEntries(JSON.parse(w2.kv.m.get("selfcheck")).res.map((x) => [x.n, x]));
  assert.equal(r2["Rechnungsarchiv (Cloudflare R2)"].ok, false);
});

test("Selbsttest meldet eine veränderte Arena-Seite", async () => {
  const t = new Date(NOW).toISOString();
  const w = loadWorker({ now: NOW, kv: { events: { updated: t, events: [] }, evstatus: "seite-veraendert " + t } });
  await w.fns.selfCheck(w.env, true);
  const ev = JSON.parse(w.kv.m.get("selfcheck")).res.find((x) => x.n.startsWith("Veranstaltungen"));
  assert.equal(ev.ok, false);
  assert.match(ev.d, /sieht anders aus/);
});

test("Zeitsteuerung schreibt den Herzschlag nur alle 10 Minuten", async () => {
  for (const [iso, expect] of [["2026-12-07T10:10:00+01:00", true], ["2026-12-07T10:12:00+01:00", false]]) {
    const w = loadWorker({ now: iso, kv: {} });
    const waits = [];
    w.env.DATA.list = async () => ({ keys: [], list_complete: true });
    await w.mod.scheduled({ cron: "0 */6 * * *" }, w.env, { waitUntil: (p) => waits.push(p) });
    await Promise.allSettled(waits);
    assert.equal(w.kv.m.has("cronlast"), expect, iso);
  }
});
