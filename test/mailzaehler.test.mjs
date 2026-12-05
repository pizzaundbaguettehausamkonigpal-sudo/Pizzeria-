// Mail-Zähler: Warnung in Telegram, bevor die Monatsmenge des Mail-Dienstes (Resend Pro: 50.000) erreicht ist
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWorker, memD1, memKV } from "./helpers.mjs";

const ENV = { TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: "111", RESEND_API_KEY: "test" };
const tgTexts = (calls) => calls.filter((c) => c.url.includes("api.telegram.org") && c.init && c.init.body).map((c) => JSON.parse(c.init.body).text || "");

function world(respond) {
  const DB = memD1(), store = memKV();
  return { DB, at: (iso) => loadWorker({ now: iso, kvStore: store, env: { ...ENV, DB }, respond }) };
}

test("Ab 40.000 Mails im Monat kommt genau eine Warnung in Telegram", { timeout: 20000 }, async () => {
  const W = world();
  const w = W.at("2026-12-07T12:00:00+01:00");
  await w.fns.sendMail(w.env, "kunde@example.com", "Test", "x"); // legt die Zählertabelle an
  W.DB.sql.prepare("INSERT INTO counters (name, val) VALUES ('mail:2026-12-01', 39997)").run();
  W.DB.sql.prepare("INSERT INTO counters (name, val) VALUES ('mail:2026-11-30', 45000)").run(); // Vormonat zählt nicht
  await w.fns.sendMail(w.env, "kunde@example.com", "Test", "x");
  assert.equal(tgTexts(w.calls).filter((t) => /E-Mails verschickt/.test(t)).length, 0, "vor 40.000 keine Warnung");
  await w.fns.sendMail(w.env, "kunde@example.com", "Test", "x");
  await w.fns.sendMail(w.env, "kunde@example.com", "Test", "x");
  const warn = tgTexts(w.calls).filter((t) => /E-Mails verschickt/.test(t));
  assert.equal(warn.length, 1, "nur einmal im Monat");
  assert.match(warn[0], /40\.000 E-Mails/);
  assert.match(warn[0], /50\.000/);
  assert.doesNotMatch(warn[0], /Gratistarif/);
  assert.equal(await w.fns.mailsThisMonth(w.env), 40001);
});

test("Mehr als 100 Mails am Tag lösen keine Warnung mehr aus", { timeout: 20000 }, async () => {
  const W = world();
  const w = W.at("2026-12-07T12:00:00+01:00");
  for (let i = 0; i < 110; i++) await w.fns.sendMail(w.env, "kunde@example.com", "Test", "x");
  assert.equal(tgTexts(w.calls).filter((t) => /E-Mails/.test(t)).length, 0);
  assert.equal(await w.fns.mailsToday(w.env), 110);
});

test("Neuer Tag (UTC) beginnt wieder bei 0", { timeout: 20000 }, async () => {
  const W = world();
  const a = W.at("2026-12-07T22:00:00+01:00"); // 21:00 UTC
  for (let i = 0; i < 5; i++) await a.fns.sendMail(a.env, "kunde@example.com", "Test", "x");
  assert.equal(await a.fns.mailsToday(a.env), 5);
  const b = W.at("2026-12-08T01:30:00+01:00"); // 00:30 UTC, neuer Tag
  assert.equal(await b.fns.mailsToday(b.env), 0);
  await b.fns.sendMail(b.env, "kunde@example.com", "Test", "x");
  assert.equal(await b.fns.mailsToday(b.env), 1);
});

test("Lehnt der Mail-Dienst wegen der Grenze ab, kommt einmal am Tag eine Warnung; fehlgeschlagene Mails zählen nicht", { timeout: 20000 }, async () => {
  const W = world(async (u) => (u.includes("api.resend.com") ? new Response('{"name":"daily_quota_exceeded","message":"You have reached your daily email sending quota."}', { status: 429 }) : null));
  const w = W.at("2026-12-07T12:00:00+01:00");
  assert.equal(await w.fns.sendMail(w.env, "kunde@example.com", "Test", "x"), false);
  await w.fns.sendMail(w.env, "kunde@example.com", "Test", "x");
  const warn = tgTexts(w.calls).filter((t) => /lehnt gerade E-Mails ab/.test(t));
  assert.equal(warn.length, 1);
  assert.match(warn[0], /Sendegrenze/);
  assert.equal(await w.fns.mailsToday(w.env), 0);
});

test("Andere Fehler (Dienst gestört, zu viele Anfragen) lösen keine Grenz-Warnung aus", { timeout: 20000 }, async () => {
  const W = world(async (u) => (u.includes("api.resend.com") ? new Response("{}", { status: 503 }) : null));
  const w = W.at("2026-12-07T12:00:00+01:00");
  assert.equal(await w.fns.sendMail(w.env, "kunde@example.com", "Test", "x"), false);
  assert.equal(tgTexts(w.calls).filter((t) => /lehnt gerade|E-Mails verschickt/.test(t)).length, 0);
});

test("Ohne Datenbank funktioniert der Versand weiter (Zähler wird übersprungen)", async () => {
  const w = loadWorker({ now: "2026-12-07T12:00:00+01:00", env: ENV });
  assert.equal(await w.fns.sendMail(w.env, "kunde@example.com", "Test", "x"), true);
  assert.equal(await w.fns.mailsToday(w.env), null);
});
