# Rechnungen nur online, Monatsabrechnung für Online-Bestellungen

Vom Inhaber-Team am 05.12.2026 so freigegeben.

## Ziel
- Das System stellt Rechnungen nur für **online (Stripe) bezahlte** Bestellungen aus (Lieferung und Abholung) und legt nur diese ins Archiv.
- Zahlung vor Ort (bar oder Karte): keine Rechnung vom System. Kunden verlangen sie beim Fahrer bzw. im Laden. Die Einnahme gehört in die Kasse.
- An Kunden geht eine Rechnung nur auf Wunsch. Mails und Bot melden nicht, ob jemand eine wollte.
- Monatlich eine Abrechnung über die Online-Einnahmen.

## Ansätze
1. **Eigene Abrechnung aus Umsatzbuch plus Stripe-Daten (gewählt):** Steuersätze kommen aus dem Umsatzbuch, Gebühren und Auszahlungen aus Stripe.
2. Nur die Stripe-Berichte nutzen: kennt die Aufteilung 7 % / 19 % nicht.
3. Bisherige Aufstellung mit Filter: ohne PDF, Erstattungsaufteilung und Kontoabgleich.

## Regeln
- Schon ausgestellte Rechnungen für Zahlungen vor Ort bleiben gültig, archiviert, erneut versendbar und stornierbar. Nichts wird gelöscht.
- Der Aufschlag auf den Mindestbestellwert (früher „Trinkgeld“) wird versteuert, anteilig mit 7 % und 19 %. Bereits archivierte Rechnungen werden beim erneuten Senden unverändert dargestellt.
- Monatsabrechnung am 1. des Monats an die Geschäftsmail: PDF, CSV je Bestellung, CSV je Artikel, zusätzlich im Archiv unter `abrechnungen/JJJJ/` (nie überschrieben). Die Sicherung der Kundenkonten hängt wie bisher an.
- Erstattungen zählen im Monat der Erstattung, werden im Verhältnis 7 % / 19 % der ursprünglichen Bestellung abgezogen und einzeln gelistet. Ohne ursprüngliche Buchung wird nichts aufgeteilt, sondern darauf hingewiesen.
- Stripe-Gebühren und Auszahlungen kommen aus `balance_transactions`. Darf der Schlüssel das nicht lesen, steht ein Hinweis in der Abrechnung.
- Keine Aussage zur Rechts- oder GoBD-Konformität. Steuerliche Punkte bestätigt der Steuerberater.

## Umsetzung
1. `rechnung.js`, `versand.js`, `telegram.js`, `bestellung.js`, `archiv.js`: Rechnung nur bei Online-Zahlung. Tests in `archiv`, `versand`, `umsatz`.
2. `umsatz.js`, `rechnung.js` und Texte: Aufschlag versteuern. Test in `umsatz`.
3. Neu `abrechnung.js` (`monthlyReport(env, forceMonth)`, `stripeMonth(env, from, to)`), ersetzt die Funktion in `berichte.js`. Test `abrechnung`.
4. `public/index.html`, `public/datenschutz.html`, `docs/`: Texte anpassen.
