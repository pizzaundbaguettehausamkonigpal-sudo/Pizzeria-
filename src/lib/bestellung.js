// Bestellung: Checkout (Stripe/vor Ort), WhatsApp-Anfragen, Bestellliste
// Teil von src/worker.js (aufgeteilt in Paket 13). Verweise auf andere Teile stehen in den import-Zeilen.
import { ORDER_LIMIT, ORDER_TTL_S, autoMode, eurS, getJSON, json, okMail, rndHex, setJSON, shortHash, str } from "./basis.js";
import { checkAddr, routeKm, tierFor } from "./google.js";
import { db, setOrderNo } from "./datenbank.js";
import { queueOpen, sendConfirm } from "./versand.js";
import { checkWish, openNow } from "./oeffnung.js";
import { getOps, soldOutHit } from "./laden.js";
import { acctFromToken, loyalCount, saveAcctFromOrder } from "./konten.js";
import { priceCart } from "./speisekarte.js";
import { notifyTelegram } from "./telegram.js";
import { loadMenu } from "./karte.js";
import { planReminder } from "./erinnerung.js";

export const addrPartsOf = (b) => { const a = b && b.addrParts && typeof b.addrParts === "object" ? b.addrParts : {}; return { street: str(a.street, 100), hnr: str(a.hnr, 12), plz: str(a.plz, 5), city: str(a.city, 60) }; };

export const cartOf = (c) => {
  if (!Array.isArray(c) || !c.length) return null;
  const o = c.slice(0, 40).map((l) => ({ key: String((l && l.key) || "").slice(0, 30), sel: l && l.sel && typeof l.sel === "object" ? l.sel : {}, note: str(l && l.note, 200), qty: Math.max(1, Math.min(30, Math.floor(Number(l && l.qty)) || 1)) }));
  return JSON.stringify(o).length < 20000 ? o : null;
};

export async function saveOrder(b, req, env) {
  const kv = env.DATA;
  const name = str(b.name, 80);
  const lines = Array.isArray(b.lines) ? b.lines.slice(0, 40).map((l) => str(l, 400)).filter(Boolean) : [];
  if (!name || !lines.length) return json({ error: "invalid" }, 400);
  const email = str(b.email, 120);
  if (!okMail(email)) return json({ error: "email" }, 400);
  const wt = await checkWish(env, b.time, b.date);
  if (wt.error) return json({ error: "time" }, 400);
  // Missbrauchsschutz: gekürzter Prüfwert der IP-Adresse, nur für das Zählen
  const ipHash = await shortHash(req.headers.get("cf-connecting-ip") || "unbekannt");
  const rlKey = `rl:${ipHash}:${Math.floor(Date.now() / 600000)}`;
  const count = Number((await kv.get(rlKey)) || 0);
  if (count >= ORDER_LIMIT) return json({ error: "limit" }, 429);
  await kv.put(rlKey, String(count + 1), { expirationTtl: 1200 });
  const t = Date.now();
  const id = t + ":" + rndHex(6);
  const lief = b.type === "Lieferung";
  const addr = lief ? str(b.addr, 200) : "";
  // Preise, Liefergebühr und Entfernung rechnet der Server selbst (P1.4). Die Angaben des Browsers werden nur zum Vergleich gemerkt.
  const sv = await waPricing(env, req, b, lief, addr);
  const clientTotal = Math.max(0, Math.min(5000, Number(b.total) || 0));
  const rec = {
    id,
    t,
    name,
    type: lief ? "Lieferung" : "Abholung",
    addr,
    time: wt.time,
    date: wt.date,
    note: str(b.note, 500),
    lines: sv.lines || lines,
    total: sv.lines ? sv.total : clientTotal,
    fee: sv.fee,
    km: sv.km,
    email,
    phone: str(String(b.phone || "").replace(/[^\d+ ]/g, ""), 20),
    pay: "wa",
  };
  if (sv.items) rec.items = sv.items;
  if (!sv.lines) rec.priceNote = "Preise nicht geprüft (Warenkorb fehlte) – bitte in WhatsApp bestätigen";
  else if (Math.round(clientTotal * 100) !== Math.round(sv.total * 100)) rec.priceNote = "Browser zeigte " + eurS(clientTotal) + ", richtig sind " + eurS(sv.total);
  if (lief && sv.feeOpen) rec.priceNote = (rec.priceNote ? rec.priceNote + "; " : "") + "Liefergebühr konnte nicht berechnet werden – bitte in WhatsApp nennen";
  await setOrderNo(env, rec, false);
  await setJSON(kv, "o:" + id, rec, { expirationTtl: ORDER_TTL_S });
  await sendConfirm(env, rec);
  await queueOpen(env, id, ["confirm"]);
  await saveAcctFromOrder(env, b.token, { name, phone: rec.phone, ...(lief ? addrPartsOf(b) : {}), fulfil: rec.type, cart: cartOf(b.cart) }, rec);
  return json({ ok: true, no: rec.no, total: rec.total, fee: rec.fee });
}

// WhatsApp-Anfrage: Warenkorb mit den gleichen Regeln wie beim Bestellen bepreisen; Liefergebühr über die Fahrstrecke.
// Fehlt der Warenkorb (alte Seite im Browser-Cache) oder ist er ungültig, bleibt die Anfrage möglich, wird aber markiert.
export async function waPricing(env, req, b, lief, addr) {
  const out = { lines: null, total: 0, items: null, fee: 0, km: 0, feeOpen: false };
  try {
    const menu = await loadMenu(env);
    const PR = ((await getJSON(env.DATA, "prices")) || {}).prices || {};
    const pm = await getJSON(env.DATA, "pmode");
    const mode = lief ? "e" : pm && pm.until > Date.now() && (pm.mode === "d" || pm.mode === "e") ? pm.mode : autoMode();
    const p = priceCart(menu, PR, mode, b.cart);
    if (!p.error) {
      out.lines = p.lines.map((x) => `${x.qty}x ${x.name} – ${eurS(x.unit * x.qty)}` + x.det.map((d) => `\n   ${d}`).join("") + (x.note ? `\n   Anmerkung: ${x.note}` : ""));
      out.total = p.sum;
      out.items = p.lines.map((x) => ({ key: x.key, name: x.name, det: x.det, note: x.note, qty: x.qty, unit: x.unit, cat: x.cat, vat: x.vat }));
    }
  } catch (e) { console.log("WhatsApp-Preisprüfung Fehler", String(e)); }
  if (lief) {
    try {
      if (!env.GOOGLE_MAPS_KEY || addr.length < 6) throw new Error("keine Route");
      let a = addr;
      if (!/\d{5}/.test(a) && !a.includes(",")) a += ", Krefeld";
      const r = await routeKm(env, a);
      if (r.error) throw new Error(r.error);
      out.fee = tierFor(r.km).fee;
      out.km = Math.round(r.km * 10) / 10;
    } catch (e) { out.feeOpen = true; }
  }
  return out;
}

// Bestellungen auflisten, neueste zuerst. Die Schlüssel heißen "o:<Zeitstempel>:<zufall>": Zeitraum und Reihenfolge
// werden am Schlüsselnamen erkannt, gelesen werden nur die passenden Bestellungen (höchstens max).
// Wichtig für die Tagesgrenzen von Cloudflare KV im Free-Tarif (100.000 Lesezugriffe, 1.000 Listenabfragen).
export async function listOrders(kv, sinceMs = 0, max = 300) {
  const names = [];
  let cursor;
  do {
    const r = await kv.list({ prefix: "o:", cursor, limit: 1000 });
    for (const k of r.keys) { const t = Number(k.name.split(":")[1]) || 0; if (t >= sinceMs) names.push([t, k.name]); }
    cursor = r.list_complete ? null : r.cursor;
  } while (cursor);
  names.sort((a, b) => b[0] - a[0]);
  const all = await Promise.all(names.slice(0, max).map(([, n]) => getJSON(kv, n)));
  return all.filter(Boolean).sort((a, b) => b.t - a.t);
}

export async function stripePost(env, path, params) {
  const r = await fetch("https://api.stripe.com/v1/" + path, {
    method: "POST",
    headers: { Authorization: "Bearer " + env.STRIPE_SECRET_KEY, "content-type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });
  return { ok: r.ok, status: r.status, j: await r.json().catch(() => ({})) };
}

// Schalter für die Online-Zahlung: auf true setzen, um sie wieder einzuschalten (zusammen mit der Seite, siehe Git-Verlauf)
export const PAY_ENABLED = true;

export async function handleCheckout(b, req, env) {
  const vorOrt = b.payMode === "vorort"; // Bestellung mit Bezahlung bei Abholung/Lieferung (bar oder Karte)
  if (!PAY_ENABLED || (!vorOrt && (!env.STRIPE_SECRET_KEY || !env.STRIPE_WEBHOOK_SECRET))) return json({ error: "nopay" }, 503);
  const kv = env.DATA;
  // Missbrauchsschutz: höchstens 8 Zahlungsversuche pro IP in 10 Minuten
  const ipHash = await shortHash(req.headers.get("cf-connecting-ip") || "unbekannt");
  const rlKey = `ck:${ipHash}:${Math.floor(Date.now() / 600000)}`;
  const cnt = Number((await kv.get(rlKey)) || 0);
  if (cnt >= 8) return json({ error: "limit" }, 429);
  await kv.put(rlKey, String(cnt + 1), { expirationTtl: 1200 });
  // Hat der Inhaber auf "geschlossen" gestellt?
  const st = await getJSON(kv, "status");
  if (st && st.state === "closed" && st.expires > Date.now() && !String(b.date || "").trim()) return json({ error: "closed" }, 409);
  const name = str(b.name, 80);
  const lief = b.fulfil === "Lieferung";
  if (!name) return json({ error: "name" }, 400);
  const phoneRaw = String(b.phone || "").replace(/[^\d+]/g, "");
  const phoneDigits = phoneRaw.replace(/\D/g, "");
  if (phoneDigits.length < 8 || phoneDigits.length > 15) return json({ error: "phone" }, 400);
  const phone = phoneRaw.slice(0, 20);
  const mailRaw = str(b.email, 120);
  const mail = okMail(mailRaw) ? mailRaw : "";
  if (!mail) return json({ error: "email" }, 400);
  const invEmail = b.invoice || b.invoiceEmail ? mail : ""; // Rechnung geht an die Bestell-E-Mail (auch bei Zahlung vor Ort, dann nach Bezahlung)
  const addr = lief ? str(b.addr, 200) : "";
  if (lief && addr.length < 6) return json({ error: "addr" }, 400);
  const billAddr = !lief && invEmail ? str(b.billAddr, 200) : "";
  if (!lief && invEmail) { const v0 = await checkAddr(env, billAddr); if (v0.error) return json({ error: "billaddr" }, 422); }
  const wt = await checkWish(env, b.time, b.date);
  if (wt.error) return json({ error: "time" }, 400);
  // Sofortbestellung (ohne Wunschzeit) nur, wenn der Laden jetzt wirklich geöffnet ist – auch bei direkten API-Aufrufen
  if (!wt.time && !wt.date && !(await openNow(env))) return json({ error: "closed" }, 409);
  // Preise serverseitig nachrechnen
  const menu = await loadMenu(env);
  const PRd = await getJSON(kv, "prices");
  const PR = (PRd && PRd.prices) || {};
  const pm = await getJSON(kv, "pmode");
  const mode = lief ? "e" : pm && pm.until > Date.now() && (pm.mode === "d" || pm.mode === "e") ? pm.mode : autoMode();
  const priced = priceCart(menu, PR, mode, b.cart);
  if (priced.error) return json({ error: "cart" }, 400);
  const ops = await getOps(env);
  if (lief && ops.delOff && !wt.date) return json({ error: "nodelivery" }, 409);
  const so = soldOutHit(menu, b.cart, ops.out);
  if (so) return json({ error: "soldout", item: so }, 409);
  // Treue-Rabatt: 10 % auf Speisen und Getränke bei jeder 10. Bestellung mit Kundenkonto (nicht auf Liefergebühr und Trinkgeld)
  const origSum = priced.sum;
  let loyal = 0;
  try {
    const lc = b.token && env.DB ? await acctFromToken(env, b.token) : null;
    if (lc && (await loyalCount(await db(env), lc.id)) % 10 === 9) {
      for (const x of priced.lines) { const u = Math.round(x.unit * 100), d = Math.round(u * 0.9); if (d < u) { x.det.push("10 % Treue-Rabatt (statt " + eurS(x.unit) + ")"); x.unit = d / 100; } }
      priced.sum = Math.round(priced.lines.reduce((a, x) => a + Math.round(x.unit * 100) * x.qty, 0)) / 100;
      loyal = Math.round((origSum - priced.sum) * 100) / 100;
    }
  } catch (e) {}
  const acctData = { name, phone, ...(lief || invEmail ? addrPartsOf(b) : {}), fulfil: lief ? "Lieferung" : "Abholung", cart: cartOf(b.cart) };
  let fee = 0, km = 0, tip = 0, driveMin = 0;
  if (lief) {
    if (!env.GOOGLE_MAPS_KEY) return json({ error: "route" }, 503);
    let a = addr;
    if (!/\d{5}/.test(a) && !a.includes(",")) a += ", Krefeld";
    const v = await checkAddr(env, a);
    if (v.error) return json({ error: v.error === "addr" ? "addr" : "route" }, v.error === "addr" ? 422 : 502);
    const r = await routeKm(env, a);
    if (r.error) return json({ error: r.error === "addr" ? "addr" : "route" }, r.error === "addr" ? 422 : 502);
    const t = tierFor(r.km);
    if (origSum < t.min) {
      if (!b.tipFill) return json({ error: "min", min: t.min }, 400);
      tip = Math.round((t.min - origSum) * 100) / 100; // Fehlbetrag wird als Trinkgeld aufgefüllt
    }
    fee = t.fee;
    km = Math.round(r.km * 10) / 10;
    driveMin = Math.ceil((r.sec || 0) / 60);
  }
  const total = Math.round((priced.sum + fee + tip) * 100) / 100;
  if (total > 500) return json({ error: "cart" }, 400);
  if (Math.round(Number(b.clientTotal) * 100) !== Math.round(total * 100)) return json({ error: "mismatch", total }, 409);
  // Bestellung bis zur Zahlung zwischenspeichern (2 Stunden)
  const t0 = Date.now();
  const id = `${t0}:${rndHex(6)}`;
  // Geheimer Schlüssel für die Bestellverfolgung auf der Website: nur wer ihn hat, sieht den Stand (P1.3)
  const trk = rndHex(16);
  const lines = priced.lines.map((x) => `${x.qty}x ${x.name} – ${eurS(x.unit * x.qty)}` + x.det.map((d) => `\n   ${d}`).join("") + (x.note ? `\n   Anmerkung: ${x.note}` : ""));
  if (vorOrt) {
    const rec = { id, t: t0, name, type: lief ? "Lieferung" : "Abholung", addr, time: wt.time, date: wt.date, review: !!b.review, loyal, note: str(b.note, 500), lines, total: priced.sum, fee, km, tip, driveMin, email: mail, invEmail, billAddr, phone, items: priced.lines.map((x) => ({ key: x.key, name: x.name, det: x.det, note: x.note, qty: x.qty, unit: x.unit, cat: x.cat, desc: x.desc, vat: x.vat })), paid: false, pay: "vorort", trk };
    await setOrderNo(env, rec, false);
    await setJSON(kv, `o:${id}`, rec, { expirationTtl: ORDER_TTL_S });
    // Kein Umsatz beim Eingang: gebucht wird erst, wenn die Bestellung als bezahlt markiert ist (markPaid)
    if ((await notifyTelegram(env, rec)) === "ok") { rec.tgDone = true; await setJSON(kv, `o:${id}`, rec, { expirationTtl: ORDER_TTL_S }); }
    await sendConfirm(env, rec);
    await queueOpen(env, id, ["tg", "confirm"]);
    await planReminder(env, rec);
    await saveAcctFromOrder(env, b.token, acctData, rec);
    return json({ ok: true, no: rec.no, id, trk });
  }
  await setJSON(kv, `p:${id}`, { id, t: t0, name, type: lief ? "Lieferung" : "Abholung", addr, time: wt.time, date: wt.date, review: !!b.review, loyal, note: str(b.note, 500), lines, total: priced.sum, fee, km, tip, driveMin, email: mail, billAddr, phone, items: priced.lines.map((x) => ({ key: x.key, name: x.name, det: x.det, note: x.note, qty: x.qty, unit: x.unit, cat: x.cat, desc: x.desc, vat: x.vat })), invEmail, cid: ((await acctFromToken(env, b.token)) || {}).id || null, cart: acctData.cart, paid: false, pay: "stripe", trk }, { expirationTtl: 7200 });
  // Stripe-Checkout-Sitzung anlegen
  const origin = new URL(req.url).origin;
  const p = new URLSearchParams();
  p.set("mode", "payment");
  p.set("locale", "de");
  p.set("success_url", origin + "/?bezahlt=1&o=" + encodeURIComponent(id) + "&t=" + trk);
  p.set("cancel_url", origin + "/?bezahlt=0");
  p.set("client_reference_id", id.replace(":", "-"));
  p.set("metadata[order_id]", id);
  p.set("payment_intent_data[metadata][order_id]", id);
  p.set("payment_intent_data[description]", `Bestellung ${name} (${lief ? "Lieferung" : "Abholung"})`);
  p.set("custom_text[submit][message]", "Mit Klick auf „Bezahlen“ bestellst du verbindlich und zahlungspflichtig. Bei frisch zubereiteten, schnell verderblichen Speisen besteht kein Widerrufsrecht.");
  p.set("expires_at", String(Math.floor(Date.now() / 1000) + 1860));
  let n = 0;
  const item = (nm, desc, cents, q) => {
    p.set(`line_items[${n}][price_data][currency]`, "eur");
    p.set(`line_items[${n}][price_data][product_data][name]`, nm);
    if (desc) p.set(`line_items[${n}][price_data][product_data][description]`, desc.slice(0, 480));
    p.set(`line_items[${n}][price_data][unit_amount]`, String(cents));
    p.set(`line_items[${n}][quantity]`, String(q));
    n++;
  };
  for (const x of priced.lines) item(x.name, [...x.det, x.note ? "Anmerkung: " + x.note : ""].filter(Boolean).join(" · "), Math.round(x.unit * 100), x.qty);
  if (fee > 0) item("Liefergebühr", `${String(km).replace(".", ",")} km Fahrstrecke`, Math.round(fee * 100), 1);
  if (tip > 0) item("Trinkgeld (Aufrundung auf den Mindestbestellwert)", "", Math.round(tip * 100), 1);
  const r = await stripePost(env, "checkout/sessions", p);
  if (!r.ok || !r.j.url) {
    await kv.delete(`p:${id}`);
    return json({ error: "stripe" }, 502);
  }
  await saveAcctFromOrder(env, b.token, acctData);
  return json({ url: r.j.url });
}
