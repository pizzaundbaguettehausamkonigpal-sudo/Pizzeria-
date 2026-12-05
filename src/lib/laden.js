// Steuerung im Laden: Wartezeit, Lieferung pausieren, Ausverkauft, Bestellstatus-Knöpfe
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { ORDER_TTL_S, getJSON, setJSON } from "./basis.js";
import { sendMail } from "./versand.js";
import { tgApi } from "./telegram.js";
import { loadMenu } from "./karte.js";

// ---------- Steuerung im Laden per Telegram: Wartezeit, Lieferung pausieren, Ausverkauft ----------
export async function getOps(env) { return (await getJSON(env.DATA, "ops")) || {}; }

export const SPECIAL_OUT = { __p28: "großer Pizzateig (28 cm)", __p24: "kleiner Pizzateig (24 cm)", __bag: "Baguettes" };

export const outLabel = (t) => SPECIAL_OUT[t] || t;

// Zutaten, die auf der Karte unterschiedlich geschrieben stehen
const ZUTAT_FORMEN = [
  [/^(gekochte[sn]? )?ei(er)?$/, /(?<!\p{L})ei(er)?(?!\p{L})/u],
  [/^(frische )?tomaten?$/, /(?<!\p{L})tomate/u],
  [/^zwiebeln?$/, /(?<!\p{L})zwiebel/u],
  [/^champignons?$/, /(?<!\p{L})champignon/u],
  [/^(chicken|hähnchen(fleisch|brust)?)$/, /(?<!\p{L})(chicken|hähnchen)/u],
];
function zutatMuster(menu, term) {
  const form = ZUTAT_FORMEN.find(([t]) => t.test(term));
  if (form) return form[1];
  const top = ((menu && menu.TOPS) || []).some((x) => x[0].toLowerCase() === term);
  return top ? new RegExp("(?<!\\p{L})" + term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "u") : null;
}
// Trifft „ausverkauft: term“ auf diesen Text zu? Zutaten nach Wortanfang, alles andere wie bisher als Teil des Textes
function outTreffer(menu, term, text) {
  const re = zutatMuster(menu, term), s = String(text || "").toLowerCase();
  return re ? re.test(s) : s.includes(term);
}
// Gericht gesperrt? Bei Zutaten zählt auch die Zutatenliste (Beschreibung), sonst nur der Name
const dishOut = (menu, out, it) => out.some((t) => outTreffer(menu, t, it[0]) || (!!zutatMuster(menu, t) && outTreffer(menu, t, it[1])));
const dishName = (C, it) => (C.prefix && !it[0].startsWith(C.prefix.trim()) ? C.prefix + it[0] : it[0]);

// Alle wegen ausverkaufter Zutaten oder Gerichte gesperrten Gerichte und Extra-Zutaten (Teig und „alle Baguettes“ prüft soldOutHit)
export function outList(menu, out) {
  const dishes = [], hidden = Array.isArray(menu.HIDDEN) ? menu.HIDDEN : [];
  if (!out || !out.length) return { dishes, tops: [] };
  for (const [c, C] of Object.entries(menu.MENU)) C.items.forEach((it, i) => { if (!hidden.includes(c + "|" + i) && dishOut(menu, out, it)) dishes.push({ key: c + "|" + i, name: dishName(C, it) }); });
  return { dishes, tops: menu.TOPS.map((t) => t[0]).filter((n) => out.some((t) => outTreffer(menu, t, n))) };
}

export function soldOutHit(menu, cart, out) {
  if (!Array.isArray(cart)) return "";
  const hidden = Array.isArray(menu.HIDDEN) ? menu.HIDDEN : [];
  for (const l of cart) { const [c, i] = String((l && l.key) || "").split("|"); if (hidden.includes(c + "|" + i)) { const it = menu.MENU[c] && menu.MENU[c].items[Number(i)]; return (it && it[0]) || "Gericht"; } }
  if (!out || !out.length) return "";
  for (const l of cart) {
    const [c, i] = String((l && l.key) || "").split("|");
    const it = menu.MENU[c] && menu.MENU[c].items[Number(i)];
    if (it && dishOut(menu, out, it)) return it[0];
    const sz = String((l && l.key) || "").split("|")[2];
    if (c === "pizza" && ((out.includes("__p24") && sz === "0") || (out.includes("__p28") && sz === "1"))) return "Pizza " + (sz === "0" ? "24" : "28") + " cm (Teig ausverkauft)";
    if (c === "baguette" && out.includes("__bag")) return "Baguette";
    const tops = l && l.sel && Array.isArray(l.sel.tops) ? l.sel.tops : [];
    for (const tp of tops) if (out.some((t) => outTreffer(menu, t, tp))) return tp;
  }
  return "";
}

export async function opsCommand(env, raw) {
  const kv = env.DATA;
  const ops = await getOps(env);
  const save = () => setJSON(kv, "ops", ops);
  const t = raw.replace(/\s+/g, " ").trim();
  const status = () => "Aktueller Stand:\n⏱ Wartezeit: " + (ops.wait ? ops.wait + " Minuten" : "normal") + "\n🛵 Lieferung: " + (ops.delOff ? "PAUSIERT" : "an") + "\n⛔ Ausverkauft: " + ((ops.out || []).map(outLabel).join(", ") || "nichts");
  if (/^(hilfe|befehle|\/start|\/help)$/.test(t)) return "Am einfachsten: „/start“ schreiben oder unten auf „🏠 Menü“ tippen – dann geht alles per Knopf.\n\nOder per Nachricht:\n• „wartezeit 45“ – Zubereitungszeit auf 45 Minuten setzen (gilt für Lieferzeit-Mails)\n• „wartezeit normal“ – zurück auf normal\n• „lieferung aus“ / „lieferung an“ – Lieferung pausieren oder wieder an\n• „sucuk aus“ – alles mit Sucuk ausverkauft\n• „sucuk an“ – wieder verfügbar\n• „alles an“ – nichts mehr ausverkauft\n• „12 bar“ / „12 karte“ – Vor-Ort-Bestellung 12 als bar bzw. mit Karte bezahlt markieren (oder Knopf unter der Bestellung)\n• „12 bezahlt“ – als bezahlt markieren, ohne Zahlart\n• „rechnung 12“ – Rechnung zu Nr. 12 erneut verschicken\n• „storno 12“ – Rechnung zu Nr. 12 stornieren (nur Inhaber, mit Rückfrage)\n• „archiv“ – wie viele Rechnungen im Archiv liegen\n• „status“ – aktueller Stand\n• „check“ – alle Funktionen der Website jetzt prüfen\n• „/start“ – Hauptmenü mit Knöpfen\n• „zugänge“ – alle Dienste und Zugänge (nur Inhaber)\n• „id“ – eigene Chat-ID anzeigen\n• „frage …“ – Claude etwas zur Website fragen, z. B. „frage Wie ändere ich einen Preis?“ (nur Inhaber-Chat)";
  if (t === "status") return status();
  let m = t.match(/^warte?zeit:? (\d{1,3})(?: ?min(?:uten)?)?$/);
  if (m) { const n = Number(m[1]); if (n < 10 || n > 180) return "Bitte eine Wartezeit zwischen 10 und 180 Minuten angeben."; ops.wait = n; await save(); return "⏱ Wartezeit ist jetzt " + n + " Minuten. Kunden sehen das auf der Website und in der Lieferzeit-Mail."; }
  if (/^warte?zeit:? (normal|aus|0|zurück|standard)$/.test(t)) { delete ops.wait; await save(); return "⏱ Wartezeit ist wieder normal."; }
  if (/^lieferung (aus|stopp|stop|pause|pausieren)$/.test(t)) { ops.delOff = true; await save(); return "🛵 Lieferung ist pausiert. Kunden können nur noch abholen (oder für einen anderen Tag vorbestellen). Mit „lieferung an“ wieder einschalten."; }
  if (/^lieferung (an|ein|wieder an)$/.test(t)) { ops.delOff = false; await save(); return "🛵 Lieferung ist wieder an."; }
  if (/^alles (an|wieder da|da|verfügbar)$/.test(t)) { ops.out = []; await save(); return "✅ Nichts mehr ausverkauft."; }
  m = t.match(/^(.{3,30}?) (aus|ausverkauft|alle|leer)$/);
  if (m) {
    const term = m[1].replace(/^(die|der|das) /, "");
    let menu = null;
    try { menu = await loadMenu(env); } catch (e) {}
    const names = [];
    if (menu) { const hit = outList(menu, [term]); names.push(...hit.dishes.map((d) => d.name), ...hit.tops.map((n) => n + " (Zutat)")); }
    if (menu && !names.length) return "❓ Nichts auf der Karte passt zu „" + term + "“. Bitte so schreiben, wie es auf der Karte steht, z. B. „sucuk aus“.";
    ops.out = [...new Set([...(ops.out || []), term])].slice(0, 30);
    await save();
    return "⛔ Ausverkauft: " + term + "\nBetrifft: " + names.slice(0, 30).join(", ") + (names.length > 30 ? " …" : "") + "\nMit „" + term + " an“ wieder verfügbar.";
  }
  m = t.match(/^(.{3,30}?) (an|wieder da|da|verfügbar)$/);
  if (m) { const term = m[1].replace(/^(die|der|das) /, ""); const before = (ops.out || []).length; ops.out = (ops.out || []).filter((x) => x !== term); await save(); return ops.out.length < before ? "✅ " + term + " ist wieder verfügbar." : "ℹ️ „" + term + "“ war nicht als ausverkauft markiert.\n" + status(); }
  return null;
}

// ---------- Bestellstatus (Knöpfe unter der Telegram-Nachricht) ----------
export const ST_NAME = { a: "Angenommen", f: "Fertig", u: "Unterwegs" };

export async function setOrderStatus(env, no, st, chat) {
  const kv = env.DATA;
  const reply = (t) => tgApi(env, "sendMessage", { chat_id: chat, text: t });
  const id = await kv.get("on:" + no);
  const rec = id && (await getJSON(kv, "o:" + id));
  if (!rec || !ST_NAME[st]) return reply("❓ Bestellung Nr. " + no + " wurde nicht gefunden.");
  if (rec.status === st) return reply("ℹ️ Nr. " + no + " steht schon auf „" + ST_NAME[st] + "“.");
  rec.status = st;
  rec.statusAt = Date.now();
  await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
  let mailed = false;
  const lief = rec.type === "Lieferung";
  if (env.RESEND_API_KEY && rec.email && ((st === "f" && !lief) || (st === "u" && lief))) {
    const subj = st === "f" ? "Deine Bestellung Nr. " + rec.no + " ist fertig zur Abholung 🍕" : "Deine Bestellung Nr. " + rec.no + " ist unterwegs 🛵";
    const txt = "Hallo " + rec.name + ",\n\n" + (st === "f" ? "deine Bestellung Nr. " + rec.no + " ist fertig. Du kannst sie jetzt bei uns abholen: Westparkstraße 102, 47803 Krefeld." : "deine Bestellung Nr. " + rec.no + " ist jetzt unterwegs zu dir (" + rec.addr + "). Bis gleich!") + (rec.paid || rec.cashPaid ? "" : "\nBitte halte den Betrag bereit (bar oder Karte).") + "\n\nPizza & Baguettehaus am Königspalast · 02151 4546528";
    mailed = await sendMail(env, rec.email, subj, txt);
  }
  return reply((st === "a" ? "✅" : st === "f" ? "🍕" : "🛵") + " Nr. " + no + " (" + rec.name + "): " + ST_NAME[st] + "." + (mailed ? " Kunde per E-Mail informiert." : " Kunde sieht den Stand auf der Website."));
}
