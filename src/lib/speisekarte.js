// Speisekarte: Prüfung (validateMenu) und Preisberechnung (priceCart)
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { str } from "./basis.js";

// Prüft die Speisekarte (public/menu.json) auf Fehler, bevor jemand damit bestellt. Gibt eine Liste von Fehlern zurück (leer = in Ordnung).
// Benutzt von: Selbsttest, Tests (npm test) und scripts/sync-menu.mjs. Die Reihenfolge der Artikel ist Teil der Warenkorb-Schlüssel
// (kategorie|index|größe): neue Artikel nur hinten anfügen, nie mittendrin einfügen oder löschen.
export function validateMenu(m) {
  const E = [];
  const isPrice = (p) => typeof p === "number" && p > 0 && p < 500 && Math.abs(Math.round(p * 100) - p * 100) < 1e-6;
  if (!m || typeof m !== "object") return ["menu.json ist kein Objekt"];
  for (const k of ["SAUCES", "TOPS", "ADDON", "MENU", "ORDER"]) if (!m[k]) E.push("Feld " + k + " fehlt");
  if (E.length) return E;
  if (!Array.isArray(m.SAUCES) || !m.SAUCES.every((s) => typeof s === "string" && s)) E.push("SAUCES muss eine Liste von Namen sein");
  for (const [a, v] of Object.entries(m.ADDON)) if (!v || typeof v.n !== "string" || !isPrice(v.p)) E.push("ADDON." + a + ": Name oder Preis ungültig");
  for (const k of ["m", "o", "sauce", "bake"]) if (!m.ADDON[k]) E.push("ADDON." + k + " fehlt");
  if (!Array.isArray(m.TOPS)) E.push("TOPS muss eine Liste sein");
  else for (const t of m.TOPS) if (!Array.isArray(t) || typeof t[0] !== "string" || !m.ADDON[t[1]]) E.push("Zutat " + JSON.stringify(t) + ": unbekannte Preisgruppe");
  if (!Array.isArray(m.ORDER)) E.push("ORDER muss eine Liste sein");
  else {
    for (const c of m.ORDER) if (!m.MENU[c]) E.push("ORDER nennt die Kategorie „" + c + "“, die es nicht gibt");
    for (const c of Object.keys(m.MENU)) if (!m.ORDER.includes(c)) E.push("Kategorie „" + c + "“ fehlt in ORDER");
  }
  for (const [c, C] of Object.entries(m.MENU)) {
    if (!/^[a-z]+$/.test(c)) E.push("Kategorie-Schlüssel „" + c + "“: nur Kleinbuchstaben a–z erlaubt");
    if (!C || typeof C.title !== "string" || !Array.isArray(C.items) || !C.items.length) { E.push(c + ": Titel oder Artikel fehlen"); continue; }
    const nSizes = C.sizes ? C.sizes.length : 1, names = new Set();
    C.items.forEach((it, i) => {
      const w = c + "[" + i + "] " + (Array.isArray(it) ? it[0] : "?");
      if (!Array.isArray(it) || typeof it[0] !== "string" || !it[0] || typeof it[1] !== "string") { E.push(w + ": Aufbau muss [Name, Beschreibung, Preise Mo–Fr, Preise sonst, Optionen?] sein"); return; }
      if (names.has(it[0])) E.push(w + ": Name doppelt");
      names.add(it[0]);
      for (const k of [2, 3]) {
        if (!Array.isArray(it[k]) || it[k].length !== nSizes) E.push(w + ": " + (k === 2 ? "Preise Mo–Fr" : "Preise sonst") + " brauchen " + nSizes + " Wert(e)");
        else if (!it[k].every(isPrice)) E.push(w + ": ungültiger Preis " + JSON.stringify(it[k]) + " (Euro mit höchstens 2 Nachkommastellen)");
      }
      const o = it[4] !== undefined ? it[4] : C.opt;
      if (o && typeof o === "object") {
        if (o.pick && (!Array.isArray(o.pick.options) || !o.pick.options.length)) E.push(w + ": Auswahl (pick) ohne Optionen");
        if (o.incl && !(o.tops && Number.isInteger(o.incl) && o.incl > 0)) E.push(w + ": incl braucht tops und eine ganze Zahl");
        if (Array.isArray(o.sauces) && !o.sauces.every((s) => typeof s === "string")) E.push(w + ": sauces ungültig");
      }
    });
  }
  if (m.HIDDEN !== undefined && (!Array.isArray(m.HIDDEN) || !m.HIDDEN.every((k) => { const [c, i] = String(k).split("|"); return m.MENU[c] && m.MENU[c].items[+i]; }))) E.push("HIDDEN: nur vorhandene Gerichte (kategorie|nummer)");
  // Zusatzangaben je Artikel (P1.5, P1.6, P1.8) – werden von den Inhabern gepflegt, nie erfunden. Fehlt ein Eintrag, gilt „keine Angabe“.
  // INFO["kategorie|index"] = { allergens: ["A","G"], additives: "1, 2", pfand: 0.25, vat: 7 | 19 }
  if (m.ALLERGENS !== undefined && (typeof m.ALLERGENS !== "object" || Array.isArray(m.ALLERGENS))) E.push("ALLERGENS muss ein Objekt {Kürzel: Name} sein");
  if (m.INFO !== undefined) {
    if (typeof m.INFO !== "object" || Array.isArray(m.INFO)) E.push("INFO muss ein Objekt sein");
    else for (const [k, v] of Object.entries(m.INFO)) {
      const [c, i] = k.split("|"), it = /^[a-z]+\|\d+$/.test(k) && m.MENU[c] && m.MENU[c].items[+i];
      const w = "INFO „" + k + "“" + (it ? " (" + it[0] + ")" : "");
      if (!it) { E.push(w + ": diesen Artikel gibt es nicht (Schlüssel kategorie|nummer)"); continue; }
      if (!v || typeof v !== "object") { E.push(w + ": muss ein Objekt sein"); continue; }
      for (const f of Object.keys(v)) if (!["allergens", "additives", "pfand", "vat", "checked"].includes(f)) E.push(w + ": unbekanntes Feld „" + f + "“");
      if (v.allergens !== undefined && (!Array.isArray(v.allergens) || !v.allergens.every((a) => m.ALLERGENS && m.ALLERGENS[a]))) E.push(w + ": Allergene nur als Kürzel aus ALLERGENS, z. B. [\"A\",\"G\"] (leere Liste = keine der 14 Hauptallergene)");
      if (v.additives !== undefined && typeof v.additives !== "string") E.push(w + ": Zusatzstoffe als Text angeben");
      if (v.pfand !== undefined && !(typeof v.pfand === "number" && v.pfand >= 0 && v.pfand < 5 && Math.abs(Math.round(v.pfand * 100) - v.pfand * 100) < 1e-6)) E.push(w + ": Pfand in Euro, z. B. 0.25");
      if (v.pfand !== undefined && c !== "getraenke") E.push(w + ": Pfand nur bei Getränken");
      if (v.vat !== undefined && v.vat !== 7 && v.vat !== 19) E.push(w + ": Steuersatz nur 7 oder 19");
    }
  }
  return E;
}

// Zusatzangaben eines Artikels (oder {} wenn nichts gepflegt ist)
export const itemInfo = (menu, c, i) => (menu && menu.INFO && menu.INFO[c + "|" + i]) || {};

// Rechnet den Warenkorb serverseitig nach (gleiche Regeln wie die Seite), damit Preise nicht verändert werden können.
// Intern wird in Cent (ganze Zahlen) gerechnet, damit keine Rundungsfehler entstehen.
export function priceCart(menu, PR, mode, cart) {
  const cents = (x) => Math.round(Number(x) * 100);
  const addon = (a) => {
    const o = PR["addon|" + a + "|0"];
    return cents(o && typeof o.d === "number" ? o.d : menu.ADDON[a].p);
  };
  if (!Array.isArray(cart) || !cart.length || cart.length > 40) return { error: "cart" };
  const out = [];
  for (const l of cart) {
    const key = String((l && l.key) || "");
    if (!/^[a-z]+\|\d+\|\d+$/.test(key)) return { error: "cart" };
    const [c, i, s] = key.split("|");
    const C = menu.MENU[c];
    const it = C && C.items[Number(i)];
    const list = it && it[mode === "d" ? 2 : 3];
    if (!list || typeof list[Number(s)] !== "number") return { error: "cart" };
    const qty = Math.floor(Number(l.qty));
    if (!(qty >= 1 && qty <= 30)) return { error: "cart" };
    const sel = l.sel && typeof l.sel === "object" ? l.sel : {};
    const o = (it[4] !== undefined ? it[4] : C.opt) || {};
    const ov = PR[key] && PR[key][mode];
    let unitC = cents(typeof ov === "number" ? ov : list[Number(s)]);
    const tops = Array.isArray(sel.tops) ? sel.tops : [];
    const sauces = Array.isArray(sel.sauces) ? sel.sauces : [];
    if (tops.length > 14 || sauces.length > 12) return { error: "cart" };
    if (tops.length && !o.tops) return { error: "cart" };
    if (sauces.length && o.sauce === undefined) return { error: "cart" };
    const ing = [];
    for (const n of tops) {
      const T = menu.TOPS.find((x) => x[0] === n);
      if (!T) return { error: "cart" };
      ing.push(addon(T[1]));
    }
    const okS = Array.isArray(o.sauces) ? o.sauces : menu.SAUCES;
    for (const n of sauces) if (!okS.includes(n)) return { error: "cart" };
    unitC += Math.max(0, sauces.length - (o.sauce || 0)) * addon("sauce");
    if (sel.bake) {
      if (!o.bake) return { error: "cart" };
      ing.push(addon("bake"));
    }
    // z. B. König-Baguette: "incl" Zutaten inklusive (Überbacken zählt mit), ab der nächsten wird jeweils die teuerste berechnet
    if (o.incl) {
      if (ing.length < o.incl) return { error: "cart" };
      ing.sort((a, b) => b - a);
      unitC += ing.slice(0, Math.max(0, ing.length - o.incl)).reduce((a, b) => a + b, 0);
    } else unitC += ing.reduce((a, b) => a + b, 0);
    if (sel.noSauce === true && (sauces.length || o.sauce === undefined)) return { error: "cart" };
    const pick = o.pick ? (o.pick.options.includes(sel.pick) ? sel.pick : o.pick.options[0]) : "";
    const unit = unitC / 100;
    const pre = C.prefix || "";
    const base = pre && !it[0].toLowerCase().includes(pre.trim().toLowerCase()) ? pre + it[0] : it[0];
    const name = base + (C.sizes ? ` (${C.sizes[Number(s)]})` : "");
    const det = [];
    if (o.pick && pick) det.push(`${o.pick.label}: ${pick}`);
    if (o.fixed) det.push("Inklusive: " + o.fixed.join(", "));
    if (sauces.length) det.push("Soßen: " + sauces.join(", "));
    if (sel.noSauce === true) det.push("Keine Soße");
    if (tops.length) det.push((o.incl ? "Zutaten: " : "Extra: ") + tops.join(", "));
    if (sel.bake) det.push("Überbacken");
    const line = { key, name, det, note: str(l.note, 200), qty, unit, cat: c, desc: String(it[1] || "") };
    const vat = itemInfo(menu, c, i).vat;
    if (vat === 7 || vat === 19) line.vat = vat; // gepflegter Steuersatz je Artikel (P1.8)
    out.push(line);
  }
  return { lines: out, sum: out.reduce((a, x) => a + Math.round(x.unit * 100) * x.qty, 0) / 100 };
}
