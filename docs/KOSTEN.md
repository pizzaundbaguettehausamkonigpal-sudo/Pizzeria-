# Kosten und Grenzen der Dienste

Stand: 05.12.2026. Preise und Grenzen ändern sich. **Maßgeblich ist immer die Preisseite des Anbieters** (Links unten). Was hier ohne Quelle steht, ist eine Schätzung aus dem Code und nicht gemessen.

## Übersicht

| Dienst | Wofür | Tarif heute | Laufende Kosten | Wann wird es teurer? |
|---|---|---|---|---|
| **Cloudflare Workers** (Konto von Abuzer, in dem der Worker „pizzeria“ läuft) | Website, Server, Zeitsteuerung | **Workers Paid** (seit 30.11.2026) | 5 $ pro Monat plus Nutzung, gilt für das ganze Konto | erst bei sehr hoher Nutzung |
| Cloudflare KV | Bestellungen, Status, Umsatzbuch | in Workers Paid enthalten | 0 € zusätzlich | bei diesen Mengen praktisch nie |
| Cloudflare D1 | Kundenkonten, Zähler, Versand-Warteschlange | in Workers Paid enthalten | 0 € zusätzlich | bei diesen Mengen praktisch nie |
| Cloudflare R2 | Rechnungsarchiv | aktiviert, Gratisrahmen: 10 GB, 1 Mio. Schreib- und 10 Mio. Lesevorgänge pro Monat (laut Abo-Seite) | 0 € | erst bei sehr vielen Rechnungen (1 Rechnung ≈ 20–100 KB) |
| Google Maps Platform (Routes, Places) | Liefergebühr, Adressprüfung, Bewertung | Rechnungskonto „Pizzeria Königspalast“ (seit 05.12.2026), Budget-Warnung 10 € | je Abruf, nach einem monatlichen Freikontingent | bei vielen Lieferbestellungen mit neuen Adressen |
| Stripe | Online-Zahlung | ohne Grundgebühr | Gebühr pro Zahlung (Prozent + Festbetrag) | wächst mit dem Online-Umsatz |
| **Resend** (Konto von Abuzer) | E-Mails (Bestätigung, Rechnung) | **Pro** (seit 30.11.2026): 50.000 Mails pro Monat, keine Tagesgrenze | 20 $ pro Monat | erst über 50.000 Mails im Monat |
| Telegram | Bestellmeldungen, Bot | kostenlos | 0 € | – |
| GitHub | Quellcode, automatische Tests | kostenlos | 0 € | – |
| IONOS | Domain pizzeria-koenigspalast.de | Vertrag | jährlich (siehe IONOS-Rechnung) | – |
| Claude (claude.ai) | Fehlerbehebung per Telegram | Abo von Abuzer | im Abo enthalten | – |

## Grenzen im jetzigen Tarif

**Cloudflare:** Mit Workers Paid gelten die engen Free-Grenzen (1.000 KV-Schreibvorgänge pro Tag, 10 ms Rechenzeit pro Anfrage) nicht mehr. Maßgeblich sind die inklusiven Mengen auf der Preisseite.

**Resend:** Pro Bestellung gehen **2 bis 5 Mails** raus (im Code gezählt):
1. Bestellbestätigung an den Kunden
2. „fertig zur Abholung“ bzw. „unterwegs“ an den Kunden
3. Rechnungskopie an das Geschäftspostfach (nur bei Online-Zahlung)
4. Rechnung an den Kunden (nur bei Online-Zahlung und wenn angefordert)
5. „Hat's geschmeckt?“ am nächsten Tag, wenn angekreuzt

**Warnung:** Der Bot meldet in Telegram einmal im Monat, sobald 40.000 Mails verschickt wurden, und einmal am Tag, wenn Resend Mails wegen einer Grenze ablehnt. Der Selbsttest („check“) zeigt die Mails von heute und vom laufenden Kalendermonat.

## Was das System spart

- **Google-Adressprüfung:** Jede geprüfte Adresse wird 30 Tage gespeichert und nicht erneut abgefragt.
- **Google-Fahrstrecke:** Neu mit Paket 13 wird jede Adresse 7 Tage gespeichert. Stammkunden kosten dann keinen neuen Abruf.
- **Google-Bewertung:** Sie wird höchstens alle 20 Stunden abgefragt.
- **Bestellfenster im Inhaberbereich:** Es lädt nur die letzten 3 Tage (ältere auf Knopfdruck), nur solange es sichtbar ist, einmal pro Minute und höchstens 30 Minuten nach dem letzten Antippen. Vorher (alle 20 Sekunden, bis zu 300 Bestellungen) hätte ein offen liegendes Tablet die KV-Lesegrenze in etwa 2 Stunden aufgebraucht.
- **Statusadresse `/api/health`:** Sie liest nur und wird 60 Sekunden zwischengespeichert.

## Wo man die echten Zahlen sieht

| Dienst | Wo |
|---|---|
| Cloudflare | Workers & Pages → pizzeria → Metrics; Storage → KV → pizzeria → Metrics; R2 → Overview (Billable usage) |
| Google | console.cloud.google.com → Abrechnung → Berichte (Projekt der Website) |
| Stripe | Dashboard → Saldo/Auszahlungen → Gebühren |
| Resend | resend.com → Usage |

## Preisseiten der Anbieter

- Cloudflare Workers / KV / D1: https://developers.cloudflare.com/workers/platform/pricing/
- Cloudflare R2: https://developers.cloudflare.com/r2/pricing/
- Google Maps Platform: https://mapsplatform.google.com/pricing/
- Stripe Deutschland: https://stripe.com/de/pricing
- Resend: https://resend.com/pricing
