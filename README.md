# Pizza & Baguettehaus am Königspalast

Website mit Online-Bestellung für das Pizza & Baguettehaus am Königspalast, Westparkstraße 102, 47803 Krefeld – https://pizzeria-koenigspalast.de

## Für die Inhaber

- **Alltag mit Telegram und Website:** [`docs/ANLEITUNG_INHABER.md`](docs/ANLEITUNG_INHABER.md)
- **Was noch zu klären ist** (Allergene, Pfand, Steuerberater): [`docs/LEGAL_REVIEW.md`](docs/LEGAL_REVIEW.md)
- **Kosten und Grenzen:** [`docs/KOSTEN.md`](docs/KOSTEN.md)
- **Überwachung und was bei Störungen tun:** [`docs/MONITORING.md`](docs/MONITORING.md)
- **Abschluss des Upgrades (Nov. 2026):** [`docs/ABSCHLUSS.md`](docs/ABSCHLUSS.md)

## Technik in Kürze

| Teil | Wo |
|---|---|
| Website (eine Seite, Speisekarte, Impressum, Datenschutz) | `public/` – Speisekarte nur in `public/menu.json` ändern, danach `npm run menu` |
| Server (Cloudflare Worker) | `src/worker.js` (Einstieg) und `src/lib/*.js` (nach Themen) – siehe [`docs/ARCHITEKTUR.md`](docs/ARCHITEKTUR.md) |
| Daten | Cloudflare KV (Bestellungen, Umsatzbuch), D1 (Kundenkonten, Zähler, Warteschlange), R2 (Rechnungsarchiv, EU) |
| Einstellungen | `wrangler.toml`; geheime Werte (PINs, Schlüssel) nur als Secrets in Cloudflare |
| Tests | `npm test` (Node, nur nachgebaute Dienste), laufen bei jedem Pull Request auf GitHub zusammen mit ESLint |

## Änderungen

1. Nie direkt auf `main` arbeiten: eigener Branch, Pull Request.
2. GitHub prüft den Pull Request automatisch (Tests, ESLint, Speisekarte).
3. Nach dem Mergen veröffentlicht Cloudflare Workers Builds die Website automatisch (`npx wrangler deploy`).

Fehler lassen sich auch per Telegram mit „🔧 Mit Claude beheben“ melden. Claude schlägt dann eine Änderung als Pull Request vor, die erst nach Freigabe live geht.

## Lokal ansehen

```powershell
powershell -ExecutionPolicy Bypass -File tools\serve.ps1
```

Dann `http://localhost:8080` öffnen. Lokal (oder mit `?demo=1`) läuft der Inhaberbereich im Testmodus: Änderungen gelten nur im eigenen Browser.

## Alt

`netlify/` und `netlify.toml` stammen aus der früheren Netlify-Version und werden nicht mehr benutzt.
