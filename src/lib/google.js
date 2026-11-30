// Google: Fahrstrecke/Liefergebühr, Adressprüfung, Bewertung
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { SHOP_ADDR, getJSON, json, putStatus, setJSON, shortHash, str } from "./basis.js";

export function tierFor(km) {
  if (km <= 1) return { min: 20, fee: 0 };
  if (km <= 3) return { min: 25, fee: 1 };
  if (km <= 5) return { min: 30, fee: 2 };
  return { min: 35, fee: 3 };
}

// Ergebnis je Adresse 7 Tage zwischengespeichert (spart Google-Abrufe, siehe docs/KOSTEN.md)
export async function routeKm(env, addr) {
  const ck = "rt2:" + (await shortHash(String(addr || "").trim().toLowerCase()));
  try { const c = await getJSON(env.DATA, ck); if (c && typeof c.km === "number") return c; } catch (e) {}
  const res = await routeKmFetch(env, addr);
  if (!res.error) { try { await setJSON(env.DATA, ck, { km: res.km, sec: res.sec }, { expirationTtl: 7 * 86400 }); } catch (e) {} }
  return res;
}

export async function routeKmFetch(env, addr) {
  const r = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-Goog-Api-Key": env.GOOGLE_MAPS_KEY,
      "X-Goog-FieldMask": "routes.distanceMeters,routes.duration",
    },
    body: JSON.stringify({
      origin: { address: SHOP_ADDR },
      destination: { address: addr },
      travelMode: "DRIVE",
      regionCode: "DE",
      languageCode: "de",
      units: "METRIC",
    }),
  });
  if (!r.ok) return { error: r.status === 400 || r.status === 404 ? "addr" : "upstream" };
  const j = await r.json();
  if (!j.routes || !j.routes[0]) return { error: "addr" };
  return { km: (j.routes[0].distanceMeters || 0) / 1000, sec: parseInt(String(j.routes[0].duration || "0"), 10) || 0 };
}

// Prüft, ob eine Adresse wirklich existiert (Google Places): Straße mit Hausnummer und PLZ müssen gefunden werden.
export async function checkAddr(env, addr) {
  const a = String(addr || "").trim();
  const plz = (a.match(/\b(\d{5})\b/) || [])[1] || "";
  const num = (a.match(/(\d+\s*[a-zA-Z]?)\s*,/) || [])[1] || "";
  if (!plz || !num || !env.GOOGLE_MAPS_KEY) return { error: "addr" };
  // Straßenname muss zum gefundenen Treffer passen (sonst nimmt Google eine ähnliche Straße)
  const sn = (s) => String(s || "").toLowerCase().replace(/ß/g, "ss").replace(/strasse|str\./g, "str").replace(/[^a-z0-9äöü]/g, "");
  const sIn = sn((a.match(/^(.*?)\s*\d/) || [])[1]);
  if (sIn.length < 3) return { error: "addr" };
  const key = "av2:" + (await shortHash(a.toLowerCase()));
  if ((await env.DATA.get(key)) === "ok") return { ok: true };
  const r = await fetch("https://places.googleapis.com/v1/places:searchText", { method: "POST", headers: { "content-type": "application/json", "X-Goog-Api-Key": env.GOOGLE_MAPS_KEY, "X-Goog-FieldMask": "places.addressComponents,places.formattedAddress" }, body: JSON.stringify({ textQuery: a, languageCode: "de", regionCode: "DE" }) });
  if (!r.ok) return { error: "upstream" };
  const j = await r.json().catch(() => ({}));
  const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, "");
  const p = (j.places || []).find((x) => {
    const c = x.addressComponents || [];
    const get = (t) => (c.find((k) => (k.types || []).includes(t)) || {}).longText || "";
    const rt = sn(get("route"));
    return get("postal_code") === plz && norm(get("street_number")) === norm(num) && !!rt && (rt === sIn || rt.startsWith(sIn) || sIn.startsWith(rt));
  });
  if (!p) return { error: "addr" };
  await env.DATA.put(key, "ok", { expirationTtl: 30 * 86400 });
  return { ok: true, formatted: p.formattedAddress || a };
}

export async function handleRoute(b, req, env) {
  if (!env.GOOGLE_MAPS_KEY) return json({ error: "nokey" }, 503);
  let addr = str(b.addr, 200);
  if (addr.length < 6) return json({ error: "addr" }, 400);
  if (!/\d{5}/.test(addr) && !addr.includes(",")) addr += ", Krefeld"; // ohne Ort: Krefeld annehmen
  // Missbrauchsschutz: höchstens 15 Berechnungen pro IP in 10 Minuten
  const ipHash = await shortHash(req.headers.get("cf-connecting-ip") || "unbekannt");
  const rlKey = `rr:${ipHash}:${Math.floor(Date.now() / 600000)}`;
  const count = Number((await env.DATA.get(rlKey)) || 0);
  if (count >= 15) return json({ error: "limit" }, 429);
  await env.DATA.put(rlKey, String(count + 1), { expirationTtl: 1200 });
  const v = await checkAddr(env, addr);
  if (v.error) return json({ error: v.error }, v.error === "addr" ? 422 : 502);
  const r = await routeKm(env, addr);
  if (r.error) return json({ error: r.error }, r.error === "addr" ? 422 : 502);
  return json({ km: Math.round(r.km * 10) / 10, ...tierFor(r.km) });
}

// ---------- Google-Bewertung (Places API, New) ----------
// Holt Bewertung und Anzahl für den Laden und speichert sie unter "rating". Höchstens einmal in 20 Stunden; bei Fehlern frühestens nach 30 Minuten erneut.
export async function refreshRating(env) {
  const kv = env.DATA;
  const fail = async (s) => { await kv.put("rtstatus", s); await kv.put("rtwait", String(Date.now() + 1800000)); };
  try {
    if (!env.GOOGLE_MAPS_KEY) return;
    const cur = await getJSON(kv, "rating");
    if (cur && cur.source === "google" && Date.now() - cur.updated < 20 * 3600000) return;
    if (Date.now() < (Number(await kv.get("rtwait")) || 0)) return;
    const H = { "content-type": "application/json", "X-Goog-Api-Key": env.GOOGLE_MAPS_KEY };
    let pid = await kv.get("gplace");
    if (!pid) {
      const r = await fetch("https://places.googleapis.com/v1/places:searchText", { method: "POST", headers: { ...H, "X-Goog-FieldMask": "places.id,places.formattedAddress" }, body: JSON.stringify({ textQuery: "Pizza & Baguettehaus am Königspalast, Westparkstraße 102, 47803 Krefeld", languageCode: "de", regionCode: "DE" }) });
      if (!r.ok) return fail("suche-" + r.status);
      const j = await r.json().catch(() => ({}));
      const hit = (j.places || []).find((p) => /Westparkstra/i.test(p.formattedAddress || ""));
      if (!hit) return fail("nicht-gefunden");
      pid = hit.id;
      await kv.put("gplace", pid);
    }
    const r2 = await fetch("https://places.googleapis.com/v1/places/" + encodeURIComponent(pid), { headers: { ...H, "X-Goog-FieldMask": "rating,userRatingCount,googleMapsUri" } });
    if (!r2.ok) return fail("details-" + r2.status);
    const d = await r2.json().catch(() => ({}));
    if (typeof d.rating !== "number" || !d.userRatingCount) return fail("keine-bewertung");
    await setJSON(kv, "rating", { score: String(d.rating), count: d.userRatingCount, source: "google", url: d.googleMapsUri || "", updated: Date.now() });
    await putStatus(kv, "rtstatus", "ok");
  } catch (e) {
    await fail("ausnahme");
  }
}
