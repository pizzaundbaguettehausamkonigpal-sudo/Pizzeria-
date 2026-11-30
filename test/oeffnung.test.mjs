// P0.2 – Öffnungszeiten werden serverseitig geprüft (openNow, checkWish, handleCheckout)
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWorker, api } from "./helpers.mjs";

// Sa 05.12.2026 kein Event · So 06.12.2026 Eishockey 16:30 (Öffnung 12:30) · Mo 07.12.2026 normaler Tag
const EVENTS = { updated: "2026-12-01T00:00:00Z", events: [{ date: "2026-12-06", title: "Krefeld Pinguine vs. Adler Mannheim", start: "16:30", open: "12:30" }] };
const at = (iso, kv = {}) => loadWorker({ now: iso, kv: { events: EVENTS, ...kv } });
const open = async (iso, kv) => { const w = at(iso, kv); return w.fns.openNow(w.env); };

test("reguläre Zeiten Mo–Fr 07:30–15:30 (Winterzeit)", async () => {
  assert.equal(await open("2026-12-07T07:29:00+01:00"), false);
  assert.equal(await open("2026-12-07T07:30:00+01:00"), true);
  assert.equal(await open("2026-12-07T15:29:00+01:00"), true);
  assert.equal(await open("2026-12-07T15:30:00+01:00"), false);
});

test("Sommerzeit wird richtig behandelt", async () => {
  assert.equal(await open("2027-06-07T07:35:00+02:00"), true); // Montag, MESZ
  assert.equal(await open("2027-06-07T07:25:00+02:00"), false);
  // Tag der Zeitumstellung (So 28.03.2027) ohne Event: geschlossen
  assert.equal(await open("2027-03-28T10:00:00+02:00"), false);
});

test("Wochenende ohne Event geschlossen", async () => {
  assert.equal(await open("2026-12-05T13:00:00+01:00"), false);
});

test("Eventtag: ab Öffnung geöffnet, davor geschlossen", async () => {
  assert.equal(await open("2026-12-06T12:29:00+01:00"), false);
  assert.equal(await open("2026-12-06T12:30:00+01:00"), true);
  assert.equal(await open("2026-12-06T23:30:00+01:00"), true);
});

test("nach einem Eventtag bis 04:00 geöffnet, danach zu", async () => {
  assert.equal(await open("2026-12-07T01:30:00+01:00"), true);
  assert.equal(await open("2026-12-07T04:00:00+01:00"), false);
});

test("Status von Hand hat Vorrang und läuft ab", async () => {
  const t = new Date("2026-12-07T10:00:00+01:00").getTime();
  assert.equal(await open("2026-12-07T10:00:00+01:00", { status: { state: "closed", set: t - 1000, expires: t + 3600000 } }), false);
  assert.equal(await open("2026-12-05T20:00:00+01:00", { status: { state: "open", set: t, expires: new Date("2026-12-06T08:00:00+01:00").getTime() } }), true);
  // abgelaufener Status wird ignoriert
  assert.equal(await open("2026-12-07T10:00:00+01:00", { status: { state: "closed", set: 0, expires: t - 1 } }), true);
  // Eventabend: Rückfrage mit „Nein“ beantwortet -> geschlossen
  assert.equal(await open("2026-12-06T22:00:00+01:00", { status: { state: "closed", set: t, expires: new Date("2026-12-07T06:00:00+01:00").getTime() } }), false);
});

test("checkWish: Vorbestellung nur in gültigen Fenstern", async () => {
  const w = at("2026-12-05T13:00:00+01:00");
  assert.ok((await w.fns.checkWish(w.env, "12:45", "2026-12-06")).ok, "Eventtag nach Öffnung");
  assert.ok((await w.fns.checkWish(w.env, "12:00", "2026-12-06")).error, "Eventtag vor Öffnung");
  assert.ok((await w.fns.checkWish(w.env, "10:00", "2026-12-07")).ok, "Montag regulär");
  assert.ok((await w.fns.checkWish(w.env, "16:00", "2026-12-07")).error, "Montag nach Feierabend");
  assert.ok((await w.fns.checkWish(w.env, "10:00", "2026-12-12")).error, "mehr als 7 Tage im Voraus? (Sa 12.12. ist 7 Tage – aber Samstag ohne Event)");
  assert.ok((await w.fns.checkWish(w.env, "10:00", "2026-12-14")).error, "mehr als 7 Tage");
});

const base = { cart: [{ key: "getraenke|0|0", qty: 1 }], payMode: "vorort", fulfil: "Abholung", name: "Test Person", email: "test@example.com", phone: "0172 1234567" };

test("Checkout: Sofortbestellung bei geschlossenem Laden wird abgelehnt (direkter API-Aufruf)", async () => {
  const w = at("2026-12-05T13:00:00+01:00"); // Samstag ohne Event
  const r = await api(w, "/checkout", { ...base, clientTotal: 99 });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "closed");
  assert.equal(w.calls.length, 0, "kein externer Dienst angesprochen");
});

test("Checkout: Vorbestellung bei geschlossenem Laden geht durch die Zeitprüfung", async () => {
  const w = at("2026-12-05T13:00:00+01:00");
  const r = await api(w, "/checkout", { ...base, time: "10:00", date: "2026-12-07", clientTotal: 0.01 });
  assert.notEqual(r.body.error, "closed");
  assert.notEqual(r.body.error, "time");
  assert.equal(r.body.error, "mismatch", "läuft bis zur Preisprüfung weiter");
});

test("Checkout: Sofortbestellung während der Öffnungszeit geht durch die Zeitprüfung", async () => {
  const w = at("2026-12-07T10:00:00+01:00");
  const r = await api(w, "/checkout", { ...base, clientTotal: 0.01 });
  assert.equal(r.body.error, "mismatch");
});

test("WhatsApp-Anfrage bleibt auch bei geschlossenem Laden möglich", async () => {
  const w = at("2026-12-05T13:00:00+01:00", {});
  w.env.RESEND_API_KEY = ""; // keine Mails
  const r = await api(w, "/orders", { name: "Test", email: "test@example.com", lines: ["1x Cola"], total: 2 });
  assert.equal(r.status, 200);
  assert.ok(r.body.ok);
});
