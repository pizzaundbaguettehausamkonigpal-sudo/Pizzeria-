// Rückfrage „noch geöffnet?“ an Eventabenden
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { berlinEpoch, getJSON, nextMorning, setJSON } from "./basis.js";
import { tgApi, tgRecipients, tgUpdates } from "./telegram.js";

// ---------- Rückfrage "noch geöffnet?" bei Veranstaltungen (per Telegram) ----------
// Eishockey (Krefeld Pinguine): erste Frage 4 Stunden nach Beginn, danach stündlich.
// Alle anderen Veranstaltungen: erste Frage 1 Stunde nach Beginn, danach stündlich.
// Antwort "Ja": nach einer Stunde wieder fragen. "Nein" oder keine Antwort in 20 Minuten: Laden auf der Website schließen.
export const ASK_TIMEOUT_MS = 20 * 60000;

export const ASK_STEP_MS = 3600000;

export const ASK_MAX_AFTER_START_MS = 13 * 3600000;

export const isHockey = (e) => /pinguine/i.test((e && e.title) || "");

export async function runAsk(env) {
  if (!env.TELEGRAM_BOT_TOKEN) return;
  const kv = env.DATA, now = Date.now();
  const ids = await tgRecipients(env);
  if (!ids.length) return;
  const ups = await tgUpdates(env, kv, ids);
  let evs = ((await getJSON(kv, "events")) || {}).events || [];
  if (!evs.length) {
    try { evs = (await (await env.ASSETS.fetch(new URL("/events.json", "https://pizzeria-koenigspalast.de"))).json()).events || []; } catch (e) { evs = []; }
  }
  let active = null;
  for (const e of evs) {
    if (!e.date || !e.start) continue;
    const start = berlinEpoch(e.date, e.start);
    const first = start + (isHockey(e) ? 4 : 1) * 3600000;
    if (now >= first && now <= start + ASK_MAX_AFTER_START_MS && (!active || start > active.start)) active = { e, start, first, key: e.date + "|" + e.start + "|" + e.title };
  }
  const old = await getJSON(kv, "ask");
  const before = JSON.stringify(old);
  let st = old;
  if (active && (!st || st.ev !== active.key)) st = { ev: active.key, next: active.first, pend: null, done: false };
  if (!st) return;
  const owner = ids[0];
  if (st.pend) {
    const hit = ups.filter((u) => (u.id && u.id === st.pend.id) || (u.at && u.at >= st.pend.at - 5000)).pop();
    const ans = hit ? hit.ans : null;
    if (ans === "ja") {
      await setJSON(kv, "status", { state: "open", set: now, expires: st.next + ASK_TIMEOUT_MS + 300000 });
      st.pend = null;
      await tgApi(env, "sendMessage", { chat_id: owner, text: "✅ Alles klar, ich frage in einer Stunde wieder." });
    } else if (ans === "nein" || now >= st.pend.at + ASK_TIMEOUT_MS) {
      await setJSON(kv, "status", { state: "closed", set: now, expires: nextMorning(now) });
      st.pend = null; st.done = true;
      await tgApi(env, "sendMessage", { chat_id: owner, text: (ans === "nein" ? "⛔ Verstanden. " : "⛔ Keine Antwort innerhalb von 20 Minuten. ") + "Der Laden ist auf der Website bis morgen 06:00 Uhr geschlossen. Mit der Inhaber-PIN auf der Website kannst du ihn jederzeit wieder öffnen." });
    }
  } else if (!st.done && active && st.ev === active.key && now >= st.next) {
    const cur = await getJSON(kv, "status");
    if (cur && cur.state === "closed" && cur.expires > now) st.done = true;
    else {
      const id = String(now), e = active.e;
      const r = await tgApi(env, "sendMessage", { chat_id: owner, text: "🕐 Habt ihr noch geöffnet?\n" + e.title + (e.subtitle ? " – " + e.subtitle : "") + "\nBeginn: " + e.start + " Uhr\n\nAntworte mit Ja oder Nein. Ohne Antwort in 20 Minuten wird der Laden auf der Website geschlossen.", reply_markup: { inline_keyboard: [[{ text: "✅ Ja, noch offen", callback_data: "ja:" + id }, { text: "⛔ Nein, schließen", callback_data: "nein:" + id }]] } });
      if (r && r.ok) { st.pend = { at: now, id }; st.next = now + ASK_STEP_MS; }
    }
  }
  if (JSON.stringify(st) !== before) await setJSON(kv, "ask", st);
}
