# Zutaten-Sperre und Umsatz-Ansicht (05.12.2026)

## Ziel
1. Ist eine Zutat ausverkauft, darf kein Gericht bestellbar sein, das sie enthält.
2. Der Inhaber sieht in der A-Intdesign App seine **Online-Einnahmen** ausführlich (Wahl des Nutzers: nur online, nicht bar/Karte vor Ort).
3. Die Pizzeria-Bildschirme der App werden aufgeräumt.

## Ansätze zur Sperre
- Gewählt: Die Website prüft bei Zutaten Name **und** Beschreibung (Wortanfang) und liefert der Seite die gesperrten Gerichte. Eine Regel für Website, Bestellprüfung, Bot und App.
- Verworfen: Zutatenliste je Gericht neu pflegen (doppelte Pflege, Werte müssten erfunden werden).

## Regeln
- Schreibweisen: „Gekochtes Ei“ gilt auch für „Ei“, „Frische Tomaten“ für „Tomate…“, „Zwiebel“ für „Zwiebeln“.
- Gerichte ohne Zutatenangabe (Baguette „Veggie“) kann die Sperre nicht erkennen. Es wird nichts geraten.

## Umsatz-Ansicht
- Website: `/api/app/revenue` (Monat) und `/api/app/revenue/file` (PDF, Bestellungen, Artikel), nur Inhaber.
- Abgeschlossene Monate: Datei aus dem Archiv; sonst frisch erzeugt, der laufende Monat heißt „Zwischenstand“ und wird nicht abgelegt.
- App: Reiter „Umsatz“ mit eigenem Freischalt-Modul. Herunterladen nur in der Web-App.

## Aufräumen in der App
Startseite kurz, „Ausverkauft“ eigener Bereich, „Löschen“ eingeklappt, keine Rechnungs-Knöpfe ohne Rechnung, Zurücknehmen von Vor-Ort-Zahlungen wieder möglich.
