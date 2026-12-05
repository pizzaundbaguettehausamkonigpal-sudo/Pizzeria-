// Versand: E-Mail (Resend), Bestellbestätigung, Versand-Warteschlange (Outbox)
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { ORDER_TTL_S, getJSON, putStatus, setJSON } from "./basis.js";
import { db } from "./datenbank.js";
import { wishStr } from "./oeffnung.js";
import { getOps } from "./laden.js";
import { notifyTelegram, tgAll } from "./telegram.js";
import { INV_COPY_TO, b64, hasInvoice, sendInvoice } from "./rechnung.js";

// ---------- Versand-Warteschlange (Outbox in D1) ----------
// Telegram-Meldung an den Laden, Bestellbestätigung und Rechnung werden sofort versucht. Klappt das nicht
// (Telegram/Resend kurz gestört), kommt der Auftrag in die Tabelle "outbox" und wird per Cron wiederholt:
// nach 2, 5, 15, 30, 60, 180, 360, 720 Minuten. Danach "failed" und Warnung an den Laden.
// Jeder Versand ist über Merker in der Bestellung abgesichert (tgDone, confMail, invBiz/invCust), doppelt geht nichts raus.
export const RETRY_MIN = [2, 5, 15, 30, 60, 180, 360, 720];

export const OB_KINDS = { tg: "Telegram-Meldung an den Laden", confirm: "Bestellbestätigung an den Kunden", invoice: "Rechnung" };

export function deliveryDone(env, kind, rec) {
  if (!rec) return true;
  if (kind === "tg") return !!rec.tgDone || !env.TELEGRAM_BOT_TOKEN;
  if (kind === "confirm") return !!rec.confMail || !rec.email || !env.RESEND_API_KEY;
  if (kind === "invoice") return !hasInvoice(rec) || ((!env.RESEND_API_KEY || (!!rec.invBiz && (!rec.invEmail || !!rec.invCust))) && (!env.ARCHIVE || !!rec.invArch));
  return true;
}

export async function deliverOnce(env, kind, rec) {
  if (kind === "tg") { if ((await notifyTelegram(env, rec)) === "ok") { rec.tgDone = true; await setJSON(env.DATA, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S }); } }
  else if (kind === "confirm") await sendConfirm(env, rec);
  else if (kind === "invoice") await sendInvoice(env, rec);
}

// Nach dem ersten Versuch: alles, was noch offen ist, in die Warteschlange
export async function queueOpen(env, id, kinds) {
  try {
    const rec = await getJSON(env.DATA, "o:" + id);
    if (!rec || !env.DB) return [];
    const open = kinds.filter((k) => !deliveryDone(env, k, rec));
    const D = await db(env), now = Date.now();
    for (const k of open) await D.prepare("INSERT INTO outbox (kind, ref, tries, next_at, status, created) VALUES (?, ?, 0, ?, 'open', ?) ON CONFLICT(kind, ref) DO UPDATE SET status = 'open', tries = 0, next_at = excluded.next_at WHERE outbox.status <> 'open'").bind(k, id, now + RETRY_MIN[0] * 60000, now).run();
    return open;
  } catch (e) { console.log("Warteschlange-Fehler", String(e)); return []; }
}

// Cron (alle 2 Minuten): fällige Aufträge erneut versuchen
export async function runOutbox(env) {
  if (!env.DB) return;
  try {
    const D = await db(env), now = Date.now();
    const due = ((await D.prepare("SELECT id, kind, ref, tries FROM outbox WHERE status = 'open' AND next_at <= ? ORDER BY next_at LIMIT 20").bind(now).all()).results) || [];
    for (const j of due) {
      // Auftrag "reservieren", damit ein parallel laufender Cron ihn nicht zusätzlich bearbeitet
      const claim = await D.prepare("UPDATE outbox SET next_at = ? WHERE id = ? AND status = 'open' AND next_at <= ?").bind(now + 5 * 60000, j.id, now).run();
      if (!(claim && claim.meta && claim.meta.changes)) continue;
      let rec = await getJSON(env.DATA, "o:" + j.ref), err = "";
      if (rec && !deliveryDone(env, j.kind, rec)) {
        try { await deliverOnce(env, j.kind, rec); } catch (e) { err = String((e && e.message) || e).slice(0, 200); }
        rec = await getJSON(env.DATA, "o:" + j.ref);
      }
      if (deliveryDone(env, j.kind, rec)) { await D.prepare("UPDATE outbox SET status = 'done', tries = ?, last_err = '' WHERE id = ?").bind(j.tries + 1, j.id).run(); continue; }
      const tries = j.tries + 1;
      if (tries >= RETRY_MIN.length) {
        await D.prepare("UPDATE outbox SET status = 'failed', tries = ?, last_err = ? WHERE id = ?").bind(tries, err || "nicht zugestellt", j.id).run();
        await tgAll(env, "⚠️ " + OB_KINDS[j.kind] + " zu Bestellung Nr. " + ((rec && rec.no) || "?") + " (" + ((rec && rec.name) || "") + ") konnte nach " + tries + " Versuchen nicht verschickt werden." + (j.kind === "invoice" && rec && rec.no ? "\nSpäter erneut versuchen mit „rechnung " + rec.no + "“." : ""));
      } else await D.prepare("UPDATE outbox SET tries = ?, next_at = ?, last_err = ? WHERE id = ?").bind(tries, now + RETRY_MIN[tries] * 60000, err, j.id).run();
    }
  } catch (e) { console.log("Warteschlange-Cron-Fehler", String(e)); }
}

export async function sendMail(env, to, subject, text, filename, pdf) {
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" }, body: JSON.stringify({ from: env.INVOICE_FROM || "Pizza & Baguettehaus am Königspalast <rechnung@pizzeria-koenigspalast.de>", to: [to], reply_to: INV_COPY_TO, subject, text, attachments: pdf ? [{ filename, content: b64(pdf) }] : undefined }) });
  let err = "";
  if (!r.ok) { err = (await r.text()).slice(0, 200); console.log("Rechnungs-Mail fehlgeschlagen", r.status, err); }
  await putStatus(env.DATA, "mailstatus", (r.ok ? "ok " : "fehler-" + r.status + " ") + new Date().toISOString());
  await countMail(env, r.ok, r.status, err);
  return r.ok;
}

// ---------- Mail-Zähler (Grenze des Mail-Dienstes) ----------
// Resend im Tarif Pro: 50.000 Mails pro Monat, keine Tagesgrenze. Pro Bestellung gehen 3–5 Mails raus.
// Gezählt wird in D1 (Tabelle counters, "mail:JJJJ-MM-TT", Tag nach UTC wie bei Resend), damit KV nicht zusätzlich belastet wird.
// Die Monatssumme zählt nach Kalendermonat; der Abrechnungszeitraum bei Resend kann davon abweichen.
// Telegram-Warnung einmal im Monat ab MAIL_WARN Mails und einmal am Tag, wenn Resend Mails wegen einer Grenze ablehnt.
export const MAIL_WARN = 40000, MAIL_MONTH_LIMIT = 50000;
const TIP = "\n\nAbhilfe: Bei resend.com unter „Usage“ Verbrauch und Tarif prüfen. Das macht Abuzer im Resend-Konto.";
const zahl = (n) => Number(n).toLocaleString("de-DE");
const monthSum = async (D, month) => { const r = await D.prepare("SELECT SUM(val) AS s FROM counters WHERE name LIKE ?").bind("mail:" + month + "-%").first(); return Number(r && r.s) || 0; };
export async function countMail(env, ok, status, err) {
  if (!env.DB) return 0;
  try {
    const D = await db(env), day = new Date().toISOString().slice(0, 10), month = day.slice(0, 7);
    if (ok) {
      const r = await D.prepare("INSERT INTO counters (name, val) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET val = val + 1 RETURNING val").bind("mail:" + day).first();
      const m = await monthSum(D, month);
      if (m >= MAIL_WARN) {
        const w = await D.prepare("INSERT OR IGNORE INTO counters (name, val) VALUES (?, 1)").bind("mailwarn:" + month).run();
        if (w && w.meta && w.meta.changes) await tgAll(env, "📧 In diesem Monat sind schon " + zahl(m) + " E-Mails verschickt worden. Im Tarif des Mail-Dienstes sind " + zahl(MAIL_MONTH_LIMIT) + " im Monat enthalten." + TIP);
      }
      return Number(r && r.val) || 0;
    }
    // Ablehnung wegen Kontingent: nur einmal am Tag melden
    if (status === 429 && /quota/i.test(err || "")) {
      const r = await D.prepare("INSERT OR IGNORE INTO counters (name, val) VALUES (?, 1)").bind("mailquota:" + day).run();
      if (r && r.meta && r.meta.changes) await tgAll(env, "⚠️ Der Mail-Dienst lehnt gerade E-Mails ab, weil eine Sendegrenze erreicht ist. Bestellungen kommen weiter an. Bestätigungen und Rechnungen werden automatisch später erneut versucht; fehlende Rechnungen lassen sich mit „rechnung NR“ nachschicken." + TIP);
    }
  } catch (e) { console.log("Mail-Zähler-Fehler", String(e)); }
  return 0;
}

// Mails in diesem Monat (für Status-Anzeigen)
export async function mailsThisMonth(env) {
  if (!env.DB) return null;
  try { return await monthSum(await db(env), new Date().toISOString().slice(0, 7)); } catch (e) { return null; }
}

// Mails heute (für Status-Anzeigen)
export async function mailsToday(env) {
  if (!env.DB) return null;
  try { const D = await db(env); const r = await D.prepare("SELECT val FROM counters WHERE name = ?").bind("mail:" + new Date().toISOString().slice(0, 10)).first(); return Number(r && r.val) || 0; } catch (e) { return null; }
}

// Bestellbestätigung per E-Mail an den Kunden (jede Bestellung): Bestellnummer, Artikel, Betrag, bei Lieferung voraussichtliche Ankunft.
// Bei einer Wunschzeit wird keine andere Uhrzeit genannt.
export async function sendConfirm(env, rec) {
  const kv = env.DATA;
  try {
    if (!env.RESEND_API_KEY || !rec || !rec.email || rec.confMail) return;
    const ops = await getOps(env), prep = ops.wait || 35;
    const eu = (n) => (Number(n) || 0).toFixed(2).replace(".", ",") + " €";
    const lief = rec.type === "Lieferung", wa = rec.pay === "wa";
    const totalN = typeof rec.amount === "number" ? rec.amount / 100 : (rec.total || 0) + (rec.fee || 0) + (rec.tip || 0);
    const wish = String(rec.time || "").trim();
    const hasWish = /\d/.test(wish);
    const wishT = hasWish ? wishStr(rec) : "";
    let when, subj = "";
    if (wa) when = "Das ist eine unverbindliche Anfrage über WhatsApp. Sie gilt erst, wenn wir sie dir in WhatsApp bestätigt haben. Bitte schick dafür die vorbereitete WhatsApp-Nachricht ab.";
    else if (lief && hasWish) { when = "Lieferung zu deiner Wunschzeit: " + wishT + ". Falls das nicht klappt, melden wir uns telefonisch bei dir."; subj = " · Lieferung um " + wishT; }
    else if (lief) {
      const base = rec.paid ? rec.paidAt || Date.now() : rec.t;
      const drive = Math.max(0, Math.ceil(Number(rec.driveMin) || 0));
      const arr = Math.ceil((base + (prep + drive) * 60000) / 300000) * 300000;
      const hm = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" }).format(new Date(arr));
      when = "Voraussichtliche Ankunft: ca. " + hm + " Uhr (ca. " + prep + " Minuten Zubereitung plus ca. " + drive + " Minuten Fahrzeit).";
      subj = " · Lieferung gegen " + hm + " Uhr";
    } else when = hasWish ? "Abholung zu deiner Wunschzeit: " + wishT + "." : (ops.wait ? "Abholung: Deine Bestellung ist in ca. " + ops.wait + " Minuten fertig. Wir schicken dir eine E-Mail, sobald sie bereitliegt." : "Abholung: Wir bereiten deine Bestellung sofort zu. Wir schicken dir eine E-Mail, sobald sie bereitliegt.");
    const pay = wa ? null : rec.paid ? "Bezahlt: online (" + eu(totalN) + ")." : "Bitte bezahle " + eu(totalN) + " bei " + (lief ? "der Lieferung" : "der Abholung") + " bar oder mit Karte.";
    const inv = wa ? null : rec.paid ? (rec.invEmail ? "Deine Rechnung bekommst du in einer eigenen E-Mail." : null) : "Wenn du eine Rechnung brauchst, verlange sie bitte " + (lief ? "beim Fahrer." : "bei uns im Laden.");
    const body = [
      "Hallo " + rec.name + ",", "",
      (wa ? "vielen Dank für deine Anfrage." : "vielen Dank für deine Bestellung!") + " Deine Bestellnummer: " + rec.no, "",
      ...(rec.lines || []),
      rec.fee ? "Liefergebühr – " + eu(rec.fee) : null,
      rec.tip ? "Aufschlag auf den Mindestbestellwert – " + eu(rec.tip) : null,
      "Gesamt: " + eu(totalN), "",
      lief ? "Lieferadresse: " + rec.addr : "Abholung bei uns: Westparkstraße 102, 47803 Krefeld",
      when, pay, inv,
      rec.note ? "Deine Anmerkung: " + rec.note : null,
      "", "Bei Fragen erreichst du uns unter 02151 4546528. Bitte nenne dabei deine Bestellnummer " + rec.no + ".", "", "Pizza & Baguettehaus am Königspalast",
    ].filter((x) => x !== null).join("\n");
    const subject = (wa ? "Deine Anfrage Nr. " : "Bestellbestätigung Nr. ") + rec.no + subj + " – Pizza & Baguettehaus am Königspalast";
    if (await sendMail(env, rec.email, subject, body)) {
      rec.confMail = true;
      await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
    }
  } catch (e) {
    console.log("Bestätigungs-Mail Fehler", String(e));
  }
}
