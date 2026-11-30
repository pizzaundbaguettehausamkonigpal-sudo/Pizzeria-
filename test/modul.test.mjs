// P3.1 Aufteilung in Module · P3.4 KV-Schreibvorgänge sparen und Fahrstrecke zwischenspeichern
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadWorker } from "./helpers.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

test("Die echten Module laden (wie bei Cloudflare) und liefern fetch + scheduled", async () => {
  const m = await import("../src/worker.js");
  assert.equal(typeof m.default.fetch, "function");
  assert.equal(typeof m.default.scheduled, "function");
  assert.equal(typeof m.validateMenu, "function");
  assert.equal(typeof m.parseEvents, "function");
});

test("Jede Datei in src/lib wird auch wirklich verwendet und jeder Import zeigt auf eine vorhandene Datei", () => {
  const files = fs.readdirSync(root + "src/lib").filter((f) => f.endsWith(".js"));
  const all = [fs.readFileSync(root + "src/worker.js", "utf8"), ...files.map((f) => fs.readFileSync(root + "src/lib/" + f, "utf8"))].join("\n");
  for (const f of files) assert.match(all, new RegExp('from "\\./(lib/)?' + f.replace(".js", "\\.js") + '"'), f + " wird nirgends importiert");
  for (const m of all.matchAll(/from "\.\/(?:lib\/)?([a-z]+)\.js"/g)) assert.ok(files.includes(m[1] + ".js"), m[1] + ".js fehlt");
});

test("Einstieg src/worker.js ist schlank (nur Weiterleitung und Zeitsteuerung)", () => {
  const n = fs.readFileSync(root + "src/worker.js", "utf8").split("\n").length;
  assert.ok(n < 120, "worker.js hat " + n + " Zeilen");
});

test("Statuswerte werden nur bei Änderung geschrieben", async () => {
  const w = loadWorker({ now: "2026-12-07T10:00:00+01:00", env: { TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: "111" } });
  let puts = 0;
  const orig = w.kv.put.bind(w.kv);
  w.kv.put = async (k, v, o) => { if (k === "tgstatus") puts++; return orig(k, v, o); };
  for (let i = 0; i < 5; i++) await w.fns.notifyTelegram(w.env, { no: "1", name: "Test", type: "Abholung", lines: [], total: 1, pay: "vorort" });
  assert.equal(puts, 1, "nur der erste Wert wird geschrieben");
});

test("Fahrstrecke: gleiche Adresse nur einmal bei Google abgefragt", async () => {
  const w = loadWorker({ now: "2026-12-07T10:00:00+01:00", env: { GOOGLE_MAPS_KEY: "test" } });
  const a = await w.fns.routeKm(w.env, "Teststraße 1, 47803 Krefeld");
  const b = await w.fns.routeKm(w.env, "teststraße 1, 47803 krefeld ");
  assert.deepEqual(a, b);
  assert.equal(w.calls.filter((c) => c.url.includes("routes.googleapis.com")).length, 1);
});

test("Fahrstrecke: Fehler werden nicht zwischengespeichert", async () => {
  let n = 0;
  const w = loadWorker({ now: "2026-12-07T10:00:00+01:00", env: { GOOGLE_MAPS_KEY: "test" }, respond: async (u) => (u.includes("routes.googleapis.com") ? (n++, new Response("{}", { status: 500 })) : null) });
  assert.ok((await w.fns.routeKm(w.env, "Irgendwo 5, 47803 Krefeld")).error);
  assert.ok((await w.fns.routeKm(w.env, "Irgendwo 5, 47803 Krefeld")).error);
  assert.equal(n, 2);
});
