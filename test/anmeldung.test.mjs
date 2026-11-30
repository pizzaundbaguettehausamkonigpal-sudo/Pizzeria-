// P1.1 – Anmeldung mit Sitzung statt PIN bei jeder Anfrage, Sperre nach Fehlversuchen, Rollen wie bisher
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadWorker, api } from "./helpers.mjs";

// Nur Test-PINs, keine echten
const ENV = { OWNER_PIN: "test-inhaber-1111", STAFF_PIN: "test-team-2222", TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: "111", RESEND_API_KEY: "" };
const NOW = "2026-12-07T10:00:00+01:00";
const mk = (env = {}) => loadWorker({ now: NOW, env: { ...ENV, ...env } });
const login = (w, pin, ip) => api(w, "/login", { pin }, ip);

test("Inhaber-PIN: Anmeldung liefert Sitzung, PIN wird danach nicht mehr gebraucht", async () => {
  const w = mk();
  const r = await login(w, ENV.OWNER_PIN);
  assert.equal(r.status, 200);
  assert.equal(r.body.role, "owner");
  assert.match(r.body.token, /^[0-9a-f]{48}$/);
  // gespeichert wird nur der Prüfwert, nicht der Schlüssel selbst
  assert.ok(![...w.kv.m.keys()].some((k) => k.includes(r.body.token)));
  assert.ok(![...w.kv.m.values()].some((v) => v.includes(r.body.token) || v.includes(ENV.OWNER_PIN)));
  const o = await api(w, "/orders/list", { sess: r.body.token });
  assert.equal(o.status, 200);
  assert.ok(Array.isArray(o.body.orders));
});

test("Alter Weg (PIN bei jeder Anfrage) funktioniert nicht mehr", async () => {
  const w = mk();
  const r = await api(w, "/orders/list", { pin: ENV.OWNER_PIN });
  assert.equal(r.status, 401);
  assert.equal(r.body.error, "session");
});

test("Mitarbeiter: Preise und Öffnen/Schließen ja, Kundenliste und Bestellungen nein (wie bisher)", async () => {
  const w = mk();
  const r = await login(w, ENV.STAFF_PIN);
  assert.equal(r.body.role, "staff");
  const s = r.body.token;
  assert.equal((await api(w, "/status", { sess: s, state: "closed" })).status, 200);
  assert.equal((await api(w, "/prices", { sess: s, prices: {} })).status, 200);
  assert.equal((await api(w, "/orders/list", { sess: s })).status, 403);
  assert.equal((await api(w, "/customers/list", { sess: s })).status, 403);
  assert.equal((await api(w, "/orders/delete", { sess: s, all: true })).status, 403);
});

test("Falscher oder erfundener Sitzungsschlüssel wird abgelehnt", async () => {
  const w = mk();
  assert.equal((await api(w, "/status", { sess: "a".repeat(48), state: "open" })).status, 401);
  assert.equal((await api(w, "/status", { sess: "kein-schluessel", state: "open" })).status, 401);
  assert.equal(w.kv.m.get("status"), undefined, "nichts geändert");
});

test("Abmelden beendet die Sitzung", async () => {
  const w = mk();
  const { token } = (await login(w, ENV.OWNER_PIN)).body;
  assert.equal((await api(w, "/logout", { sess: token })).status, 200);
  assert.equal((await api(w, "/orders/list", { sess: token })).status, 401);
});

test("Sitzung läuft nach 12 Stunden ab", async () => {
  const w = mk();
  const { token } = (await login(w, ENV.OWNER_PIN)).body;
  const later = loadWorker({ now: "2026-12-07T22:01:00+01:00", kvStore: w.kv, env: ENV });
  assert.equal((await api(later, "/orders/list", { sess: token })).status, 401);
  const soon = loadWorker({ now: "2026-12-07T21:59:00+01:00", kvStore: w.kv, env: ENV });
  assert.equal((await api(soon, "/orders/list", { sess: token })).status, 200);
});

test("Mitarbeiter-PIN in Cloudflare entfernt -> bestehende Mitarbeiter-Sitzungen enden", async () => {
  const w = mk();
  const { token } = (await login(w, ENV.STAFF_PIN)).body;
  const w2 = loadWorker({ now: NOW, kvStore: w.kv, env: { ...ENV, STAFF_PIN: "" } });
  assert.equal((await api(w2, "/status", { sess: token, state: "open" })).status, 401);
});

test("Sperre: nach 5 falschen PINs ist dieses Gerät 15 Minuten gesperrt, auch für den richtigen PIN", { timeout: 20000 }, async () => {
  const w = mk();
  for (let i = 0; i < 4; i++) assert.equal((await login(w, "falsch" + i, "9.9.9.9")).status, 403);
  const fifth = await login(w, "falsch", "9.9.9.9");
  assert.equal(fifth.body.left, 0);
  const locked = await login(w, ENV.OWNER_PIN, "9.9.9.9");
  assert.equal(locked.status, 429);
  assert.equal(locked.body.error, "locked");
  // anderes Gerät ist nicht betroffen
  assert.equal((await login(w, ENV.OWNER_PIN, "8.8.8.8")).status, 200);
});

test("Erfolgreiche Anmeldung setzt den Fehlerzähler des Geräts zurück", { timeout: 20000 }, async () => {
  const w = mk();
  for (let i = 0; i < 3; i++) await login(w, "falsch", "7.7.7.7");
  assert.equal((await login(w, ENV.OWNER_PIN, "7.7.7.7")).status, 200);
  for (let i = 0; i < 4; i++) assert.equal((await login(w, "falsch", "7.7.7.7")).status, 403);
});

test("Viele Fehlversuche von vielen Adressen: Anmeldung für alle gesperrt + Warnung", { timeout: 60000 }, async () => {
  const w = mk();
  w.kv.m.set("pinf:all", "39");
  await login(w, "falsch", "1.1.1.1");
  assert.equal((await login(w, ENV.OWNER_PIN, "2.2.2.2")).status, 429);
  const tg = w.calls.filter((c) => c.url.includes("api.telegram.org")).map((c) => JSON.parse(c.init.body).text || "");
  assert.ok(tg.some((t) => t.includes("Sehr viele falsche PIN-Eingaben")));
});

test("Website: kein PIN mehr bei Aktionen, Sitzung wird mitgeschickt", () => {
  const html = fs.readFileSync(fileURLToPath(new URL("../public/index.html", import.meta.url)), "utf8");
  assert.doesNotMatch(html, /pin:OPIN/);
  assert.ok((html.match(/sess:OPIN/g) || []).length >= 7);
  assert.match(html, /post\("\/login",\{pin:p\}\)/);
});
