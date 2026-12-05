# Anleitung: Website und Telegram im Alltag

Für das Pizza & Baguettehaus am Königspalast. Stand: 30.11.2026.

Diese Anleitung ist für den Ladenalltag. Technik muss man dafür nicht verstehen.

---

## 1. Das Wichtigste in Kürze

| Was passiert | Was ihr tut |
|---|---|
| Eine **neue Bestellung** kommt | Telegram meldet sie. Tippt auf **✅ Angenommen**, dann **🍕 Fertig** bzw. **🛵 Unterwegs**. Der Kunde bekommt dazu eine E-Mail. |
| Ein Kunde **zahlt vor Ort** | Unter der Bestellung auf **💶 Bar bezahlt** oder **💳 Karte bezahlt** tippen. Erst dann zählt sie zum Umsatz. Eine Rechnung erstellt das System dafür **nicht**: Betrag in die Kasse eintragen. |
| Etwas ist **ausverkauft** | Im Telegram-Menü **🥫 Ausverkauft / wieder da** tippen oder z. B. „sucuk aus“ schreiben. Ist eine Zutat aus, ist auch jedes Gericht gesperrt, in dessen Name oder Zutatenliste sie steht. „Chicken“ und „Hähnchen“ gelten als dasselbe. Gerichte ohne Zutatenliste einzeln sperren. |
| Es ist **viel los** | **⏱ Wartezeit** im Menü, z. B. 45 Minuten. Das gilt für die Zeit, die den Kunden genannt wird. |
| **Keine Lieferungen** möglich | Menü **🏪 Laden & Lieferung** → **🛵 Lieferung PAUSIEREN**. Kunden können dann nur noch abholen. |
| Laden **früher zu** oder **länger auf** | Auf der Website unten **Inhaber** → PIN → Laden „geschlossen“ / „geöffnet“. Das gilt höchstens 16 Stunden, danach wieder automatisch. |
| Abends **Tagesbericht** (23:30 Uhr) | Nur lesen: Umsatz online, bar, Karte, offene Bestellungen. |

**Das Hauptmenü** öffnet ihr in Telegram mit **/start** oder dem Knopf **🏠 Menü**. Darüber geht fast alles per Knopf.

---

## 2. Bestellungen

### Neue Bestellung
- Die Telegram-Nachricht zeigt:
  - Name, Abholung oder Lieferung (mit Adresse und Entfernung),
  - Wunschzeit bzw. **📅 VORBESTELLUNG** mit Tag und Uhrzeit,
  - alle Gerichte mit Extras und Anmerkungen.
- **„Neue bezahlte Bestellung“** heißt: online bezahlt, es ist nichts mehr zu kassieren.
- **„Zahlung vor Ort (noch NICHT bezahlt)“** heißt: bei Abholung oder Lieferung kassieren.

### Status-Knöpfe unter der Bestellung
- **✅ Angenommen**: Der Kunde sieht auf der Website, dass die Bestellung zubereitet wird.
- **🍕 Fertig** (bei Abholung): Der Kunde bekommt die E-Mail „fertig zur Abholung“.
- **🛵 Unterwegs** (bei Lieferung): Der Kunde bekommt die E-Mail „ist unterwegs“.

### Bezahlt vor Ort
- **💶 Bar bezahlt** oder **💳 Karte bezahlt** antippen. Alternativ schreiben: „12 bar“ oder „12 karte“ (12 = Bestellnummer).
- Für Zahlungen vor Ort erstellt das System **keine Rechnung** und legt nichts ins Archiv. Jede Bar- und Kartenzahlung gehört vollständig in die **Kasse**.
- Will der Kunde eine Rechnung, stellt sie der Fahrer bzw. der Laden aus (aus der Kasse oder vom Rechnungsblock). Die Fahrer brauchen dafür eine Möglichkeit.
- Wer nur „12 bezahlt“ schreibt, markiert die Bestellung ohne Zahlart. Die Zahlart lässt sich mit „12 bar“ bzw. „12 karte“ nachtragen.

### Rechnung erneut schicken
- Nur für **online bezahlte** Bestellungen (und früher ausgestellte Rechnungen): „**rechnung 12**“ schreiben. Die Rechnung geht noch einmal raus, mit derselben Rechnungsnummer.

### Fehler beim Bezahlt-Markieren oder Geld zurückgegeben (nur Inhaber)
- „**storno 12**“ schreiben. Der Bot fragt sicherheitshalber nach: **↩️ Ja, stornieren** oder **Abbrechen**.
- Danach wird der Umsatz zurückgebucht. Bitte auch die Kasse prüfen.
- Nur wenn es zu der Bestellung noch eine früher ausgestellte Rechnung gibt, entsteht zusätzlich eine **Stornorechnung** (S-1, S-2 …). Die Original-Rechnung bleibt im Archiv.
- **Online bezahlte** Bestellungen werden **in Stripe erstattet** (stripe.com → Zahlungen → Zahlung → „Erstatten“). Die Erstattung meldet der Bot automatisch (↩️).

### WhatsApp-Anfragen
- Diese Anfragen sind **noch keine Bestellung**. Sie gilt erst, wenn ihr sie in WhatsApp bestätigt habt.
- Sie zählen nicht zum Umsatz.
- Steht im Inhaberbereich ein ⚠️ an der Anfrage, hat der Browser einen anderen Preis gezeigt als richtig ist. Dann bitte in WhatsApp den richtigen Preis nennen.

---

## 3. Im Laden steuern (Telegram)

| Menü-Knopf | Was er macht |
|---|---|
| 🏪 Laden & Lieferung | Lieferung pausieren oder wieder an, aktueller Stand |
| 🥫 Ausverkauft / wieder da | Gerichte oder Zutaten sperren, z. B. großen Pizzateig, kleinen Pizzateig oder Baguettes. Eine gesperrte Zutat sperrt auch alle Gerichte, die sie enthalten. „✅ Alles wieder verfügbar“ hebt alle Sperren auf. |
| ⏱ Wartezeit | Zubereitungszeit für die Zeitangaben an Kunden |
| 🧾 Bestellungen & Rechnungen | kurze Hilfe zu Bezahlt, Rechnung, Storno |
| 🔍 Website prüfen | Selbsttest aller Funktionen (dauert ca. 30 Sekunden) |
| 🧠 Claude fragen | Frage zur Website stellen (nur Inhaber) |
| 🔐 Zugangsdaten | Liste aller Dienste und wie man sich anmeldet (ohne Passwörter, nur Inhaber) |
| ❓ Alle Befehle | alle Textbefehle |

**Textbefehle** (statt Knöpfen):
- „wartezeit 45“ / „wartezeit normal“
- „lieferung aus“ / „lieferung an“
- „sucuk aus“ / „sucuk an“ / „alles an“
- „12 bar“ / „12 karte“ / „12 bezahlt“
- „rechnung 12“ / „storno 12“
- „archiv“, „status“, „check“
- „frage …“

**An Eventabenden** fragt der Bot von selbst: *„🕐 Habt ihr noch geöffnet?“*
- Auf **✅ Ja** tippen: Die Website zeigt weiter „geöffnet“, und der Bot fragt eine Stunde später wieder.
- Auf **⛔ Nein** tippen oder 20 Minuten nicht reagieren: Die Website zeigt bis zum nächsten Morgen (06:00 Uhr) „geschlossen“.

---

## 4. Inhaberbereich der Website

Ganz unten auf der Website auf **Inhaber** tippen und die PIN eingeben.

| Funktion | Wer darf |
|---|---|
| Laden geöffnet / geschlossen / automatisch | Inhaber und Mitarbeiter |
| Preisliste umschalten (Schulzeit / sonst) | Inhaber und Mitarbeiter |
| Preise ändern | Inhaber und Mitarbeiter |
| Bestellanfragen ansehen und löschen | nur Inhaber |
| Kundenkonten ansehen und löschen | nur Inhaber |
| **📖 Speisekarte bearbeiten** | **nur Inhaber** |

### Speisekarte bearbeiten (nur mit Inhaber-PIN)

Im Inhaberbereich auf **📖 Speisekarte bearbeiten** tippen. Dort steht alles, was ihr anbietet, nach Kategorien.
- **Name, Beschreibung und Preise** direkt im Feld ändern. „Mo–Fr 7–14:30“ ist der Mittagspreis, „sonst“ gilt nachmittags, abends, an Eventtagen und am Wochenende.
- **Haken „sichtbar“ entfernen**: Das Gericht verschwindet von der Website und kann nicht mehr bestellt werden. Haken wieder setzen: Es ist zurück.
- **＋ Neues Gericht**: Es wird hinten in der Kategorie angefügt. Name und alle Preise eintragen.
- **Allergene & Zusatzstoffe** aufklappen, „Angaben geprüft“ anhaken und die Allergene ankreuzen. Bitte nur eintragen, was aus Rezept und Lieferantenangaben sicher bekannt ist.
- **↺ zurücksetzen** stellt ein Gericht auf den ursprünglichen Stand zurück.
- **Erst „Speichern“ übernimmt alles.** Dann gilt es sofort auf der Website, und in Telegram kommt ein kurzer Hinweis.
- Gerichte werden **nie gelöscht, nur ausgeblendet**, damit alte Bestellungen, Rechnungen und „Nochmal bestellen“ stimmen.
- „nur geänderte“ zeigt alles, was vom Original abweicht.

### Erinnerungen in Telegram

Der Bot erinnert 15 Minuten vorher an **alle Lieferungen** (zusätzlich um die Fahrzeit früher) und an **Abholungen mit Wunschzeit**. Wurde die Bestellung schon auf „Fertig“ (Abholung) bzw. „Unterwegs“ (Lieferung) gesetzt, kommt keine Erinnerung.

**Eigener Klingelton für Erinnerungen (zweiter Bot):**
1. In Telegram **@BotFather** öffnen, `/newbot` schicken, Namen vergeben (z. B. „Pizzeria Erinnerungen“).
2. Den angezeigten Schlüssel in Cloudflare beim Worker „pizzeria“ als Secret **REMIND_BOT_TOKEN** speichern. Den Schlüssel niemandem schicken.
3. Jeder, der Bestellungen bekommt, öffnet den neuen Bot, tippt auf **Start** und wählt dort seinen Ton.

Solange das nicht gemacht ist, kommen die Erinnerungen im normalen Bestell-Chat.

Gut zu wissen:
- Nach dem Anmelden bleibt man 12 Stunden angemeldet, solange der Tab offen ist. **Abmelden** beendet die Sitzung sofort.
- Nach **5 falschen PINs** ist das Gerät 15 Minuten gesperrt. Bei sehr vielen Fehlversuchen von verschiedenen Geräten kommt eine Warnung in Telegram.
- Die PINs ändert ihr in Cloudflare (Secrets `OWNER_PIN` und `STAFF_PIN`). Danach werden alle Sitzungen der geänderten Rolle ungültig.

---

## 5. Was automatisch passiert

| Wann | Was |
|---|---|
| bei jeder Bestellung | Telegram-Nachricht, Bestätigungsmail an den Kunden |
| bei **Online-Zahlung** | Rechnung (PDF) an die Geschäftsmail und, falls gewünscht, an den Kunden; Ablage im **Rechnungsarchiv** |
| geht etwas nicht raus | automatische Wiederholung über mehrere Stunden; klappt es gar nicht, kommt eine ⚠️-Warnung |
| alle 6 Stunden | Termine der YAYLA Arena aktualisieren; ändert sich die Arena-Seite, kommt eine Warnung |
| täglich ca. 7–8 Uhr | **Selbsttest**: Meldung nur, wenn etwas nicht stimmt, mit Knopf „Mit Claude beheben“ |
| täglich 23:30 | **Tagesbericht** in Telegram |
| am 1. jedes Monats | **Online-Abrechnung** per Mail an die Geschäftsmail: PDF und zwei Excel-Dateien (Bestellungen und Artikel), nur online bezahlte Bestellungen, mit 7 %/19 %, Erstattungen sowie Stripe-Gebühren und Auszahlungen, soweit abrufbar. Ablage auch im Archiv unter `abrechnungen/` |

---

## 6. Wenn etwas nicht stimmt

| Problem | Lösung |
|---|---|
| Website lädt nicht | Siehe `docs/MONITORING.md`, Abschnitt „Was tun bei einer Warnung?“ |
| Bot meldet ⚠️ beim Selbsttest | Auf **🔧 Mit Claude beheben** tippen. Claude macht einen Vorschlag. Mit **✅ Freigeben (online stellen)** geht er live, mit **❌ Verwerfen** nicht. Mit **↩️ Rückgängig machen** lässt sich eine freigegebene Änderung zurücknehmen. |
| Kunde hat keine Rechnung | Online bezahlt: „rechnung NR“ schreiben. Vor Ort bezahlt: Rechnung im Laden bzw. durch den Fahrer ausstellen |
| Falsch als bezahlt markiert | „storno NR“ (nur Inhaber) |
| Kunde will Geld zurück (online bezahlt) | In Stripe erstatten |
| Gericht ist ausverkauft, wird aber bestellt | „NAME aus“ schreiben, z. B. „sucuk aus“ |
| Zeigt die Website an Eventtagen falsch „geschlossen“ | Im Inhaberbereich auf „geöffnet“ stellen |

---

## 7. Regelmäßig erledigen

| Wann | Aufgabe |
|---|---|
| täglich | Vor-Ort-Bestellungen als bezahlt markieren. „Offen“ im Tagesbericht sollte abends 0 sein. |
| monatlich | Online-Abrechnung **zusammen mit den Kassenaufzeichnungen** an den Steuerberater geben (sie enthält keine Zahlungen vor Ort) |
| monatlich | In Stripe die Auszahlungen ansehen |
| jährlich | Domain bei IONOS verlängern (Rechnung kommt per Mail) |
| bei Bedarf | Preise oder Speisekarte ändern: Preise im Inhaberbereich, neue Gerichte über Claude oder den Entwickler (nur hinten anfügen, siehe `docs/ARCHITEKTUR.md`) |

## 8. Noch offen (einmalig)

Diese Punkte stehen in `docs/LEGAL_REVIEW.md` und `docs/ABSCHLUSS.md`:
- **Allergene und Zusatzstoffe** je Gericht eintragen
- **Pfand** je Getränk eintragen
- **Fragen an den Steuerberater**: Steuersätze, Aufschlag auf den Mindestbestellwert, Kasse und Rechnungen bei Zahlung vor Ort, Pfand auf der Rechnung, E-Rechnung, Aufbewahrung
- **Externe Überwachung** einrichten (`docs/MONITORING.md`)
