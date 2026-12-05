// Rechnungsarchiv (Cloudflare R2) und Storno
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { ORDER_TTL_S, berlinDate, berlinEpoch, eurC, getJSON, orderCents, setJSON, ymOf } from "./basis.js";
import { nextSeq } from "./datenbank.js";
import { sendMail } from "./versand.js";
import { tgApi } from "./telegram.js";
import { INV_COPY_TO, buildInvoicePdf, loadLogo } from "./rechnung.js";

// ---------- Rechnungsarchiv (Cloudflare R2, Bucket „pizzeria-rechnungen“, Speicherort EU) – P1.9 ----------
// Ablage: rechnungen/JJJJ/MM/<Nummer>.pdf plus <Nummer>.json (Bestelldaten). Eine abgelegte Datei wird NIE überschrieben
// oder gelöscht – Korrekturen nur über eine Stornorechnung mit eigener Nummer (S-…). Aufbewahrungsfristen siehe docs/LEGAL_REVIEW.md.
export async function archiveInvoice(env, rec, pdf, no, date, extra) {
  if (!env.ARCHIVE) return null;
  try {
    const key = "rechnungen/" + berlinDate(date).slice(0, 7).replace("-", "/") + "/" + no + ".pdf";
    if (!(await env.ARCHIVE.head(key))) {
      const meta = { nummer: no, datum: new Date(date).toISOString(), bestellung: String(rec.no || ""), bestellId: String(rec.id || ""), ...(extra || {}) };
      await env.ARCHIVE.put(key, pdf, { httpMetadata: { contentType: "application/pdf" }, customMetadata: meta });
      const data = { ...meta, archiviert: new Date().toISOString(), bestellung: { id: rec.id, no: rec.no, t: rec.t, name: rec.name, type: rec.type, addr: rec.addr, billAddr: rec.billAddr, invEmail: rec.invEmail, items: rec.items, fee: rec.fee, km: rec.km, tip: rec.tip, total: rec.total, amount: rec.amount, currency: rec.currency, paid: !!rec.paid, cashPaid: !!rec.cashPaid, payMethod: rec.payMethod || "", paidAt: rec.paidAt, invNo: rec.invNo, invDate: rec.invDate } };
      await env.ARCHIVE.put(key.replace(/\.pdf$/, ".json"), JSON.stringify(data, null, 1), { httpMetadata: { contentType: "application/json" } });
    }
    return key;
  } catch (e) {
    console.log("Archiv-Fehler", String(e));
    return null;
  }
}

// Storno (nur Inhaber, nur Vor-Ort-Zahlungen): „storno 12“ -> Rückfrage mit Knopf. Ohne Rechnung vom System wird nur der Umsatz zurückgebucht.
// Bei früher ausgestellten Rechnungen: Stornorechnung S-… mit negativen Beträgen,
// Ablage im Archiv, Mail an Geschäftsmail (und Kunde, falls Rechnung angefordert), Gegenbuchung im Umsatzbuch.
// Online-Zahlungen werden in Stripe erstattet (Erstattung wird dort erfasst, siehe Paket 4); die Rechnungskorrektur dafür klärt der Steuerberater.
export async function stornoAsk(env, chat, no) {
  const say = (t, m) => tgApi(env, "sendMessage", { chat_id: chat, text: t, reply_markup: m });
  const id = await env.DATA.get("on:" + no), rec = id && (await getJSON(env.DATA, "o:" + id));
  if (!rec) return say("❓ Bestellung Nr. " + no + " wurde nicht gefunden.");
  if (rec.paid) return say("ℹ️ Nr. " + no + " wurde online bezahlt. Bitte in Stripe erstatten (die Erstattung wird automatisch erfasst). Eine Stornorechnung dafür bitte mit dem Steuerberater abstimmen.");
  if (!rec.cashPaid) return say("ℹ️ Nr. " + no + " ist nicht als bezahlt markiert. Ein Storno ist nicht nötig.");
  if (rec.storno) return say(stornoDone(no, rec));
  if (!rec.invNo) return say("Zahlung zu Nr. " + no + " (" + rec.name + ", " + eurC(orderCents(rec)) + ") wirklich zurücknehmen?\nEine Rechnung vom System gibt es dazu nicht. Nur der Umsatz wird zurückgebucht. Das lässt sich nicht rückgängig machen.", stornoKeys(no));
  return say("Rechnung " + rec.invNo + " zu Nr. " + no + " (" + rec.name + ", " + eurC(orderCents(rec)) + ") wirklich stornieren?\nEs wird eine Stornorechnung mit eigener Nummer erstellt und der Umsatz zurückgebucht. Das lässt sich nicht rückgängig machen.", stornoKeys(no));
}
const stornoKeys = (no) => ({ inline_keyboard: [[{ text: "↩️ Ja, stornieren", callback_data: "sto:ok:" + no }, { text: "Abbrechen", callback_data: "sto:no:" + no }]] });
const stornoDone = (no, rec) => (rec.invNo ? "ℹ️ Rechnung " + rec.invNo + " ist schon storniert (Stornorechnung " + rec.storno.no + ")." : "ℹ️ Die Zahlung zu Nr. " + no + " ist schon zurückgenommen.");

export async function stornoDo(env, chat, no) {
  const kv = env.DATA, say = (t) => tgApi(env, "sendMessage", { chat_id: chat, text: t });
  const id = await kv.get("on:" + no), rec = id && (await getJSON(kv, "o:" + id));
  if (!rec || rec.paid || !rec.cashPaid) return say("ℹ️ Nr. " + no + " kann nicht storniert werden.");
  if (rec.storno) return say(stornoDone(no, rec));
  // gegen Doppelklick: Sperre für diese Bestellung
  if (await kv.get("stolk:" + id)) return;
  await kv.put("stolk:" + id, "1", { expirationTtl: 120 });
  // ohne Rechnung vom System: kein Beleg, nur Gegenbuchung im Umsatzbuch
  if (!rec.invNo) {
    rec.storno = { t: Date.now() };
    await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
    await addStornoLedger(env, rec, "", rec.storno.t);
    return say("↩️ Die Zahlung zu Nr. " + no + " ist zurückgenommen. Der Umsatz ist zurückgebucht. Bitte auch die Kasse prüfen.");
  }
  const t = Date.now(), sNo = "S-" + (await nextSeq(env, "stornoseq", 0));
  rec.storno = { no: sNo, t, of: rec.invNo };
  await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
  const pdf = buildInvoicePdf({ ...rec, stornoOf: { no: rec.invNo, date: rec.invDate || rec.paidAt || rec.t }, invNo: sNo, invDate: t }, await loadLogo(env));
  const arch = await archiveInvoice(env, rec, pdf, sNo, t, { storniert: rec.invNo });
  if (arch) rec.storno.arch = arch;
  await addStornoLedger(env, rec, sNo, t);
  const fn = "Stornorechnung-" + sNo + ".pdf", amount = eurC(orderCents(rec));
  if (env.RESEND_API_KEY) {
    if (await sendMail(env, INV_COPY_TO, "Stornorechnung " + sNo + " zu Rechnung " + rec.invNo + " (Nr. " + no + ", " + rec.name + ", −" + amount + ")", "Die Rechnung " + rec.invNo + " wurde storniert. Die Stornorechnung " + sNo + " liegt als PDF an.\n\nBitte diese E-Mail als Buchhaltungsbeleg aufbewahren.", fn, pdf)) rec.storno.biz = true;
    if (rec.invEmail && (await sendMail(env, rec.invEmail, "Stornorechnung " + sNo + " zu deiner Rechnung " + rec.invNo, "Hallo " + rec.name + ",\n\ndeine Rechnung " + rec.invNo + " wurde storniert. Im Anhang findest du die Stornorechnung " + sNo + ".\n\nBei Fragen erreichst du uns unter 02151 4546528.\n\nPizza & Baguettehaus am Königspalast", fn, pdf))) rec.storno.cust = true;
  }
  await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
  return say("↩️ Rechnung " + rec.invNo + " ist storniert. Stornorechnung " + sNo + " über −" + amount + (arch ? " liegt im Archiv" : " (⚠️ Archiv nicht erreichbar)") + (rec.storno.biz ? " und ging an die Geschäftsmail" : "") + (rec.storno.cust ? " und an " + rec.invEmail : "") + ". Der Umsatz ist zurückgebucht.");
}

// Gegenbuchung: gleiche Positionen mit negativer Menge, Zeitpunkt = Storno (Monat der Stornierung)
export async function addStornoLedger(env, rec, sNo, t) {
  const kv = env.DATA;
  const key = (await kv.get("ledi:" + rec.id)) || "led:" + ymOf(rec.t) + ":" + rec.id;
  const e = await getJSON(kv, key);
  if (!e || (await kv.get("ledi:" + rec.id + ":storno"))) return;
  const rev = { ...e, id: rec.id + ":storno", invNo: sNo, storno: e.invNo || rec.invNo || "ohne Rechnung", t, items: (e.items || []).map((x) => ({ ...x, qty: -x.qty })), fee: -(e.fee || 0), tip: -(e.tip || 0) };
  const k = "led:" + ymOf(t) + ":" + rec.id + ":storno";
  await setJSON(kv, k, rev, { expirationTtl: 400 * 86400 });
  await kv.put("ledi:" + rec.id + ":storno", k, { expirationTtl: 400 * 86400 });
}

// „archiv“ im Bot: wie viele Rechnungen liegen für diesen und letzten Monat im Archiv
export async function archiveInfo(env) {
  if (!env.ARCHIVE) return "🗄 Rechnungsarchiv: nicht verbunden (R2-Bindung ARCHIVE fehlt).";
  const count = async (ym) => { let n = 0, s = 0, cursor; do { const r = await env.ARCHIVE.list({ prefix: "rechnungen/" + ym.replace("-", "/") + "/", cursor }); for (const o of r.objects || []) if (o.key.endsWith(".pdf")) { n++; if (/\/S-\d+\.pdf$/.test(o.key)) s++; } cursor = r.truncated ? r.cursor : null; } while (cursor); return [n, s]; };
  const now = Date.now(), cur = ymOf(now), prev = ymOf(berlinEpoch(cur + "-01", "12:00") - 86400000);
  const [a, as] = await count(cur), [b, bs] = await count(prev);
  return "🗄 Rechnungsarchiv (Cloudflare R2, EU)\n• " + cur + ": " + a + " Belege" + (as ? " (davon " + as + " Stornos)" : "") + "\n• " + prev + ": " + b + " Belege" + (bs ? " (davon " + bs + " Stornos)" : "") + "\n\nDie Dateien liegen im Cloudflare-Konto unter R2 → pizzeria-rechnungen und werden nie überschrieben.";
}
