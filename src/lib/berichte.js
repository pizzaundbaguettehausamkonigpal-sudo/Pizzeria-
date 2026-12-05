// Berichte: beliebte Gerichte, Tagesbericht, Bewertungs-Mails (Monatsabrechnung: abrechnung.js)
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { ORDER_TTL_S, berlinDate, berlinEpoch, berlinNow, getJSON, setJSON, shortHash, ymOf } from "./basis.js";
import { sendMail } from "./versand.js";
import { listOrders } from "./bestellung.js";
import { refundsIn } from "./stripe.js";
import { tgApi, tgRecipients } from "./telegram.js";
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
