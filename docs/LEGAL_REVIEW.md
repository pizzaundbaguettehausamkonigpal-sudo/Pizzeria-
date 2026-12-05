# Zu klären und auszufüllen (Inhaber, Steuerberater)

Stand: 30.11.2026. Die Website ist technisch vorbereitet. Alles hier muss von euch kommen und darf nicht geschätzt oder erfunden werden.
Solange etwas fehlt, zeigt die Website **keinen** erfundenen Wert, sondern nur den Hinweis, dass Informationen zu Allergenen und Zusatzstoffen telefonisch (02151 4546528) oder im Laden erfragt werden können.

> Dieses Dokument ist keine Rechtsberatung. Ob alles rechtlich ausreicht, klärt bitte eine Fachperson (z. B. Steuerberater, Lebensmittelüberwachung, Rechtsanwalt).

**So geht es weiter:** Tabellen ausfüllen (ausgedruckt oder in diesem Dokument) und an Claude/den Entwickler geben. Die Werte werden dann in `public/menu.json` unter `INFO` eingetragen, z. B.:

```json
"INFO": { "pizza|0": { "allergens": ["A", "G"], "additives": "" }, "getraenke|0": { "pfand": 0.25, "vat": 19 } }
```

Danach `npm run menu` und `npm test`. Die automatische Prüfung meldet Tippfehler (unbekannte Kürzel, falsche Beträge).

## 1. Allergene und Zusatzstoffe je Gericht

Quelle: eure Rezepturen und die Angaben der Lieferanten (Zutatenlisten auf Verpackungen bzw. Produktdatenblätter). Bitte auch Soßen, Teig, Käse, Fleisch und Toppings berücksichtigen.

**Kürzel der 14 Hauptallergene** (EU-Verordnung 1169/2011, Anhang II):

- **A**: Glutenhaltiges Getreide
- **B**: Krebstiere
- **C**: Eier
- **D**: Fisch
- **E**: Erdnüsse
- **F**: Soja
- **G**: Milch (einschließlich Laktose)
- **H**: Schalenfrüchte (Nüsse)
- **I**: Sellerie
- **J**: Senf
- **K**: Sesamsamen
- **L**: Schwefeldioxid und Sulfite
- **M**: Lupinen
- **N**: Weichtiere

„Keine“ eintragen, wenn ein Gericht sicher keines der 14 Hauptallergene enthält. Bei Zusatzstoffen den Text so, wie er auf der Karte stehen soll (z. B. „mit Farbstoff, mit Konservierungsstoff“).

### Pizzen

| Schlüssel | Gericht | Allergene (Kürzel) | Zusatzstoffe |
|---|---|---|---|
| `pizza\|0` | Margherita |  |  |
| `pizza\|1` | Cipolla (Zwiebeln) |  |  |
| `pizza\|2` | Funghi (Champignons) |  |  |
| `pizza\|3` | Salami |  |  |
| `pizza\|4` | Schinken |  |  |
| `pizza\|5` | Chicken |  |  |
| `pizza\|6` | Sucuk |  |  |
| `pizza\|7` | Tonno (Thunfisch) |  |  |
| `pizza\|8` | Monte (Schinken, Salami) |  |  |
| `pizza\|9` | Rustica (Salami, Champignons) |  |  |
| `pizza\|10` | Saporito (Schinken, Champignons) |  |  |
| `pizza\|11` | Hawaii (Schinken, Ananas) |  |  |
| `pizza\|12` | Tutto (Schinken, Salami, Champignons) |  |  |
| `pizza\|13` | Vegetale (Champignons, Paprika, Mais, gekochtes Ei) |  |  |
| `pizza\|14` | Capri (Champignons, Salami, Paprika, Zwiebeln) |  |  |
| `pizza\|15` | Texas Pizza BBQ (Chicken, BBQ-Soße, Mais) |  |  |
| `pizza\|16` | Pizza Mozzarella (Frische Tomatenscheiben, Mozzarella, Basilikum) |  |  |

### Gefüllte Pizzabrötchen (Panini)

| Schlüssel | Gericht | Allergene (Kürzel) | Zusatzstoffe |
|---|---|---|---|
| `broetchen\|0` | Pizzabrötchen mit Kräuterbutter |  |  |
| `broetchen\|1` | Gauda |  |  |
| `broetchen\|2` | Thunfisch |  |  |
| `broetchen\|3` | Salami |  |  |
| `broetchen\|4` | Sucuk |  |  |
| `broetchen\|5` | Chicken |  |  |
| `broetchen\|6` | Schinken |  |  |
| `broetchen\|7` | Mozzarella & frische Tomaten |  |  |
| `broetchen\|8` | Schinken + Ananas |  |  |
| `broetchen\|9` | Chicken BBQ Sauce |  |  |

### Baguette

| Schlüssel | Gericht | Allergene (Kürzel) | Zusatzstoffe |
|---|---|---|---|
| `baguette\|0` | Thunfisch |  |  |
| `baguette\|1` | Salami |  |  |
| `baguette\|2` | Ei |  |  |
| `baguette\|3` | Gauda |  |  |
| `baguette\|4` | Mozzarella |  |  |
| `baguette\|5` | Schinken |  |  |
| `baguette\|6` | Sucuk |  |  |
| `baguette\|7` | Chicken |  |  |
| `baguette\|8` | Nuggets |  |  |
| `baguette\|9` | König (3 Zutaten nach Wahl inklusive (Überbacken zählt als Zutat)) |  |  |
| `baguette\|10` | Veggie (Gebratene Champignons und Zwiebeln, Paprika, Tomaten, Mais) |  |  |

### Pommes & Nuggets

| Schlüssel | Gericht | Allergene (Kürzel) | Zusatzstoffe |
|---|---|---|---|
| `pommes\|0` | Pommes klein |  |  |
| `pommes\|1` | Pommes groß |  |  |
| `pommes\|2` | Pomm Chicken |  |  |
| `pommes\|3` | Pommes Spezial (Mit Curryketchup und Mayo) |  |  |
| `pommes\|4` | 6er Nuggets |  |  |
| `pommes\|5` | 9er Nuggets |  |  |
| `pommes\|6` | 12er Nuggets |  |  |

### Königs Bowl

| Schlüssel | Gericht | Allergene (Kürzel) | Zusatzstoffe |
|---|---|---|---|
| `bowl\|0` | Königs Bowl (Pommes + Käse + Topping + Salat, Gurke, Tomaten. 2 Soßen inklusive.) |  |  |

### Salate

| Schlüssel | Gericht | Allergene (Kürzel) | Zusatzstoffe |
|---|---|---|---|
| `salate\|0` | Basic Salat (Eisberg, Tomate, Gurke, Zwiebel) |  |  |
| `salate\|1` | König Salat (gebratene Hähnchenbrust, Eisberg, Tomate, Gurke, Zwiebel) |  |  |
| `salate\|2` | Tonno Salat (Thunfisch, Eisberg, Tomate, Gurke, Zwiebel) |  |  |
| `salate\|3` | Bauernsalat (Eisberg, Tomate, Gurke, Zwiebel, Schafskäse) |  |  |
| `salate\|4` | Ei Salat (Ei, Eisberg, Tomate, Gurke, Zwiebel) |  |  |

### Getränke

| Schlüssel | Gericht | Allergene (Kürzel) | Zusatzstoffe |
|---|---|---|---|
| `getraenke\|0` | Coca Cola 0,5l (inkl. Pfand) |  |  |
| `getraenke\|1` | Coca Cola Zero 0,5l (inkl. Pfand) |  |  |
| `getraenke\|2` | Fanta 0,5l (inkl. Pfand) |  |  |
| `getraenke\|3` | Uludag 0,5l (inkl. Pfand) |  |  |
| `getraenke\|4` | Vio Wasser Still 0,5l (inkl. Pfand) |  |  |
| `getraenke\|5` | Vio Wasser Medium 0,5l (inkl. Pfand) |  |  |
| `getraenke\|6` | Fuze Tea Pfirsich 0,4l (inkl. Pfand) |  |  |
| `getraenke\|7` | Fuze Tea Pfirsich-Hibiskus 0,4l (inkl. Pfand) |  |  |
| `getraenke\|8` | Fuze Tea Zitrone-Zitronengras 0,4l (inkl. Pfand) |  |  |
| `getraenke\|9` | Powerade Blau (Mountain Blast) 0,5l (inkl. Pfand) |  |  |
| `getraenke\|10` | Powerade Rot (Wild Cherry) 0,5l (inkl. Pfand) |  |  |
| `getraenke\|11` | Coca Cola 0,33l (inkl. Pfand) |  |  |
| `getraenke\|12` | Coca Cola Zero 0,33l (inkl. Pfand) |  |  |
| `getraenke\|13` | Fanta 0,33l (inkl. Pfand) |  |  |
| `getraenke\|14` | Fanta Exotic 0,33l (inkl. Pfand) |  |  |
| `getraenke\|15` | Paulaner Spezi 0,33l (inkl. Pfand) |  |  |
| `getraenke\|16` | Red Bull Juneberry (Blau) 250ml (inkl. Pfand) |  |  |
| `getraenke\|17` | Red Bull Kokos-Blaubeere (Weiß) 250ml (inkl. Pfand) |  |  |
| `getraenke\|18` | Red Bull Kaktusfrucht (Grün) 250ml (inkl. Pfand) |  |  |
| `getraenke\|19` | Red Bull Aprikose-Erdbeere (Orange) 250ml (inkl. Pfand) |  |  |
| `getraenke\|20` | Red Bull Sugarfree 250ml (inkl. Pfand) |  |  |
| `getraenke\|21` | Red Bull 250ml (inkl. Pfand) |  |  |
| `getraenke\|22` | Hot Blood Classic 250ml (inkl. Pfand) |  |  |
| `getraenke\|23` | Durstlöscher Eistee Pfirsich |  |  |
| `getraenke\|24` | Durstlöscher Eistee Mango |  |  |
| `getraenke\|25` | Durstlöscher Wassermelone |  |  |
| `getraenke\|26` | Durstlöscher Multivitamin 12 Frucht |  |  |
| `getraenke\|27` | Durstlöscher Waldmeister |  |  |
| `getraenke\|28` | Durstlöscher Tropical |  |  |
| `getraenke\|29` | Durstlöscher Granatapfel-Zitrone |  |  |
| `getraenke\|30` | Durstlöscher Blaubeer-Vanille |  |  |
| `getraenke\|31` | Durstlöscher Banane-Kirsch |  |  |
| `getraenke\|32` | Durstlöscher Orange |  |  |
| `getraenke\|33` | Capri Sun Orange |  |  |
| `getraenke\|34` | Capri Sun Kirsche |  |  |
| `getraenke\|35` | Capri Sun Jungle Drink |  |  |

Zusätzlich die **Extras** prüfen. Sie gehören dann zum jeweiligen Gericht dazu:

- Zutaten: Schinken, Salami, Sucuk, Chicken, Thunfisch, Mozzarella, Mais, Paprika, Jalapeños, Zwiebel, Champignons, Ananas, Frische Tomaten, Gekochtes Ei
- Soßen: Ketchup, Mayo, Curryketchup, Scharf (Sriracha), Remoulade, Süßsauer, Joppie, Cocktail, Aioli, BBQ, Knoblauchöl
- Salat-Dressings: Aioli, Joghurt Dressing, Cocktail

## 2. Pfand je Getränk

Die Preise auf der Karte sind „inkl. Pfand“. Bitte den Pfandbetrag je Getränk eintragen (z. B. 0,25 € Einweg, 0,15 €/0,08 € Mehrweg). Wenn ein Getränk kein Pfand hat: 0.

| Schlüssel | Getränk | Pfand in € |
|---|---|---|
| `getraenke\|0` | Coca Cola 0,5l |  |
| `getraenke\|1` | Coca Cola Zero 0,5l |  |
| `getraenke\|2` | Fanta 0,5l |  |
| `getraenke\|3` | Uludag 0,5l |  |
| `getraenke\|4` | Vio Wasser Still 0,5l |  |
| `getraenke\|5` | Vio Wasser Medium 0,5l |  |
| `getraenke\|6` | Fuze Tea Pfirsich 0,4l |  |
| `getraenke\|7` | Fuze Tea Pfirsich-Hibiskus 0,4l |  |
| `getraenke\|8` | Fuze Tea Zitrone-Zitronengras 0,4l |  |
| `getraenke\|9` | Powerade Blau (Mountain Blast) 0,5l |  |
| `getraenke\|10` | Powerade Rot (Wild Cherry) 0,5l |  |
| `getraenke\|11` | Coca Cola 0,33l |  |
| `getraenke\|12` | Coca Cola Zero 0,33l |  |
| `getraenke\|13` | Fanta 0,33l |  |
| `getraenke\|14` | Fanta Exotic 0,33l |  |
| `getraenke\|15` | Paulaner Spezi 0,33l |  |
| `getraenke\|16` | Red Bull Juneberry (Blau) 250ml |  |
| `getraenke\|17` | Red Bull Kokos-Blaubeere (Weiß) 250ml |  |
| `getraenke\|18` | Red Bull Kaktusfrucht (Grün) 250ml |  |
| `getraenke\|19` | Red Bull Aprikose-Erdbeere (Orange) 250ml |  |
| `getraenke\|20` | Red Bull Sugarfree 250ml |  |
| `getraenke\|21` | Red Bull 250ml |  |
| `getraenke\|22` | Hot Blood Classic 250ml |  |
| `getraenke\|23` | Durstlöscher Eistee Pfirsich |  |
| `getraenke\|24` | Durstlöscher Eistee Mango |  |
| `getraenke\|25` | Durstlöscher Wassermelone |  |
| `getraenke\|26` | Durstlöscher Multivitamin 12 Frucht |  |
| `getraenke\|27` | Durstlöscher Waldmeister |  |
| `getraenke\|28` | Durstlöscher Tropical |  |
| `getraenke\|29` | Durstlöscher Granatapfel-Zitrone |  |
| `getraenke\|30` | Durstlöscher Blaubeer-Vanille |  |
| `getraenke\|31` | Durstlöscher Banane-Kirsch |  |
| `getraenke\|32` | Durstlöscher Orange |  |
| `getraenke\|33` | Capri Sun Orange |  |
| `getraenke\|34` | Capri Sun Kirsche |  |
| `getraenke\|35` | Capri Sun Jungle Drink |  |

Offene Frage an den Steuerberater: Wie soll das Pfand auf der Rechnung ausgewiesen werden (eigene Position oder im Preis enthalten)? Bis zur Klärung bleibt die Rechnung wie bisher.

## 3. Steuersatz je Artikel

Derzeit gilt automatisch: **Speisen 7 %**, **Getränke 19 %**, Getränke mit „milch“ im Namen 7 %. Die Liefergebühr wird anteilig aufgeteilt.
Weicht ein Artikel davon ab, bitte hier eintragen (Wert 7 oder 19). Ein eingetragener Wert hat dann Vorrang (Feld `vat`).

| Frage | Antwort Steuerberater |
|---|---|
| Sind alle Speisen zum Mitnehmen/Liefern mit 7 % richtig? |  |
| Sind alle Getränke mit 19 % richtig? Gibt es Ausnahmen (z. B. Milchmischgetränke)? |  |
| Ist die anteilige Aufteilung der Liefergebühr auf 7 %/19 % so in Ordnung? |  |

## 4. Aufschlag auf den Mindestbestellwert, Zahlung vor Ort, Monatsabrechnung

Liegt eine Lieferung unter dem Mindestbestellwert, kann der Kunde den fehlenden Betrag als Aufschlag zahlen. Seit dem 05.12.2026 behandelt das System diesen Betrag als **Teil des Entgelts** und teilt ihn wie die Liefergebühr anteilig auf 7 % und 19 % auf. Vorher wurde er als nicht umsatzsteuerbares Trinkgeld ausgewiesen; bereits archivierte Rechnungen bleiben unverändert.

Rechnungen und Archiv entstehen nur noch bei Online-Zahlung. Zahlungen vor Ort (bar oder Karte) stehen im Umsatzbuch und Tagesbericht, aber nicht in der Monatsabrechnung.

| Frage | Antwort Steuerberater |
|---|---|
| Ist die Versteuerung des Aufschlags (anteilig 7 %/19 %) richtig? Muss für die Zeit davor etwas korrigiert werden? |  |
| Reicht für Zahlungen vor Ort die Kasse im Laden, und wie stellen Fahrer Rechnungen aus? |  |
| Passt die Monatsabrechnung der Online-Einnahmen (Erstattungen im Monat der Erstattung, Stripe-Gebühren)? Was ist zu den Stripe-Gebühren noch zu beachten? |  |
| Wie wird bei einer Erstattung einer online bezahlten Bestellung die Rechnung korrigiert? |  |

## 5. Impressum und Datenschutz

Bitte von einer Fachperson prüfen lassen. Technische Fakten aus dem Code als Grundlage:

- **Dienstleister, die Daten verarbeiten:**
  - Cloudflare (Hosting, Datenbank, Speicher, Roboter-Prüfung),
  - Stripe (Online-Zahlung),
  - Resend (E-Mail-Versand),
  - Google (Routen, Adressprüfung, Bewertung),
  - Telegram (Bestellmeldungen an den Laden),
  - IONOS (Domain),
  - GitHub (Quellcode).
  - Für jeden Dienst prüfen, ob ein Auftragsverarbeitungsvertrag (AVV/DPA) abgeschlossen ist und ob die Datenschutzerklärung ihn nennt.
- **Speicherfristen im System:**
  - Bestellungen/Anfragen: 30 Tage,
  - Umsatzbuch und Erstattungen: 400 Tage,
  - Kundenkonten: Löschung nach 2 Jahren ohne Nutzung.
  - Rechnungen (nur bei Online-Zahlung) gehen als PDF an die Geschäftsmail und liegen **zusätzlich im Rechnungsarchiv** (Cloudflare R2, Bucket `pizzeria-rechnungen`, Speicherort EU): `rechnungen/JJJJ/MM/O-….pdf` plus Datenblatt `.json`. Das System überschreibt oder löscht dort nie etwas. Korrekturen laufen nur über Stornorechnungen (S-…).
  - **Zu klären:** Aufbewahrungsfrist (in der Regel 8 Jahre für Buchungsbelege, 10 Jahre für Bücher/Aufzeichnungen) und ob R2 als Archiv im Sinne der GoBD reicht (z. B. Verfahrensdokumentation). Optional kann in Cloudflare unter R2 → pizzeria-rechnungen → Settings eine **Bucket-Sperre** (Bucket lock) eingerichtet werden. Dann kann auch niemand mit Zugang zum Konto die Dateien vor Ablauf der Frist löschen. Bitte erst nach Rücksprache mit dem Steuerberater einrichten, weil sie sich nicht einfach zurücknehmen lässt.
- **Impressum nach DDG** (früher TMG): vollständig? Vertretungsberechtigte Person, Anschrift, Kontakt, USt-IdNr. bzw. Steuernummer falls vorhanden.

## 6. E-Rechnung bei Geschäftskunden

Seit 2025 gelten Regeln für elektronische Rechnungen zwischen Unternehmen (B2B). Die Website erstellt derzeit PDF-Rechnungen.

| Frage | Antwort Steuerberater |
|---|---|
| Bestellen Firmen bei uns, und müssen wir ihnen E-Rechnungen (XRechnung/ZUGFeRD) ausstellen? Ab wann? |  |
| Fallen unsere Bestellungen unter die Kleinbetragsregel (bis 250 € brutto)? |  |
