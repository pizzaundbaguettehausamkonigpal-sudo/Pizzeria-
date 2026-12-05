# Aufbau des Codes

Stand: 30.11.2026 (Paket 13)

## Überblick

```
public/            Website (eine Seite: index.html), Speisekarte (menu.json), Bilder, Impressum, Datenschutz
src/worker.js      Einstieg des Servers: leitet Anfragen weiter (fetch) und startet die Zeitsteuerung (scheduled)
src/lib/*.js       Server-Funktionen nach Themen (siehe Tabelle)
test/*.test.mjs    automatische Tests (npm test), nur mit nachgebauten Diensten
scripts/           Hilfsskripte (npm run menu: Kopie der Speisekarte in index.html erzeugen)
docs/              Bestandsaufnahme, Kosten, Überwachung, offene Punkte für die Inhaber
wrangler.toml      Cloudflare-Einstellungen: Speicher (KV), Datenbank (D1), Archiv (R2), Zeitsteuerung
```

Cloudflare baut aus `src/worker.js` und allen importierten Dateien automatisch ein Paket (Wrangler). Es gibt keinen eigenen Build-Schritt.

## Die Teile in `src/lib/`

| Datei | Inhalt |
|---|---|
| `basis.js` | Grundbausteine: Konstanten, JSON/KV-Helfer, Zeit (Berlin), Formatierung |
| `api.js` | HTTP-API (`/api/…`) und Statusadresse `/api/health` |
| `app.js` | Schnittstelle für die A-Intdesign App (`/api/app/…`, nur Inhaber): Laden, Bestellstatus, bezahlt, Rechnung, Storno, Archiv, Prüfung, Zugänge – gleiche Funktionen wie der Bot |
| `anmeldung.js` | Anmeldung Inhaber-/Mitarbeiterbereich (Sitzung, Sperre) |
| `oeffnung.js` | Öffnungszeiten, Wunschzeit/Vorbestellung |
| `erinnerung.js` | Telegram-Erinnerungen vor Lieferungen und Abholungen mit Wunschzeit (D1 `reminders`, zweiter Bot `REMIND_BOT_TOKEN`) |
| `speisekarte.js` | Speisekarte: Prüfung (`validateMenu`) und Preisberechnung (`priceCart`) |
| `karte.js` | Speisekarten-Editor der Inhaberin: Änderungen (KV `menuov`) über `menu.json` legen (`loadMenu`), prüfen, speichern |
| `bestellung.js` | Checkout (Stripe/vor Ort), WhatsApp-Anfragen, Bestellliste |
| `stripe.js` | Stripe-Webhook: Zahlung, Idempotenz, Betragsprüfung, Erstattungen |
| `google.js` | Fahrstrecke/Liefergebühr, Adressprüfung, Google-Bewertung |
| `konten.js` | Kundenkonten (D1), Kunden-Anmeldung, Roboter-Prüfung (Turnstile) |
| `datenbank.js` | Datenbank (D1) und atomare Zähler für Bestell-/Rechnungsnummern |
| `versand.js` | E-Mail (Resend), Bestellbestätigung, Versand-Warteschlange |
| `rechnung.js` | Rechnungs-PDF, Steuersätze, Rechnungsversand |
| `archiv.js` | Rechnungsarchiv (R2) und Storno |
| `umsatz.js` | Umsatzbuch (nur bezahlte Bestellungen), Steueraufteilung |
| `abrechnung.js` | Monatsabrechnung der online bezahlten Bestellungen (PDF, CSV, Stripe-Abgleich) und Umsatz-Ansicht der Inhaber-App (`/api/app/revenue`) |
| `berichte.js` | Beliebte Gerichte, Tagesbericht, Bewertungs-Mails |
| `laden.js` | Steuerung im Laden: Wartezeit, Lieferung pausieren, Ausverkauft, Status-Knöpfe |
| `telegram.js` | Telegram-Bot: Nachrichten, Hauptmenü, Befehle, Webhook, bezahlt/Rechnung |
| `claude.js` | Claude-Fehlerbehebung und Fragen per Telegram |
| `termine.js` | Eventtage der YAYLA Arena |
| `rueckfrage.js` | Rückfrage „noch geöffnet?“ an Eventabenden |
| `selbsttest.js` | Täglicher Selbsttest aller Funktionen |

## Regeln für Änderungen

1. **Nie direkt auf `main`.** Jede Änderung kommt auf einen eigenen Branch mit Pull Request. Online geht nur, was gemergt ist.
2. **Tests laufen automatisch** bei jedem Pull Request (GitHub Actions):
   - Syntax aller Dateien,
   - die echten Module laden,
   - **ESLint** (kein Name darf verwendet werden, der nicht importiert ist),
   - Speisekarte aktuell,
   - alle Tests.
3. **Neue Funktion in einem Teil:**
   - mit `export` versehen,
   - im verwendenden Teil per `import { … } from "./teil.js";` einbinden.
   - ESLint meldet Vergessenes.
4. **Speisekarte:** Die Grundkarte steht in `public/menu.json` (danach `npm run menu`). Alltägliche Änderungen macht die Inhaberin im **Speisekarten-Editor** im Inhaberbereich: Sie liegen in KV `menuov` und werden beim Laden darübergelegt (`/api/menu`, `loadMenu`). Neue Gerichte nur **hinten** anfügen, weil die Warenkorb-Schlüssel an der Position hängen.
5. **Tests lokal:** `npm test`. Die Tests setzen alle Teile zu einem Skript zusammen, damit Uhrzeit und Internet nachgebaut werden können (siehe `test/helpers.mjs`).

## Daten

| Wo | Was | Aufbewahrung |
|---|---|---|
| KV `DATA` | Bestellungen `o:…`, Umsatzbuch `led:…`, Status, Preise, Termine, Sitzungen | Bestellungen 30 Tage, Umsatzbuch 400 Tage |
| D1 `pizzeria-kunden` | Kundenkonten, Zähler, Stripe-Ereignisse, Versand-Warteschlange | Konten: Löschung nach 2 Jahren ohne Nutzung |
| R2 `pizzeria-rechnungen` (EU) | Rechnungen (nur Online-Zahlung) und Stornorechnungen (PDF + JSON), Monatsabrechnungen unter `abrechnungen/` | dauerhaft, nie überschrieben |

Alle drei liegen im selben Cloudflare-Konto wie der Worker „pizzeria“ (das Website-Konto, nicht das separate Geschäftskonto von Cloudflare).
