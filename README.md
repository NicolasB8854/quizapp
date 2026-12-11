# Quizo (quizapp)

Modularer Quizabend-Baukasten für Freundes-Runden. Ein Gerät (TV/Laptop) ist die Bühne, alle anderen spielen auf dem eigenen Handy. Der Abend setzt sich aus Spielmodi zusammen – von Hand, über fertige Abend-Presets oder den „Quiz Director“, der aus Dauer und Interessen einen Ablauf vorschlägt.

**Status:** spielbar. 14 Spielmodi, Multi-Device über WebSocket, Solo-Runde, Profil/Avatar, Fragen-Review.

## Spielmodi

| Modus | Kurz |
|---|---|
| Themen-Battle | Team am Zug wählt ein Thema, bestätigt, antwortet; Gegner dürfen stehlen |
| Klick! | Rätsel mit Hinweisen, die nach und nach aufgedeckt werden |
| Punktejagd | Themen-Tafel mit Punktwerten, Buzzer und Steal |
| Fachrunde | Jede:r wählt ein Fachgebiet; optional als „Heimspiel“ mit eigenen Interessen |
| Elimination | Teams verlieren Leben bei falschen Antworten |
| Duell 1:1 | Je ein:e Vertreter:in pro Team am Buzzer |
| Sprinter | 90-Sekunden-Sprint pro Team, Rebound für die anderen |
| Alles oder Nichts | Leiter: sichern oder riskieren |
| Blitzrunde | Wahr oder falsch, alle Teams parallel, Tempo-Bonus |
| Bilderrätsel | Bild wird scharf, je früher richtig, desto mehr Punkte |
| Weltkarte | Nadel setzen: Orte, Länder-Umrisse und historische Ereignisse gemischt |
| Heißer Draht | Ort über Hinweise finden, weniger Hinweise = mehr Punkte |
| Summ-Duell | Eine Person summt einen Song, das eigene Team rät, Gegner dürfen stehlen |
| Welches Jahr? | Erscheinungsjahr eines Songs schätzen |

Wertung über den Abend: Platzierungspunkte pro Modus, das Finale zählt doppelt, bei Gleichstand an der Spitze gibt es ein Stechen nur unter den punktgleichen Teams.

## Multi-Device

- **Bühne (TV/Laptop):** „Raum eröffnen → Mit Master-Screen“. Die Bühne zeigt QR-Code und Raum-Code, im Spiel Frage, Antworten und Punkte in großer Schrift, ohne Website-Navigation. Vollbild-Knopf oder Taste **F**.
- **Host-Steuerung ohne TV-Maus:** Auf der Bühne „Host-Handy koppeln“ wählen und den QR mit dem eigenen Handy scannen. Das Handy wird zur Fernbedienung (Auflösen, Weiter, Modi, Teams). Der Kopplungs-Schlüssel steckt nur im URL-Fragment und wird beim Öffnen aus der Adresszeile entfernt; der Server prüft ihn bei jedem Beitritt.
- **Tastatur an der Bühne:** Leertaste / Enter / → = Auflösen bzw. Weiter, **F** = Vollbild, **H** = Host-Knöpfe einblenden. Im Spiel sind die Host-Knöpfe fürs Publikum verborgen und erscheinen bei Mausbewegung.
- **Ohne TV:** „Ohne Master-Screen“ – der Host spielt auf dem Handy mit und steuert über die Leiste unten.
- **Spieler:innen** scannen den QR, wählen ein Team und optional ihre Interessen. Tipps und Lösungen bekommt jedes Gerät erst mit der Auflösung (serverseitig geschwärzt).
- Verlassen fragt im laufenden Spiel nach; danach geht es mit vorbefülltem Code zurück in den Raum.

## Stack

- **Frontend:** React 18, TypeScript, Vite 5, Tailwind 3 (`src/`)
- **Shared:** Typen, Reducer, Rechteprüfung, Director, Inhalte (`packages/shared/`)
- **Backend:** eine Lambda für API Gateway WebSocket (Räume, Spielzustand) und HTTP (Fragen-Editor, Meldungen, Kennzahlen), DynamoDB (`server/`, Terraform in `infra/`)
- **Hosting:** AWS Amplify Hosting baut `main` automatisch (`amplify.yml`)

## Entwickeln

```bash
npm install
npm run dev            # http://localhost:5173 (Multi-Device braucht VITE_WS_URL)
```

| Kommando | Zweck |
|---|---|
| `npm run typecheck` | TypeScript ohne Emit |
| `npm test` | Vitest (Frontend, Shared, Server-Handler) |
| `npm run build` | Production-Build nach `dist/` |
| `npm run server:typecheck` / `npm run server:build` | Lambda prüfen bzw. bündeln |
| `npm run e2e` | Playwright: baut den lokalen WS-Server und einen E2E-Build, spielt echte Abende mit mehreren Browser-Kontexten durch, inkl. axe-Barrierefreiheitsprüfung |
| `npm run lint` | ESLint (noch ohne Config/Abhängigkeit) |

**E2E lokal:** `npm run e2e` startet `server/dist-local/server.cjs` (In-Memory statt DynamoDB) auf `127.0.0.1:8787` und `vite preview` auf `127.0.0.1:4180`. Playwright nutzt das installierte Chrome (`channel: 'chrome'`). Screenshots landen in `e2e/artifacts/` (gitignored).

**Lokales Multi-Device ohne AWS:** `npm --prefix server run build:local && node server/dist-local/server.cjs 8787`, dann `VITE_WS_URL=ws://127.0.0.1:8787 npm run dev`.

## Inhalte

- Fragen: `packages/shared/src/data/questions.json` (Rubrik: `docs/content/difficulty-rubric.md`, Audit: `scripts/audit-questions.py`)
- Songs: `packages/shared/src/data/songs.json`, Ereignisse/Orte: `geoEvents.json`, `places.json`, `geoRiddles.json`, `geoShapes.json`
- Bilderrätsel: Fotos nur gemeinfrei/CC0 von Wikimedia Commons (`scripts/commons-pictures.py`, `scripts/merge-picture-questions.py`); Lizenz, Urheber:in und Quelle pro Bild in `public/img/pictures/CREDITS.json`
- Neue Songs/Ereignisse werden gegen Wikidata geprüft und tragen eine Quell-URL (`scripts/add-content-welle3.py`)
- Abend-Presets: `packages/shared/src/data/rounds.json`

## Deployment

Merge auf `main` baut und veröffentlicht das Frontend über Amplify. **Das Backend (`server/`, Lambda + API Gateway) wird nicht von Amplify deployt**, sondern per Terraform (`npm run server:build`, dann `infra:plan`/`infra:apply`). Ändert ein Release das Nachrichtenformat oder die Rechteprüfung (z. B. Host-Fernbedienung, Schwärzung), müssen Frontend und Lambda **zusammen** ausgerollt werden – sonst spricht das neue Frontend mit einem alten Server.

Amplify-Umgebungsvariablen: `VITE_WS_URL` (WebSocket-Endpoint), `VITE_HTTP_URL` (HTTP-API für Meldungen/Editor; fehlt sie, ist „Frage melden“ ausgeblendet). SPA-Rewrite in Amplify: alle Pfade ohne Asset-Endung auf `/index.html` (200).
