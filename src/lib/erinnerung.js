// Erinnerungen in Telegram: für alle Lieferungen und für Abholungen mit Wunschzeit.
// Teil von src/worker.js. Eigener zweiter Bot (Secret REMIND_BOT_TOKEN) = eigener Chat mit eigenem Klingelton.
// Ohne zweiten Bot, oder wenn jemand ihn noch nicht gestartet hat, kommt die Erinnerung über den Haupt-Bot.
// Geplant wird in D1 (Tabelle "reminders"), damit die Zeitsteuerung nicht ständig alle Bestellungen lesen muss.
import { berlinDate, berlinEpoch, getJSON } from "./basis.js";
import { db } from "./datenbank.js";
import { getOps } from "./laden.js";
import { wishStr } from "./oeffnung.js";
import { tgRecipients } from "./telegram.js";

export const REMIND_MIN = 15;          // Vorlauf in Minuten (bei Lieferung zusätzlich die Fahrzeit)
const PREP_MIN = 35;                   // Zubereitung bei Sofort-Lieferung, wenn keine Wartezeit eingestellt ist
const LATE_MS = 15 * 60000;            // so lange nach der Zielzeit wird noch erinnert, danach nicht mehr

const driveOf = (rec) => Math.max(0, Math.ceil(Number(rec.driveMin) || 0));

// Wann soll das Essen beim Kunden sein bzw. abgeholt werden? null = keine Erinnerung
export async function remindTarget(env, rec) {
  if (!rec || rec.pay === "wa") return null; // WhatsApp-Anfragen sind noch keine festen Bestellungen
  const lief = rec.type === "Lieferung";
  const m = String(rec.time || "").match(/(\d{1,2}):(\d{2})/);
  if (m) return berlinEpoch(rec.date || berlinDate(rec.t), m[1] + ":" + m[2]);
  if (!lief) return null;                // Abholung ohne Wunschzeit: keine Erinnerung
  const ops = await getOps(env);
  const base = rec.paid ? rec.paidAt || Date.now() : rec.t;
  return base + ((ops.wait || PREP_MIN) + driveOf(rec)) * 60000;
}

export async function planReminder(env, rec) {
  try {
    if (!env.DB) return;
    const target = await remindTarget(env, rec);
    if (!target) return;
    const due = target - (REMIND_MIN + (rec.type === "Lieferung" ? driveOf(rec) : 0)) * 60000;
    if (due <= Date.now()) return;       // zu kurzfristig: die Bestellmeldung selbst ist gerade erst gekommen
    const D = await db(env);
    await D.prepare("INSERT OR IGNORE INTO reminders (ref, due, target, sent) VALUES (?, ?, ?, 0)").bind(rec.id, due, target).run();
  } catch (e) { console.log("Erinnerung-Planen-Fehler", String(e)); }
}

function remindText(rec, target) {
  const lief = rec.type === "Lieferung";
  const left = Math.round((target - Date.now()) / 60000);
  const hm = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" }).format(new Date(target));
  const total = typeof rec.amount === "number" ? rec.amount / 100 : (rec.total || 0) + (rec.fee || 0) + (rec.tip || 0);
  const eu = total.toFixed(2).replace(".", ",") + " €";
  return [
    "⏰ ERINNERUNG · " + (lief ? "Lieferung" : "Abholung") + " Nr. " + rec.no + (left > 0 ? " in ca. " + left + " Minuten" : " ist jetzt fällig"),
    rec.time ? "Wunschzeit: " + wishStr(rec) : "Voraussichtliche Ankunft beim Kunden: ca. " + hm + " Uhr",
    lief ? "🛵 Fahrzeit ca. " + driveOf(rec) + " Minuten – rechtzeitig losfahren" : "",
    "",
    rec.name + (rec.phone ? " · " + rec.phone : ""),
    lief ? rec.addr : "",
    ...(rec.lines || []),
    "",
    rec.paid || rec.cashPaid ? "✅ bezahlt (" + eu + ")" : "💶 noch NICHT bezahlt: " + eu,
  ].filter((x, i, a) => x !== "" || a[i - 1] !== "").join("\n").slice(0, 4000);
}

async function send(token, chat, text) {
  try {
    const r = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chat, text }) });
    return r.ok;
  } catch (e) { return false; }
}

// An alle Empfänger; gibt true zurück, wenn mindestens eine Nachricht angekommen ist
async function deliver(env, text) {
  let any = false;
  for (const chat of await tgRecipients(env)) {
    let ok = env.REMIND_BOT_TOKEN ? await send(env.REMIND_BOT_TOKEN, chat, text) : false;
    if (!ok && env.TELEGRAM_BOT_TOKEN) ok = await send(env.TELEGRAM_BOT_TOKEN, chat, text);
    any = any || ok;
  }
  return any;
}

// Cron (alle 2 Minuten): fällige Erinnerungen verschicken
export async function runReminders(env) {
  if (!env.DB) return;
  try {
    const D = await db(env), now = Date.now();
    const due = ((await D.prepare("SELECT ref, target FROM reminders WHERE sent = 0 AND due <= ? ORDER BY due LIMIT 20").bind(now).all()).results) || [];
    for (const j of due) {
      // zuerst reservieren, damit ein parallel laufender Cron nicht doppelt erinnert
      const claim = await D.prepare("UPDATE reminders SET sent = 1 WHERE ref = ? AND sent = 0").bind(j.ref).run();
      if (!(claim && claim.meta && claim.meta.changes)) continue;
      const rec = await getJSON(env.DATA, "o:" + j.ref);
      const done = !rec || rec.status === "f" && rec.type !== "Lieferung" || rec.type === "Lieferung" && (rec.status === "u" || rec.status === "f");
      if (done || now > j.target + LATE_MS) continue;
      if (!(await deliver(env, remindText(rec, j.target)))) await D.prepare("UPDATE reminders SET sent = 0 WHERE ref = ?").bind(j.ref).run();
    }
    await D.prepare("DELETE FROM reminders WHERE target < ?").bind(now - 3 * 86400000).run();
  } catch (e) { console.log("Erinnerung-Cron-Fehler", String(e)); }
}
