# Überwachung der Website

Stand: 30.11.2026

## Was die Website schon selbst überwacht

| Was | Wann | Meldung |
|---|---|---|
| **Selbsttest** aller Dienste: Speicher, Datenbank, Speisekarte, Öffnungszeiten, Rechnungs-PDF, Rechnungsarchiv, Google, Stripe, Telegram, E-Mail, Termine, Versand-Warteschlange | täglich um 06:00 UTC (7 bzw. 8 Uhr deutscher Zeit) und jederzeit mit „check“ im Telegram-Bot | Telegram + E-Mail an die Geschäftsmail, nur wenn etwas nicht stimmt |
| Nachrichten und Rechnungen, die nicht rausgehen | laufend (Versand-Warteschlange) | Telegram-Warnung nach 8 erfolglosen Versuchen |
| Arena-Kalender nicht erreichbar oder verändert | alle 6 Stunden | Telegram-Warnung (höchstens einmal am Tag); die bekannten Termine bleiben erhalten |
| Viele falsche PIN-Eingaben | sofort | Telegram-Warnung |
| Online-Zahlung mit falschem Betrag | sofort | Telegram-Warnung |

**Die Lücke:** Fällt die Website selbst komplett aus (z. B. Störung bei Cloudflare, kaputter Deploy), kann sie auch keine Warnung mehr schicken. Dafür braucht es einen **Dienst von außen**, der die Seite regelmäßig aufruft.

## Statusadresse für die Überwachung

```
https://pizzeria-koenigspalast.de/api/health
```

- Antwort **200** mit `"ok":true`: Speicher, Datenbank, Rechnungsarchiv und Zeitsteuerung laufen.
- Antwort **503** mit `"ok":false`: Etwas Wichtiges fehlt. Unter `pruefungen` steht, was genau.
- Die Adresse enthält keine geheimen Daten und schreibt nichts in den Speicher. Das Ergebnis wird 60 Sekunden zwischengespeichert, häufige Abfragen kosten also nichts.

## Externe Überwachung einrichten (einmalig, ca. 10 Minuten)

Es gibt mehrere Anbieter mit kostenlosem Einstieg, z. B. **UptimeRobot** oder **Better Stack**. Die aktuellen Bedingungen bitte beim Anbieter selbst nachlesen. Das Konto legt ihr selbst an, am besten mit der Geschäftsmail `pizzaundbaguettehausamkonigpal@gmail.com`.

Zwei Überwachungen anlegen:

| Name | Art | Adresse | Prüfen auf | Abstand |
|---|---|---|---|---|
| Website | HTTP(S) / Keyword | `https://pizzeria-koenigspalast.de/` | Text `Königspalast` vorhanden | 5 Minuten |
| Website-Technik | HTTP(S) / Keyword | `https://pizzeria-koenigspalast.de/api/health` | Text `"ok":true` vorhanden | 5 Minuten |

**Benachrichtigung:** E-Mail an die Geschäftsmail. Wenn der Anbieter es kann, zusätzlich die Handy-App oder SMS an den Inhaber. Telegram geht bei manchen Anbietern auch, ist hier aber nicht nötig, weil Telegram-Meldungen sonst von der Website selbst kommen.

## Was tun bei einer Warnung?

1. **Website im Handy öffnen.** Lädt sie, war es vermutlich nur kurz. Dann im Telegram-Bot „check“ schreiben.
2. **Lädt die Website nicht:**
   - [Cloudflare-Status](https://www.cloudflarestatus.com) prüfen, ob es eine allgemeine Störung gibt.
   - Im Cloudflare-Konto unter Workers & Pages → pizzeria → Deployments nachsehen, ob der letzte Deploy fehlgeschlagen ist. Die Website liegt im Website-Konto, in dem der Worker „pizzeria“ läuft (nicht im separaten Geschäftskonto).
   - Bei einem kaputten Deploy: In GitHub die letzte Änderung rückgängig machen (im Telegram-Bot „↩️ Rückgängig“) oder in Cloudflare die vorherige Version wieder aktivieren (Deployments → ältere Version → „Rollback“).
3. **`/api/health` meldet ein Problem**, die Website lädt aber: Der Eintrag unter `pruefungen` sagt, was fehlt:
   - `datenbank`: Cloudflare D1
   - `archiv`: Cloudflare R2
   - `zeitsteuerung`: Cron-Trigger in Cloudflare
   
   Im Telegram-Bot „check“ schreiben, dort steht dann, was zu tun ist. Mit dem Knopf „Mit Claude beheben“ kann Claude einen Vorschlag machen.

## Weitere Benachrichtigungen, die bereits von den Diensten selbst kommen

- **Stripe** meldet per E-Mail, wenn Webhook-Zustellungen dauerhaft fehlschlagen.
- **Cloudflare** meldet per E-Mail fehlgeschlagene Deploys (Workers Builds), wenn das in den Benachrichtigungseinstellungen aktiv ist (Cloudflare → Benachrichtigungen).
- **Resend** zeigt im Dashboard zugestellte und abgelehnte Mails.
