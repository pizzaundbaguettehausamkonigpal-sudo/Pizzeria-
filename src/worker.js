// Cloudflare Worker der Website pizzeria-koenigspalast.de: Bestellungen, Zahlungen, Rechnungen, Telegram-Bot,
// Öffnungsstatus, Eventtage, Kundenkonten. Geheime Werte (PINs, Schlüssel) stehen NICHT im Code, sondern als Secrets in Cloudflare.
// Wichtige Adressen (Auszug):
//   GET  /api/status, /api/prices, /api/events, /api/ops, /api/health
//   POST /api/checkout (Bestellung), /api/orders (WhatsApp-Anfrage), /api/stripe-webhook, /api/tg-webhook
//   POST /api/login { pin } -> { token }; alle Inhaber-Aktionen danach mit { sess: token } (z. B. /api/status, /api/prices, /api/orders/list)
//
// Aufbau: Dieser Einstieg enthält nur die Weiterleitung (fetch) und die Zeitsteuerung (scheduled).
// Die Funktionen liegen nach Themen in src/lib/*.js – Übersicht in docs/ARCHITEKTUR.md.
import { refreshRating } from "./lib/google.js";
import { runOutbox } from "./lib/versand.js";
import { computePopular, dailyReport, reviewMails } from "./lib/berichte.js";
import { monthlyReport } from "./lib/abrechnung.js";
import { cleanupAccounts } from "./lib/konten.js";
import { handleApi } from "./lib/api.js";
import { refreshEvents } from "./lib/termine.js";
import { runAsk } from "./lib/rueckfrage.js";
import { runReminders } from "./lib/erinnerung.js";
import { selfCheck } from "./lib/selbsttest.js";
export { parseEvents } from "./lib/termine.js";
export { validateMenu } from "./lib/speisekarte.js";

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.hostname.startsWith("www.")) { url.hostname = url.hostname.slice(4); return Response.redirect(url.toString(), 301); }
    const { pathname } = url;
    if (pathname === "/api" || pathname.startsWith("/api/")) return handleApi(req, env);
    return env.ASSETS.fetch(req); // normale Seiten aus dem Ordner "public"
  },
  // Cron: "0 */6 * * *" = 00:00, 06:00, 12:00, 18:00 UTC
  async scheduled(event, env, ctx) {
    // Herzschlag für /api/health: alle 20 Minuten (spart KV-Schreibvorgänge)
    if (new Date().getUTCMinutes() % 20 === 0) ctx.waitUntil(env.DATA.put("cronlast", String(Date.now())).catch(() => {}));
    if (event.cron === "*/2 * * * *") ctx.waitUntil(Promise.all([runAsk(env).catch((e) => console.log("Rückfrage-Fehler", String(e))), refreshRating(env), dailyReport(env), reviewMails(env), runOutbox(env), runReminders(env)]));
    else ctx.waitUntil(Promise.all([refreshEvents(env), monthlyReport(env), cleanupAccounts(env), computePopular(env), new Date().getUTCHours() === 6 ? selfCheck(env, false).catch((e) => console.log("Selbsttest-Fehler", String(e))) : null]));
  },
};
