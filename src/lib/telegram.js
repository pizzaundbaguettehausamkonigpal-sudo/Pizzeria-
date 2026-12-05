// Telegram-Bot: Nachrichten, Hauptmenü, Befehle, Webhook, bezahlt/Rechnung
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { GUELTIG_MS, ORDER_TTL_S, getJSON, json, putStatus, setJSON } from "./basis.js";
import { deliveryDone, queueOpen } from "./versand.js";
import { wishStr } from "./oeffnung.js";
import { getOps, opsCommand, outLabel, setOrderStatus } from "./laden.js";
import { askClaude, claudeFix, demoError, fixMarkup, prDecision } from "./claude.js";
import { sendInvoice } from "./rechnung.js";
import { archiveInfo, stornoAsk, stornoDo } from "./archiv.js";
import { selfCheck } from "./selbsttest.js";
import { PAY_METHODS, addLedger, setLedgerMethod } from "./umsatz.js";
import { loadMenu } from "./karte.js";

// Telegram-Nachricht an den Laden bei jeder bezahlten Bestellung.
// Aktiv nur, wenn TELEGRAM_BOT_TOKEN und TELEGRAM_CHAT_ID gesetzt sind. Fehler dürfen die Bestellung nie stören.
export async function notifyTelegram(env, rec) {
  try {
    if (!env.TELEGRAM_BOT_TOKEN) { await env.DATA.put("tgstatus", "kein-token"); return "kein-token"; }
    // Chat-ID: fest per Secret gesetzt oder automatisch aus der ersten Nachricht an den Bot ermittelt (und gemerkt)
    let chat = env.TELEGRAM_CHAT_ID || (await env.DATA.get("tgchat"));
    if (!chat) {
      const u = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/getUpdates");
      if (!u.ok) { await env.DATA.put("tgstatus", "getupdates-" + u.status); return "fehler"; }
      const uj = await u.json().catch(() => ({}));
      const first = ((uj && uj.result) || []).find((x) => x.message && x.message.chat && x.message.chat.type === "private");
      if (!first) { await env.DATA.put("tgstatus", "keine-nachricht-am-bot"); return "keine-nachricht"; }
      chat = String(first.message.chat.id);
      await env.DATA.put("tgchat", chat);
    }
    const eurS = (n) => (Number(n) || 0).toFixed(2).replace(".", ",") + " €";
    const total = typeof rec.amount === "number" ? rec.amount / 100 : (rec.total || 0) + (rec.fee || 0) + (rec.tip || 0);
    const text = [
      (rec.paid ? "🍕 Neue bezahlte Bestellung" : "🍕 Neue Bestellung: Zahlung vor Ort (noch NICHT bezahlt)") + (rec.no ? " · Nr. " + rec.no : ""),
      "",
      "Name: " + rec.name,
      rec.type === "Lieferung" ? "Lieferung an: " + rec.addr + (rec.km ? " (" + rec.km + " km)" : "") : "Abholung",
      rec.time ? (rec.date ? "📅 VORBESTELLUNG für " : "⏰ Wunschzeit: ") + wishStr(rec) : "",
      rec.phone ? "Telefon: " + rec.phone : "",
      rec.email ? "E-Mail: " + rec.email : "",
      "",
      ...(rec.lines || []),
      rec.tip ? "Trinkgeld (Aufrundung auf Mindestbestellwert): " + eurS(rec.tip) : "",
      rec.loyal ? "🎁 Treue-Rabatt (10. Bestellung): −" + eurS(rec.loyal) + " (schon abgezogen)" : "",
      rec.note ? "\nAnmerkung: " + rec.note : "",
      "",
      (rec.paid ? "Gesamt bezahlt: " : "Zu zahlen bei Abholung/Lieferung (bar oder Karte): ") + eurS(total) + (rec.fee ? " (inkl. " + eurS(rec.fee) + " Liefergebühr)" : ""),
      !rec.paid && rec.no ? "\n💶 Sobald bezahlt ist, unten auf „Bar bezahlt“ oder „Karte bezahlt“ tippen (oder „" + rec.no + " bezahlt“ schreiben). Erst dann zählt die Bestellung zum Umsatz." + (rec.invEmail ? " Die angeforderte Rechnung geht dann an den Kunden." : "") : "",
    ].filter((x, i, a) => x !== "" || (a[i - 1] !== "" && i > 0)).join("\n").slice(0, 4000);
    // Mehrere Empfänger: TELEGRAM_CHAT_ID darf eine Liste sein (Komma getrennt)
    const ids = String(chat).split(/[\s,;]+/).filter(Boolean);
    let okN = 0, lastErr = 0;
    for (const cid of ids) {
      const r = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: cid, text, reply_markup: rec.no ? { inline_keyboard: [[{ text: "✅ Angenommen", callback_data: "st:" + rec.no + ":a" }, { text: "🍕 Fertig", callback_data: "st:" + rec.no + ":f" }].concat(rec.type === "Lieferung" ? [{ text: "🛵 Unterwegs", callback_data: "st:" + rec.no + ":u" }] : [])].concat(!rec.paid && rec.pay === "vorort" ? [[{ text: "💶 Bar bezahlt", callback_data: "pay:" + rec.no + ":bar" }, { text: "💳 Karte bezahlt", callback_data: "pay:" + rec.no + ":karte" }]] : []) } : undefined }),
      });
      if (r.ok) okN++; else lastErr = r.status;
    }
    await putStatus(env.DATA, "tgstatus", okN ? "ok" + (ids.length > 1 ? " (" + okN + "/" + ids.length + ")" : "") : "fehler-" + lastErr);
    return okN ? "ok" : "fehler";
  } catch (e) {
    try { await env.DATA.put("tgstatus", "ausnahme"); } catch (e2) {}
    return "fehler";
  }
}

export async function tgAll(env, text) {
  try { if (env.TELEGRAM_BOT_TOKEN) for (const cid of await tgRecipients(env)) await tgApi(env, "sendMessage", { chat_id: cid, text }); } catch (e) {}
}

export async function tgApi(env, method, body) {
  // Aufruf aus der App (src/lib/app.js): Die Antwort geht an die App statt an Telegram
  if (env.APP_REPLIES && body && body.chat_id === "app") { env.APP_REPLIES.push(String(body.text || "")); return { ok: true, result: {} }; }
  try {
    const r = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/" + method, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
    return await r.json().catch(() => ({ ok: false }));
  } catch (e) { return { ok: false }; }
}

export async function tgRecipients(env) {
  const raw = env.TELEGRAM_CHAT_ID || (await env.DATA.get("tgchat")) || "";
  return String(raw).split(/[\s,;]+/).filter(Boolean);
}

// ---------- Zugänge: /start im Inhaber-Chat zeigt alle Dienste. Absichtlich OHNE Passwörter (die gehören in einen Passwort-Manager). ----------
export const ACCESS = [
  { k: "gmail", i: "📧", n: "Gmail", f: "Geschäftsmail – Schlüssel zu allen anderen Diensten", u: "https://mail.google.com", login: "pizzaundbaguettehausamkonigpal@gmail.com", way: "E-Mail + Passwort (Passwort-Manager)", role: "Inhaberin", note: "Fast alle Dienste melden sich mit „Mit Google anmelden“ über dieses Konto an. Unbedingt Zwei-Faktor-Anmeldung einschalten." },
  { k: "cf", i: "☁️", n: "Cloudflare", f: "Website, Domain-Einträge (DNS), Kundendatenbank, alle geheimen Schlüssel", u: "https://dash.cloudflare.com", login: "pizzaundbaguettehausamkonigpal@gmail.com", way: "„Mit Google anmelden“, dann das Konto von Abuzer wählen (nicht das eigene Geschäftskonto)", role: "Zugriff auf das Konto von Abuzer, in dem die Website läuft", note: "Website = Worker „pizzeria“. Schlüssel und PINs: Workers & Pages → pizzeria → Settings → Variables and secrets. Kunden: D1 „pizzeria-kunden“. Tarif: Workers Paid." },
  { k: "gh", i: "🐙", n: "GitHub", f: "Quellcode – jede Änderung geht automatisch online", u: "https://github.com/pizzaundbaguettehausamkonigpal-sudo/Pizzeria-", login: "pizzaundbaguettehausamkonigpal-sudo", way: "„Continue with Google“ (Geschäftsmail)", role: "Eigentümer des Repositorys", note: "Commits auf „main“ werden von Cloudflare in ca. 1 Minute veröffentlicht. Vorschläge von Claude kommen als Pull Request." },
  { k: "stripe", i: "💳", n: "Stripe", f: "Online-Bezahlung, Auszahlungen, Rückerstattungen", u: "https://dashboard.stripe.com", login: "pizzaundbaguettehausamkonigpal@gmail.com", way: "E-Mail + Passwort (Passwort-Manager)", role: "Inhaberin (Züleyha Kivanc)", note: "Rückerstattungen: Zahlungen → Zahlung öffnen → Erstatten. Stripe behält dabei seine Gebühr." },
  { k: "gcp", i: "🗺️", n: "Google Cloud", f: "Lieferkosten, Adressprüfung, Google-Bewertung", u: "https://console.cloud.google.com/?project=exemplary-proxy-515811-t3", login: "pizzaundbaguettehausamkonigpal@gmail.com", way: "Google-Konto (Geschäftsmail)", role: "Inhaber + Abrechnungskonto-Administrator", note: "Projekt „pizzeria-koenigspalast“. Abrechnung über das Konto „Pizzeria Königspalast“ (Lastschrift). Budget-Warnung per E-Mail ab 5 € im Monat (Budget 10 €). Ohne aktive Abrechnung keine Lieferkosten-Berechnung." },
  { k: "resend", i: "✉️", n: "Resend", f: "E-Mail-Versand: Bestätigungen, Rechnungen, Warnungen", u: "https://resend.com/login", login: "Resend-Konto von Abuzer", way: "resend.com (Anmeldung durch Abuzer)", role: "Kontoinhaber: Abuzer", note: "Tarif Pro: 50.000 Mails im Monat, keine Tagesgrenze. Verschickt von @pizzeria-koenigspalast.de. Die DNS-Einträge dafür (in Cloudflare) nicht löschen." },
  { k: "ionos", i: "🌐", n: "IONOS", f: "Domain pizzeria-koenigspalast.de (jährlich bezahlen!)", u: "https://login.ionos.de", login: "IONOS-Kundennummer bzw. hinterlegte E-Mail", way: "Kundennummer/E-Mail + Passwort (Passwort-Manager)", role: "Vertragsinhaber", note: "Läuft die Zahlung aus, ist die Website offline. Rechnungs-E-Mail auf die Geschäftsmail stellen. Die DNS-Einträge werden in Cloudflare verwaltet; bei IONOS liegen Domain-Vertrag und Postfach. Nameserver nicht ändern." },
  { k: "web", i: "🍕", n: "Website-Inhaberbereich", f: "Öffnen/Schließen, Preise, Bestellungen", u: "https://pizzeria-koenigspalast.de", login: "Inhaber-PIN (Mitarbeiter: Mitarbeiter-PIN)", way: "Ganz unten auf der Website „Inhaber“ antippen", role: "Inhaber", note: "PINs ändern: Cloudflare → pizzeria → Variables and secrets → OWNER_PIN / STAFF_PIN." },
  { k: "tg", i: "🤖", n: "Telegram-Bot", f: "Bestellungen aufs Handy, Befehle wie „status“", u: "https://t.me/BotFather", login: "Telegram-Konto, das den Bot angelegt hat", way: "Telegram-App → @BotFather", role: "Bot-Besitzer", note: "Befehle: „hilfe“. Neuer Bot-Schlüssel: @BotFather → /revoke, dann in Cloudflare TELEGRAM_BOT_TOKEN ersetzen." },
  { k: "claude", i: "🧠", n: "Claude", f: "Automatische Fehlerbehebung per Telegram-Button", u: "https://claude.ai/code/routines", login: "Claude-Konto von Abuzer", way: "claude.ai", role: "Besitzer der Aufgabe „Website-Fehler beheben“", note: "Startlink und Schlüssel stehen in Cloudflare als CLAUDE_FIX_URL / CLAUDE_FIX_TOKEN." },
];

// Inhaber-Chats: erste Empfänger-ID plus TELEGRAM_OWNER_IDS (Komma-Liste in Cloudflare)
export function ownerIds(env, ids) {
  const extra = String(env.TELEGRAM_OWNER_IDS || "").split(/[\s,;]+/).filter(Boolean);
  return [...new Set([String((ids && ids[0]) || ""), ...extra].filter(Boolean))];
}

export function lockedText(chat) {
  return "🔒 Diese Funktion (Zugänge, Fragen an Claude) ist nur für Inhaber freigeschaltet.\n\nDeine Chat-ID: " + chat + "\n\nZum Freischalten diese Nummer in Cloudflare bei TELEGRAM_OWNER_IDS eintragen (Workers & Pages → pizzeria → Settings → Variables and secrets).";
}

// ---------- Hauptmenü (/start) mit Knöpfen ----------
export const ASK_PROMPT = "🧠 Schreib jetzt deine Frage an Claude";

export const BACK = [{ text: "🏠 Hauptmenü", callback_data: "m:home" }];

export async function tgShow(env, chat, msgId, text, kb) {
  if (msgId) { const r = await tgApi(env, "editMessageText", { chat_id: chat, message_id: msgId, text, reply_markup: kb, disable_web_page_preview: true }); if (r && (r.ok || /not modified/i.test(String(r.description || "")))) return r; }
  return tgApi(env, "sendMessage", { chat_id: chat, text, reply_markup: kb, disable_web_page_preview: true });
}

export async function shopText(env) {
  const ops = await getOps(env), st = await getJSON(env.DATA, "status"), now = Date.now();
  const ov = st && st.state && st.expires > now ? st.state : "";
  const bis = ov ? " (bis " + new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", weekday: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(st.expires)) + ")" : "";
  return { ops, ov, text: "🏪 Laden: " + (ov === "open" ? "von Hand GEÖFFNET" + bis : ov === "closed" ? "von Hand GESCHLOSSEN" + bis : "automatisch (normale Zeiten + Eventtage)") + "\n🛵 Lieferung: " + (ops.delOff ? "PAUSIERT" : "an") + "\n⏱ Wartezeit: " + (ops.wait ? ops.wait + " Minuten" : "normal") + "\n⛔ Ausverkauft: " + ((ops.out || []).map(outLabel).join(", ") || "nichts") };
}

export async function mainMenu(env, chat, isOwn, msgId) {
  const s = await shopText(env);
  const kb = [
    [{ text: "🏪 Laden & Lieferung", callback_data: "m:shop" }],
    [{ text: "🥫 Ausverkauft / wieder da", callback_data: "m:out" }, { text: "⏱ Wartezeit", callback_data: "m:wait" }],
    [{ text: "🧾 Bestellungen & Rechnungen", callback_data: "m:ord" }, { text: "🔍 Website prüfen", callback_data: "m:chk" }],
  ];
  if (isOwn) kb.push([{ text: "🧠 Claude fragen", callback_data: "m:ask" }, { text: "🔐 Zugangsdaten", callback_data: "m:acc" }]);
  kb.push([{ text: "❓ Alle Befehle", callback_data: "m:help" }]);
  if (!msgId && !(await env.DATA.get("kb:" + chat))) {
    await tgApi(env, "sendMessage", { chat_id: chat, text: "👇 Unten ist jetzt der Knopf „🏠 Menü“ – damit kommst du jederzeit hierher.", reply_markup: { keyboard: [[{ text: "🏠 Menü" }]], resize_keyboard: true, is_persistent: true } });
    await env.DATA.put("kb:" + chat, "1");
    await tgApi(env, "setMyCommands", { commands: [{ command: "start", description: "Hauptmenü mit allen Funktionen" }, { command: "help", description: "Alle Befehle" }] });
  }
  return tgShow(env, chat, msgId, "🍕 Hauptmenü – Pizza & Baguettehaus\n\n" + s.text + "\n\nWas möchtest du tun?", { inline_keyboard: kb });
}

export async function menuAction(env, chat, isOwn, p, msgId) {
  const kv = env.DATA, a = p[0];
  const saveOps = (o) => setJSON(kv, "ops", o);
  if (a === "home") return mainMenu(env, chat, isOwn, msgId);
  if (a === "st" || a === "del" || a === "shop") {
    if (a === "st") { if (p[1] === "open" || p[1] === "closed") await setJSON(kv, "status", { state: p[1], set: Date.now(), expires: Date.now() + GUELTIG_MS }); else if (p[1] === "auto") await kv.delete("status"); }
    if (a === "del") { const o = await getOps(env); o.delOff = p[1] === "off"; await saveOps(o); }
    const s = await shopText(env);
    return tgShow(env, chat, msgId, s.text + "\n\nLaden auf der Website:\n• Geöffnet/Geschlossen gilt bis zu 16 Stunden, danach wieder automatisch.", { inline_keyboard: [
      [{ text: (s.ov === "open" ? "✔️ " : "") + "🟢 Jetzt geöffnet", callback_data: "m:st:open" }, { text: (s.ov === "closed" ? "✔️ " : "") + "🔴 Jetzt geschlossen", callback_data: "m:st:closed" }],
      [{ text: (!s.ov ? "✔️ " : "") + "🕒 Automatisch (normale Zeiten)", callback_data: "m:st:auto" }],
      [s.ops.delOff ? { text: "🛵 Lieferung wieder AN", callback_data: "m:del:on" } : { text: "🛵 Lieferung PAUSIEREN", callback_data: "m:del:off" }],
      BACK] });
  }
  if (a === "wait" || a === "w") {
    if (a === "w") { const o = await getOps(env); const n = Number(p[1]); if (n >= 10 && n <= 180) o.wait = n; else delete o.wait; await saveOps(o); }
    const o = await getOps(env), b = (n) => ({ text: (o.wait === n ? "✔️ " : "") + n + " Min", callback_data: "m:w:" + n });
    return tgShow(env, chat, msgId, "⏱ Wartezeit (Zubereitung): " + (o.wait ? o.wait + " Minuten" : "normal") + "\n\nKunden sehen die Wartezeit auf der Website und in der Lieferzeit-Mail.", { inline_keyboard: [[b(20), b(30), b(45)], [b(60), b(75), b(90)], [{ text: (!o.wait ? "✔️ " : "") + "Normal", callback_data: "m:w:0" }], BACK] });
  }
  if (a === "out" || a === "o") {
    let menu = null;
    try { menu = await loadMenu(env); } catch (e) {}
    const tops = ((menu && menu.TOPS) || []).map((t) => t[0]);
    const o = await getOps(env); o.out = o.out || [];
    if (a === "o") {
      if (p[1] === "all") o.out = [];
      else if (/^(p28|p24|bag)$/.test(p[1])) { const t = "__" + p[1]; o.out = o.out.includes(t) ? o.out.filter((x) => x !== t) : [...o.out, t]; }
      else { const name = tops[Number(p[1])]; if (name) { const t = name.toLowerCase(); o.out = o.out.includes(t) ? o.out.filter((x) => x !== t) : [...o.out, t].slice(0, 30); } }
      await saveOps(o);
    }
    const sp = (k, label) => ({ text: (o.out.includes("__" + k) ? "⛔ " : "✅ ") + label, callback_data: "m:o:" + k });
    const rows = [[sp("p28", "🍕 Großer Teig (28 cm)"), sp("p24", "🍕 Kleiner Teig (24 cm)")], [sp("bag", "🥖 Baguettes")]];
    for (let i = 0; i < tops.length; i += 2) rows.push(tops.slice(i, i + 2).map((n, j) => ({ text: (o.out.includes(n.toLowerCase()) ? "⛔ " : "✅ ") + n, callback_data: "m:o:" + (i + j) })));
    rows.push([{ text: "✅ Alles wieder verfügbar", callback_data: "m:o:all" }], BACK);
    return tgShow(env, chat, msgId, "🥫 Ausverkauft\nOben: Teig und Baguettes. Darunter die Zutaten.\nAntippen schaltet um: ✅ = verfügbar, ⛔ = ausverkauft. Was aus ist, kann auf der Website nicht bestellt werden.\n\nAktuell aus: " + (o.out.map(outLabel).join(", ") || "nichts") + "\n\nEinzelne Gerichte per Nachricht, z. B. „hawaii aus“ / „hawaii an“.", { inline_keyboard: rows });
  }
  if (a === "ord") return tgShow(env, chat, msgId, "🧾 Bestellungen & Rechnungen\n\n• Neue Bestellungen kommen automatisch hier rein – mit den Knöpfen ✅ Angenommen, 🍕 Fertig und 🛵 Unterwegs. Der Kunde bekommt dazu eine E-Mail.\n• Vor-Ort-Bestellung bezahlt? Unter der Bestellung auf „💶 Bar bezahlt“ oder „💳 Karte bezahlt“ tippen (oder z. B. „12 bar“ / „12 karte“ schreiben). Erst dann zählt sie zum Umsatz, und die Rechnung geht automatisch raus.\n• Online bezahlte Bestellungen haben schon eine Rechnung.\n• Rechnung nochmal schicken (z. B. Kunde hat sie nicht bekommen): „rechnung 12“ schreiben.\n• Falsch als bezahlt markiert oder Geld zurückgegeben? „storno 12“ (nur Inhaber) erstellt eine Stornorechnung und bucht den Umsatz zurück.\n• Alle Rechnungen werden automatisch im Archiv (Cloudflare R2) abgelegt: „archiv“ zeigt den Stand.\n• Geht eine Nachricht oder Mail mal nicht raus, versucht es das System automatisch erneut. Klappt es nach mehreren Stunden nicht, kommt hier eine Warnung.\n• Jeden Abend um 23:30 kommt der Tagesbericht.", { inline_keyboard: [BACK] });
  if (a === "chk") { await tgShow(env, chat, msgId, "🔍 Website wird geprüft …", { inline_keyboard: [BACK] }); const ct = await selfCheck(env, true); return tgApi(env, "sendMessage", { chat_id: chat, text: ct.slice(0, 4000), reply_markup: isOwn ? fixMarkup(env, ct) : undefined }); }
  if (a === "help") { const t = await opsCommand(env, "hilfe"); return tgShow(env, chat, msgId, t, { inline_keyboard: [BACK] }); }
  if (a === "ask" || a === "acc") {
    if (!isOwn) return tgApi(env, "sendMessage", { chat_id: chat, text: lockedText(chat) });
    if (a === "acc") return accessReply(env, chat, "menu");
    return tgApi(env, "sendMessage", { chat_id: chat, text: ASK_PROMPT + " (einfach antworten):", reply_markup: { force_reply: true, input_field_placeholder: "z. B. Wie ändere ich einen Preis?" } });
  }
}

export async function accessReply(env, chat, key, msgId) {
  if (!key || key === "menu") {
    const text = "🔐 Zugänge – Pizza & Baguettehaus am Königspalast\n\nTippe auf einen Dienst, um Login-Adresse, Benutzer und Anmeldeweg zu sehen. Passwörter stehen hier absichtlich nicht – die gehören in einen Passwort-Manager.\n\n" + ACCESS.map((a) => a.i + " " + a.n + " – " + a.f).join("\n");
    const kb = ACCESS.map((a) => [{ text: a.i + " " + a.n + " – " + a.f.split(/[,:–(]/)[0].trim(), callback_data: "acc:" + a.k }]).concat([[{ text: "🏠 Hauptmenü", callback_data: "m:home" }]]);
    return tgApi(env, "sendMessage", { chat_id: chat, text, reply_markup: { inline_keyboard: kb } });
  }
  const a = ACCESS.find((x) => x.k === key);
  if (!a) return;
  const text = a.i + " " + a.n + "\n" + a.f + "\n\n🔗 Anmelden: " + a.u + "\n👤 Login: " + a.login + "\n🔑 Anmeldeweg: " + a.way + "\n🎖 Rolle: " + a.role + "\n\nℹ️ " + a.note;
  return tgApi(env, "sendMessage", { chat_id: chat, text, disable_web_page_preview: true, reply_markup: { inline_keyboard: [[{ text: "🔗 " + a.n + " öffnen", url: a.u }], [{ text: "⬅️ Alle Dienste", callback_data: "acc:menu" }]] } });
}

// Holt neue Telegram-Nachrichten: "12 bezahlt" markiert Bestellung 12 als bezahlt (Rechnung geht raus), Ja/Nein für die Rückfrage
export async function tgUpdates(env, kv, ids) {
  // Webhook aktiv: Telegram liefert Nachrichten sofort an /api/tg-webhook; hier nur noch die Ja/Nein-Antworten abholen
  if ((await kv.get("tgwh")) === "1") {
    const lastChk = Number(await kv.get("tgwhchk")) || 0;
    if (Date.now() - lastChk > 120 * 60000) {
      await kv.put("tgwhchk", String(Date.now()));
      const info = await tgApi(env, "getWebhookInfo", {});
      if (info && info.ok && info.result && info.result.url !== TG_WH_URL) await kv.delete("tgwh"); // Webhook verloren -> wieder abfragen
    }
    const q = (await getJSON(kv, "tgq")) || [];
    if (q.length) await kv.delete("tgq");
    return q;
  }
  const off = Number(await kv.get("tgoff")) || 0;
  const r = await tgApi(env, "getUpdates", off ? { offset: off } : {});
  const list = (r && r.result) || [];
  const out = await tgProcess(env, ids, list);
  if (list.length) await kv.put("tgoff", String(Math.max(...list.map((u) => u.update_id)) + 1));
  if (r && r.ok) await ensureWebhook(env, kv);
  return out;
}

export const TG_WH_URL = "https://pizzeria-koenigspalast.de/api/tg-webhook";

export async function tgWhSecret(env) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(env.TELEGRAM_BOT_TOKEN || "") + ":pizzeria-webhook"));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
}

export async function ensureWebhook(env, kv) {
  const r = await tgApi(env, "setWebhook", { url: TG_WH_URL, secret_token: await tgWhSecret(env), allowed_updates: ["message", "callback_query"] });
  if (r && r.ok) { await kv.put("tgwh", "1"); await kv.put("tgwhchk", String(Date.now())); await kv.delete("tgwhstatus"); }
  else await kv.put("tgwhstatus", String(JSON.stringify(r || {})).slice(0, 200) + " " + new Date().toISOString());
}

// Telegram schickt jede Nachricht sofort hierher (nur mit dem geheimen Kopf-Wert)
export async function tgWebhook(req, b, env) {
  if (!env.TELEGRAM_BOT_TOKEN || req.headers.get("x-telegram-bot-api-secret-token") !== (await tgWhSecret(env))) return json({ error: "forbidden" }, 403);
  const kv = env.DATA, ids = await tgRecipients(env);
  const out = await tgProcess(env, ids, [b]);
  if (out.length) { const q = (await getJSON(kv, "tgq")) || []; await setJSON(kv, "tgq", q.concat(out).slice(-50), { expirationTtl: 86400 }); }
  return json({ ok: true });
}

export async function tgProcess(env, ids, list) {
  const out = [];
  for (const u of list) {
    try {
      if (u.callback_query) {
        const cq = u.callback_query, from = String(cq.message && cq.message.chat && cq.message.chat.id);
        const parts = String(cq.data || "").split(":");
        await tgApi(env, "answerCallbackQuery", { callback_query_id: cq.id });
        if (ids.includes(from) && (parts[0] === "ja" || parts[0] === "nein")) out.push({ ans: parts[0], id: parts[1] });
        if (ids.includes(from) && parts[0] === "st") await setOrderStatus(env, parts[1], parts[2], from);
        if (ids.includes(from) && parts[0] === "pay" && PAY_METHODS[parts[2]]) await markPaid(env, String(parts[1] || "").toUpperCase(), from, parts[2]);
        if (parts[0] === "sto") { const own = ownerIds(env, ids); if (!own.includes(from)) await tgApi(env, "sendMessage", { chat_id: from, text: lockedText(from) }); else if (parts[1] === "ok") await stornoDo(env, from, String(parts[2] || "").toUpperCase()); else await tgApi(env, "sendMessage", { chat_id: from, text: "Abgebrochen, nichts storniert." }); }
        const own = ownerIds(env, ids);
        if ((parts[0] === "acc" || parts[0] === "fix") && !own.includes(from)) await tgApi(env, "sendMessage", { chat_id: from, text: lockedText(from) });
        if (parts[0] === "acc" && own.includes(from)) await accessReply(env, from, parts[1], cq.message && cq.message.message_id);
        if (parts[0] === "fix" && own.includes(from)) await claudeFix(env, from, parts[1] === "demo");
        if (parts[0] === "m" && ids.includes(from)) await menuAction(env, from, own.includes(from), parts.slice(1), cq.message && cq.message.message_id);
        if (parts[0] === "pr") { if (own.includes(from)) await prDecision(env, from, parts[1], parts[2]); else await tgApi(env, "sendMessage", { chat_id: from, text: lockedText(from) }); }
      } else if (u.message && u.message.text && ids.includes(String(u.message.chat.id))) {
        const raw = u.message.text.trim().toLowerCase();
        const pm = raw.match(/^(?:nr\.?\s*|#)?(o?\d{1,6})\s*(?:ist\s+)?bezahlt[.!]?$/) || raw.match(/^bezahlt:?\s*(?:nr\.?\s*|#)?(o?\d{1,6})[.!]?$/);
        if (pm) { await markPaid(env, pm[1].toUpperCase(), String(u.message.chat.id)); continue; }
        // „12 bar“, „12 karte“, „12 bar bezahlt“, „12 mit karte bezahlt“
        const pk = raw.match(/^(?:nr\.?\s*|#)?(o?\d{1,6})\s+(?:ist\s+)?(?:mit\s+)?(bar|karte|ec|ec-karte|ec karte)(?:\s+bezahlt)?[.!]?$/);
        if (pk) { await markPaid(env, pk[1].toUpperCase(), String(u.message.chat.id), pk[2] === "bar" ? "bar" : "karte"); continue; }
        // „rechnung 12“ / „12 rechnung“: Rechnung erneut senden
        const rm = raw.match(/^\/?(?:rechnung|beleg)\s+(?:nr\.?\s*|#)?(o?\d{1,6})(?:\s+(?:erneut|nochmal|neu)(?:\s+senden)?)?[.!]?$/) || raw.match(/^(?:nr\.?\s*|#)?(o?\d{1,6})\s+rechnung(?:\s+(?:erneut|nochmal|neu))?(?:\s+senden)?[.!]?$/);
        if (rm) { await resendInvoice(env, rm[1].toUpperCase(), String(u.message.chat.id)); continue; }
        // „storno 12“ (nur Inhaber, mit Rückfrage) und „archiv“
        const sm = raw.match(/^\/?storno\s+(?:nr\.?\s*|#)?(o?\d{1,6})[.!]?$/);
        if (sm) { const mc0 = String(u.message.chat.id); if (ownerIds(env, ids).includes(mc0)) await stornoAsk(env, mc0, sm[1].toUpperCase()); else await tgApi(env, "sendMessage", { chat_id: mc0, text: lockedText(mc0) }); continue; }
        if (/^\/?(archiv|rechnungsarchiv)$/.test(raw)) { await tgApi(env, "sendMessage", { chat_id: String(u.message.chat.id), text: await archiveInfo(env) }); continue; }
        const mc = String(u.message.chat.id), isOwn = ownerIds(env, ids).includes(mc);
        if (u.message.reply_to_message && String(u.message.reply_to_message.text || "").startsWith(ASK_PROMPT)) { if (isOwn) await askClaude(env, mc, u.message.text.trim()); else await tgApi(env, "sendMessage", { chat_id: mc, text: lockedText(mc) }); continue; }
        if (/^(\/start|\/menu|\/menü|start|menü|menu|🏠 menü|hauptmenü)$/.test(raw)) { await mainMenu(env, mc, isOwn); continue; }
        if (/^\/?(zugänge|zugaenge|zugang|zugangsdaten|dienste)$/.test(raw)) { if (isOwn) await accessReply(env, mc, "menu"); else await tgApi(env, "sendMessage", { chat_id: mc, text: lockedText(mc) }); continue; }
        const fq = u.message.text.trim().match(/^\/?(?:frage|claude|ki)(?:\s*[:,-]\s*|\s+|$)([\s\S]*)$/i);
        if (fq) { if (isOwn) await askClaude(env, mc, fq[1].trim()); else await tgApi(env, "sendMessage", { chat_id: mc, text: lockedText(mc) }); continue; }
        if (/^\/?(id|chatid|meine id)$/.test(raw)) { await tgApi(env, "sendMessage", { chat_id: mc, text: "Deine Chat-ID: " + mc + (isOwn ? " (Inhaber)" : "") }); continue; }
        if (/^(demo ?fehler|demofehler|probefehler|testfehler)$/.test(raw)) { if (isOwn) await demoError(env, mc); else await tgApi(env, "sendMessage", { chat_id: mc, text: lockedText(mc) }); continue; }
        if (/^(check|prüfen|pruefen|test|selbsttest)$/.test(raw)) { const ct = await selfCheck(env, true); await tgApi(env, "sendMessage", { chat_id: String(u.message.chat.id), text: ct.slice(0, 4000), reply_markup: ownerIds(env, ids).includes(String(u.message.chat.id)) ? fixMarkup(env, ct) : undefined }); continue; }
        const oc = await opsCommand(env, raw);
        if (oc) { await tgApi(env, "sendMessage", { chat_id: String(u.message.chat.id), text: oc }); continue; }
        const tx = raw.replace(/[^a-zäöü]/g, "");
        if (tx === "ja" || tx === "nein") out.push({ ans: tx, at: u.message.date * 1000 });
      }
    } catch (e) {}
  }
  return out;
}

// Vor-Ort-Bestellung als bezahlt markieren und Rechnung verschicken (an die Geschäftsmail, bei Anforderung auch an den Kunden)
// method: "bar" | "karte" | "" (Art nicht angegeben, z. B. „12 bezahlt“)
export async function markPaid(env, no, chat, method) {
  method = String(method || "");
  const kv = env.DATA;
  const reply = (t) => tgApi(env, "sendMessage", { chat_id: chat, text: t });
  try {
    const id = await kv.get("on:" + no);
    const rec = id && (await getJSON(kv, "o:" + id));
    if (!rec) return reply("❓ Bestellung Nr. " + no + " wurde nicht gefunden (Bestellungen werden nach 30 Tagen gelöscht).");
    if (rec.paid) return reply("ℹ️ Bestellung Nr. " + no + " (" + rec.name + ") wurde schon online bezahlt. Die Rechnung ist bereits verschickt.");
    if (rec.pay !== "vorort") return reply("ℹ️ Nr. " + no + " ist eine WhatsApp-Anfrage. Dafür kann keine Rechnung erstellt werden.");
    if (rec.cashPaid) {
      if (!rec.payMethod && PAY_METHODS[method]) {
        rec.payMethod = method;
        await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
        await setLedgerMethod(env, rec);
        return reply("✅ Bei Nr. " + no + " ist jetzt die Zahlart „" + PAY_METHODS[method] + "“ eingetragen.");
      }
      return reply("ℹ️ Bestellung Nr. " + no + " ist schon als bezahlt markiert" + (rec.payMethod ? " (" + PAY_METHODS[rec.payMethod] + ")" : "") + (rec.invNo ? ", Rechnung " + rec.invNo + "." : "."));
    }
    rec.cashPaid = true;
    rec.paidAt = Date.now();
    if (PAY_METHODS[method]) rec.payMethod = method;
    await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
    await sendInvoice(env, rec);
    await addLedger(env, rec);
    const invQ = (await queueOpen(env, rec.id, ["invoice"])).length > 0;
    return reply("✅ Bestellung Nr. " + no + " (" + rec.name + ") ist als bezahlt markiert" + (rec.payMethod ? " (" + PAY_METHODS[rec.payMethod] + ")." : ".") + (rec.invNo ? "\n🧾 Rechnung " + rec.invNo + (rec.invEmail ? (rec.invCust ? " wurde an " + rec.invEmail + " geschickt." : " konnte NICHT an " + rec.invEmail + " geschickt werden.") : " ging an die Geschäftsmail (der Kunde hat keine Rechnung angefordert).") : "\n⚠️ Die Rechnung konnte nicht erstellt werden.") + (invQ ? "\n🔁 Der Rechnungsversand wird automatisch wiederholt. Sofort neu versuchen: „rechnung " + no + "“." : ""));
  } catch (e) {
    return reply("⚠️ Fehler beim Markieren von Nr. " + no + ".");
  }
}

// „rechnung 12“: Rechnung (gleiche Rechnungsnummer) erneut an die Geschäftsmail und, falls angefordert, an den Kunden schicken
export async function resendInvoice(env, no, chat) {
  const kv = env.DATA;
  const reply = (t) => tgApi(env, "sendMessage", { chat_id: chat, text: t });
  try {
    const id = await kv.get("on:" + no);
    const rec = id && (await getJSON(kv, "o:" + id));
    if (!rec) return reply("❓ Bestellung Nr. " + no + " wurde nicht gefunden (Bestellungen werden nach 30 Tagen gelöscht).");
    if (rec.pay === "wa") return reply("ℹ️ Nr. " + no + " ist eine WhatsApp-Anfrage. Dafür gibt es keine Rechnung.");
    if (!(rec.paid || rec.cashPaid)) return reply("ℹ️ Nr. " + no + " ist noch nicht bezahlt. Erst „" + no + " bar“ oder „" + no + " karte“, dann geht die Rechnung automatisch raus.");
    if (!env.RESEND_API_KEY) return reply("⚠️ Der Mailversand ist nicht eingerichtet (RESEND_API_KEY fehlt).");
    rec.invBiz = false;
    rec.invCust = false;
    await setJSON(kv, "o:" + rec.id, rec, { expirationTtl: ORDER_TTL_S });
    await sendInvoice(env, rec);
    const fin = (await getJSON(kv, "o:" + rec.id)) || rec;
    const ok = deliveryDone(env, "invoice", fin);
    if (!ok) await queueOpen(env, rec.id, ["invoice"]);
    return reply(ok
      ? "🧾 Rechnung " + fin.invNo + " zu Nr. " + no + " wurde erneut verschickt: an die Geschäftsmail" + (fin.invEmail ? " und an " + fin.invEmail : "") + "."
      : "⚠️ Rechnung " + (fin.invNo || "") + " zu Nr. " + no + " konnte gerade nicht verschickt werden" + (fin.invBiz && fin.invEmail ? " (Geschäftsmail ok, Kunde " + fin.invEmail + " nicht)" : "") + ". Der Versand wird automatisch wiederholt.");
  } catch (e) {
    return reply("⚠️ Fehler beim erneuten Senden der Rechnung zu Nr. " + no + ".");
  }
}
