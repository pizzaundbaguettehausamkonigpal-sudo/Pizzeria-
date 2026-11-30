# Kosten und Grenzen der Dienste

Stand: 30.11.2026. Preise und Grenzen ändern sich. **Maßgeblich ist immer die Preisseite des Anbieters** (Links unten). Was hier ohne Quelle steht, ist eine Schätzung aus dem Code und nicht gemessen.

## Übersicht

| Dienst | Wofür | Tarif heute | Laufende Kosten | Wann wird es teurer? |
|---|---|---|---|---|
| **Cloudflare Workers** (Website-Konto, in dem der Worker „pizzeria“ läuft) | Website, Server, Zeitsteuerung | **Free** (im Dashboard geprüft am 30.11.2026) | 0 € | Siehe Abschnitt „Wichtigste Grenze“ |
| Cloudflare KV | Bestellungen, Status, Umsatzbuch | im Free-Tarif enthalten | 0 € | ab 1.000 Schreibvorgängen am Tag (siehe unten) |
| Cloudflare D1 | Kundenkonten, Zähler, Versand-Warteschlange | im Free-Tarif enthalten | 0 € | bei diesen Mengen praktisch nie |
| Cloudflare R2 | Rechnungsarchiv | aktiviert, Gratisrahmen: 10 GB, 1 Mio. Schreib- und 10 Mio. Lesevorgänge pro Monat (laut Abo-Seite) | 0 € | erst bei sehr vielen Rechnungen (1 Rechnung ≈ 20–100 KB) |
| Google Maps Platform (Routes, Places) | Liefergebühr, Adressprüfung, Bewertung | Abrechnung über Google Cloud | je Abruf, nach einem monatlichen Freikontingent | bei vielen Lieferbestellungen mit neuen Adressen |
| Stripe | Online-Zahlung | ohne Grundgebühr | Gebühr pro Zahlung (Prozent + Festbetrag) | wächst mit dem Online-Umsatz |
| **Resend** | E-Mails (Bestätigung, Rechnung) | Free-Tarif: **100 Mails pro Tag, 3.000 pro Monat** (laut resend.com/pricing, 30.11.2026) | 0 € | **ab ca. 25 Bestellungen an einem Tag** (siehe unten) |
| Telegram | Bestellmeldungen, Bot | kostenlos | 0 € | – |
| GitHub | Quellcode, automatische Tests | kostenlos | 0 € | – |
| IONOS | Domain pizzeria-koenigspalast.de | Vertrag | jährlich (siehe IONOS-Rechnung) | – |
| Claude (claude.ai) | Fehlerbehebung per Telegram | Abo von Abuzer | im Abo enthalten | – |

## Wichtigste Grenze: Cloudflare KV im Free-Tarif

Der Free-Tarif von Workers KV erlaubt laut Cloudflare-Dokumentation **1.000 Schreibvorgänge pro Tag** (Lesevorgänge: 100.000 pro Tag). Wird die Grenze erreicht, schlagen Schreibvorgänge bis zum nächsten Tag fehl. Bestellungen könnten dann nicht gespeichert werden.

**Grobe Schätzung aus dem Code** (nicht gemessen):

| Was | Schreibvorgänge |
|---|---|
| Grundlast pro Tag (Zeitsteuerung, Telegram-Prüfung, Selbsttest, Termine, Berichte) | ca. 100–150 |
| eine Vor-Ort-Bestellung von Eingang bis „bezahlt“ inkl. Rechnung | ca. 12–15 |
| eine Online-Bestellung | ca. 10–12 |
| Status-Knöpfe (angenommen/fertig/unterwegs) | je 1 |

Daraus folgt: Ab etwa **50–60 Bestellungen an einem Tag** wird es knapp. Mit Paket 13 wurden die unnötigen Schreibvorgänge schon deutlich reduziert:
- Statuswerte werden nur noch bei Änderungen geschrieben.
- Die Telegram-Prüfung läuft alle 2 Stunden statt alle 30 Minuten.
- Der Herzschlag wird alle 20 Minuten geschrieben.

**Empfehlung:** Sobald an Eventtagen regelmäßig mehr als ca. 40 Bestellungen über die Website kommen, auf **Workers Paid** umstellen. Das kostet laut Cloudflare-Dashboard 5 $ pro Monat plus Nutzung, mit 10 Mio. Anfragen pro Monat inklusive und viel höheren KV-Grenzen. Das ist eine Kontoeinstellung, die die Inhaber selbst vornehmen (Cloudflare → Workers & Pages → Plans).

**Eine weitere Grenze im Free-Tarif:** bis zu 10 ms Rechenzeit pro Anfrage (laut Dashboard). Das Erstellen des Rechnungs-PDFs ist die rechenintensivste Aufgabe. Wenn Rechnungen sporadisch fehlen und die Versand-Warteschlange „nicht zugestellt“ meldet, kann das die Ursache sein. Auch dann hilft Workers Paid.

## Zweite wichtige Grenze: Resend (E-Mails) im Free-Tarif

Pro Bestellung gehen **3 bis 5 Mails** raus (im Code gezählt):
1. Bestellbestätigung an den Kunden
2. „fertig zur Abholung“ bzw. „unterwegs“ an den Kunden
3. Rechnungskopie an das Geschäftspostfach
4. Rechnung an den Kunden, wenn angefordert
5. „Hat's geschmeckt?“ am nächsten Tag, wenn angekreuzt

Bei 100 Mails pro Tag ist die Grenze also bei **etwa 25 Bestellungen an einem Tag** erreicht. Das ist **früher als die KV-Grenze**. Darüber bleiben Mails liegen: Bestellungen, Zahlung und Telegram laufen weiter, die Versand-Warteschlange versucht es später erneut. Im Free-Tarif entstehen dabei **keine Zusatzkosten**.

**Warnung:** Der Bot meldet in Telegram, sobald an einem Tag 80 Mails verschickt wurden, und einmal, wenn Resend Mails wegen der Grenze ablehnt. Der Selbsttest („check“) zeigt die Mails von heute an.

**Abhilfe:** Resend **Pro** für 20 $ pro Monat: 50.000 Mails pro Monat, **keine Tagesgrenze**. Das reicht auch für sehr starke Eventtage. Umstellen im Resend-Konto (Inhaber).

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
