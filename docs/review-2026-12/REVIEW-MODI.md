# Game-Design-Review: die 17 Spielmodi der Quizapp

Stand: `main` @ a3604d4 (Merge PR #16 „Stechen"). Read-only-Review, nichts am Repo geändert.
Grundlage: `packages/shared/src/data/modes.ts`, `types/round.ts`, `state/reducer.ts` (tatsächliche Regeln), `state/authorize.ts`, `lib/director.ts`, `lib/questions.ts`, `lib/geo.ts`, `data/*.json`, `docs/konzept-v1/v2.md`, `docs/content/difficulty-rubric.md`, `audit-2026-10.json`, `SPEC.md`, `src/pages/RoomLobbyPage.tsx`, `src/components/HostActionBar.tsx`.
Zielbild: Freundesabend, 2–4 Teams à 2–4 Personen, ein Host-Screen + Handys.

---

## 1. Zusammenfassung

- **Das Wichtigste vorweg: Modus-Punkte zählen nicht über den Modus hinaus.** `FINISH_MODE` (reducer.ts:3555 ff.) vergibt pro Modus genau 1 Match-Punkt an das Team mit dem *strikten* Maximum (Finale ×2, ab 3 Modi). Ob ein Modus 300 oder 5.000 Punkte ausschüttet, ist für den Abend egal. Darum ist „Balance zwischen den Modi" kein Thema. Wichtig sind drei andere Fragen: (a) Ist der Modus *in sich* fair? (b) Wie oft endet er unentschieden? Bei Gleichstand bekommt niemand einen Punkt. (c) Wie stark entscheidet Glück? Das „Alles oder Nichts" ist deshalb **keine Aufholmechanik für den Abend**: Es ist ein normaler 1-Punkt-Modus.
- **Bei 3–4 Teams gewinnt der Sieger alles.** Platz 2 bekommt im Modus nichts. Bei 4 Teams führt das schnell zu einem davonziehenden Spitzenreiter und zu vielen Abenden, an denen zwei Teams 0 Punkte haben. Empfehlung: Platzierungspunkte (z. B. 3/2/1/0 bzw. 2/1/0) oder „Sieger 2, Zweiter 1".
- **Die Modi überschneiden sich stark.** Sieben Modi stellen im Kern dieselbe Multiple-Choice-Wissensfrage aus demselben Pool (Themen-Battle, Punktejagd, Fachrunde, Heimspiel, Elimination, Duell, Sprinter, dazu die Leiter). Vier Geo-Modi sind dieselbe Nadel-Mechanik. Echte Abwechslung bringen nur Musik (Summ-Duell, Welches Jahr?), Bilder, Klick! und die Geo-Familie.
- **Die Fairness hängt an der Teamgröße.** Elimination, Fachrunde und Heimspiel geben jedem *Spieler* Züge. Ein 4er-Team bekommt also doppelt so viele Chancen wie ein 2er-Team. Duell 1:1 verteilt die Duelle bei 3–4 Teams ungleich. Steals gehen bei 3–4 Teams immer nur an das *nächste* Team.
- **Es gibt keine Presets.** `data/rounds.json` ist `[]` und wird nirgends referenziert. Den Abendbogen liefert allein der Director (`lib/director.ts`).
- **Ein echter Bug:** Der „Auflösen (jederzeit)"-Button in Blitzrunde und Alles oder Nichts tut nichts, solange nicht alle Teams geantwortet haben (siehe §6).
- **Inhalt:** Der MC-Pool ist solide: 1.299 Fragen, 50 Themen, mindestens 4 pro Thema und Stufe, Rubrik eingehalten. Eng wird es beim Bilderrätsel (24 Bilder, keins auf Stufe 1), bei Songs (81, davon nur 1 auf Stufe 3) und bei Zeitreise (42 Ereignisse).

Kurz-Verdikt: **behalten** 6 · **anpassen** 7 · **zusammenlegen** 4 (Heimspiel → Fachrunde; Wo liegt das?, Länder-Umriss und Zeitreise → ein „Weltkarte"-Mix) · **streichen** 0.

---

## 2. Bewertung pro Modus

Legende: „Wer" = wer agiert. „Leerlauf" = was die Nicht-Aktiven tun. Dauer = realistische Schätzung aus den Code-Konstanten. In Klammern steht `estimatedMinutes` aus modes.ts.

| # | Modus (id) | Wie implementiert | Dauer | Wer | Wertung & Fairness | Leerlauf | Content | Regel­klarheit | Überschneidung | Verdikt + konkrete Änderung |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Themen-Battle (`category-duel`) | 12 Themen (Interessen-gewichtet, reducer.ts:1196). Teams wählen reihum ein Thema, eine MC-Frage, nur das wählende Team antwortet. 500 Punkte, falsch = 0, **kein Steal** | 12–15 Min (20) | Team, reihum | 12 ist durch 2, 3 und 4 teilbar, also gleich viele Züge. **Fehlanreiz:** Die Schwierigkeit richtet sich nach dem *höchsten* Gruppen-Level fürs Thema (reducer.ts:2200–2207). Wer sein Lieblingsthema wählt, bekommt eine schwerere Frage für dieselben 500 Punkte. Rational ist, Themen zu wählen, die niemand mag. | Hoch: Die anderen schauen nur zu | MC reicht (≥22/Thema) | Sehr klar | Punktejagd (Themenwahl + MC), Fachrunde | **anpassen:** Steal für das nächste Team (halbe Punkte) einführen. Punkte nach Schwierigkeit staffeln (z. B. 300/400/500) oder die Schwierigkeit *nicht* am Gruppen-Max ausrichten. Alternativ einen Teil der Kacheln als „Joker: Gegner wählt euer Thema" anbieten. |
| 2 | Klick! (`around-corner`) | 5 Warum-Rätsel mit je 3 Hinweisen, Host deckt auf. Keine Wertung (`scoresMatchPoint:false`) | 12–15 (15) | Alle gemeinsam | Keine Wertung, als Opener richtig. **Problem:** Steht es als letzter Modus, verfällt das Finale ×2 (matchPointsForMode reducer.ts:1307 prüft nur den Index). Außerdem zählt es bei `FINALE_MIN_MODES` mit. | Keiner | 54 Rätsel → ca. 10 Abende ohne Wiederholung | Klar, aber ohne Ziel: Wann ist „gelöst"? | Keine | **behalten:** Nur als Opener zulassen (Setup/Director). Finale-Index über die *gewerteten* Modi berechnen. Optional „Team, das zuerst richtig ruft, bekommt einen Stern" für Bragging Rights ohne Match-Punkt. |
| 3 | Punktejagd (`category-board`) | 5 Themen × 4 Werte (100–400) = 20 Zellen. Picker rotiert, **alle Teams buzzern**, Erstbuzzer antwortet. Falsch → Steal mit vollem Wert, aber nur für `getNextTeamId` (reducer.ts:3059) | 20–25 (25) | Team per Buzzer | Falsch kostet nichts. Sofort buzzern und raten ist darum fast immer richtig, bei 25 % Ratechance sinkt die Qualität. Bei 3–4 Teams bekommt nur das nächste Team den Steal, die anderen nicht. Reihe 2 und 3 haben dasselbe Level (BOARD_LEVELS [2,3,3,5], reducer.ts:1129). Kommentar reducer.ts:238 sagt noch „5×3". Handy-Buzzer: Die Server-Reihenfolge entscheidet, Latenz kann unfair sein. | Mittel: Alle dürfen buzzern | 20 Fragen/Abend, ok | Klar (Jeopardy kennt jeder) | Themen-Battle, Duell 1:1 | **anpassen:** Falsch kostet den Zellwert (Jeopardy-Regel) *oder* Optionen erst nach dem Buzz zeigen. Steal für *alle* anderen Teams öffnen (Erstbuzzer der übrigen). BOARD_LEVELS auf [1,2,3,5] bzw. [2,3,4,5]. |
| 4 | Fachrunde (`experts`) | Jede:r wählt ein Thema. Pro Spieler 5 Fragen, Stufe 1→5, 100–500 Punkte, 20-s-Timer nach „Antworten anzeigen". Falsch/Timeout → Steal halbe Punkte, nur nächstes Team | **Spieler × 5 Fragen**: 4 Sp. ≈ 20 Min, 8 Sp. ≈ 40, 16 Sp. ≈ 80 (20) | Einzeln | Größere Teams haben mehr Züge, also mehr Punkte: **unfair bei ungleichen Teams**. Wer kein Fach wählt, fällt raus (reducer.ts:2554). Fehlt eine Frage, wird der Zug still übersprungen (reducer.ts:896), praktisch selten. Steal-Rotation bei 3–4 Teams einseitig. | Hoch: ein Spieler aktiv | ≥4 Fragen pro Thema und Stufe: 1 Abend pro Fach, dann Wiederholung | Klar | Heimspiel (fast identisch), Themen-Battle | **anpassen + Heimspiel integrieren:** Fragen pro Spieler an die Gruppengröße koppeln (Ziel ca. 20 Fragen gesamt, also 2–5 pro Kopf), Punkte pro *Team* normalisieren (gleich viele Züge pro Team; im kleineren Team antworten Spieler doppelt). Steal für alle anderen Teams (Erstbuzzer). |
| 5 | Elimination (`elimination`) | Alle Spieler im Ring, Team-alternierend. MC, Stufe steigt pro Runde. Falsch → raus. Ende, wenn nur ein Team steht: +500 Bonus. 100/richtig | 5–15, stark streuend (10) | Einzeln | **Teamgröße entscheidet:** 4 vs. 2 Spieler sind doppelte „Leben". Ein Team mit 1 Spieler (MIN_PLAYERS_PER_TEAM=1) ist fast chancenlos. Der Bonus (500 = 5 richtige) macht Überleben zum einzigen Ziel, die 100er sind Deko. Bei 3–4 Teams dauert es lange. | Hoch, und Ausgeschiedene sind ganz raus | MC reicht | Sehr klar | Duell, Sprinter | **anpassen:** „Leben pro Team" statt pro Spieler (z. B. jedes Team 3 Leben, Spieler rotieren). Die 100er streichen (reine Survival-Wertung). Bei 3–4 Teams endet der Modus, wenn nur noch 1 Team steht, *oder* spätestens nach N Fragen mit Wertung nach verbleibenden Leben. |
| 6 | Duell 1:1 (`duel-1v1`) | 5 Duelle. Paar-Rotation (i, i+1). Vertreter wählen, Buzzer, falsch → Steal mit **vollem** Wert (300) | 7–10 (10) | Einzeln, 2 Teams | **Bei 3 Teams ungleich:** Paare (A,B),(B,C),(C,A),(A,B),(B,C) → A 3, **B 4**, C 3 Einsätze. Bei 4 Teams: A 3, B 3, **C 2, D 2** (pickDuelingPair reducer.ts:1089, DUEL_TOTAL 5). Steal = voller Wert, darum wieder Speed-Raten. Fragen ohne Schwierigkeitssteuerung (`pickAnyMultipleChoice`, reducer.ts:2845). Nur 5 Fragen, Unentschieden häufig. | Sehr hoch (alle außer 2) | Ok | Klar | Punktejagd (Buzzer + Steal), Elimination | **anpassen:** Duellzahl = Vielfaches der Paarungen (2 Teams: 6; 3 Teams: 6 = 2 Runden Round-Robin; 4 Teams: 6 = jede Paarung einmal). Steal halbe Punkte. Schwierigkeitskurve 1→5. Zuschauende Teams tippen auf den Duellsieger (Konzept „Rivalry": Bonus) gegen den Leerlauf. |
| 7 | Sprinter (`sprinter`) | 90 s pro Team, MC, 100/richtig, Skip gratis. Falsch → Uhr pausiert, andere Teams buzzern: richtig +100, falsch −100 | 2 Teams ≈ 5 Min, 4 Teams ≈ 9 Min (10) | Team, nacheinander | Fragen zufällig über alle Stufen (`pickAnyMultipleChoice`, reducer.ts:1617/1758), die Schwierigkeit pro Team ist Glück. **Das letzte Team kennt die Zielmarke** (Vorteil). Für das Sprint-Team ist Falsch nur ein Tempoverlust. | Mittel: Rebound hält wach | Ok | Klar | Blitzrunde (Tempo) | **anpassen:** Alle Teams bekommen *dieselbe* Fragensequenz oder dieselbe Stufenmischung (z. B. Stufe 2–3 fix). Reihenfolge = Rückstand zuerst. Falsch für das Sprint-Team −50, damit Raten nicht gratis ist. |
| 8 | Alles oder Nichts (`points-ladder`) | 5 MC-Fragen, Stufe 1→5, alle Teams verdeckt, 200/500/1.000/2.500/5.000 | 5–7 (15) | Alle Teams parallel | **Nur die letzte Frage zählt:** 5.000 > 200+500+1.000+2.500 = 4.200. Wer Q5 richtig hat und der Gegner nicht, gewinnt immer. Q1–Q4 entscheiden nur, wenn Q5 gleich ausgeht. Es gibt **kein** Alles-oder-Nichts-Element (kein Aussteigen, kein Risiko): Der Name verspricht etwas, das fehlt. | Keiner (alle tippen) | Ok | Klar, aber falsche Erwartung | Blitzrunde (parallel), Millionär-Konzept | **anpassen:** Echte Risiko-Mechanik: Nach jeder Stufe dürfen Teams „sichern" (Punkte einfrieren, aussteigen) oder weiterspielen. Falsch = alles Ungesicherte weg. Das ist die passende Finale-Mechanik. Alternativ ein Wett-Finale: Teams setzen 0–100 % ihrer Modus-Punkte auf die letzte Frage. |
| 9 | Blitzrunde (`flash`) | 10 Wahr/Falsch, alle Teams parallel, 100/Treffer | 4–6 (8) | Alle Teams parallel | 50 % Ratechance, 11 mögliche Ergebnisse: **sehr viele Gleichstände** (dann kein Punkt). Wenig Skill-Signal. | Keiner | 248 W/F, nur 3 auf Stufe 5, Wahr-Anteil 54 % | Sehr klar | Leiter (parallel), Sprinter (Tempo) | **anpassen:** Tempo-Bonus wie beim Bilderrätsel (früh = mehr) *oder* Einsatz pro Aussage („sicher" ±200, „Tipp" ±100). Als *gewerteter* Opener sehr gut. |
| 10 | Heimspiel (`player-spotlight`) | Pro Spieler mit Interessen **eine** MC-Frage aus seinem stärksten Thema. Alle sehen die Optionen (RoomLobbyPage.tsx:1796). Falsch → Steal halbe Punkte, nur nächstes Team. 500 | 4–10 (12) | Einzeln | 2×2 Spieler = **4 Fragen**: Gleichstand sehr wahrscheinlich. Teamgröße zählt (siehe Fachrunde). Das Konzept wollte „freie Antwort ohne MC", umgesetzt ist MC für alle sichtbar: Der Steal kennt nur eine falsche Option mehr. Immer dasselbe Thema (`pickTopicForPlayer` nimmt das Max-Level). | Hoch | Ok | Klar | **Fachrunde (fast identisch)** | **zusammenlegen** mit Fachrunde: Die Fachrunde zieht das Fach aus dem Profil vor (Heimspiel-Idee = Default-Fach). Optional die „Mündlich"-Variante (Optionen erst beim Steal zeigen) als Fachrunde-Schalter. |
| 11 | Bilderrätsel (`blindguess`) | 6 Bild-MC, Bild wird über 10 s scharf, alle parallel, 300→100 nach Zeit, erste Antwort zählt | 6–8 (10) | Alle Teams parallel | Gut: kontinuierliche Wertung, wenig Gleichstände, Tempo + Wissen. Zeit wird am Server gemessen (`Date.now()` im Reducer), Latenzunterschiede der Handys gehen ein. | Keiner | **Nur 24 Bilder, keins auf Stufe 1** (Kurve verlangt [1,2,2,3,4,5]). Nach 4 Abenden Wiederholung | Klar | Keine | **behalten:** Content auf ≥60 Bilder inkl. Stufe 1 ausbauen. Guter Stechen-Kandidat. |
| 12 | Wo liegt das? (`geoguess`) | 8 Orte, Nadel auf der Weltkarte. <100 km 300, <500 km 200, <1.500 km 100, sonst 0. +100 fürs nächste Team | 8–10 (12) | Alle Teams parallel | Fair, kontinuierlich, wenig Gleichstände. Grobe Stufen (Europa vs. Welt), Fernziele geben oft 0, der Nähe-Bonus rettet die Spannung. | Keiner (Team diskutiert) | 99 Orte → ca. 12 Abende | Sehr klar | Länder-Umriss, Zeitreise, Heißer Draht | **zusammenlegen** mit Länder-Umriss + Zeitreise zu „Weltkarte" (8 Runden gemischt: 3 Orte, 3 Ereignisse, 2 Umrisse). Punkte stufenlos (z. B. 300 − km/10, min 0). |
| 13 | Heißer Draht (`geo-hints`) | 6 Orte über 4 Hinweise, Host deckt auf. Faktor ×2/×1,5/×1,25/×1 je nach Hinweis beim (letzten) Setzen | 9–12 (12) | Alle Teams parallel | Gute Risikoentscheidung (früh setzen vs. sicher). Verschieben setzt den Faktor auf den aktuellen Hinweis (gewollt, aber im UI erklären). | Keiner | 60 Rätsel (keins auf Stufe 1) → ca. 10 Abende | Mittel: Faktor-Regel muss man sehen | Geo-Familie | **behalten** (eigene Mechanik). Faktor live an der Nadel anzeigen. |
| 14 | Länder-Umriss (`geo-shape`) | 8 gedrehte Silhouetten. Distanz minus 80 % des Landradius: im Land = voller Wert | 8–10 (10) | Alle Teams parallel | Wie Wo liegt das?; große Länder sind durch den Radius leichter | Keiner | 56 Umrisse → ca. 7 Abende | Klar | Wo liegt das? | **zusammenlegen** (siehe 12) |
| 15 | Zeitreise (`geo-history`) | 8 Ereignisse → Ort per Nadel | 8–10 (12) | Alle Teams parallel | Wie Wo liegt das? | Keiner | **42 Ereignisse**, nur 2 auf Stufe 1 (Kurve verlangt 2) → ca. 5 Abende | Klar | Wo liegt das? | **zusammenlegen** (siehe 12). Ereignisse um eine Jahr-Schätzung erweitern (Ort + Jahr = Doppelwertung): echte „Zeitreise". |
| 16 | Summ-Duell (`hum-duel`) | Summer sieht den Titel und summt (45-s-UI-Timer), eigenes Team rät: 200. Sonst Steal (Host wählt das Team): 100. 2 Teams: 3 Züge je Team, 3–4 Teams: 2 (max. 8) | 9–12 (12) | Einer summt, Team rät | Der einzige kreative/soziale Modus, Partyhöhepunkt. Bewertung durch Summer/Host (Vertrauen ok). Songs nur Stufe ≤2 (reducer.ts:1482). | Gering: alle hören zu, Steal hält wach | 80 Songs ≤ Stufe 2, geteilt mit „Welches Jahr?" | Klar | Welches Jahr? (Pool) | **behalten:** Beschreibung korrigieren (bei 2 Teams 3× statt „zweimal", reducer.ts:1493). „Pass" = neuer Song mit kleinem Abzug erlauben (wer einen Song nicht kennt, kann ihn nicht summen). |
| 17 | Welches Jahr? (`song-year`) | 8 Songs, alle Teams schätzen das Jahr. 0 J. 300, 1 J. 200, ≤3 J. 100, ≤5 J. 50, +100 fürs nächste (≤10 J.) | 5–7 (8) | Alle Teams parallel | Fair, kontinuierlich, kaum Gleichstände | Keiner | 81 Songs, Jahrzehnte schief (80er 20, 50er/60er je 3, 2020er 2), **Stufe 3 nur 1 Song** (Kurve will 2) | Sehr klar | Summ-Duell (Pool) | **behalten:** Bester Stechen-Modus. Song-Pool ausbauen (≥150, ausgeglichene Jahrzehnte). |

### Geplante IDs im Typ, nicht in `MODES`
`types/round.ts` führt noch `wordsnippets`, `sorting`, `family-feud`, `name-three`, `pantomime`. Keiner davon ist in `MODES`; `initLiveFor` fällt auf `default → null` (reducer.ts ~1733). Die Kommentare „Aktiv im Prototyp / Coming soon" im Typ sind veraltet (fast alles ist ready), ebenso der Header in modes.ts:7 („Nur `category-duel` ist in v0.1 spielbar").
- **Streichen:** `family-feud` (braucht echte Umfragedaten, die es nicht gibt) und `wordsnippets` (Songtexte/Zitate kollidieren mit der Regel „keine Songtexte" in songs.ts).
- **Behalten:** `sorting` (passt zur Engine: paralleles Tippen, Teilpunkte für richtige Paare). `pantomime` (= Summ-Duell-Engine mit Begriffsliste statt Song, ohne neue Mechanik).
- `name-three`: nur behalten, wenn es als Host-bewertete Variante der Summ-Engine gebaut wird, sonst streichen.

---

## 3. Abendebene

### Presets / Bogen
- **`rounds.json` ist leer (`[]`) und wird nirgends importiert.** Es gibt keine kuratierten Abende. Den Bogen baut nur der Director (`lib/director.ts`):
  - Opener ab 45 Min Klick!, sonst Blitzrunde.
  - Finale ab 40 Min Alles oder Nichts, sonst Elimination.
  - Dazwischen erst ein „persönlicher" Modus, dann zufällige Modi nach Minutenbudget; nur zwei Buzzer-Modi hintereinander sind verboten.
- Schwächen des Directors:
  - Keine Sperre gegen mehrere Geo- oder MC-Modi. Vier der 13 nicht-persönlichen Kandidaten sind Geo-Modi, ein 90-Minuten-Plan enthält daher regelmäßig zwei oder mehr Geo-Runden. (Hier per Code-Analyse geschätzt; eine Simulation lief nicht.)
  - Die Mechanik-Labels sind teils falsch: `geo-hints` und `song-year` gelten als „speed", `blindguess` als „speed", Geo als „calm". Abwechslung über Labels bringt so wenig.
  - Die Minuten-Schätzungen stimmen nicht: Alles oder Nichts ist mit 15 Min angesetzt, real sind es 5–7. Die Fachrunde ist mit 20 Min angesetzt, bei 8+ Spielern sind es 40+. Längen werden so systematisch falsch geplant.
  - Elimination als Finale bei kurzen Abenden ist unglücklich: Es ist der Modus, der am stärksten von der Teamgröße abhängt.
- **Bogen-Bewertung:** Warm-up (Klick!/Blitz) → Mitte → hoher Einsatz ist die richtige Idee. Die „Peak"-Phase ist aber mechanisch beliebig, und das Finale hat nur durch ×2 mehr Gewicht, nicht durch eine Spannungsmechanik.

### Länge
Mit realistischen Dauern: 5 Modi ≈ 45 Min, 7 Modi ≈ 70 Min. Für einen Freundesabend sind 60–80 Minuten Spielzeit plus Pausen ideal, also 6–7 Modi inklusive Opener.

### Vielfalt
| Achse | Modi |
|---|---|
| Wissen (MC) | Themen-Battle, Punktejagd, Fachrunde, Heimspiel, Elimination, Duell, Sprinter, Alles oder Nichts (8!) |
| Tempo | Blitzrunde, Sprinter, Bilderrätsel |
| Geo/Schätzen | 4 Geo-Modi, Welches Jahr? |
| Kreativ/sozial | Summ-Duell, Klick! (ungewertet) |
| Musik | Summ-Duell, Welches Jahr? |

Das Ungleichgewicht ist offensichtlich. Es fehlen kreative, soziale und Schätz-Modi außerhalb von Geo/Musik.

### Aufholmechaniken
- **Finale ×2** (reducer.ts:1306): Sinnvoll. Es greift aber nicht, wenn der letzte Modus Klick! ist.
- **Alles oder Nichts** ist auf Abendebene *keine* Aufholmechanik (1 Match-Punkt wie jeder Modus). Im Modus selbst ist es eine „Q5-entscheidet"-Lotterie.
- **Bei 3–4 Teams fehlt eine Aufholmöglichkeit ganz:** Winner-takes-all pro Modus plus Steal nur fürs nächste Team. Vorschläge:
  - Platzierungspunkte pro Modus.
  - „Rückstand wählt zuerst" in Themen-Battle, Punktejagd und Sprinter.
  - Ein Wett-Finale, in dem Teams Match-Punkte setzen.

### Stechen (PR #16)
Ein zufälliger Kurzmodus aus Blitzrunde (4), Leiter (3), Bilderrätsel (3), Wo liegt das? (3) oder Welches Jahr? (3), bis zu 3 Stechen.
- **Blitzrunde und Leiter sind schlechte Stechmodi.** Diskrete Ergebnisse: Bei 4 W/F-Fragen enden zwei gleich starke Teams sehr oft wieder gleich. Nur kontinuierlich gewertete Modi verwenden (Wo liegt das?, Welches Jahr?, Bilderrätsel) oder eine einzelne Schätzfrage „näher dran gewinnt".
- `startTiebreak` initialisiert den Modus mit **allen** Teams (reducer.ts ~1286 via `initLiveFor(..., state.round.teams, ...)`). Nicht beteiligte Teams spielen mit. Zusammen mit dem Reveal-Bug (§6) blockiert die Blitzrunde bzw. Leiter, bis auch die unbeteiligten Teams geantwortet haben.

---

## 4. Empfohlene Line-ups

(Setzt die Änderungen aus §2 voraus, besonders das Fachrunde-Cap und den Weltkarte-Mix. Mit dem heutigen Stand ebenfalls spielbar.)

**A — „Klassiker" (2 Teams, ca. 60 Min)**
1. Blitzrunde (gewerteter Warm-up, 5)
2. Punktejagd (20)
3. Summ-Duell (10)
4. Weltkarte-Mix / heute: Wo liegt das? (10)
5. Fachrunde mit 3 Fragen pro Kopf (12)
6. **Finale:** Alles oder Nichts (×2, 6)

**B — „Kurz & knackig" (2–3 Teams, ca. 40 Min)**
1. Bilderrätsel (7)
2. Themen-Battle mit Steal (12)
3. Welches Jahr? (6)
4. Heißer Draht (10)
5. **Finale:** Alles oder Nichts (×2, 6)

**C — „Großer Abend" (3–4 Teams, ca. 80 Min)**
1. Klick! (ungewertet, 12)
2. Themen-Battle (12 Kacheln, für 3/4 Teams fair, 12)
3. Weltkarte-Mix (10)
4. Sprinter (9)
5. Summ-Duell (12)
6. Bilderrätsel (7)
7. Heißer Draht (10)
8. **Finale:** Alles oder Nichts mit Sichern-Mechanik (×2, 6)

Bewusst vermieden bei 3–4 Teams und ungleichen Teamgrößen: Elimination, Duell 1:1, Fachrunde/Heimspiel.

Diese drei Abende als echte Presets in `rounds.json` ablegen und im Setup anbieten.

---

## 5. Fehlende Modi (passen zur bestehenden Engine)

1. **Schätzfrage „Näher dran"**: Zahl schätzen (Höhe, Jahr, Einwohner). Wiederverwendung von `scoreYears`-Logik und Jahres-Input, Nähe-Bonus. Idealer Stechmodus, kaum Gleichstände.
2. **Sortieren** (`sorting`, schon im Typ): 4 Elemente parallel ordnen, Punkte je richtige Position/Paar. Läuft auf dem Muster „paralleles Tippen + Reveal".
3. **Begriffe erklären / Pantomime** (`pantomime`): exakt die Summ-Duell-Engine (eine Person sieht den Begriff am Handy, Team rät, Steal), nur mit Begriffsliste. Billigster Weg zu mehr „kreativ/sozial".
4. **Wer war das?** (Konzept v2 „Who said that"): Spieler beantworten in der Lobby 1–2 persönliche Fragen, später tippen alle parallel, von wem die Antwort stammt. Nutzt Profil + parallele MC-Engine (Optionen = Spielernamen). Das stärkste Freundesabend-Element.
5. **Wett-Finale**: letzte Frage, jedes Team setzt verdeckt 0–X seiner Modus-Punkte. Lässt sich als Variante von Alles oder Nichts bauen.

---

## 6. Bugs und Inkonsistenzen

| Schwere | Fundstelle | Befund |
|---|---|---|
| **Hoch** | reducer.ts:2268–2270 (FLASH_REVEAL), reducer.ts:3323–3325 (LADDER_REVEAL) vs. RoomLobbyPage.tsx:2263/2497 + HostActionBar.tsx:44/70 | Das UI bietet „Auflösen (jederzeit)" an, der Reducer verwirft die Aktion, solange nicht *alle* Teams geantwortet haben. Ein Team mit leerem Akku oder abgelenkt blockiert den Modus, der Host kommt nur über Modus beenden raus. Fix: Reveal ohne Vollständigkeit zulassen (nicht Geantwortete = falsch). |
| Mittel | reducer.ts:1089 + DUEL_TOTAL 5 (1081) | Duell-Rotation bei 3 Teams 3/4/3, bei 4 Teams 3/3/2/2 Einsätze. Ungleiche Chancen. |
| Mittel | reducer.ts:2380, 2627, 3059; authorize.ts `answeringTeamId`/`stealTeamId` | Steal geht bei 3–4 Teams immer nur an `getNextTeamId`. In der Punktejagd ist das das Team *nach dem Buzzer*, nicht das, das am schnellsten wäre. |
| Mittel | buildEliminationOrder (reducer.ts:982) für Elimination/Fachrunde, buildSpotlightOrder (759) | Züge pro *Spieler*: Teamgrößen 1–4 (MIN_PLAYERS_PER_TEAM=1, reducer.ts:633) führen direkt zu Punktevorteilen. Kein Guard, kein Ausgleich. |
| Mittel | reducer.ts:2200–2207 (CD_PICK_TOPIC) | Die Schwierigkeit folgt dem Gruppen-Max-Level. Wer das eigene Lieblingsthema wählt, bekommt schwerere Fragen für gleiche Punkte (Fehlanreiz). |
| Mittel | authorize.ts:140 (`default: return OK`) | Nicht abgesichert: `CD_PICK_TOPIC`, `CD_SELECT_ANSWER`, `BOARD_PICK_CELL`, `ELIM_ANSWER`, `EXPERTS_SHOW_OPTIONS`, `EXPERTS_MARK_PRIMARY`, `SPOTLIGHT_MARK_PRIMARY`, `EXPERTS_SET_EXPERTISE`, `AC_REVEAL_HINT`, `SPRINTER_TIME_UP`. Jeder Spieler jedes Teams kann sie senden. Beispiel: Ein Gegner tippt in der Elimination für den aktiven Spieler falsch, oder ein Spieler markiert die eigene Fachrunde „richtig". Das UI verhindert es, der Server nicht. |
| Mittel | reducer.ts:1270 ff. (startTiebreak) | Stechen läuft mit allen Teams statt nur mit den gleichauf liegenden. In Kombination mit dem Reveal-Bug blockiert es. Blitzrunde/Leiter erzeugen als Stechmodi häufig erneute Gleichstände. |
| Niedrig | reducer.ts:1306–1307 | Finale ×2 hängt am letzten *Index*. Ist der letzte Modus Klick! (`scoresMatchPoint:false`), gibt es kein Finale. Klick! zählt auch bei `FINALE_MIN_MODES`. |
| Niedrig | reducer.ts:1493 vs. modes.ts (hum-duel) | Beschreibung „bis jedes Team zweimal dran war". Code: bei 2 Teams 3 Züge pro Team. |
| Niedrig | reducer.ts:1129 | BOARD_LEVELS [2,3,3,5]: Reihe 200 und 300 haben dieselbe Ziel-Stufe. |
| Niedrig | reducer.ts:238 | Kommentar „Prototyp-Layout 5×3": veraltet, Board ist 5×4. |
| Niedrig | modes.ts:7–9, round.ts:16–37 | Kommentare „nur category-duel spielbar" bzw. „Coming soon" sind veraltet. |
| Niedrig | `GameState.round.bestOf` (reducer.ts:1858, SET_ROUND_MODES) | Wird gesetzt, aber nirgends gelesen. Es werden immer alle Modi gespielt. Kein „Best-of", sondern „Summe". Feld entfernen oder echtes Best-of (vorzeitiges Ende) umsetzen. |
| Niedrig | questions.json `compatibleModes` | Wird von keinem Picker ausgewertet. Inhaltlich falsch: 1.299 MC-Fragen tragen `flash`, die Blitzrunde nutzt nur W/F (1.547 statt 248). Entweder auswerten oder entfernen. |
| Niedrig | data/rounds.json | Leer und unreferenziert (siehe §3). |
| Info | reducer.ts:1617/1758/2845 | Sprinter und Duell ziehen MC ohne Schwierigkeitssteuerung: Glück dominiert. |

---

## 7. Content-Lücken pro Modus

| Modus | Pool | Verbrauch/Abend | Reicht für | Lücke |
|---|---|---|---|---|
| MC-Modi (1,3,4,5,6,7,8,10) | 1.299 MC, 50 Themen (22–33/Thema), ≥4 je Thema+Stufe, Rubrik-Audit 10/2026 | 12–80 | Viele Abende; pro *Fach* in der Fachrunde ca. 1 Abend ohne Wiederholung | Fachrunde: ≥8 je Thema+Stufe anstreben |
| Blitzrunde | 248 W/F (Stufe 5: 3) | 10 | ca. 25 Abende | Stufe 4–5 ausbauen |
| Klick! | 54 Rätsel (Stufe 2–4, je 3 Hinweise) | 5 | ca. 10 Abende | +50 |
| Bilderrätsel | **24 Bilder**, Stufe 2:9 / 3:6 / 4:6 / 5:3, **Stufe 1: 0** | 6 | **4 Abende** | Dringend: ≥60, inkl. Stufe 1 |
| Wo liegt das? | 99 Orte (1:14 … 5:20) | 8 | ca. 12 Abende | ok |
| Heißer Draht | 60 Rätsel (Stufe 2–5) | 6 | ca. 10 Abende | Stufe 1 fehlt (Kurve startet bei 2, ok) |
| Länder-Umriss | 56 Umrisse | 8 | ca. 7 Abende | +40 |
| Zeitreise | **42 Ereignisse** (Stufe 1: 2) | 8 | **ca. 5 Abende** | +60 |
| Summ-Duell | 80 Songs ≤ Stufe 2 (geteilt) | 6–8 | ca. 10 Abende allein, mit „Welches Jahr?" ca. 5 | Pool teilen bewusst steuern |
| Welches Jahr? | 81 Songs, **Stufe 3: 1**, 50er/60er je 3, 2020er 2 | 8 | ca. 5 Abende (geteilt) | ≥150 Songs, Jahrzehnte ausgleichen, Stufe 3 ≥20 |

Anmerkung: Die Wiederholungsvermeidung über Sessions (`getAskedQuestionIds`) fällt bei erschöpftem Pool still auf bereits gestellte Inhalte zurück. Für Bilder/Zeitreise ist das nach wenigen Abenden der Normalfall.
