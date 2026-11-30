// Eventtage der YAYLA Arena (Einlesen, Bereinigen)
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { OFFEN_VOR_BEGINN_STUNDEN, berlinDate, dec, getJSON, pad, setJSON } from "./basis.js";
import { tgAll } from "./telegram.js";

// Texte von fremden Seiten: Tags und spitze Klammern entfernen, Länge begrenzen (Schutz vor eingeschleustem HTML/Script)
export const cleanText = (s, n) => dec(String(s || "")).replace(/<[^>]*>/g, " ").replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, n);

export function parseEvents(html) {
  const out = [];
  const items = html.split('class="archive-list__item"').slice(1);
  for (const it of items) {
    const dm = it.match(/(\d{2})\.(\d{2})\.(\d{4})/);
    const sm = it.match(/yayla-arena\.de\/event\/([^/"]+)\//);
    const bm = it.match(/Beginn:\s*(\d{1,2}:\d{2})/) || it.match(/(\d{1,2}:\d{2}) Uhr/);
    if (!dm || !sm || !bm) continue;
    const tm = it.match(/class="title">\s*([^<]+?)\s*</);
    const sub = it.match(/class="short-description">\s*([^<]*?)\s*</);
    const [h, m] = bm[1].split(":").map(Number);
    const open = Math.max(0, h * 60 + m - OFFEN_VOR_BEGINN_STUNDEN * 60);
    out.push({
      date: `${dm[3]}-${dm[2]}-${dm[1]}`,
      title: cleanText(tm ? tm[1] : sm[1], 120) || "Veranstaltung",
      subtitle: cleanText(sub ? sub[1] : "", 160),
      start: `${pad(h)}:${pad(m)}`,
      open: `${pad(Math.floor(open / 60))}:${pad(open % 60)}`,
      url: `https://yayla-arena.de/event/${encodeURIComponent(sm[1])}/`,
      _k: `${dm[3]}-${dm[2]}-${dm[1]}|${sm[1]}`,
    });
  }
  return out;
}

// Termine der Arena für 7 Monate holen (P2.3, robuster):
// - Monat nicht erreichbar (Fehler/Zeitüberschreitung/HTTP-Fehler) -> die bisher gespeicherten Termine dieses Monats bleiben erhalten
// - Seite erreichbar, aber ohne die bekannte Liste (Aufbau der Arena-Seite geändert) -> ebenso alte Termine behalten + Warnung
// - Seite erreichbar, Liste leer, obwohl vorher Termine in dem Monat bekannt waren -> alte behalten, als „verdächtig“ melden
// Status in KV "evstatus" (Text, für den Selbsttest) und "evinfo" (Details). Warnung per Telegram höchstens einmal am Tag.
export async function refreshEvents(env) {
  const kv = env.DATA, now = new Date(), nowIso = now.toISOString(), today = berlinDate(now.getTime());
  const old = (((await getJSON(kv, "events")) || {}).events || []).filter((e) => e && e.date >= today);
  const fresh = new Map(), keep = [], info = { t: nowIso, ok: 0, fail: 0, layout: 0, empty: 0, found: 0, kept: [] };
  for (let k = 0; k < 7; k++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + k, 1));
    const ym = d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1);
    const url = `https://yayla-arena.de/veranstaltungskalender/?_m=${d.getUTCMonth() + 1}&_y=${d.getUTCFullYear()}`;
    let html = null;
    try {
      const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (compatible; pizzeria-koenigspalast.de Veranstaltungskalender)", "accept-language": "de-DE,de;q=0.9" }, signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined });
      if (r.ok) html = await r.text();
    } catch (e) {
      console.log("Fehler bei", url, String(e));
    }
    const oldMonth = old.filter((e) => e.date.startsWith(ym));
    if (html === null) { info.fail++; keep.push(...oldMonth); if (oldMonth.length) info.kept.push(ym + " (nicht erreichbar)"); continue; }
    if (!/archive-list|veranstaltungskalender/i.test(html)) { info.layout++; keep.push(...oldMonth); if (oldMonth.length) info.kept.push(ym + " (Seite verändert)"); continue; }
    const list = parseEvents(html);
    info.ok++;
    if (!list.length && oldMonth.length) { info.empty++; keep.push(...oldMonth); info.kept.push(ym + " (plötzlich leer)"); continue; }
    info.found += list.length;
    for (const e of list) fresh.set(e._k, e);
  }
  const map = new Map();
  for (const e of keep) map.set(e.date + "|" + e.title, e);
  for (const e of fresh.values()) { const { _k, ...x } = e; map.set(x.date + "|" + x.title, x); }
  const events = [...map.values()].sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  await setJSON(kv, "evinfo", info, { expirationTtl: 30 * 86400 });
  const bad = info.layout > 0 || info.empty > 0 || info.ok === 0;
  await kv.put("evstatus", (info.layout ? "seite-veraendert " : info.ok === 0 ? "nicht-erreichbar " : info.empty ? "verdaechtig-leer " : "ok ") + nowIso);
  if (bad && !(await kv.get("evwarn"))) {
    await kv.put("evwarn", "1", { expirationTtl: 86400 });
    await tgAll(env, "⚠️ Arena-Termine: " + (info.layout ? "Die Kalenderseite der YAYLA Arena sieht anders aus als bisher (Aufbau geändert?)." : info.ok === 0 ? "Der Kalender der YAYLA Arena war nicht erreichbar." : "Für einen Monat fehlen plötzlich alle Termine.") + " Die bisher bekannten Termine bleiben erhalten" + (info.kept.length ? " (" + info.kept.join(", ") + ")" : "") + ". Bitte die Eventtage auf der Website kurz prüfen.");
  }
  if (!events.length) {
    console.log("Keine Termine gefunden, alte Daten bleiben erhalten.");
    if (!bad) await kv.put("evstatus", "keine-termine " + nowIso);
    return;
  }
  // „updated“ nur, wenn mindestens ein Monat wirklich frisch gelesen wurde
  if (!info.ok) return;
  await setJSON(kv, "events", { updated: nowIso, events });
  console.log(`${events.length} Termine gespeichert.`);
}
