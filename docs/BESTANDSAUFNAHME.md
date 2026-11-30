# Bestandsaufnahme und Umsetzungsplan

Stand: 30.11.2026 · Grundlage: Commit `1679a07` auf `main` (src/worker.js 1.781 Zeilen, public/index.html 1.128 Zeilen)

Dieses Dokument ist Schritt 1 des Upgrade-Auftrags. Es beschreibt, was es wirklich gibt, was fehlt, was riskant ist und in welcher Reihenfolge umgesetzt wird.

---

## 1. Welche Funktionen gibt es tatsächlich?

| Bereich | Wo (Funktion) | Stand |
|---|---|---|
| Speisekarte, Warenkorb, 3-Schritt-Checkout | index.html | vollständig |
| Vorbestellung bis 7 Tage | `checkWish`, index.html `slots()` | vollständig. **Sofortbestellung wurde serverseitig nicht gegen die Öffnungszeit geprüft** (behoben in P0.2) |
| Stripe Checkout + Webhook mit Signaturprüfung | `handleCheckout`, `verifyStripe`, `handleStripeWebhook` | idempotent über Stripe-Ereignis-IDs (D1), Betrag/Währung werden geprüft, Erstattungen (`charge.refunded`) werden getrennt erfasst (Paket 4) |
| Zahlung vor Ort | `handleCheckout` (vorort), `markPaid` | Umsatz wird erst nach Zahlung gebucht, mit Zahlzeitpunkt und Zahlart bar/Karte (P0.1, Paket 3) |
| WhatsApp-Anfrage | `saveOrder` | Preise, Liefergebühr und Strecke rechnet der Server; Abweichungen werden markiert (Paket 6) |
| Kundenkonten (D1), Treuerabatt | `handleAcct`, `loyalCount` | vollständig. Der Treuezähler zählt Vor-Ort-Bestellungen schon vor der Zahlung (`pay != 'wa'`) |
| Liefergebühr/Adresse (Google Routes/Places) | `routeKm`, `checkAddr`, `tierFor` | Adressprüfung 30 Tage, Fahrstrecke 7 Tage zwischengespeichert (Paket 13) |
| Rechnungs-PDF + Versand | `buildInvoicePdf`, `sendInvoice` | funktioniert. Steuersatz: gepflegter Wert je Artikel (`INFO.vat`), sonst Kategorie + Name „milch“ (`invRate`). Rechnungs- und Bestellnummern kommen aus einem atomaren Zähler in D1 (Paket 4) |
| Umsatzbuch + Monatsabrechnung | `addLedger`, `vatSplit`, `monthlyReport` | KV, 400 Tage. Rechnungen (PDF + Daten) zusätzlich dauerhaft in R2 `pizzeria-rechnungen` (EU), nie überschrieben; Storno per Stornorechnung S-… (Paket 10). Trinkgeld/Aufstockung als steuerfrei behandelt (P1.7) |
| Tagesbericht, Bewertungs-Mails | `dailyReport`, `reviewMails` | Der Tagesbericht gilt erst nach erfolgreicher Zustellung als erledigt (Paket 5). Bewertungs-Mails: Tages-Schlüssel weiterhin vorab |
| Telegram: Benachrichtigung + Status-Knöpfe | `notifyTelegram`, `setOrderStatus` | bei Ausfall automatische Wiederholung über die Versand-Warteschlange (Paket 5) |
| Telegram: Hauptmenü, Rechte, Webhook | `mainMenu`, `menuAction`, `tgWebhook`, `ownerIds` | vollständig |
| Arena-Termine | `refreshEvents`, `parseEvents` | Gestörte oder veränderte Monate behalten die bekannten Termine, Warnung per Telegram (Paket 11) |
| Öffnungsstatus + Rückfrage an Eventabenden | `computeStatus` (Website), `runAsk`, neu `openNow` | Regeln jetzt auch im Backend (P0.2) |
| Selbsttest + Claude-Fehlerbehebung (PR, Freigabe, Verwerfen, Rückgängig) | `selfCheck`, `claudeFix`, `prDecision`, `claudeReply` | vollständig. Selbsttest prüft zusätzlich Öffnungszeiten/Vorbestellung, Rechnungs-PDF und Archiv; `/api/health` für externe Überwachung (Paket 11) |
| Inhaber-/Mitarbeiter-PIN | `handleApi` | PIN nur noch bei der Anmeldung, danach Sitzung (12 Std.); Sperre nach 5 Fehlversuchen je Gerät bzw. 40 insgesamt (Paket 7). Mitarbeiter dürfen Preise ändern; **so gewollt** (Entscheidung vom 30.11.2026) |
| Turnstile | `humanOk` | vollständig |
| Speisekarte | `public/menu.json` ist die Quelle; die Kopie in index.html wird mit `npm run menu` erzeugt, die Seite lädt menu.json beim Start nach; Prüfung `validateMenu` (Paket 8) |
| Allergene, Pfandfelder, Steuerkategorie je Artikel | `menu.json` → `ALLERGENS`, `INFO` | Felder, Prüfung und Anzeige vorhanden; **Daten fehlen noch** (von den Inhabern, Paket 9) |
| Tests, GitHub Actions | `test/`, `.github/workflows/tests.yml` | **neu** (Paket 1) |

**Externe Dienste, die wirklich genutzt werden:**
- Cloudflare: Worker, KV, D1, Assets, Turnstile, Workers Builds
- Stripe
- Resend
- Google: Routes API und Places API (New)
- Telegram Bot API
- yayla-arena.de (Termine werden von der Seite gelesen)
- Claude-Routine (claude.ai)
- GitHub

`netlify/`, `netlify.toml` und die Abhängigkeit `@netlify/blobs` in `package.json` sind alt und werden nicht genutzt.

## 2. Abhängigkeiten

- **Bestellung:**
  1. `checkWish` und `openNow` (Zeit)
  2. `priceCart` (menu.json + Preise aus KV)
  3. `soldOutHit` (Ausverkauft)
  4. Google (nur bei Lieferung)
  5. `setOrderNo` (KV)
  6. `notifyTelegram`
  7. `sendConfirm` (Resend)
  8. `addLedger`
  9. D1 (Kundenkonto)
- **Online-Zahlung:** Stripe → Webhook → `o:<id>` → Rechnung, Umsatzbuch, Bestätigung, Bestellhistorie im Konto.
- **Vor Ort:** Telegram „N bezahlt“ → `markPaid` → Rechnung → Umsatzbuch.
- **Öffnungsstatus:** KV `status` (Status von Hand) + KV `events` + feste Zeiten.
- **Claude:** Selbsttest/Telegram → `fireClaude` → GitHub-PR → Telegram-Knöpfe → `/api/claude-reply`.

## 3. Riskante Änderungen

1. **Datenformat von Bestellungen (`o:<id>`) und Umsatzbuch (`led:`):** Telegram, Rechnung, Monatsbericht und Kundenkonto lesen diese Daten. Es kommen nur Felder dazu, alte bleiben lesbar.
2. **Nummernvergabe:** Die Umstellung auf D1 muss nahtlos bei der aktuellen Nummer weiterzählen.
3. **Speisekarte aus einer Quelle:** Die Schlüssel `kategorie|index|größe` stecken in Warenkörben, Kundenkonten („Nochmal bestellen“) und KV-Preisen. Die Reihenfolge der Artikel darf sich nicht verschieben.
4. **Anmeldung (PIN → Sitzung):** Der Inhaberbereich der Website muss gleichzeitig umgestellt werden.
5. **Öffnungsprüfung im Backend:** Ein Fehler hier würde alle Sofortbestellungen blockieren. Deshalb ist sie durch Tests abgesichert.
6. **Steuer (Trinkgeld/Aufstockung):** ändert Rechnungen und Monatsbericht. Wird erst nach Klärung mit dem Steuerberater umgestellt.

## 4. Arbeitsweise

- Jede Aufgabe kommt auf einen **eigenen Branch** mit **Pull Request**, nie direkt auf `main`. Online geht nur, was freigegeben und gemergt ist.
- Jede Änderung bekommt **automatische Tests** (`npm test`, Node-Testläufer, nachgebaute Dienste). Es gibt keine echten Zahlungen, Mails oder Bestellungen.
- Was nicht geklärt ist (Recht, Steuer, Allergene, Pfand), wird **technisch vorbereitet und dokumentiert, aber nie erfunden**.

## 5. Entscheidungen der Inhaber (30.11.2026)

- Vor-Ort-Zahlung im Bot mit Knöpfen **„💶 Bar bezahlt“ / „💳 Karte bezahlt“**. „N bezahlt“ als Text bleibt erhalten (Art unbekannt).
- **Rechnungsarchiv in Cloudflare R2** einrichten. Die Inhaber aktivieren R2 im Cloudflare-Konto.
- **Mitarbeiter-Rechte bleiben wie bisher:** Mitarbeiter dürfen weiter Preise ändern und den Laden öffnen/schließen. Kundenliste und Umsatz bleiben nur für Inhaber.

## 6. Umsetzungsplan (Reihenfolge)

| # | Paket | Inhalt | Status |
|---|---|---|---|
| 1 | Test-Grundlage (P3.2 Teil 1) | Node-Tests mit nachgebauten Diensten + GitHub Action | **erledigt** |
| 2 | P0.2 Öffnungsprüfung im Backend | `openNow()`, Sofortbestellung nur wenn geöffnet | **erledigt** |
| 3 | P0.1 Umsatzbuch nur nach Zahlung | Zahlungsstatus, Zahlzeitpunkt, bar/Karte, offene Posten | **erledigt** (PR) |
| 4 | P0.4 Idempotenz + Nummern in D1 | Stripe-Event-IDs, Betrag/Währung prüfen, atomare Zähler, Erstattungen | **erledigt** (PR) |
| 5 | P0.5 Versand-Warteschlange | Outbox in D1, Wiederholung per Cron, „Rechnung erneut senden“ im Bot | **erledigt** (PR) |
| 6 | P1.2 + P1.3 + P1.4 | XSS (Events, Anmerkungen), Tracking-Token, WhatsApp-Anfragen serverseitig rechnen | **erledigt** (PR) |
| 7 | P1.1 Anmeldung | Sitzungen, Sperre bei Fehlversuchen, Rollen wie bisher | **erledigt** (PR) |
| 8 | P0.3 Speisekarte aus einer Quelle | Website lädt menu.json, Validierung, Cent-Beträge | **erledigt** (PR) |
| 9 | P1.5–P1.8 | Felder für Allergene, Pfand, Steuerkategorie; Trinkgeld/Aufstockung | **technisch erledigt** (PR); Daten der Inhaber offen, siehe `docs/LEGAL_REVIEW.md` |
| 10 | P1.9 Rechnungsarchiv (R2) | Archiv, Stornoprozess | **erledigt** (PR); R2 aktiviert am 30.11.2026, Bucket `pizzeria-rechnungen` (EU) |
| 11 | P2.1–P2.4 | Demo-Modus nur bewusst, besserer Selbsttest, robustere Termine, Anleitung externe Überwachung | **erledigt** (PR), Anleitung `docs/MONITORING.md` |
| 12 | P2.5, P2.6 | Handy-Ansicht, Barrierefreiheit | **erledigt** (PR) |
| 13 | P3.1, P3.3, P3.4 | Modularisierung, Testumgebung, Kostenübersicht | **erledigt** (PR): Aufbau `docs/ARCHITEKTUR.md`, Kosten `docs/KOSTEN.md`; Vorschau-Builds: Empfehlung abschalten (Entscheidung Inhaber) |
| 14 | Abschluss | Abschlussdokumentation + Anleitung für die Inhaberin | **erledigt** (PR): `docs/ABSCHLUSS.md`, `docs/ANLEITUNG_INHABER.md` |

## 7. Was die Inhaber bestätigen müssen (wird in `docs/LEGAL_REVIEW.md` geführt)

- Allergene und Zusatzstoffe je Gericht (aus Rezepturen und Lieferantenangaben)
- Pfandbeträge je Getränk
- Steuerliche Behandlung von Trinkgeld und Mindestbestellwert-Aufstockung (Steuerberater)
- Steuerkategorie je Artikel (Speisen/Getränke, Sonderfälle wie Milchgetränke)
- Impressum und Datenschutz (DDG, Auftragsverarbeiter, Löschfristen)
- E-Rechnung bei Geschäftskunden
