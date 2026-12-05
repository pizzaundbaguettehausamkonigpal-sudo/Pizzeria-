// Monatsabrechnung der Online-Einnahmen (Stripe): PDF und CSV an die Geschäftsmail, Ablage im Archiv.
// Teil von src/worker.js. Zahlungen vor Ort (bar/Karte) gehören in die Kasse und sind hier absichtlich nicht enthalten.
import { berlinDate, berlinEpoch, getJSON, json, ymOf } from "./basis.js";
import { db } from "./datenbank.js";
import { refundsIn } from "./stripe.js";
import { INV_COPY_TO, SELLER, b64, cwid, invRate, pdfBuild, pdfEsc } from "./rechnung.js";
import { vatSplit } from "./umsatz.js";

const abrEur = (c) => (c / 100).toFixed(2).replace(".", ",");
const abrDate = (t) => new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(t));
const abrTime = (t) => new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" }).format(new Date(t));
const abrNet = (gross, rate) => Math.round(gross / (1 + rate / 100));
const abrCsv = (rows) => new TextEncoder().encode(String.fromCharCode(65279) + rows.join("\r\n"));

// Gebühren und Auszahlungen laut Stripe (balance_transactions). { ok: false } wenn nicht lesbar.
export async function stripeMonth(env, from, to) {
  if (!env.STRIPE_SECRET_KEY) return { ok: false, why: "kein Stripe-Schlüssel hinterlegt" };
  const S = { ok: true, charged: 0, refunded: 0, fees: 0, other: 0, payouts: [] };
  try {
    let after = "";
    for (let page = 0; page < 50; page++) {
      const url = "https://api.stripe.com/v1/balance_transactions?limit=100&created[gte]=" + Math.floor(from / 1000) + "&created[lt]=" + Math.floor(to / 1000) + (after ? "&starting_after=" + after : "");
      const r = await fetch(url, { headers: { Authorization: "Bearer " + env.STRIPE_SECRET_KEY } });
      if (!r.ok) return { ok: false, why: r.status === 401 || r.status === 403 ? "der Stripe-Schlüssel darf den Kontostand nicht lesen" : "Stripe antwortet mit Fehler " + r.status };
      const j = await r.json();
      if (!Array.isArray(j.data)) return { ok: false, why: "unerwartete Antwort von Stripe" };
      for (const x of j.data) {
        if (x.type === "charge" || x.type === "payment") { S.charged += x.amount; S.fees += x.fee || 0; }
        else if (x.type === "refund" || x.type === "payment_refund") { S.refunded -= x.amount; S.fees += x.fee || 0; }
        else if (x.type === "payout") S.payouts.push({ t: x.created * 1000, amount: -x.amount });
        else if (x.type === "stripe_fee") S.fees -= x.amount;
        else S.other += x.net || 0;
      }
      if (!j.has_more || !j.data.length) { S.payouts.sort((a, b) => a.t - b.t); return S; }
      after = j.data[j.data.length - 1].id;
    }
    return { ok: false, why: "zu viele Buchungen bei Stripe für einen Abruf" };
  } catch (e) {
    return { ok: false, why: "Stripe gerade nicht erreichbar" };
  }
}

// Einfaches PDF: Zeilen sind entweder Text { s, bold, size, gap } oder Spalten { c: [..], bold }
function abrPdf(lines) {
  const L = 56, pages = [];
  let c = [], y = 790;
  const width = (s, bold, size) => { let w = 0; for (const ch of String(s)) w += cwid(ch, bold); return (w * size) / 1000; };
  const text = (s, x, size, bold, right) => c.push("0 g BT /" + (bold ? "F2" : "F1") + " " + size + " Tf " + (right ? x - width(s, bold, size) : x).toFixed(2) + " " + y.toFixed(2) + " Td (" + pdfEsc(s) + ") Tj ET");
  const feed = (h) => { y -= h; if (y < 60) { pages.push(c); c = []; y = 790; } };
  for (const l of lines) {
    if (l.c) {
      const x = l.x || [L, 300, 390, 470, 539];
      l.c.forEach((s, i) => text(s, x[i], l.size || 9, l.bold, i > 0));
      feed(l.gap || 13);
    } else {
      const size = l.size || 9.5;
      let cur = "";
      for (const w of String(l.s || "").split(" ")) {
        const t = cur ? cur + " " + w : w;
        if (!cur || width(t, l.bold, size) <= 483) cur = t; else { text(cur, L, size, l.bold); feed(size + 3); cur = w; }
      }
      text(cur, L, size, l.bold);
      feed(l.gap || size + 4);
    }
  }
  pages.push(c);
  return pdfBuild(pages.map((p) => p.join("\n")), null);
}

// Alles, was in einem Monat online eingenommen und erstattet wurde (Beträge in Cent)
async function abrData(env, ym) {
  const kv = env.DATA, list = [];
  let cursor;
  do {
    const r = await kv.list({ prefix: "led:" + ym + ":", cursor, limit: 1000 });
    for (const k of r.keys) { const e = await getJSON(kv, k.name); if (e && e.pay === "online") list.push(e); }
    cursor = r.list_complete ? null : r.cursor;
  } while (cursor);
  list.sort((a, b) => a.t - b.t);
  const T = { n: 0, g7: 0, n7: 0, g19: 0, n19: 0, fee: 0, tip: 0, total: 0 };
  const orders = list.map((e) => {
    const v = vatSplit(e);
    if (!e.storno) T.n++;
    for (const f of ["g7", "n7", "g19", "n19", "fee", "tip", "total"]) T[f] += v[f];
    return { e, v };
  });
  const from = berlinEpoch(ym + "-01", "00:00");
  const to = berlinEpoch(berlinDate(berlinEpoch(ym + "-01", "12:00") + 32 * 86400000).slice(0, 8) + "01", "00:00");
  const R = { total: 0, g7: 0, g19: 0, open: 0 };
  const refunds = [];
  for (const x of (await refundsIn(kv, from - 1, to - 1)).filter((r) => ymOf(r.t) === ym)) {
    const key = x.id && (await kv.get("ledi:" + x.id));
    const orig = key && (await getJSON(kv, key));
    const v = orig && vatSplit(orig);
    let g7 = null, g19 = null;
    if (v && v.total > 0) { g7 = Math.round((x.amount * v.g7) / v.total); g19 = x.amount - g7; R.g7 += g7; R.g19 += g19; }
    else R.open += x.amount;
    R.total += x.amount;
    refunds.push({ ...x, g7, g19 });
  }
  const net = { g7: T.g7 - R.g7, n7: T.n7 - abrNet(R.g7, 7), g19: T.g19 - R.g19, n19: T.n19 - abrNet(R.g19, 19) };
  return { orders, T, R, refunds, net, from, to };
}

// Artikel eines Monats mit Menge und Umsatz (Cent), größter Umsatz zuerst
function abrArticles(orders) {
  const art = {};
  for (const { e } of orders) for (const x of e.items || []) {
    const rate = invRate(x), k = x.name + "|" + rate, a = art[k] || (art[k] = { name: x.name, rate, qty: 0, g: 0 });
    a.qty += x.qty;
    a.g += Math.round(x.unit * 100) * x.qty;
  }
  return Object.values(art).sort((a, b) => b.g - a.g);
}

// Rechnet einen Monat durch und erzeugt PDF, CSV-Dateien und Mailtext. interim = laufender Monat („Zwischenstand“)
async function abrBuild(env, ym, interim) {
  const now = Date.now(), title = interim ? "Zwischenstand" : "Abrechnung";
  const [yy, mm] = ym.split("-");
  const D = await abrData(env, ym), { orders, T, R, refunds, net } = D;
  const st = await stripeMonth(env, D.from, D.to);
  const eu = (c) => abrEur(c) + " €";
  const table = (title, s) => {
    const sum = s.g7 + s.g19, sumN = s.n7 + s.n19;
    return [
      { s: title, bold: true, size: 11, gap: 17 },
      { c: ["Steuersatz", "Netto", "MwSt.", "Brutto", ""], bold: true },
      { c: ["7 % (Speisen, anteilige Zuschläge)", abrEur(s.n7), abrEur(s.g7 - s.n7), abrEur(s.g7), ""] },
      { c: ["19 % (Getränke, anteilige Zuschläge)", abrEur(s.n19), abrEur(s.g19 - s.n19), abrEur(s.g19), ""] },
      { c: ["Summe", abrEur(sumN), abrEur(sum - sumN), abrEur(sum), ""], bold: true, gap: 20 },
    ];
  };
  const refLine = (x) => abrDate(x.t) + "  " + eu(x.amount) + (x.full ? " (vollständig)" : " (teilweise)") + (x.no ? ", Bestellung " + x.no : "") + (x.invNo ? ", Rechnung " + x.invNo : "") + ", Stripe " + x.charge + (x.g7 === null ? " – ursprüngliche Buchung nicht gefunden, nicht auf 7 %/19 % verteilt" : " – davon 7 %: " + eu(x.g7) + ", 19 %: " + eu(x.g19));
  const stripeLines = st.ok
    ? ["Zahlungseingänge laut Stripe: " + eu(st.charged) + (st.charged !== T.total ? " – Abweichung zur Abrechnung: " + eu(st.charged - T.total) + ", bitte prüfen" : " – stimmt mit der Abrechnung überein"),
      "Erstattungen laut Stripe: " + eu(st.refunded),
      "Stripe-Gebühren: " + eu(st.fees) + " (Betriebsausgabe, nicht vom Umsatz abziehen)",
      st.other ? "Sonstige Buchungen bei Stripe: " + eu(st.other) : "",
      "Auszahlungen auf das Bankkonto: " + (st.payouts.length ? eu(st.payouts.reduce((a, p) => a + p.amount, 0)) : "keine in diesem Monat"),
      ...st.payouts.map((p) => "  " + abrDate(p.t) + "  " + eu(p.amount))].filter(Boolean)
    : ["Gebühren und Auszahlungen konnten nicht gelesen werden (" + st.why + "). Bitte im Stripe-Dashboard unter „Berichte“ herunterladen."];
  const notes = "Enthalten sind nur online über Stripe bezahlte Bestellungen, mit dem Datum der Zahlung. Zahlungen vor Ort (bar oder Karte) sind nicht enthalten und müssen vollständig in der Kasse erfasst sein. Liefergebühr und Aufschlag auf den Mindestbestellwert sind anteilig auf 7 % und 19 % verteilt. Erstattungen zählen im Monat der Erstattung. Bitte vom Steuerberater prüfen lassen.";
  const xs = [56, 130, 215, 330, 430, 539];
  const lines = [
    { s: title + " Online-Einnahmen " + mm + "/" + yy, bold: true, size: 16, gap: 24 },
    { s: SELLER.name + " · " + SELLER.owner },
    { s: SELLER.street + ", " + SELLER.city + " · " + SELLER.tax },
    { s: "Erstellt am " + abrDate(now), gap: 24 },
    ...table("Einnahmen (" + T.n + " online bezahlte Bestellungen)", T),
    { s: "darin Liefergebühren: " + eu(T.fee) + " · darin Aufschlag auf den Mindestbestellwert: " + eu(T.tip), gap: 22 },
    { s: "Erstattungen in diesem Monat: " + refunds.length + ", zusammen " + eu(R.total) + (R.open ? " (davon nicht verteilt: " + eu(R.open) + ")" : ""), bold: true, gap: 16 },
    ...refunds.map((x) => ({ s: refLine(x), size: 8.5 })),
    { s: " " },
    ...table("Nach Erstattungen" + (R.open ? " (ohne " + eu(R.open) + " nicht verteilte Erstattungen)" : ""), net),
    { s: "Abgleich mit Stripe", bold: true, size: 11, gap: 17 },
    ...stripeLines.map((s) => ({ s })),
    { s: " " },
    { s: "Einzelne Bestellungen", bold: true, size: 11, gap: 17 },
    { c: ["Datum", "Bestellnr.", "Rechnung", "7 % brutto", "19 % brutto", "Gesamt"], x: xs, bold: true },
    ...orders.map(({ e, v }) => ({ c: [abrDate(e.t), String(e.no || ""), e.invNo || "", abrEur(v.g7), abrEur(v.g19), abrEur(v.total)], x: xs })),
    { s: " " },
    { s: notes, size: 8.5 },
  ];
  const pdf = abrPdf(lines);
  const rows = ["Datum;Uhrzeit;Bestellnr.;Rechnungsnr.;Vorgang;Brutto gesamt;darin Liefergebühr;darin Aufschlag Mindestbestellwert;Brutto 7 %;Netto 7 %;MwSt. 7 %;Brutto 19 %;Netto 19 %;MwSt. 19 %"];
  for (const { e, v } of orders) rows.push([abrDate(e.t), abrTime(e.t), e.no || "", e.invNo || "", e.type, abrEur(v.total), abrEur(v.fee), abrEur(v.tip), abrEur(v.g7), abrEur(v.n7), abrEur(v.v7), abrEur(v.g19), abrEur(v.n19), abrEur(v.v19)].join(";"));
  for (const x of refunds) {
    const part = x.g7 === null ? ["", "", "", "", "", ""] : [-x.g7, -abrNet(x.g7, 7), -(x.g7 - abrNet(x.g7, 7)), -x.g19, -abrNet(x.g19, 19), -(x.g19 - abrNet(x.g19, 19))].map(abrEur);
    rows.push([abrDate(x.t), abrTime(x.t), x.no || "", x.invNo || "", "Erstattung", abrEur(-x.amount), "", "", ...part].join(";"));
  }
  const arts = ["Artikel;MwSt.-Satz;Menge;Umsatz brutto;Netto;MwSt."].concat(abrArticles(orders).map((a) => [a.name, a.rate + " %", a.qty, abrEur(a.g), abrEur(abrNet(a.g, a.rate)), abrEur(a.g - abrNet(a.g, a.rate))].join(";")));
  const files = [
    { kind: "pdf", name: title + "-" + ym + ".pdf", bytes: pdf, type: "application/pdf" },
    { kind: "orders", name: title + "-" + ym + "-Bestellungen.csv", bytes: abrCsv(rows), type: "text/csv; charset=utf-8" },
    { kind: "articles", name: title + "-" + ym + "-Artikel.csv", bytes: abrCsv(arts), type: "text/csv; charset=utf-8" },
  ];
  return { D, st, files, stripeLines, refLine, notes };
}

// Am 1. jedes Monats: Abrechnung des Vormonats an die Geschäftsmail (PDF, 2 CSV-Dateien) und ins Archiv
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
    const [yy, mm] = ym.split("-");
    const { D, files, stripeLines, refLine, notes } = await abrBuild(env, ym, false), { T, R, refunds, net } = D;
    const eu = (c) => abrEur(c) + " €";
    // Ablage im Archiv: eine vorhandene Datei wird nie überschrieben
    let archived = false;
    if (env.ARCHIVE) {
      try {
        for (const f of files) { const key = "abrechnungen/" + yy + "/" + f.name; if (!(await env.ARCHIVE.head(key))) await env.ARCHIVE.put(key, f.bytes, { httpMetadata: { contentType: f.type } }); }
        archived = true;
      } catch (e) { console.log("Abrechnung-Archiv-Fehler", String(e)); }
    }
    const block = (title, s) => title + ": brutto " + eu(s.g7 + s.g19) + "\n  7 %: brutto " + eu(s.g7) + ", netto " + eu(s.n7) + ", MwSt. " + eu(s.g7 - s.n7) + "\n  19 %: brutto " + eu(s.g19) + ", netto " + eu(s.n19) + ", MwSt. " + eu(s.g19 - s.n19);
    const text = "Abrechnung Online-Einnahmen " + mm + "/" + yy + "\n\n" + block("Einnahmen (" + T.n + " online bezahlte Bestellungen)", T)
      + "\n\nErstattungen über Stripe in diesem Monat: " + refunds.length + ", zusammen " + eu(R.total) + (refunds.length ? ":\n" + refunds.map((x) => "  " + refLine(x)).join("\n") : "")
      + "\n\n" + block("Nach Erstattungen" + (R.open ? " (ohne " + eu(R.open) + " nicht verteilte Erstattungen)" : ""), net)
      + "\n\nAbgleich mit Stripe:\n" + stripeLines.join("\n")
      + "\n\nIm Anhang: die Abrechnung als PDF, alle Vorgänge einzeln und alle Artikel (CSV, mit Excel zu öffnen)." + (archived ? " Die Dateien liegen zusätzlich im Archiv." : " ⚠️ Die Ablage im Archiv hat nicht geklappt, bitte diese E-Mail aufbewahren.")
      + "\n\n" + notes;
    let custCsv = "";
    try { if (env.DB) { const Q = await db(env); const cr = await Q.prepare("SELECT id, email, name, phone, street, hnr, plz, city, created, last_seen FROM customers ORDER BY id").all(); const q = (v) => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"'; custCsv = ["Nr.;E-Mail;Name;Telefon;Straße;Nr.;PLZ;Ort;Konto seit;Zuletzt aktiv"].concat((cr.results || []).map((c) => [c.id, c.email, c.name, c.phone, c.street, c.hnr, c.plz, c.city, abrDate(c.created), abrDate(c.last_seen)].map(q).join(";"))).join("\r\n"); } } catch (e) {}
    const attachments = files.map((f) => ({ filename: f.name, content: b64(f.bytes) })).concat(custCsv ? [{ filename: "Sicherung-Kundenkonten-" + ym + ".csv", content: b64(abrCsv([custCsv])) }] : []);
    const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" }, body: JSON.stringify({ from: env.INVOICE_FROM || "Pizza & Baguettehaus am Königspalast <rechnung@pizzeria-koenigspalast.de>", to: [INV_COPY_TO], subject: "Online-Abrechnung " + mm + "/" + yy + ": " + eu(T.total) + " (" + T.n + " Bestellungen)", text, attachments }) });
    if (r.ok && !forceMonth) await kv.put("rep:" + ym, String(now), { expirationTtl: 60 * 86400 });
    await kv.put("repstatus", (r.ok ? "ok " : "fehler-" + r.status + " ") + ym);
    return r.ok;
  } catch (e) {
    console.log("Abrechnung-Fehler", String(e));
    try { await kv.put("repstatus", "ausnahme"); } catch (e2) {}
  }
}

// ---------- Umsatz-Ansicht in der Inhaber-App (nur Online-Einnahmen) ----------
const abrMonthOk = (ym) => typeof ym === "string" && /^20\d\d-(0[1-9]|1[0-2])$/.test(ym) && ym <= berlinDate(Date.now()).slice(0, 7);
const abrKey = (ym, name) => "abrechnungen/" + ym.slice(0, 4) + "/" + name;

export async function revenueView(env, ym) {
  const month = ym || berlinDate(Date.now()).slice(0, 7);
  if (!abrMonthOk(month)) return json({ error: "invalid" }, 400);
  const D = await abrData(env, month), st = await stripeMonth(env, D.from, D.to);
  const days = {};
  for (const { e, v } of D.orders) {
    const d = berlinDate(e.t), x = days[d] || (days[d] = { date: d, n: 0, total: 0 });
    if (!e.storno) x.n++;
    x.total += v.total;
  }
  let archived = false;
  if (env.ARCHIVE) { try { archived = !!(await env.ARCHIVE.head(abrKey(month, "Abrechnung-" + month + ".pdf"))); } catch (e) {} }
  return json({
    ym: month, current: month === berlinDate(Date.now()).slice(0, 7), archived,
    total: D.T, refunds: { ...D.R, list: D.refunds.map((x) => ({ t: x.t, amount: x.amount, no: x.no || "", full: !!x.full })) }, net: D.net,
    days: Object.values(days),
    articles: abrArticles(D.orders).slice(0, 30).map((a) => ({ name: a.name, qty: a.qty, total: a.g })),
    orders: D.orders.map(({ e, v }) => ({ t: e.t, no: e.no || "", invNo: e.invNo || "", type: e.type || "", total: v.total, items: (e.items || []).map((x) => x.qty + "x " + x.name) })).reverse(),
    stripe: st,
  });
}

// Eine Datei zum Herunterladen: abgeschlossene Monate aus dem Archiv (unverändert), sonst frisch erzeugt. Legt nichts ab.
export async function revenueFile(env, ym, kind) {
  const suffix = { pdf: ".pdf", orders: "-Bestellungen.csv", articles: "-Artikel.csv" };
  if (!abrMonthOk(ym) || !Object.hasOwn(suffix, kind)) return json({ error: "invalid" }, 400);
  const interim = ym === berlinDate(Date.now()).slice(0, 7);
  const type = kind === "pdf" ? "application/pdf" : "text/csv; charset=utf-8";
  if (!interim && env.ARCHIVE) {
    const name = "Abrechnung-" + ym + suffix[kind], o = await env.ARCHIVE.get(abrKey(ym, name));
    if (o) return json({ name, type, data: b64(new Uint8Array(await o.arrayBuffer())), archived: true });
  }
  const f = (await abrBuild(env, ym, interim)).files.find((x) => x.kind === kind);
  return json({ name: f.name, type, data: b64(f.bytes), archived: false });
}
