// Berichte: beliebte Gerichte, Tagesbericht, Bewertungs-Mails, Monatsabrechnung
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { ORDER_TTL_S, berlinDate, berlinEpoch, berlinNow, getJSON, setJSON, shortHash, ymOf } from "./basis.js";
import { db } from "./datenbank.js";
import { sendMail } from "./versand.js";
import { listOrders } from "./bestellung.js";
import { refundsIn } from "./stripe.js";
import { tgApi, tgRecipients } from "./telegram.js";
import { INV_COPY_TO, b64, invRate } from "./rechnung.js";
import { payGroup, vatSplit } from "./umsatz.js";

// ---------- Beliebte Gerichte (aus dem Umsatzbuch der letzten 60 Tage) ----------
export async function computePopular(env) {
  try {
    const kv = env.DATA, now = Date.now(), cnt = {};
    for (const ym of [ymOf(now), ymOf(now - 32 * 86400000), ymOf(now - 62 * 86400000)]) {
      let cursor;
      do {
        const r = await kv.list({ prefix: "led:" + ym + ":", cursor, limit: 1000 });
        for (const k of r.keys) { const e = await getJSON(kv, k.name); if (!e || now - e.t > 60 * 86400000) continue; for (const x of e.items || []) if (x.key && x.cat !== "getraenke") cnt[x.key] = (cnt[x.key] || 0) + x.qty; }
        cursor = r.list_complete ? null : r.cursor;
      } while (cursor);
    }
    const keys = Object.entries(cnt).filter((x) => x[1] >= 3).sort((a, b) => b[1] - a[1]).slice(0, 4).map((x) => x[0]);
    await setJSON(kv, "popular", { keys, updated: now });
  } catch (e) { console.log("Beliebt-Fehler", String(e)); }
}

// ---------- Tagesbericht per Telegram (jeden Abend um 23:30 Uhr) ----------
export async function dailyReport(env) {
  try {
    const kv = env.DATA, now = Date.now(), bn = berlinNow(), today = berlinDate(now);
    if (!env.TELEGRAM_BOT_TOKEN || bn.m < 23 * 60 + 30 || (await kv.get("dayrep:" + today)) || (await kv.get("dayreplk:" + today))) return;
    // Sperre nur für diesen Lauf (2 Minuten). Als „erledigt“ gilt der Tag erst, wenn der Bericht wirklich angekommen ist;
    // sonst nächster Versuch beim nächsten Cron (bis 23:59). Fällt der Bericht ganz aus, deckt der nächste die Zeit mit ab.
    await kv.put("dayreplk:" + today, "1", { expirationTtl: 120 });
    const from = Number(await kv.get("dayrep_last")) || berlinEpoch(today, "00:00");
    const S = { n: 0, sum: 0, online: 0, bar: 0, karte: 0, vorort: 0, lief: 0 };
    for (const ym of [...new Set([ymOf(from), ymOf(now)])]) {
      let cursor;
      do {
        const r = await kv.list({ prefix: "led:" + ym + ":", cursor, limit: 1000 });
        for (const k of r.keys) { const e = await getJSON(kv, k.name); if (!e || e.t <= from || e.t > now) continue; const v = vatSplit(e); if (!e.storno) S.n++; S.sum += v.total; S[payGroup(e)] += v.total; if (e.type === "Lieferung") S.lief++; }
        cursor = r.list_complete ? null : r.cursor;
      } while (cursor);
    }
    // Offene Posten: Vor-Ort-Bestellungen der letzten 30 Tage, die noch nicht als bezahlt markiert sind (zählen NICHT zum Umsatz)
    let open = 0, openSum = 0, wa = 0;
    for (const o of await listOrders(kv)) {
      if (o.pay === "wa") { if (o.t > from && o.t <= now) wa++; continue; }
      // Altbestellungen (vor der Umstellung schon beim Eingang gebucht) gelten nicht als offen
      if (o.pay === "vorort" && !o.cashPaid && !o.paid && !(await kv.get("led:" + ymOf(o.t) + ":" + o.id))) { open++; openSum += Math.round(((o.total || 0) + (o.fee || 0) + (o.tip || 0)) * 100); }
    }
    const eu = (c) => (c / 100).toFixed(2).replace(".", ",") + " €";
    const refs = await refundsIn(kv, from, now), refSum = refs.reduce((a, e) => a + (e.amount || 0), 0);
    const text = "📊 Tagesbericht " + new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit" }).format(new Date(now)) + "\n\nBezahlter Umsatz über die Website: " + eu(S.sum) + " (" + S.n + " Bestellungen)\n• online bezahlt: " + eu(S.online) + "\n• vor Ort bar: " + eu(S.bar) + "\n• vor Ort Karte: " + eu(S.karte) + (S.vorort ? "\n• vor Ort, Zahlart nicht angegeben: " + eu(S.vorort) : "") + "\n• davon Lieferungen: " + S.lief + (wa ? "\n\nWhatsApp-Anfragen: " + wa + " (kein Umsatz, werden nicht gezählt)" : "") + (open ? "\n\n🧾 Offen: " + open + " Vor-Ort-Bestellung(en) über " + eu(openSum) + " noch nicht als bezahlt markiert." : "") + (refs.length ? "\n\n↩️ Erstattungen über Stripe: −" + eu(refSum) + " (" + refs.length + "), im Umsatz oben NICHT abgezogen. Nach Erstattungen: " + eu(S.sum - refSum) : "");
    let okN = 0;
    const fromTxt = from < berlinEpoch(today, "00:00") ? "\n\n(Enthält auch die Zeit seit dem letzten zugestellten Bericht.)" : "";
    for (const cid of await tgRecipients(env)) { const r = await tgApi(env, "sendMessage", { chat_id: cid, text: text + fromTxt }); if (r && r.ok) okN++; }
    if (!okN) { await kv.delete("dayreplk:" + today); return; }
    await kv.put("dayrep:" + today, "1", { expirationTtl: 3 * 86400 });
    await kv.put("dayrep_last", String(now));
  } catch (e) { console.log("Tagesbericht-Fehler", String(e)); }
}

// ---------- Bewertungs-Erinnerung (nur mit Häkchen beim Bestellen), am Folgetag um 11 Uhr ----------
export async function reviewMails(env) {
  try {
    const kv = env.DATA, now = Date.now(), bn = berlinNow(), today = berlinDate(now);
    if (!env.RESEND_API_KEY || bn.m < 11 * 60 || bn.m > 12 * 60 || (await kv.get("rvday:" + today))) return;
    await kv.put("rvday:" + today, "1", { expirationTtl: 3 * 86400 });
    const yest = berlinDate(now - 86400000);
    const pid = await kv.get("gplace");
    const link = pid ? "https://search.google.com/local/writereview?placeid=" + encodeURIComponent(pid) : "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent("Pizza & Baguettehaus am Königspalast Krefeld");
    for (const o of await listOrders(kv)) {
      if (!o.review || o.reviewSent || !o.email || o.pay === "wa" || berlinDate(o.t) !== yest) continue;
      const mk = "rvm:" + (await shortHash(o.email.toLowerCase()));
      if (await kv.get(mk)) continue;
      const ok = await sendMail(env, o.email, "Hat's geschmeckt? ⭐", "Hallo " + o.name + ",\n\nvielen Dank für deine Bestellung gestern. Wir hoffen, es hat dir geschmeckt!\n\nWenn du magst, bewerte uns kurz bei Google. Das dauert eine Minute und hilft uns sehr:\n" + link + "\n\nDiese E-Mail bekommst du nur einmal, weil du es bei der Bestellung angekreuzt hast.\n\nPizza & Baguettehaus am Königspalast");
      if (ok) { o.reviewSent = true; await setJSON(kv, "o:" + o.id, o, { expirationTtl: ORDER_TTL_S }); await kv.put(mk, "1", { expirationTtl: 60 * 86400 }); }
    }
  } catch (e) { console.log("Bewertungs-Mail-Fehler", String(e)); }
}

// Am 1. jedes Monats: Aufstellung des Vormonats an die Geschäftsmail (Zusammenfassung + 2 CSV-Dateien für Excel)
export async function monthlyReport(env, forceMonth) {
  const kv = env.DATA;
  try {
    if (!env.RESEND_API_KEY) return;
    const now = Date.now(), today = berlinDate(now);
    let ym = forceMonth;
    if (!ym) {
      if (today.slice(8, 10) !== "01") return;
      ym = berlinDate(berlinEpoch(today.slice(0, 8) + "01", "00:00") - 3600000).slice(0, 7);
      if (await kv.get("rep:" + ym)) return;
    }
    const list = [];
    let cursor;
    do {
      const r = await kv.list({ prefix: "led:" + ym + ":", cursor, limit: 1000 });
      for (const k of r.keys) { const e = await getJSON(kv, k.name); if (e) list.push(e); }
      cursor = r.list_complete ? null : r.cursor;
    } while (cursor);
    list.sort((a, b) => a.t - b.t);
    const eu = (c) => (c / 100).toFixed(2).replace(".", ",");
    const dt = (ts) => new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(ts));
    const tm = (ts) => new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" }).format(new Date(ts));
    const Z = () => ({ n: 0, g7: 0, n7: 0, v7: 0, g19: 0, n19: 0, v19: 0, tip: 0, fee: 0, total: 0 });
    const S = { online: Z(), bar: Z(), karte: Z(), vorort: Z() }, T = Z(), art = {};
    const PAYTXT = { online: "Online (Stripe)", bar: "Vor Ort bar", karte: "Vor Ort Karte", vorort: "Vor Ort (Zahlart nicht angegeben)" };
    const rows = ["Datum;Uhrzeit;Bestellnr.;Rechnungsnr.;Zahlart;Art;Brutto gesamt;darin Liefergebühr;Trinkgeld (nicht umsatzsteuerbar);Brutto 7 %;Netto 7 %;MwSt. 7 %;Brutto 19 %;Netto 19 %;MwSt. 19 %"];
    for (const e of list) {
      const v = vatSplit(e), s = S[payGroup(e)];
      for (const o of [s, T]) { if (!e.storno) o.n++; for (const f of ["g7", "n7", "v7", "g19", "n19", "v19", "tip", "fee", "total"]) o[f] += v[f]; }
      rows.push([dt(e.t), tm(e.t), e.no || e.id.split(":")[1] || e.id, e.invNo || "", PAYTXT[payGroup(e)], e.type, eu(v.total), eu(v.fee), eu(v.tip), eu(v.g7), eu(v.n7), eu(v.v7), eu(v.g19), eu(v.n19), eu(v.v19)].join(";"));
      for (const x of e.items || []) {
        const rt = invRate(x), k = x.name + "|" + rt;
        const a = art[k] || (art[k] = { name: x.name, rate: rt, qty: 0, g: 0 });
        a.qty += x.qty;
        a.g += Math.round(x.unit * 100) * x.qty;
      }
    }
    const arts = ["Artikel;MwSt.-Satz;Menge;Umsatz brutto;Netto;MwSt."].concat(Object.values(art).sort((a, b) => b.g - a.g).map((a) => { const n = Math.round(a.g / (1 + a.rate / 100)); return [a.name, a.rate + " %", a.qty, eu(a.g), eu(n), eu(a.g - n)].join(";"); }));
    const block = (title, s) => title + ": " + s.n + " Bestellungen, Umsatz brutto " + eu(s.total) + " €\n  Speisen und anteilige Liefergebühr 7 %: brutto " + eu(s.g7) + " €, netto " + eu(s.n7) + " €, MwSt. " + eu(s.v7) + " €\n  Getränke und anteilige Liefergebühr 19 %: brutto " + eu(s.g19) + " €, netto " + eu(s.n19) + " €, MwSt. " + eu(s.v19) + " €\n  Liefergebühren gesamt " + eu(s.fee) + " € (in den Steuersätzen enthalten), Trinkgeld (nicht umsatzsteuerbar) " + eu(s.tip) + " €\n  MwSt. gesamt: " + eu(s.v7 + s.v19) + " €";
    const [yy, mm] = ym.split("-");
    const mFrom = berlinEpoch(ym + "-01", "00:00") - 1, mTo = berlinEpoch(berlinDate(berlinEpoch(ym + "-01", "12:00") + 32 * 86400000).slice(0, 8) + "01", "00:00") - 1;
    const refs = (await refundsIn(kv, mFrom, mTo)).filter((e) => ymOf(e.t) === ym), refSum = refs.reduce((a, e) => a + (e.amount || 0), 0);
    const refTxt = refs.length ? "\n\nErstattungen über Stripe in diesem Monat: " + refs.length + ", zusammen " + eu(refSum) + " €. Sie sind in den Beträgen oben NICHT abgezogen (die Steuerkorrektur bitte mit dem Steuerberater klären):\n" + refs.map((e) => "  " + dt(e.t) + "  " + eu(e.amount) + " €" + (e.full ? " (vollständig)" : " (teilweise)") + (e.no ? ", Bestellung " + e.no : "") + (e.invNo ? ", Rechnung " + e.invNo : "") + ", Stripe " + e.charge).join("\n") : "";
    const text = "Umsatzaufstellung " + mm + "/" + yy + " (Bestellungen über die Website)\n\n" + block("GESAMT", T) + "\n\n" + block("Online bezahlt (Stripe)", S.online) + "\n\n" + block("Vor Ort bar bezahlt", S.bar) + "\n\n" + block("Vor Ort mit Karte bezahlt", S.karte) + (S.vorort.n ? "\n\n" + block("Vor Ort bezahlt, Zahlart nicht angegeben (auch ältere Buchungen)", S.vorort) : "") + "\n\nIm Anhang: alle Bestellungen einzeln und alle Artikel mit Steuersatz (CSV-Dateien, mit Excel zu öffnen). Vor-Ort-Zahlungen bitte mit der Kasse abgleichen." + refTxt + "\n\nHinweise: Erstattungen sind getrennt aufgeführt und oben nicht abgezogen. Bestellungen per WhatsApp oder Telefon sind nicht enthalten. Vor-Ort-Bestellungen zählen erst, wenn sie im Telegram-Bot als bezahlt markiert sind, mit dem Datum der Zahlung (Buchungen vor dieser Umstellung wurden noch beim Eingang gezählt). Steuersätze: Speisen 7 %, Getränke 19 %, Liefergebühr anteilig; Trinkgeld als nicht umsatzsteuerbar behandelt (bitte vom Steuerberater prüfen lassen).";
    const csv = (s) => b64(new TextEncoder().encode(String.fromCharCode(65279) + s));
    let custCsv = "";
    try { if (env.DB) { const D = await db(env); const cr = await D.prepare("SELECT id, email, name, phone, street, hnr, plz, city, created, last_seen FROM customers ORDER BY id").all(); const q = (v) => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"'; custCsv = ["Nr.;E-Mail;Name;Telefon;Straße;Nr.;PLZ;Ort;Konto seit;Zuletzt aktiv"].concat((cr.results || []).map((c) => [c.id, c.email, c.name, c.phone, c.street, c.hnr, c.plz, c.city, dt(c.created), dt(c.last_seen)].map(q).join(";"))).join("\r\n"); } } catch (e) {}
    const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" }, body: JSON.stringify({ from: env.INVOICE_FROM || "Pizza & Baguettehaus am Königspalast <rechnung@pizzeria-koenigspalast.de>", to: [INV_COPY_TO], subject: "Umsatzaufstellung " + mm + "/" + yy + ": " + eu(T.total) + " € (" + T.n + " Bestellungen)", text, attachments: [{ filename: "Umsatz-" + ym + "-Bestellungen.csv", content: csv(rows.join("\r\n")) }, { filename: "Umsatz-" + ym + "-Artikel.csv", content: csv(arts.join("\r\n")) }].concat(custCsv ? [{ filename: "Sicherung-Kundenkonten-" + ym + ".csv", content: csv(custCsv) }] : []) }) });
    if (r.ok && !forceMonth) await kv.put("rep:" + ym, String(now), { expirationTtl: 60 * 86400 });
    await kv.put("repstatus", (r.ok ? "ok " : "fehler-" + r.status + " ") + ym);
    return r.ok;
  } catch (e) {
    try { await kv.put("repstatus", "ausnahme"); } catch (e2) {}
  }
}
