// P2.5 Handy-Ansicht · P2.6 Barrierefreiheit – Schutz gegen Rückschritte (statische Prüfungen der Website)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const html = fs.readFileSync(fileURLToPath(new URL("../public/index.html", import.meta.url)), "utf8");
const tags = (re) => [...html.matchAll(re)].map((m) => m[0]);

test("Sprache, Viewport und Hauptbereich", () => {
  assert.match(html, /<html[^>]*lang="de"/);
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(html, /<a class="skip" href="#inhalt">Zum Inhalt springen<\/a>/);
  assert.equal((html.match(/<main id="inhalt"/g) || []).length, 1);
  assert.ok(html.indexOf("</main>") < html.indexOf("<footer"), "main endet vor dem Footer");
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, "genau eine Hauptüberschrift");
});

test("Tastaturfokus sichtbar, weniger Bewegung respektiert", () => {
  assert.match(html, /:focus-visible\{outline:3px solid/);
  assert.match(html, /@media \(prefers-reduced-motion:reduce\)/);
  assert.doesNotMatch(html, /behavior:"smooth"/, "weiches Scrollen nur über RM()");
});

test("Jedes Eingabefeld hat eine Beschriftung", () => {
  const ids = new Set(tags(/<label[^>]*for="([^"]+)"/g).map((t) => t.match(/for="([^"]+)"/)[1]));
  const inputs = tags(/<(input|select|textarea)\b[^>]*>/g).filter((t) => !/type="(hidden|checkbox|radio)"/.test(t));
  const missing = inputs.filter((t) => { const id = (t.match(/id="([^"]+)"/) || [])[1]; return !(id && ids.has(id)) && !/aria-label(ledby)?="/.test(t); });
  // Felder direkt in einem <label>…</label> zählen auch
  const reallyMissing = missing.filter((t) => { const i = html.indexOf(t); const before = html.lastIndexOf("<label", i), close = html.lastIndexOf("</label>", i); return !(before > close); });
  assert.deepEqual(reallyMissing, []);
});

test("Knöpfe mit nur einem Zeichen haben einen vorlesbaren Namen", () => {
  const sym = tags(/<button\b[^>]*>\s*[✕×＋−+]\s*<\/button>/g).filter((t) => !/aria-label="/.test(t));
  assert.deepEqual(sym, []);
  assert.match(html, /data-q="-1"[^>]*aria-label=|aria-label="[^"]*"[^>]*data-q="-1"/, "Mengen-Knöpfe im Warenkorb benannt");
});

test("Alle Dialoge haben einen Namen", () => {
  const dlg = tags(/<dialog\b[^>]*>/g);
  assert.ok(dlg.length >= 8);
  // Rest wird beim Laden aus der ersten Überschrift gesetzt
  assert.match(html, /document\.querySelectorAll\("dialog"\)\.forEach\(d=>\{if\(d\.hasAttribute\("aria-labelledby"\)/);
  assert.match(html, /<dialog id="menu-dlg" class="full" aria-label="Speisekarte">/);
  assert.match(html, /<dialog id="opt" aria-labelledby="opt-title">/);
});

test("Meldungen werden vorgelesen", () => {
  assert.match(html, /id="status" aria-live="polite"/);
  assert.match(html, /id="cart-msg" role="status" aria-live="polite"/);
  assert.match(html, /id="owner-msg" role="status" aria-live="polite"/);
});

test("Bilder haben Alternativtext", () => {
  const imgs = tags(/<img\b[^>]*>/g).filter((t) => !/\balt=/.test(t));
  assert.deepEqual(imgs, []);
});

test("Handy: große Tippflächen, Warenkorb-Leiste nicht zusammengedrückt", () => {
  assert.match(html, /\.q button\{min-width:40px;min-height:40px\}/);
  assert.match(html, /\.opts label\{min-height:44px\}/);
  assert.match(html, /\.navown,\.owner-open\{min-height:44px\}/);
  assert.match(html, /#cartbar\{width:max-content;max-width:calc\(100vw - 24px\)\}/);
  assert.match(html, /#cartbar button\{white-space:nowrap/);
});
