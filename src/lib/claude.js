// Claude-Fehlerbehebung und Fragen per Telegram
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { getJSON, json, setJSON } from "./basis.js";
import { tgApi } from "./telegram.js";

// ---------- Claude-Fehlerbehebung: startet die Claude-Aufgabe (Abo) über ihren API-Startlink ----------
// Vorführung: sieht aus wie die echte Morgen-Warnung, ist aber als DEMO markiert
export async function demoError(env, chat) {
  const res = [
    { n: "Veranstaltungen (YAYLA Arena)", ok: false, d: "Keine Termine gespeichert", fix: "Veranstaltungskalender der Arena erreichbar? Hat sich die Seite der Arena geändert?" },
    { n: "Speicher (Cloudflare KV)", ok: true, d: "ok" }, { n: "Website-Dateien", ok: true, d: "ok" }, { n: "Speisekarte und Preisberechnung", ok: true, d: "7 Kategorien" },
    { n: "Online-Zahlung (Stripe)", ok: true, d: "ok" }, { n: "Telegram-Bot", ok: true, d: "ok" }, { n: "E-Mail-Versand (Resend)", ok: true, d: "ok" },
  ];
  await setJSON(env.DATA, "selfcheck_demo", { t: Date.now(), res }, { expirationTtl: 86400 });
  const when = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date());
  const text = "⚠️ Website-Prüfung " + when + ": 1 Problem gefunden (🎬 DEMO – nur zur Vorführung, die Website läuft normal)\n\n❌ Veranstaltungen (YAYLA Arena)\n   Keine Termine gespeichert\n   Was tun: Veranstaltungskalender der Arena erreichbar? Hat sich die Seite der Arena geändert?\n\nIn Ordnung:\n" + res.filter((x) => x.ok).map((x) => "✅ " + x.n + " (" + x.d + ")").join("\n") + "\n\n👉 Tippe auf „Mit Claude beheben“ – Claude untersucht den Fehler und antwortet hier.";
  const kb = env.CLAUDE_FIX_URL && env.CLAUDE_FIX_TOKEN ? { inline_keyboard: [[{ text: "🔧 Mit Claude beheben", callback_data: "fix:demo" }]] } : undefined;
  return tgApi(env, "sendMessage", { chat_id: chat, text, reply_markup: kb });
}

export function fixMarkup(env, text) {
  if (!env.CLAUDE_FIX_URL || !env.CLAUDE_FIX_TOKEN || !/^⚠️/.test(String(text || ""))) return undefined;
  return { inline_keyboard: [[{ text: "🔧 Mit Claude beheben", callback_data: "fix:1" }]] };
}

export async function claudeFix(env, chat, demo) {
  const kv = env.DATA, say = (t) => tgApi(env, "sendMessage", { chat_id: chat, text: t, disable_web_page_preview: true });
  if (!env.CLAUDE_FIX_URL || !env.CLAUDE_FIX_TOKEN) return say("ℹ️ Die Claude-Fehlerbehebung ist noch nicht eingerichtet (CLAUDE_FIX_URL / CLAUDE_FIX_TOKEN fehlen in Cloudflare).");
  const sc = await getJSON(kv, demo ? "selfcheck_demo" : "selfcheck");
  const bad = ((sc && sc.res) || []).filter((x) => !x.ok);
  if (!bad.length) return say("✅ Der letzte Check hat keine Fehler gefunden – es gibt nichts zu beheben. Schreib „check“ für einen neuen Check.");
  const last = Number(await kv.get("fixlast")) || 0;
  if (!demo && Date.now() - last < 15 * 60000) return say("⏳ Claude wurde vor weniger als 15 Minuten schon gestartet. Bitte das Ergebnis abwarten.");
  const when = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(sc.t));
  const rid = await newReplyId(env, chat, "fix");
  const text = ("ART: FEHLERBERICHT\nRÜCKMELDE-ID: " + rid + (demo ? "\n\nVORFÜHRUNG (kein echter Fehler, die Website läuft): Erkläre den Inhabern kurz und verständlich, was dieser Fehler bedeuten würde, woran es liegen könnte und was du bzw. sie tun würden. Ändere nichts, lege keinen Branch und keinen Pull Request an. Beginne die Antwort mit „Vorführung:“." : "") + "\n\nSelbsttest der Website pizzeria-koenigspalast.de vom " + when + " (Europe/Berlin).\n\nFEHLER:\n" + bad.map((x) => "- " + x.n + ": " + x.d + "\n  Hinweis aus dem Selbsttest: " + x.fix).join("\n") + "\n\nIN ORDNUNG:\n" + sc.res.filter((x) => x.ok).map((x) => "- " + x.n + (x.d ? " (" + x.d + ")" : "")).join("\n")).slice(0, 8000);
  const f = await fireClaude(env, text);
  if (!f.ok) return say(f.msg);
  if (!demo) await kv.put("fixlast", String(Date.now()));
  return say("🔧 Claude sucht jetzt nach der Ursache (" + bad.map((x) => x.n).join(", ") + ").\n\nDie Antwort kommt hier in Telegram, meist nach 1–5 Minuten. Lässt sich der Fehler im Code beheben, schreibt Claude die Korrektur gleich mit – ihr bekommt dann die Buttons „Freigeben“ und „Verwerfen“. Online geht nichts ohne euer OK.");
}

// Startet die Claude-Aufgabe (Abo) über ihren API-Startlink
export async function fireClaude(env, text) {
  const kv = env.DATA;
  try {
    const r = await fetch(env.CLAUDE_FIX_URL, { method: "POST", headers: { authorization: "Bearer " + env.CLAUDE_FIX_TOKEN, "anthropic-beta": "experimental-cc-routine-2026-04-01", "anthropic-version": "2023-06-01", "content-type": "application/json" }, body: JSON.stringify({ text: String(text).slice(0, 9000) }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { await kv.put("fixstatus", "fehler-" + r.status + " " + new Date().toISOString()); return { ok: false, msg: "⚠️ Claude konnte nicht gestartet werden (HTTP " + r.status + (r.status === 401 ? ": Schlüssel CLAUDE_FIX_TOKEN ungültig" : r.status === 429 ? ": zu viele Starts oder Abo-Kontingent aufgebraucht" : "") + "). Bitte später erneut versuchen." }; }
    await kv.put("fixstatus", "ok " + new Date().toISOString());
    return { ok: true, url: j.claude_code_session_url || "" };
  } catch (e) {
    return { ok: false, msg: "⚠️ Claude konnte nicht gestartet werden (" + String((e && e.message) || e).slice(0, 100) + ")." };
  }
}

// Einmalige Rückmelde-ID: nur wer sie kennt (die gestartete Claude-Aufgabe), kann in diesen Chat antworten. Gilt 3 Stunden, höchstens 5 Nachrichten.
// Freigeben / Verwerfen / Rückgängig: startet Claude mit dem passenden Auftrag
export async function prDecision(env, chat, act, num) {
  const say = (t) => tgApi(env, "sendMessage", { chat_id: chat, text: t });
  if (!/^(ok|no|undo)$/.test(String(act)) || !/^\d{1,6}$/.test(String(num))) return;
  if (!env.CLAUDE_FIX_URL || !env.CLAUDE_FIX_TOKEN) return say("ℹ️ Claude ist nicht eingerichtet.");
  const lk = "prlock:" + num + ":" + act;
  if (await env.DATA.get(lk)) return say("⏳ Läuft schon – bitte kurz warten.");
  await env.DATA.put(lk, "1", { expirationTtl: 300 });
  const art = act === "ok" ? "FREIGABE" : act === "no" ? "VERWERFEN" : "RÜCKGÄNGIG";
  const rid = await newReplyId(env, chat, "pr");
  const f = await fireClaude(env, "ART: " + art + "\nRÜCKMELDE-ID: " + rid + "\nPULL-REQUEST: #" + num + "\n\nDie Inhaber haben im Telegram-Chat auf „" + (act === "ok" ? "Freigeben" : act === "no" ? "Verwerfen" : "Rückgängig machen") + "“ getippt.");
  if (!f.ok) { await env.DATA.delete(lk); return say(f.msg); }
  return say(act === "ok" ? "✅ Wird freigegeben … Claude stellt die Korrektur online und prüft danach die Website. Meldung kommt hier in 2–4 Minuten." : act === "no" ? "❌ Wird verworfen … Claude schließt den Vorschlag. Online ändert sich nichts." : "↩️ Wird rückgängig gemacht … Claude stellt den vorherigen Stand wieder her. Meldung kommt hier in 2–4 Minuten.");
}

export async function newReplyId(env, chat, kind) {
  const id = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  await setJSON(env.DATA, "cr:" + id, { chat: String(chat), kind, n: 0, t: Date.now() }, { expirationTtl: 3 * 3600 });
  return id;
}

export async function claudeReply(b, env) {
  const id = String((b && b.id) || ""), text = String((b && b.text) || "").trim();
  if (!/^[a-f0-9]{40}$/.test(id) || !text) return json({ error: "ungültig" }, 400);
  const rec = await getJSON(env.DATA, "cr:" + id);
  if (!rec) return json({ error: "unbekannte oder abgelaufene ID" }, 404);
  if (rec.n >= 5) return json({ error: "zu viele Antworten" }, 429);
  rec.n++;
  await setJSON(env.DATA, "cr:" + id, rec, { expirationTtl: 3 * 3600 });
  const head = rec.kind === "fix" ? "🔧 Claude zur Fehlermeldung:\n\n" : rec.kind === "pr" ? "🛠 Claude:\n\n" : "🧠 Claude:\n\n";
  const prOpen = text.match(/PR-NUMMER:\s*#?(\d{1,6})/i), prDone = text.match(/FREIGEGEBEN:\s*#?(\d{1,6})/i);
  const clean = text.replace(/^.*(PR-NUMMER|FREIGEGEBEN):.*$/gim, "").trim();
  const full = head + clean.slice(0, 12000);
  let kb;
  if (prOpen) kb = { inline_keyboard: [[{ text: "✅ Freigeben (online stellen)", callback_data: "pr:ok:" + prOpen[1] }], [{ text: "❌ Verwerfen", callback_data: "pr:no:" + prOpen[1] }]] };
  else if (prDone) kb = { inline_keyboard: [[{ text: "↩️ Rückgängig machen", callback_data: "pr:undo:" + prDone[1] }]] };
  for (let i = 0; i < full.length; i += 3900) await tgApi(env, "sendMessage", { chat_id: rec.chat, text: full.slice(i, i + 3900), disable_web_page_preview: true, reply_markup: i + 3900 >= full.length ? kb : undefined });
  return json({ ok: true });
}

// Freie Frage an Claude aus dem Inhaber-Chat („frage …“)
export async function askClaude(env, chat, q) {
  const kv = env.DATA, say = (t) => tgApi(env, "sendMessage", { chat_id: chat, text: t });
  if (!env.CLAUDE_FIX_URL || !env.CLAUDE_FIX_TOKEN) return say("ℹ️ Claude ist noch nicht eingerichtet (CLAUDE_FIX_URL / CLAUDE_FIX_TOKEN fehlen in Cloudflare).");
  if (q.length < 3) return say("Schreib deine Frage direkt hinter „frage“, zum Beispiel:\nfrage Wie ändere ich den Preis der Pizza Margherita?\nfrage Warum kam heute keine Bestell-Mail?");
  const now = Date.now(), last = Number(await kv.get("asklast")) || 0;
  if (now - last < 60000) return say("⏳ Bitte warte eine Minute bis zur nächsten Frage.");
  const hk = "askcnt:" + Math.floor(now / 3600000), cnt = Number(await kv.get(hk)) || 0;
  if (cnt >= 15) return say("⏳ In dieser Stunde wurden schon 15 Fragen gestellt. Bitte später noch einmal.");
  const rid = await newReplyId(env, chat, "ask");
  const f = await fireClaude(env, "ART: FRAGE\nRÜCKMELDE-ID: " + rid + "\n\nFrage der Inhaber (per Telegram):\n" + q.slice(0, 4000));
  if (!f.ok) return say(f.msg);
  await kv.put("asklast", String(now));
  await kv.put(hk, String(cnt + 1), { expirationTtl: 7200 });
  return say("🧠 Deine Frage ist bei Claude angekommen. Die Antwort kommt hier in Telegram, meist nach 1–3 Minuten.");
}
