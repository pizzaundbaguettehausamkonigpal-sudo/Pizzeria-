// Das Repository ist öffentlich: keine privaten E-Mail-Adressen, keine Schlüssel im Code oder in der Doku
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const SKIP = new Set(["node_modules", ".git", "img"]);
function files(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...files(p));
    else if (/\.(js|mjs|md|html|json|toml|yml|txt)$/.test(e.name)) out.push(p);
  }
  return out;
}
const all = ["src", "docs", "public", "test", "scripts", ".github"].flatMap((d) => (fs.existsSync(path.join(root, d)) ? files(path.join(root, d)) : [])).concat([path.join(root, "README.md"), path.join(root, "wrangler.toml")]);
// Erlaubt: Geschäftsadresse, Beispiel-/Test-Adressen, Absender der Website
const OK = /^(pizzaundbaguettehausamkonigpal@gmail\.com|[a-z.]+@example\.(com|de)|name@beispiel\.de|test@example\.com|rechnung@pizzeria-koenigspalast\.de|[a-z.-]+@pizzeria-koenigspalast\.de|noreply@anthropic\.com|[a-z0-9-]+@users\.noreply\.github\.com)$/i;

test("keine privaten E-Mail-Adressen im öffentlichen Repository", () => {
  const found = [];
  for (const f of all) {
    const t = fs.readFileSync(f, "utf8");
    for (const m of t.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) if (!OK.test(m[0])) found.push(path.relative(root, f) + ": " + m[0]);
  }
  assert.deepEqual(found, []);
});

test("keine Schlüssel im Code oder in der Doku", () => {
  const found = [];
  const pats = [/sk_live_[A-Za-z0-9]{10,}/, /rk_live_[A-Za-z0-9]{10,}/, /whsec_[A-Za-z0-9]{20,}/, /re_[A-Za-z0-9]{20,}/, /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b/, /AIza[0-9A-Za-z_-]{30,}/];
  for (const f of all) {
    const t = fs.readFileSync(f, "utf8");
    for (const p of pats) { const m = t.match(p); if (m) found.push(path.relative(root, f) + ": " + m[0].slice(0, 12) + "…"); }
  }
  assert.deepEqual(found, []);
});
