// Umsatzbuch (nur bezahlte Bestellungen), Steueraufteilung
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { getJSON, setJSON, ymOf } from "./basis.js";
import { invRate } from "./rechnung.js";

// ---------- Umsatz-Buch (pro Bestellung) und Monatsabrechnung per E-Mail ----------
export const TIP_TAXFREE = true; // Trinkgeld aus der Aufrundung ohne MwSt. (Vorgabe Inhaber, vom Steuerberater prüfen lassen)

export function vatSplit(e) {
  const g = { 7: 0, 19: 0 };
  for (const x of e.items || []) g[invRate(x)] += Math.round(x.unit * 100) * x.qty;
  const b7 = g[7], b19 = g[19], all = b7 + b19 || 1;
  const feeC = Math.round((e.fee || 0) * 100), tipC = Math.round((e.tip || 0) * 100);
  const f7 = Math.round((feeC * b7) / all);
  g[7] += f7; g[19] += feeC - f7;
  let tip = 0;
  if (TIP_TAXFREE) tip = tipC;
  else { const t7 = Math.round((tipC * b7) / all); g[7] += t7; g[19] += tipC - t7; }
  const n7 = Math.round(g[7] / 1.07), n19 = Math.round(g[19] / 1.19);
  return { g7: g[7], n7, v7: g[7] - n7, g19: g[19], n19, v19: g[19] - n19, tip, fee: feeC, total: g[7] + g[19] + tip };
}

// Umsatz wird erst gebucht, wenn wirklich bezahlt ist (online per Stripe oder vor Ort als bezahlt markiert),
// mit dem Zeitpunkt der Zahlung. Jede Bestellung wird höchstens einmal gebucht (Verweis "ledi:<id>").
// Vor-Ort-Bestellungen vom alten Verfahren (beim Eingang gebucht) bleiben unverändert und werden nicht doppelt gebucht.
export const PAY_METHODS = { bar: "bar", karte: "Karte" };

export async function addLedger(env, rec) {
  try {
    if (!rec || !rec.id || !(rec.paid || (rec.pay === "vorort" && rec.cashPaid))) return;
    const kv = env.DATA;
    if (await kv.get("ledi:" + rec.id)) return;
    if (!rec.paid) {
      const legacy = "led:" + ymOf(rec.t) + ":" + rec.id;
      if (await kv.get(legacy)) { await kv.put("ledi:" + rec.id, legacy, { expirationTtl: 400 * 86400 }); return; }
    }
    const ts = rec.paidAt || rec.t;
    const e = { id: rec.id, no: rec.no || "", t: ts, ordered: rec.t, pay: rec.paid ? "online" : "vorort", method: rec.paid ? "online" : PAY_METHODS[rec.payMethod] ? rec.payMethod : "", type: rec.type, invNo: rec.invNo || "", items: (rec.items || []).map((x) => ({ key: x.key || "", name: x.name, qty: x.qty, unit: x.unit, cat: x.cat, vat: x.vat })), fee: rec.fee || 0, tip: rec.tip || 0 };
    const key = "led:" + ymOf(ts) + ":" + rec.id;
    await setJSON(kv, key, e, { expirationTtl: 400 * 86400 });
    await kv.put("ledi:" + rec.id, key, { expirationTtl: 400 * 86400 });
  } catch (e) {
    console.log("Ledger-Fehler", String(e));
  }
}

// Zahlart im Umsatzbuch nachtragen (z. B. erst „12 bezahlt“, danach „12 karte“). Nur für neue Buchungen, Altbuchungen bleiben unverändert.
export async function setLedgerMethod(env, rec) {
  try {
    const key = await env.DATA.get("ledi:" + rec.id);
    const e = key && (await getJSON(env.DATA, key));
    if (!e || !("method" in e) || e.method) return;
    e.method = rec.payMethod;
    await setJSON(env.DATA, key, e, { expirationTtl: 400 * 86400 });
  } catch (e) {}
}

// Gruppe für Berichte: online · bar · karte · vorort (Art nicht angegeben, auch Altbuchungen)
export const payGroup = (e) => (e.pay === "online" ? "online" : e.method === "bar" || e.method === "karte" ? e.method : "vorort");
