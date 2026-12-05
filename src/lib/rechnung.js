// Rechnung: PDF (DIN A4), Steuersätze, Versand
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { ORDER_TTL_S, putStatus, setJSON } from "./basis.js";
import { nextSeq } from "./datenbank.js";
import { sendMail } from "./versand.js";
import { archiveInvoice } from "./archiv.js";

// ---------- Rechnung (PDF, DIN A4) und Versand per E-Mail (Resend) ----------
export const SELLER = { name: "Pizza & Baguettehaus am Königspalast", owner: "Inhaberin: Züleyha Kivanc (Einzelunternehmen)", street: "Westparkstraße 102", city: "47803 Krefeld", phone: "Telefon: 02151 4546528", mail: "pizzaundbaguettehausamkonigpal@gmail.com", tax: "Steuernummer: 117/5187/2618" };

export const INV_COPY_TO = "pizzaundbaguettehausamkonigpal@gmail.com";

export const INV_START = 1000; // erste Rechnungsnummer = O-1001

export const HW = { r: [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584], b: [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584] };

export const UMLAUT = { "ä": "a", "ö": "o", "ü": "u", "Ä": "A", "Ö": "O", "Ü": "U", "ß": "b", "é": "e", "è": "e", "á": "a", "à": "a", "ç": "c", "ñ": "n", "ş": "s", "ı": "i", "ğ": "g" };

export function cwid(ch, bold) {
  const t = bold ? HW.b : HW.r;
  const code = ch.charCodeAt(0);
  if (code >= 32 && code <= 126) return t[code - 32];
  if (ch === "€") return 556;
  const m = UMLAUT[ch];
  if (m) return t[m.charCodeAt(0) - 32];
  return 556;
}

export function cp1252(ch) {
  const c = ch.charCodeAt(0);
  if (c < 128 || (c >= 160 && c <= 255)) return c;
  const M = { "€": 128, "„": 132, "“": 147, "”": 148, "’": 146, "‘": 145, "–": 150, "—": 151, "•": 149 };
  return M[ch] || 63;
}

export function pdfEsc(s) {
  let o = "";
  for (const ch of String(s)) {
    const b = cp1252(ch);
    o += b === 92 || b === 40 || b === 41 ? "\\" + String.fromCharCode(b) : b < 32 || b > 126 ? "\\" + b.toString(8).padStart(3, "0") : String.fromCharCode(b);
  }
  return o;
}

export function pdfBuild(pages, logo) {
  const objs = [];
  objs.push("<< /Type /Catalog /Pages 2 0 R >>");
  objs.push("<< /Type /Pages /Kids [" + pages.map((_, i) => (5 + i * 2) + " 0 R").join(" ") + "] /Count " + pages.length + " >>");
  objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  pages.forEach((c, i) => {
    objs.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>" + (logo ? " /XObject << /Im1 " + (5 + pages.length * 2) + " 0 R >>" : "") + " >> /Contents " + (6 + i * 2) + " 0 R >>");
    objs.push("<< /Length " + c.length + " >>\nstream\n" + c + "\nendstream");
  });
  if (logo) objs.push("<< /Type /XObject /Subtype /Image /Width " + logo.w + " /Height " + logo.h + " /ColorSpace /" + logo.cs + " /BitsPerComponent 8 /Filter /DCTDecode /Length " + logo.bin.length + " >>\nstream\n" + logo.bin + "\nendstream");
  let out = "%PDF-1.4\n";
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += (i + 1) + " 0 obj\n" + o + "\nendobj\n"; });
  const xr = out.length;
  out += "xref\n0 " + (objs.length + 1) + "\n0000000000 65535 f \n" + offs.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  out += "trailer\n<< /Size " + (objs.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xr + "\n%%EOF\n";
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 255;
  return bytes;
}

// Steuersatz je Position: gepflegter Wert aus menu.json INFO (vat) hat Vorrang (P1.8).
// Sonst bisherige Regel: Getränke 19 %, Milchgetränke und Speisen 7 % (bitte mit dem Steuerberater bestätigen, siehe docs/LEGAL_REVIEW.md).
export const invRate = (x) => (x.vat === 7 || x.vat === 19 ? x.vat : x.cat === "getraenke" && !/milch/i.test(x.name || "") ? 19 : 7);

export function buildInvoicePdf(rec, logo) {
  const money = (cents) => (cents / 100).toFixed(2).replace(".", ",") + " €";
  const dfmt = (ts) => new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(ts));
  const tfmt = (ts) => new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(ts));
  const pages = [];
  let c = [];
  let y = 0;
  const W = (s, bold, size) => { let w = 0; for (const ch of String(s)) w += cwid(ch, bold); return (w * size) / 1000; };
  const T = (s, x, yy, size, bold, grey, right, arr) => { (arr || c).push((grey ? "0.4 g" : "0 g") + " BT /" + (bold ? "F2" : "F1") + " " + size + " Tf " + (right ? x - W(s, bold, size) : x).toFixed(2) + " " + yy.toFixed(2) + " Td (" + pdfEsc(s) + ") Tj ET"); };
  const Ln = (x1, y1, x2, y2, w) => c.push((w || 0.5) + " w 0.55 G " + x1 + " " + y1 + " m " + x2 + " " + y2 + " l S");
  const Rect = (x, yy, w, h, g) => c.push(g + " g " + x + " " + yy + " " + w + " " + h + " re f");
  const wrap = (s, bold, size, maxW) => {
    const words = String(s).split(/\s+/).filter(Boolean), lines = [];
    let cur = "";
    for (const w of words) { const t = cur ? cur + " " + w : w; if (!cur || W(t, bold, size) <= maxW) cur = t; else { lines.push(cur); cur = w; } }
    if (cur) lines.push(cur);
    return lines.length ? lines : [""];
  };
  const L = 56, R = 539;
  const no = rec.invNo || "O-0000", inDate = rec.invDate || rec.paidAt || rec.t;
  const rows = (rec.items && rec.items.length ? rec.items : [{ name: "Online-Bestellung (Details siehe Zahlungsbeleg)", det: [], qty: 1, unit: (rec.amount || 0) / 100 - (rec.fee || 0), cat: "" }]).map((x) => ({ name: x.name, det: (x.desc && /pfand/i.test(x.desc) ? [x.desc.charAt(0).toUpperCase() + x.desc.slice(1)] : []).concat(x.det || []).concat(x.note ? ["Anmerkung: " + x.note] : []), qty: x.qty, unitC: Math.round(x.unit * 100), rate: invRate(x) }));
  const gross = { 7: 0, 19: 0 };
  rows.forEach((r) => { r.totC = r.unitC * r.qty; gross[r.rate] += r.totC; });
  const base7 = gross[7], base19 = gross[19];
  const addExtra = (label, cents) => {
    if (cents <= 0) return;
    const g = base7 + base19 || 1;
    const a7 = Math.round((cents * base7) / g), a19 = cents - a7;
    if (a7 > 0) rows.push({ name: label + (a19 > 0 ? ", Anteil 7 %" : ""), det: [], qty: 1, unitC: a7, totC: a7, rate: 7 });
    if (a19 > 0) rows.push({ name: label + (a7 > 0 ? ", Anteil 19 %" : ""), det: [], qty: 1, unitC: a19, totC: a19, rate: 19 });
    gross[7] += a7; gross[19] += a19;
  };
  addExtra("Liefergebühr" + (rec.km ? " (" + String(rec.km).replace(".", ",") + " km)" : ""), Math.round((rec.fee || 0) * 100));
  const tipC = Math.round((rec.tip || 0) * 100);
  // Aufschlag auf den Mindestbestellwert wird versteuert. Früher ausgestellte (archivierte) Rechnungen bleiben beim erneuten Senden unverändert.
  const tipFree = !!rec.invArch && !rec.tipTax;
  if (tipC > 0) { if (tipFree) rows.push({ name: "Trinkgeld (Aufrundung)", det: [], qty: 1, unitC: tipC, totC: tipC, rate: 0 }); else addExtra("Aufschlag Mindestbestellwert", tipC); }
  let totalC = gross[7] + gross[19] + (tipFree ? tipC : 0);
  // Stornorechnung: alle Beträge negativ, Bezug auf die ursprüngliche Rechnung
  const sto = rec.stornoOf || null;
  if (sto) { rows.forEach((r) => { r.unitC = -r.unitC; r.totC = -r.totC; }); gross[7] = -gross[7]; gross[19] = -gross[19]; totalC = -totalC; }
  const tipShown = sto ? -tipC : tipC;
  const header = (first) => {
    c = [];
    if (first) {
      const sl = [SELLER.owner, SELLER.street + ", " + SELLER.city, SELLER.phone, "E-Mail: " + SELLER.mail];
      if (logo) { const lh = 44, lw = (logo.w / logo.h) * lh; c.push("q " + lw.toFixed(2) + " 0 0 " + lh + " " + L + " 768 cm /Im1 Do Q"); sl.forEach((s, i) => T(s, L, 755 - i * 11.5, 8.5, false, true)); }
      else { T(SELLER.name, L, 790, 13, true); sl.forEach((s, i) => T(s, L, 775 - i * 12.5, 9, false, true)); }
      T(sto ? "STORNORECHNUNG" : "RECHNUNG", R, 790, sto ? 18 : 22, true, false, true);
      (sto ? [["Stornonummer", no], ["Datum", dfmt(inDate)], ["Storniert Rechnung", sto.no], ["Rechnung vom", dfmt(sto.date)]] : [["Rechnungsnummer", no], ["Rechnungsdatum", dfmt(inDate)], ["Leistungsdatum", dfmt(inDate)], ["Bestellt am", tfmt(rec.t)]]).forEach((p, i) => { T(p[0], 400, 764 - i * 14, 9, false, true); T(p[1], R, 764 - i * 14, 10, true, false, true); });
      T(SELLER.name + " · " + SELLER.street + " · " + SELLER.city, L, 696, 7, false, true);
      let yy = 681;
      T(rec.name || "Kunde", L, yy, 11, true);
      const cAddr = rec.type === "Lieferung" ? rec.addr : rec.billAddr || "";
      if (cAddr) cAddr.split(/\s*,\s*/).filter(Boolean).slice(0, 3).forEach((s) => { yy -= 13; T(s, L, yy, 10); });
      if (rec.invEmail) { yy -= 13; T(rec.invEmail, L, yy, 10); }
      T((sto ? "Stornorechnung " : "Rechnung ") + no, L, 610, 13, true);
      T(sto ? "Hiermit stornieren wir die Rechnung " + sto.no + " vom " + dfmt(sto.date) + " vollständig:" : "Vielen Dank für deine Bestellung. Wir berechnen dir folgende Leistungen:", L, 593, 10);
      y = 575;
    } else {
      T(SELLER.name, L, 800, 10, true);
      T((sto ? "Stornorechnung " : "Rechnung ") + no + " (Fortsetzung)", R, 800, 10, false, true, true);
      y = 770;
    }
    Rect(L, y - 5, R - L, 18, 0.9);
    T("Pos.", L + 4, y, 9, true); T("Bezeichnung", L + 34, y, 9, true); T("Menge", 335, y, 9, true, false, true); T("Einzelpreis", 405, y, 9, true, false, true); T("MwSt.", 452, y, 9, true, false, true); T("Gesamt", R - 4, y, 9, true, false, true);
    y -= 20;
  };
  header(true);
  rows.forEach((r, i) => {
    const nameL = wrap(r.name, false, 9.5, 225), detL = [];
    r.det.forEach((d) => wrap(d, false, 8, 250).forEach((s) => detL.push(s)));
    const h = nameL.length * 12 + detL.length * 10 + 6;
    if (y - h < 100) { pages.push(c); header(false); }
    T(String(i + 1), L + 4, y, 9.5);
    nameL.forEach((s, k) => T(s, L + 34, y - k * 12, 9.5));
    detL.forEach((s, k) => T(s, L + 40, y - nameL.length * 12 - k * 10 + 2, 8, false, true));
    T(String(r.qty), 335, y, 9.5, false, false, true); if (r.rate) { T(money(r.unitC), 405, y, 9.5, false, false, true); T(r.rate + " %", 452, y, 9.5, false, false, true); } else T("nicht umsatzsteuerbar", 452, y, 8, false, true, true); T(money(r.totC), R - 4, y, 9.5, false, false, true);
    y -= h;
    Ln(L, y + 10, R, y + 10, 0.3);
  });
  if (y < 230) { pages.push(c); header(false); }
  y -= 12;
  [7, 19].forEach((rt) => {
    if (!gross[rt]) return;
    const net = Math.round(gross[rt] / (1 + rt / 100)), vat = gross[rt] - net;
    T("Nettobetrag " + rt + " %", 400, y, 9.5, false, false, true); T(money(net), R - 4, y, 9.5, false, false, true); y -= 13;
    T("enthaltene MwSt. " + rt + " %", 400, y, 9.5, false, false, true); T(money(vat), R - 4, y, 9.5, false, false, true); y -= 15;
  });
  if (tipFree && tipC > 0) { T("Trinkgeld (nicht umsatzsteuerbar)", 400, y, 9.5, false, false, true); T(money(tipShown), R - 4, y, 9.5, false, false, true); y -= 15; }
  Ln(330, y + 6, R, y + 6, 0.8);
  y -= 8;
  T(sto ? "Stornobetrag (brutto)" : "Gesamtbetrag (brutto)", 400, y, 11, true, false, true); T(money(totalC), R - 4, y, 11, true, false, true); y -= 18;
  if (!sto) {
    T((rec.paid ? "Bezahlt per Online-Zahlung am " : "Bezahlt vor Ort am ") + dfmt(rec.paidAt || inDate), 400, y, 9.5, false, false, true); T("-" + money(totalC), R - 4, y, 9.5, false, false, true); y -= 14;
    T("Offener Betrag", 400, y, 9.5, true, false, true); T(money(0), R - 4, y, 9.5, true, false, true);
  }
  y -= 30;
  wrap(sto ? "Diese Stornorechnung hebt die Rechnung " + sto.no + " vom " + dfmt(sto.date) + " vollständig auf. Die Beträge enthalten die gesetzliche Mehrwertsteuer." : "Alle Preise sind Endpreise inklusive der gesetzlichen Mehrwertsteuer (MwSt.). Der Rechnungsbetrag wurde bereits bezahlt. Das Leistungsdatum entspricht dem Rechnungsdatum.", false, 8.5, R - L).forEach((s) => { T(s, L, y, 8.5, false, true); y -= 11; });
  pages.push(c);
  pages.forEach((arr, i) => {
    arr.push("0.8 w 0.55 G " + L + " 62 m " + R + " 62 l S");
    T(SELLER.name + " · " + SELLER.owner, L, 50, 7.5, false, true, false, arr);
    T(SELLER.street + ", " + SELLER.city + " · " + SELLER.phone + " · " + SELLER.mail + " · " + SELLER.tax, L, 40, 7.5, false, true, false, arr);
    T("Seite " + (i + 1) + " von " + pages.length, R, 50, 7.5, false, true, true, arr);
  });
  return pdfBuild(pages.map((a) => a.join("\n")), logo);
}

export function b64(bytes) { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); }

// Rechnung nur für online bezahlte Bestellungen: PDF ins Archiv und an die Geschäftsmail, auf Wunsch auch an den Kunden.
// Zahlungen vor Ort bekommen keine neue Rechnung; früher ausgestellte (mit Nummer) können weiter versendet werden.
export const hasInvoice = (rec) => !!rec && rec.pay !== "wa" && !!(rec.paid || (rec.cashPaid && rec.invNo));
export async function sendInvoice(env, rec) {
  const kv = env.DATA;
  try {
    if (!hasInvoice(rec)) return;
    const mailDone = !env.RESEND_API_KEY || (rec.invBiz && (!rec.invEmail || rec.invCust));
    const archDone = !env.ARCHIVE || !!rec.invArch;
    if (mailDone && archDone) return;
    if (!rec.invNo) {
      const n = await nextSeq(env, "invseq", INV_START);
      rec.invNo = "O-" + n;
      rec.tipTax = true;
      rec.invDate = rec.paidAt || Date.now();
      await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
    }
    const pdf = buildInvoicePdf(rec, await loadLogo(env)), fn = "Rechnung-" + rec.invNo + ".pdf";
    const total = ((typeof rec.amount === "number" ? rec.amount : Math.round(((rec.total || 0) + (rec.fee || 0) + (rec.tip || 0)) * 100)) / 100).toFixed(2).replace(".", ",") + " €";
    // Archiv zuerst (P1.9): die Rechnung liegt dann sicher in R2, auch wenn der Mailversand gerade gestört ist
    if (!archDone) { const key = await archiveInvoice(env, rec, pdf, rec.invNo, rec.invDate || rec.paidAt || Date.now(), {}); if (key) { rec.invArch = key; await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S }); } }
    if (!env.RESEND_API_KEY) { await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S }); return; }
    if (!rec.invBiz) {
      const body = (rec.paid ? "Neue bezahlte Online-Bestellung" : "Bestellung mit Zahlung vor Ort, als bezahlt markiert") + (rec.no ? " (Bestellnummer " + rec.no + ")" : "") + ". Die Rechnung " + rec.invNo + " liegt als PDF an.\n\nKunde: " + rec.name + (rec.phone ? "\nTelefon: " + rec.phone : "") + "\nArt: " + rec.type + (rec.addr ? " (" + rec.addr + ")" : "") + "\nBetrag: " + total + "\n\nBitte diese E-Mail als Buchhaltungsbeleg aufbewahren.";
      if (await sendMail(env, INV_COPY_TO, "Rechnung " + rec.invNo + ": " + (rec.paid ? "Online-Bestellung" : "Zahlung vor Ort") + (rec.no ? " Nr. " + rec.no : "") + " von " + rec.name + " (" + total + ")", body, fn, pdf)) rec.invBiz = true;
    }
    if (rec.invEmail && !rec.invCust) {
      const body = "Hallo " + rec.name + ",\n\nvielen Dank für deine Bestellung beim Pizza & Baguettehaus am Königspalast. Im Anhang findest du deine Rechnung " + rec.invNo + " über " + total + ".\n\nBei Fragen erreichst du uns telefonisch unter 02151 4546528 oder per Antwort auf diese E-Mail.\n\nGuten Appetit!\nPizza & Baguettehaus am Königspalast";
      if (await sendMail(env, rec.invEmail, "Deine Rechnung " + rec.invNo + " – Pizza & Baguettehaus am Königspalast", body, fn, pdf)) rec.invCust = true;
    }
    await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
    await putStatus(kv, "invstatus", rec.invBiz && (!rec.invEmail || rec.invCust) ? "ok" : "fehler");
  } catch (e) {
    try { await kv.put("invstatus", "ausnahme"); } catch (e2) {}
  }
}

// ---------- Logo für die Rechnung (public/logo-rechnung.jpg) ----------
export async function loadLogo(env) {
  try {
    const r = await env.ASSETS.fetch(new URL("/logo-rechnung.jpg", "https://pizzeria-koenigspalast.de"));
    if (!r.ok) return null;
    const u = new Uint8Array(await r.arrayBuffer());
    let i = 2;
    while (i + 9 < u.length) {
      if (u[i] !== 0xff) return null;
      const m = u[i + 1], len = (u[i + 2] << 8) | u[i + 3];
      if (m >= 0xc0 && m <= 0xc2) {
        const h = (u[i + 5] << 8) | u[i + 6], w = (u[i + 7] << 8) | u[i + 8], comps = u[i + 9];
        let bin = "";
        for (let k = 0; k < u.length; k += 0x8000) bin += String.fromCharCode.apply(null, u.subarray(k, k + 0x8000));
        return { w, h, cs: comps === 1 ? "DeviceGray" : comps === 4 ? "DeviceCMYK" : "DeviceRGB", bin };
      }
      i += 2 + len;
    }
  } catch (e) {}
  return null;
}
