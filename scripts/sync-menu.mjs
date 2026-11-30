// Speisekarte: einzige Quelle ist public/menu.json (die rechnet auch der Server).
// Dieses Skript schreibt daraus die Kopie in public/index.html, die nur für den schnellen ersten Seitenaufbau dient.
// Aufruf nach jeder Änderung an menu.json:  npm run menu
// Mit --check wird nur geprüft (für Tests/CI): Exit-Code 1, wenn die Kopie veraltet ist.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { validateMenu } from "./menu-check.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const menuPath = root + "public/menu.json", htmlPath = root + "public/index.html";
const START = "/* ===== SPEISEKARTE (automatisch aus menu.json) ===== */";
const END = "/* ===== ENDE SPEISEKARTE ===== */";

export function renderBlock(m) {
  const J = (v) => JSON.stringify(v);
  const cats = m.ORDER.map((c) => {
    const { items, ...rest } = m.MENU[c];
    const head = J(rest).slice(0, -1);
    return " " + J(c) + ":" + head + (Object.keys(rest).length ? "," : "") + '"items":[\n' + items.map((it) => "  " + J(it)).join(",\n") + "]}";
  });
  return [
    START,
    "/* Nicht hier ändern! Änderungen nur in public/menu.json, danach „npm run menu“. Die Seite lädt menu.json beim Start ohnehin nach. */",
    "let SAUCES=" + J(m.SAUCES) + ";",
    "let TOPS=" + J(m.TOPS) + ";",
    "let ADDON=" + J(m.ADDON) + ";",
    "let MENU={\n" + cats.join(",\n") + "\n};",
    "let ORDER=" + J(m.ORDER) + ";",
    "let ALLERGENS=" + J(m.ALLERGENS || {}) + ";",
    "let INFO=" + J(m.INFO || {}) + ";",
    "let HIDDEN=" + J(m.HIDDEN || []) + ";",
    END,
  ].join("\n");
}

export function syncHtml(html, m) {
  const a = html.indexOf(START), b = html.indexOf(END);
  if (a < 0 || b < a) throw new Error("Markierungen für die Speisekarte in index.html nicht gefunden");
  return html.slice(0, a) + renderBlock(m) + html.slice(b + END.length);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const m = JSON.parse(fs.readFileSync(menuPath, "utf8"));
  const errs = validateMenu(m);
  if (errs.length) { console.error("menu.json ist fehlerhaft:\n- " + errs.join("\n- ")); process.exit(1); }
  const html = fs.readFileSync(htmlPath, "utf8"), next = syncHtml(html, m);
  if (process.argv.includes("--check")) {
    if (next !== html) { console.error("Die Speisekarte in index.html ist veraltet. Bitte „npm run menu“ ausführen."); process.exit(1); }
    console.log("Speisekarte aktuell.");
  } else if (next !== html) { fs.writeFileSync(htmlPath, next); console.log("index.html aktualisiert."); }
  else console.log("Nichts zu tun, index.html ist aktuell.");
}
