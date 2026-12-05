// Schnittstelle für die A-Intdesign App (POST /api/app/…): dieselben Funktionen wie im Telegram-Bot.
// Nur mit Inhaber-Sitzung (Prüfung in api.js). Was der Bot als Antwort schreiben würde, geht als "message" an die App.
import { getJSON, json, setJSON } from "./basis.js";
import { ACCESS, markPaid, resendInvoice } from "./telegram.js";
import { getOps, outList, setOrderStatus, ST_NAME } from "./laden.js";
import { archiveInfo, stornoAsk, stornoDo } from "./archiv.js";
import { selfCheck } from "./selbsttest.js";
import { PAY_METHODS } from "./umsatz.js";
import { loadMenu } from "./karte.js";
import { revenueFile, revenueView } from "./abrechnung.js";

export const APP_CHAT = "app";
const SPECIAL = ["__p28", "__p24", "__bag"];

// Führt eine Bot-Funktion aus und sammelt ihre Antworten ein (tgApi leitet den Chat "app" hierher um).
// Warnungen an die Telegram-Empfänger gehen wie gewohnt weiter an Telegram.
async function bot(env, run) {
  const replies = [];
  const text = await run({ ...env, APP_REPLIES: replies });
  return json({ ok: true, message: replies.join("\n\n") || String(text || "") });
}

async function shop(env) {
  const ops = await getOps(env), menu = await loadMenu(env);
  const hidden = new Set(menu.HIDDEN || []);
  const dishes = [];
  for (const [c, C] of Object.entries(menu.MENU)) C.items.forEach((it, i) => { if (!hidden.has(c + "|" + i)) dishes.push(it[0]); });
  const blocked = outList(menu, ops.out).dishes.map((d) => d.name);
  const veg = menu.TOPS.filter((t) => t[1] !== "m").map((t) => t[0]);
  return json({ ops: { wait: ops.wait || null, delOff: !!ops.delOff, out: ops.out || [] }, tops: menu.TOPS.map((t) => t[0]), veg, dishes: [...new Set(dishes)], blocked });
}

async function saveOps(env, change) {
  const ops = await getOps(env);
  change(ops);
  await setJSON(env.DATA, "ops", ops);
  return shop(env);
}

const bad = () => json({ error: "invalid" }, 400);

export async function appApi(env, path, b) {
  if (path === "/app/shop") return shop(env);
  if (path === "/app/delivery") return typeof b.on === "boolean" ? saveOps(env, (o) => { o.delOff = !b.on; }) : bad();
  if (path === "/app/wait") {
    const n = b.minutes;
    if (!(n === 0 || (Number.isInteger(n) && n >= 10 && n <= 180))) return bad();
    return saveOps(env, (o) => { if (n) o.wait = n; else delete o.wait; });
  }
  if (path === "/app/soldout") {
    if (b.all === true) return saveOps(env, (o) => { o.out = []; });
    const term = String(b.term || "").trim().toLowerCase(), cur = (await getOps(env)).out || [];
    if (!term || typeof b.out !== "boolean") return bad();
    if (!b.out) return saveOps(env, (o) => { o.out = (o.out || []).filter((x) => x !== term); });
    const menu = await loadMenu(env);
    const known = SPECIAL.includes(term) || menu.TOPS.some((t) => t[0].toLowerCase() === term) || Object.values(menu.MENU).some((C) => C.items.some((it) => it[0].toLowerCase() === term));
    if (!known || (!cur.includes(term) && cur.length >= 30)) return bad();
    return saveOps(env, (o) => { o.out = [...new Set([...(o.out || []), term])]; });
  }
  if (path.startsWith("/app/order/")) {
    const no = String(b.no || "").toUpperCase();
    if (!/^O?\d{1,6}$/.test(no)) return bad();
    if (path === "/app/order/status") return Object.hasOwn(ST_NAME, b.status) ? bot(env, (e) => setOrderStatus(e, no, b.status, APP_CHAT)) : bad();
    if (path === "/app/order/paid") return Object.hasOwn(PAY_METHODS, b.method) ? bot(env, (e) => markPaid(e, no, APP_CHAT, b.method)) : bad();
    if (path === "/app/order/invoice") return bot(env, (e) => resendInvoice(e, no, APP_CHAT));
    // Storno wie im Bot in zwei Schritten: erst die Rückfrage, mit confirm: true wird storniert
    if (path === "/app/order/storno") return bot(env, (e) => (b.confirm === true ? stornoDo(e, APP_CHAT, no) : stornoAsk(e, APP_CHAT, no)));
  }
  if (path === "/app/revenue") return revenueView(env, b.ym);
  if (path === "/app/revenue/file") return revenueFile(env, b.ym, b.kind);
  if (path === "/app/archive") return bot(env, (e) => archiveInfo(e));
  if (path === "/app/check") return bot(env, (e) => selfCheck(e, true));
  if (path === "/app/access") return json({ services: ACCESS.map((a) => ({ key: a.k, icon: a.i, name: a.n, purpose: a.f, url: a.u, login: a.login, way: a.way, role: a.role, note: a.note })) });
  return json({ error: "not found" }, 404);
}
