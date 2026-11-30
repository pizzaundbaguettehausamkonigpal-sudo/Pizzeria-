# Abschluss des technischen Upgrades

Zeitraum: 30.11.2026 · 14 Pakete · 13 Pull Requests (#1–#13) · jedes Paket einzeln geprüft, gemergt und live kontrolliert

## Ergebnis in einem Satz

Die Website rechnet, bucht, archiviert und meldet jetzt nachvollziehbar und abgesichert. Umsatz zählt erst nach Zahlung, Rechnungen gehen nicht mehr verloren, Fehler werden erkannt und gemeldet, und jede Änderung wird vor dem Live-Gang automatisch geprüft (120 Tests, ESLint).

## Was umgesetzt wurde

| Paket | Thema | PR | Kern |
|---|---|---|---|
| 1 | Testgrundlage | #1 | Node-Tests mit nachgebauten Diensten, GitHub Action |
| 2 | Öffnungsprüfung im Server (P0.2) | #1 | Sofortbestellung nur bei geöffnetem Laden, auch bei direkten API-Aufrufen |
| 3 | Umsatz nach Zahlung (P0.1) | #2 | Buchung erst bei Zahlung mit Zahlzeitpunkt; Knöpfe 💶 Bar / 💳 Karte; Berichte nach Zahlart; offene Posten |
| 4 | Stripe & Nummern (P0.4) | #3 | Jede Stripe-Meldung nur einmal; Betrags-/Währungsprüfung; Erstattungen erfasst; atomare Bestell-/Rechnungsnummern (D1) |
| 5 | Versand-Warteschlange (P0.5) | #4 | Telegram, Bestätigung, Rechnung werden bei Störung wiederholt; „rechnung NR“ |
| 6 | Sicherheit (P1.2–P1.4) | #5 | XSS-Schutz (Arena-Termine); Bestellverfolgung nur mit Schlüssel; WhatsApp-Preise vom Server |
| 7 | Anmeldung (P1.1) | #6 | PIN nur bei der Anmeldung, danach Sitzung; Sperre nach Fehlversuchen |
| 8 | Speisekarte (P0.3) | #7 | Eine Quelle (`menu.json`), Prüfung, Cent-genaue Rechnung |
| 9 | Allergene, Pfand, Steuer (P1.5–P1.8) | #8 | Felder, Prüfung, Anzeige vorbereitet; **keine Werte erfunden**; Klärungsliste |
| 10 | Rechnungsarchiv (P1.9) | #9 | Cloudflare R2 (EU), nie überschrieben; Storno mit Stornorechnung |
| 11 | Betrieb (P2.1–P2.4) | #10 | Testmodus nur bewusst; robuste Arena-Termine; besserer Selbsttest; `/api/health`; Überwachungsanleitung |
| 12 | Handy & Barrierefreiheit (P2.5, P2.6) | #11 | Warenkorb-Leiste auf dem Handy repariert; Tippflächen; Tastatur, Vorleseprogramme |
| 13 | Aufbau & Kosten (P3.1, P3.3, P3.4) | #12 | 21 Module; ESLint; weniger KV-Schreibvorgänge; Kostenübersicht; Vorschau-Builds abgeschaltet |
| 14 | Abschluss | #13 | Diese Dokumentation und die Anleitung für die Inhaberin |

Bei der Arbeit gefundene und behobene **Fehler, die schon live waren**:
- Vor-Ort-Umsatz wurde schon beim Eingang gezählt, auch ohne Abholung.
- Bestellungen konnten bei gleichzeitigen Zugriffen dieselbe Nummer bekommen.
- Termine eines gestörten Monats konnten verschwinden.
- Die Warenkorb-Leiste war auf dem Handy ein roter Kreis über den Knöpfen.
- Bei der Aufteilung fielen 5 fehlende Verweise auf, die erst im Betrieb aufgefallen wären.

## Dokumente

| Datei | Für wen | Inhalt |
|---|---|---|
| `docs/ANLEITUNG_INHABER.md` | Inhaberin, Mitarbeiter | Alltag mit Telegram und Website |
| `docs/LEGAL_REVIEW.md` | Inhaber, Steuerberater | Allergene, Pfand, Steuerfragen, Datenschutz |
| `docs/MONITORING.md` | Inhaber | Externe Überwachung einrichten, was bei Warnungen tun |
| `docs/KOSTEN.md` | Inhaber | Kosten und Grenzen aller Dienste |
| `docs/ARCHITEKTUR.md` | Entwickler, Claude | Aufbau des Codes, Regeln für Änderungen |
| `docs/BESTANDSAUFNAHME.md` | Entwickler | Ausgangslage und Umsetzungsplan |

## Offen: Was die Inhaber noch tun sollten

| Wichtigkeit | Aufgabe | Wo |
|---|---|---|
| hoch | **Allergene und Zusatzstoffe** je Gericht eintragen lassen (bis dahin nur Hinweis auf Telefon/Laden) | `docs/LEGAL_REVIEW.md` |
| hoch | **Fragen an den Steuerberater**: Steuersätze, Trinkgeld/Aufstockung, Pfand, E-Rechnung, Aufbewahrung/GoBD | `docs/LEGAL_REVIEW.md` |
| mittel | **Externe Überwachung** einrichten (ca. 10 Minuten) | `docs/MONITORING.md` |
| mittel | **Workers Paid** (5 $/Monat) erwägen, sobald regelmäßig 40+ Website-Bestellungen am Tag kommen | `docs/KOSTEN.md` |
| mittel | Zwei-Faktor-Anmeldung für Cloudflare, GitHub, Stripe, Google, Resend aktivieren; Schlüssel regelmäßig erneuern | jeweiliger Dienst |
| niedrig | **Pfand** je Getränk eintragen | `docs/LEGAL_REVIEW.md` |
| niedrig | Ungenutztes, leeres R2 im separaten Cloudflare-Geschäftskonto kündigen oder lassen (kostet nichts) | Cloudflare → R2 |
| niedrig | Optional: Bucket-Sperre für das Rechnungsarchiv nach Rücksprache mit dem Steuerberater | `docs/LEGAL_REVIEW.md` |
| niedrig | Langfristig: die Website ins Geschäftskonto von Cloudflare umziehen (eigenes Projekt) | – |

## Ehrlich: Was nicht geprüft werden konnte

- **Echte Zahlungen, echte Mails, echte Bestellungen**: Sie wurden absichtlich nie ausgelöst. Getestet wurde mit nachgebauten Diensten und mit absichtlich ungültigen Anfragen an den Live-Server, die keine Bestellung anlegen.
- **Erste echte Vor-Ort-Bestellung mit Bar/Karte-Knopf, erste archivierte Rechnung, erste Erstattung**: Diese Abläufe sind in Tests abgedeckt, im Betrieb aber erst beim ersten echten Fall sichtbar. Bitte nach dem ersten Mal kurz prüfen:
  - Ist die Rechnung in R2 unter `rechnungen/JJJJ/MM/` abgelegt?
  - Stimmt der Tagesbericht?
- **Anmeldung mit echter PIN** wurde von euch getestet (✔ 30.11.2026).
- **Handy**: geprüft in Handygröße im Browser, nicht auf einem echten Gerät.
- **Rechenzeit im Free-Tarif**: Das Erstellen der Rechnungs-PDFs ist die aufwendigste Aufgabe. Wenn Rechnungen sporadisch in der Warteschlange hängen bleiben, ist Workers Paid die Lösung (`docs/KOSTEN.md`).
- **Rechtliches** (Allergene, Steuer, Datenschutz, Aufbewahrung): Es wurde nichts zugesichert. Alles Offene steht in `docs/LEGAL_REVIEW.md`.

## Wie es weitergeht

- **Änderungen** laufen weiter über Pull Requests: per Claude (Telegram „🔧 Mit Claude beheben“ / „frage …“) oder per Entwickler. GitHub prüft jeden PR automatisch, und online geht nur, was gemergt ist.
- **Bei Problemen** erst „check“ in Telegram schreiben. Der Selbsttest sagt, wo es hakt.
