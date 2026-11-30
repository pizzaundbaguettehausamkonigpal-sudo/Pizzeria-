// Anmeldung Inhaber-/Mitarbeiterbereich (Sitzung, Sperre)
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { getJSON, json, rndHex, same, setJSON, sha256Hex, shortHash, sleep } from "./basis.js";
import { tgAll } from "./telegram.js";

// ---------- Anmeldung Inhaber-/Mitarbeiterbereich (P1.1) ----------
// Sperre: 5 falsche PINs je Gerät/IP in 15 Minuten -> 15 Minuten gesperrt. Zusätzlich gesamt 40 Fehlversuche in 15 Minuten
// (Angriff von vielen Adressen) -> Anmeldung für alle 15 Minuten gesperrt; Warnung per Telegram.
// Sitzungsschlüssel: 192 Bit Zufall, im Speicher nur als SHA-256-Prüfwert, 12 Stunden gültig, Abmelden löscht ihn.
export const ADM_TTL_S = 12 * 3600, PIN_WIN_S = 15 * 60, PIN_MAX_IP = 5, PIN_MAX_ALL = 40;

export async function adminLogin(b, req, env) {
  const kv = env.DATA;
  const ipKey = "pinf:" + (await shortHash(req.headers.get("cf-connecting-ip") || "unbekannt"));
  const ipFails = Number(await kv.get(ipKey)) || 0, allFails = Number(await kv.get("pinf:all")) || 0;
  if (ipFails >= PIN_MAX_IP || allFails >= PIN_MAX_ALL) return json({ error: "locked", minutes: PIN_WIN_S / 60 }, 429);
  const given = String(b.pin || "").trim();
  const isOwner = !!env.OWNER_PIN && same(given, String(env.OWNER_PIN).trim());
  const isStaff = !isOwner && !!env.STAFF_PIN && same(given, String(env.STAFF_PIN).trim());
  if (!isOwner && !isStaff) {
    await kv.put(ipKey, String(ipFails + 1), { expirationTtl: PIN_WIN_S });
    await kv.put("pinf:all", String(allFails + 1), { expirationTtl: PIN_WIN_S });
    if (allFails + 1 === PIN_MAX_ALL) await tgAll(env, "⚠️ Sehr viele falsche PIN-Eingaben im Inhaberbereich der Website. Die Anmeldung ist für " + PIN_WIN_S / 60 + " Minuten für alle gesperrt. Falls das nicht ihr wart: PINs in Cloudflare ändern (OWNER_PIN / STAFF_PIN).");
    await sleep(1000); // bremst das Ausprobieren von PINs
    return json({ error: "pin", left: Math.max(0, PIN_MAX_IP - ipFails - 1) }, 403);
  }
  await kv.delete(ipKey);
  const role = isOwner ? "owner" : "staff", token = rndHex(24), exp = Date.now() + ADM_TTL_S * 1000;
  await setJSON(kv, "adm:" + (await sha256Hex(token)), { role, exp, t: Date.now() }, { expirationTtl: ADM_TTL_S });
  return json({ ok: true, role, token, exp });
}

export async function adminSession(b, env) {
  const tok = String((b && b.sess) || "");
  if (!/^[0-9a-f]{48}$/.test(tok)) return null;
  const s = await getJSON(env.DATA, "adm:" + (await sha256Hex(tok)));
  if (!s || !(s.exp > Date.now()) || (s.role !== "owner" && s.role !== "staff")) return null;
  // PIN in Cloudflare geändert oder entfernt -> Mitarbeiter-Sitzungen enden mit dem fehlenden Secret
  if (s.role === "staff" && !env.STAFF_PIN) return null;
  if (s.role === "owner" && !env.OWNER_PIN) return null;
  return s;
}

export async function adminLogout(b, env) {
  const tok = String((b && b.sess) || "");
  if (/^[0-9a-f]{48}$/.test(tok)) await env.DATA.delete("adm:" + (await sha256Hex(tok)));
}
