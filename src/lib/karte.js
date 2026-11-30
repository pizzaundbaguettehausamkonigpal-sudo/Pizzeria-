// Speisekarte mit Änderungen der Inhaberin (Speisekarten-Editor im Inhaberbereich)
// Teil von src/worker.js. Grundlage bleibt public/menu.json; Änderungen liegen getrennt in KV "menuov":
//   items: { "kategorie|nr": { name?, desc?, hidden? } }   – bestehende Gerichte umbenennen, Beschreibung, ausblenden
//   added: { kategorie: [[Name, Beschreibung, [Preise Mo–Fr], [Preise sonst]], …] } – neue Gerichte, immer HINTEN angefügt
//   info:  { "kategorie|nr": { allergens: ["A","G"], additives: "…" } } – Allergene/Zusatzstoffe (nur was die Inhaberin einträgt)
// Gerichte werden nie gelöscht, nur ausgeblendet – sonst würden Warenkorb-Schlüssel (kategorie|nr|größe) verrutschen.
// Preise bestehender Gerichte stehen wie bisher in KV "prices" ({ "kategorie|nr|größe": { d, e } }).
import { getJSON, json, setJSON } from "./basis.js";
import { validateMenu } from "./speisekarte.js";
import { tgAll } from "./telegram.js";

const MAX_ADDED = 40;
const clean = (s, n) => String(s == null ? "" : s).replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, n);
const isPrice = (p) => typeof p === "number" && p > 0 && p < 500 && Math.abs(Math.round(p * 100) - p * 100) < 1e-6;

// Grundkarte + Änderungen zusammenführen (ändert die Grundkarte nicht)
export function applyMenuOverrides(base, ov) {
  const m = JSON.parse(JSON.stringify(base));
  m.HIDDEN = Array.isArray(m.HIDDEN) ? m.HIDDEN : [];
  if (!ov || typeof ov !== "object") return m;
  for (const [c, list] of Object.entries(ov.added || {})) if (m.MENU[c] && Array.isArray(list)) for (const it of list) m.MENU[c].items.push(it);
  const hidden = new Set(m.HIDDEN);
  for (const [k, o] of Object.entries(ov.items || {})) {
    const [c, i] = k.split("|"), it = m.MENU[c] && m.MENU[c].items[+i];
    if (!it || !o) continue;
    if (typeof o.name === "string" && o.name) it[0] = o.name;
    if (typeof o.desc === "string") it[1] = o.desc;
    if (o.hidden === true) hidden.add(k); else if (o.hidden === false) hidden.delete(k);
  }
  m.HIDDEN = [...hidden];
  m.INFO = { ...(m.INFO || {}) };
  for (const [k, v] of Object.entries(ov.info || {})) m.INFO[k] = { ...(m.INFO[k] || {}), ...v };
  return m;
}

// Speisekarte, wie sie gerade gilt (für Website, Bestellung, Selbsttest)
export async function loadMenu(env) {
  const base = await (await env.ASSETS.fetch(new URL("/menu.json", "https://pizzeria-koenigspalast.de"))).json();
  let ov = null;
  try { ov = await getJSON(env.DATA, "menuov"); } catch (e) {}
  return applyMenuOverrides(base, ov);
}

// Eingaben des Editors prüfen und bereinigen. Gibt { ov, prices, errors } zurück.
export function sanitizeMenuEdit(base, oldOv, body) {
  const errors = [], ov = { items: {}, added: {}, info: {} }, prices = {};
  const inOv = (body && body.ov) || {};
  // bestehende Gerichte
  for (const [k, o] of Object.entries(inOv.items || {})) {
    const [c, i] = k.split("|"), it = /^[a-z]+\|\d+$/.test(k) && base.MENU[c] && base.MENU[c].items[+i];
    if (!it) { errors.push("Unbekanntes Gericht " + k); continue; }
    const e = {};
    if (o && typeof o.name === "string") { const n = clean(o.name, 60); if (!n) errors.push(it[0] + ": Name darf nicht leer sein"); else if (n !== it[0]) e.name = n; }
    if (o && typeof o.desc === "string") { const d = clean(o.desc, 200); if (d !== it[1]) e.desc = d; }
    if (o && o.hidden === true) e.hidden = true;
    if (Object.keys(e).length) ov.items[k] = e;
  }
  // neue Gerichte (nur hinten anfügen, nie entfernen)
  for (const [c, list] of Object.entries(inOv.added || {})) {
    const C = base.MENU[c];
    if (!C) { errors.push("Unbekannte Kategorie " + c); continue; }
    if (!Array.isArray(list)) continue;
    const before = ((oldOv && oldOv.added && oldOv.added[c]) || []).length;
    if (list.length < before) errors.push(C.title + ": neue Gerichte können nicht gelöscht, nur ausgeblendet werden");
    if (list.length > MAX_ADDED) errors.push(C.title + ": höchstens " + MAX_ADDED + " neue Gerichte");
    const n = C.sizes ? C.sizes.length : 1;
    ov.added[c] = list.slice(0, MAX_ADDED).map((it, j) => {
      const name = clean(it && it[0], 60), desc = clean(it && it[1], 200);
      const d = (Array.isArray(it && it[2]) ? it[2] : []).slice(0, n).map(Number), e = (Array.isArray(it && it[3]) ? it[3] : []).slice(0, n).map(Number);
      if (!name) errors.push(C.title + ": neues Gericht Nr. " + (j + 1) + " braucht einen Namen");
      if (d.length !== n || e.length !== n || !d.every(isPrice) || !e.every(isPrice)) errors.push(C.title + " „" + (name || "neu") + "“: bitte alle Preise eintragen (Euro, z. B. 7,50)");
      return [name, desc, d, e];
    });
  }
  // Ausblenden auch für neue Gerichte (Schlüssel hinter den Grund-Gerichten)
  for (const [k, o] of Object.entries(inOv.items || {})) {
    const [c, i] = k.split("|");
    if (base.MENU[c] && +i >= base.MENU[c].items.length && ov.added[c] && ov.added[c][+i - base.MENU[c].items.length] && o && o.hidden === true) ov.items[k] = { hidden: true };
  }
  // Allergene / Zusatzstoffe
  const codes = Object.keys(base.ALLERGENS || {});
  for (const [k, v] of Object.entries(inOv.info || {})) {
    const e = {};
    if (Array.isArray(v && v.allergens)) e.allergens = [...new Set(v.allergens.filter((a) => codes.includes(a)))].sort();
    if (typeof (v && v.additives) === "string" && clean(v.additives, 200)) e.additives = clean(v.additives, 200);
    if (Object.keys(e).length) ov.info[k] = e;
  }
  // Preise bestehender Gerichte
  for (const [k, p] of Object.entries((body && body.prices) || {})) {
    const [c, i, s] = k.split("|"), it = /^[a-z]+\|\d+\|\d+$/.test(k) && base.MENU[c] && base.MENU[c].items[+i];
    if (/^addon\|[a-z]+\|0$/.test(k)) { const v = Number(p && p.d); if (base.ADDON[k.split("|")[1]] && isPrice(v)) prices[k] = { d: v }; else errors.push("Ungültiger Extra-Preis " + k); continue; }
    if (!it || typeof it[2][+s] !== "number") { errors.push("Unbekannter Preis " + k); continue; }
    const out = {};
    for (const f of ["d", "e"]) if (p && p[f] !== undefined && p[f] !== null && p[f] !== "") { const v = Number(p[f]); if (!isPrice(v)) errors.push(it[0] + ": ungültiger Preis " + p[f]); else out[f] = v; }
    if (Object.keys(out).length) prices[k] = out;
  }
  for (const k of ["items", "added", "info"]) if (!Object.keys(ov[k]).length) delete ov[k];
  if (!errors.length) errors.push(...validateMenu(applyMenuOverrides(base, ov)));
  return { ov, prices, errors };
}

// POST /api/menu/admin und /api/menu/save – nur Inhaber (Prüfung der Rolle in api.js)
export async function menuAdmin(env, path, b) {
  const kv = env.DATA;
  const base = await (await env.ASSETS.fetch(new URL("/menu.json", "https://pizzeria-koenigspalast.de"))).json();
  const ov = (await getJSON(kv, "menuov")) || {};
  if (path === "/menu/admin") return json({ base, ov, prices: ((await getJSON(kv, "prices")) || {}).prices || {} });
  const r = sanitizeMenuEdit(base, ov, b);
  if (r.errors.length) return json({ error: "invalid", errors: r.errors.slice(0, 12) }, 400);
  await setJSON(kv, "menuov", { ...r.ov, t: Date.now() });
  if (Object.keys(r.prices).length) await setJSON(kv, "prices", { prices: r.prices }); else await kv.delete("prices");
  const n = Object.keys(r.ov.items || {}).length + Object.values(r.ov.added || {}).reduce((a, l) => a + l.length, 0) + Object.keys(r.ov.info || {}).length;
  await tgAll(env, "📖 Die Speisekarte wurde im Inhaberbereich geändert (" + n + " Anpassung" + (n === 1 ? "" : "en") + " insgesamt). Die Änderungen gelten sofort auf der Website.");
  return json({ ok: true });
}
