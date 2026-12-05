// HTTP-API (/api/…) und Statusadresse /api/health
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { GUELTIG_MS, getJSON, json, same, setJSON } from "./basis.js";
import { handleRoute } from "./google.js";
import { db } from "./datenbank.js";
import { getOps, outList } from "./laden.js";
import { TS_SITEKEY, deleteCustomer, handleAcct } from "./konten.js";
import { PAY_ENABLED, handleCheckout, listOrders, saveOrder } from "./bestellung.js";
import { handleStripeWebhook } from "./stripe.js";
import { adminLogin, adminLogout, adminSession } from "./anmeldung.js";
import { tgWebhook } from "./telegram.js";
import { claudeReply } from "./claude.js";
import { loadMenu, menuAdmin } from "./karte.js";
import { appApi } from "./app.js";

// Für die externe Überwachung (z. B. UptimeRobot, siehe docs/MONITORING.md): GET /api/health
// Antwort 200 = alles in Ordnung, 503 = etwas Wichtiges fehlt. Keine geheimen Daten, nur kurze Prüfungen (Speicher, Datenbank, Archiv,
// Cron läuft, letzter Selbsttest). Nur lesend (keine KV-Schreibvorgänge), Ergebnis 60 Sekunden im Cloudflare-Cache.
export async function health(env) {
  const kv = env.DATA, now = Date.now();
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null, ck = new Request("https://pizzeria-koenigspalast.de/__health");
  if (cache) { try { const hit = await cache.match(ck); if (hit) return hit; } catch (e) {} }
  const c = {};
  try { await kv.get("status"); c.speicher = "ok"; } catch (e) { c.speicher = "fehler"; }
  try { if (env.DB) { await (await db(env)).prepare("SELECT 1").first(); c.datenbank = "ok"; } else c.datenbank = "fehlt"; } catch (e) { c.datenbank = "fehler"; }
  try { if (env.ARCHIVE) { await env.ARCHIVE.head("selbsttest/letzter-test.txt"); c.archiv = "ok"; } else c.archiv = "fehlt"; } catch (e) { c.archiv = "fehler"; }
  // Läuft die Zeitsteuerung? Der Cron schreibt alle 20 Minuten "cronlast".
  const cl = Number(await kv.get("cronlast")) || 0;
  c.zeitsteuerung = cl && now - cl < 45 * 60000 ? "ok" : "verzögert";
  const sc = await getJSON(kv, "selfcheck");
  const bad = sc && Array.isArray(sc.res) ? sc.res.filter((x) => !x.ok).map((x) => x.n) : [];
  c.selbsttest = sc ? (bad.length ? bad.length + " Problem(e): " + bad.join(", ") : "ok") + " (" + new Date(sc.t).toISOString().slice(0, 16) + ")" : "noch keiner";
  const ok = c.speicher === "ok" && c.datenbank !== "fehler" && c.archiv !== "fehler" && c.zeitsteuerung === "ok";
  const out = { ok, t: now, pruefungen: c };
  const res = new Response(JSON.stringify(out), { status: ok ? 200 : 503, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "max-age=60" } });
  if (cache) { try { await cache.put(ck, res.clone()); } catch (e) {} }
  return res;
}

export async function handleApi(req, env) {
  const kv = env.DATA;
  const path = new URL(req.url).pathname.replace(/\/+$/, "").replace(/^\/api/, "");

  if (req.method === "GET") {
    if (path === "/health") return health(env);
    if (path === "/status") {
      const s = (await getJSON(kv, "status")) || {};
      const m = await getJSON(kv, "pmode");
      if (m && m.until > Date.now()) s.pmode = m;
      return json(s);
    }
    if (path === "/prices") return json((await getJSON(kv, "prices")) || {});
    if (path === "/menu") return json(await loadMenu(env)); // geltende Speisekarte (Grundkarte + Änderungen der Inhaberin)
    if (path === "/events") return json((await getJSON(kv, "events")) || {});
    if (path === "/rating") return json((await getJSON(kv, "rating")) || {});
    if (path === "/ops") {
      const o = await getOps(env), out = o.out || [];
      const hit = out.length ? outList(await loadMenu(env), out) : { dishes: [], tops: [] };
      return json({ wait: o.wait || null, delOff: !!o.delOff, out, blocked: hit.dishes.map((d) => d.key), tops: hit.tops });
    }
    if (path === "/popular") return json((await getJSON(kv, "popular")) || { keys: [] });
    if (path === "/ordno") {
      const sp = new URL(req.url).searchParams, oid = sp.get("id") || "", tk = sp.get("t") || "";
      if (!/^\d+:[a-z0-9]+$/.test(oid)) return json({}, 400);
      const o = await getJSON(kv, "o:" + oid);
      // Stand nur mit passendem geheimem Schlüssel. Bestellungen von vor der Umstellung (ohne Schlüssel) laufen nach 5 Std. aus der Anzeige.
      if (!o || (o.trk && !same(String(tk), String(o.trk)))) return json({});
      return json({ no: o.no || null, paid: !!o.paid, st: o.status || "", type: o.type || "" });
    }
    if (path === "/config") return json({ route: !!env.GOOGLE_MAPS_KEY, pay: PAY_ENABLED && !!env.STRIPE_SECRET_KEY && !!env.STRIPE_WEBHOOK_SECRET, tg: (await kv.get("tgstatus")) || "-", rt: (await kv.get("rtstatus")) || "-", inv: !!env.RESEND_API_KEY, acct: !!env.DB, ts: env.TURNSTILE_SECRET ? TS_SITEKEY : "", tsv: (await kv.get("tsstatus")) || "-", iv: (await kv.get("invstatus")) || "-" });
    return json({ error: "not found" }, 404);
  }

  if (req.method === "POST") {
    if (path === "/stripe-webhook") return handleStripeWebhook(req, env); // braucht den Rohtext
    let b = {};
    try { b = await req.json(); } catch (e) {}

    if (path === "/orders") return saveOrder(b, req, env); // öffentlich (WhatsApp-Anfragen)
    if (path === "/tg-webhook") return tgWebhook(req, b, env); // Telegram-Nachrichten sofort
    if (path === "/claude-reply") return claudeReply(b, env); // Antwort der Claude-Aufgabe, nur mit gültiger Rückmelde-ID
    if (path.startsWith("/acct/")) return handleAcct(path, b, req, env); // Kundenkonto
    if (path === "/route") return handleRoute(b, req, env); // öffentlich, begrenzt
    if (path === "/checkout") return handleCheckout(b, req, env); // öffentlich, begrenzt

    // Anmeldung (P1.1): Der PIN wird nur einmal bei /login geschickt. Danach gilt ein Sitzungsschlüssel (12 Stunden).
    // Zwei PINs: OWNER_PIN sieht alles, STAFF_PIN alles außer Kundenliste und Bestellhistorie (Rechte wie bisher).
    if (path === "/login") return adminLogin(b, req, env);
    if (path === "/logout") { await adminLogout(b, env); return json({ ok: true }); }
    const sess = await adminSession(b, env);
    if (!sess) return json({ error: "session" }, 401);
    const isOwner = sess.role === "owner";
    if (path.startsWith("/app/")) return isOwner ? appApi(env, path, b) : json({ error: "forbidden" }, 403); // A-Intdesign App
    if (path === "/status") {
      if (b.kind === "pmode") {
        if ((b.mode === "d" || b.mode === "e") && Number(b.until) > Date.now()) {
          await setJSON(kv, "pmode", { mode: b.mode, until: Number(b.until) });
        } else await kv.delete("pmode");
        return json({});
      }
      if (b.state === "open" || b.state === "closed") {
        const v = { state: b.state, set: Date.now(), expires: Date.now() + GUELTIG_MS };
        await setJSON(kv, "status", v);
        return json(v);
      }
      await kv.delete("status"); // "auto"
      return json({});
    }
    if (path === "/prices") {
      const p = b.prices && typeof b.prices === "object" ? b.prices : {};
      if (Object.keys(p).length) await setJSON(kv, "prices", { prices: p });
      else await kv.delete("prices");
      return json({ ok: true });
    }
    if (path === "/rating") {
      if (b.clear) { await kv.delete("rating"); return json({ ok: true }); }
      const score = Number(String(b.score).replace(",", "."));
      const count = Math.floor(Number(b.count));
      if (!(score >= 0 && score <= 10) || !(count >= 1 && count <= 1000000)) return json({ error: "invalid" }, 400);
      await setJSON(kv, "rating", { score: score.toFixed(1).replace(".", ","), count, updated: Date.now() });
      return json({ ok: true });
    }
    if (path === "/menu/admin" || path === "/menu/save") {
      if (!isOwner) return json({ error: "forbidden" }, 403);
      return menuAdmin(env, path, b);
    }
    if (path === "/customers/list") {
      if (!isOwner) return json({ error: "forbidden" }, 403);
      if (!env.DB) return json({ customers: [] });
      const D = await db(env);
      const r = await D.prepare("SELECT c.id, c.email, c.name, c.phone, c.street, c.hnr, c.plz, c.city, c.created, c.last_seen, COUNT(o.id) AS n, MAX(o.t) AS last_order, COALESCE(SUM(CASE WHEN o.pay != 'wa' THEN o.total ELSE 0 END), 0) AS sum FROM customers c LEFT JOIN cust_orders o ON o.cid = c.id GROUP BY c.id ORDER BY c.created DESC LIMIT 2000").all();
      return json({ customers: r.results || [] });
    }
    if (path === "/customers/delete") {
      if (!isOwner) return json({ error: "forbidden" }, 403);
      const id = Math.floor(Number(b.id));
      if (!env.DB || !(id > 0)) return json({ error: "invalid" }, 400);
      await deleteCustomer(await db(env), id);
      return json({ ok: true });
    }
    if (path === "/orders/list") {
      if (!isOwner) return json({ error: "forbidden" }, 403);
      // Standard: nur die letzten 3 Tage (die Seite lädt automatisch nach). "Ältere anzeigen": bis 30 Tage, nur auf Knopfdruck.
      const days = Math.min(30, Math.max(1, Math.floor(Number(b.days)) || 3));
      return json({ orders: await listOrders(kv, Date.now() - days * 86400000, days > 3 ? 300 : 100), days });
    }
    if (path === "/orders/delete") {
      if (!isOwner) return json({ error: "forbidden" }, 403);
      if (b.all) {
        const { keys } = await kv.list({ prefix: "o:" });
        await Promise.all(keys.map((x) => kv.delete(x.name)));
      } else if (typeof b.id === "string" && /^\d+:[a-z0-9]+$/.test(b.id)) {
        await kv.delete(`o:${b.id}`);
      }
      return json({ ok: true });
    }
  }
  return json({ error: "not found" }, 404);
}
