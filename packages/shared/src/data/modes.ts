/**
 * Katalog der Spielmodi.
 *
 * Namen sind bewusst neutrale Eigenbezeichnungen und referenzieren keine existierenden
 * TV-Show-Marken. IDs bleiben englisch/kebab-case, UI-Namen sind deutsch.
 *
 * Welle 2 (Review Dezember 2026): Heimspiel ist jetzt eine Option der Fachrunde,
 * „Wo liegt das?", „Länder-Umriss" und „Zeitreise" sind zur „Weltkarte" zusammengelegt.
 * Die alten IDs bleiben über `LEGACY_MODE_IDS` gültig (gespeicherte Räume, alte Ergebnisse).
 *
 * `estimatedMinutes` = realistische Dauer bei 2 Teams. Für mehr Teams rechnet der
 * Director mit `modeMinutes(id, teamCount)`.
 */

import type { GameMode, GameModeId } from '../types/round'

export const MODES: GameMode[] = [
  {
    id: 'category-duel',
    name: 'Themen-Battle',
    chipLabel: 'Wissen',
    tagline: 'Wähle das Feld, kassier die Punkte.',
    description:
      '12 offen liegende Themen. Das Team am Zug wählt ein Feld und bestätigt es, dann kommt die Frage: 300 bis 500 Punkte je nach Schwierigkeit. Falsch → die anderen Teams dürfen stehlen (halbe Punkte).',
    estimatedMinutes: 13,
    scoresMatchPoint: true,
    accent: 'duel',
    status: 'ready',
  },
  {
    id: 'around-corner',
    name: 'Klick!',
    chipLabel: 'Warm-Up',
    tagline: 'Alltagsphänomene, die eine unerwartete Erklärung haben.',
    description:
      'Fünf Rätsel mit stufenweisen Hinweisen. Alle beraten gemeinsam, ohne Wertung — der ideale Auftakt.',
    estimatedMinutes: 12,
    scoresMatchPoint: false,
    accent: 'corner',
    status: 'ready',
  },
  {
    id: 'category-board',
    name: 'Punktejagd',
    chipLabel: 'Klassiker',
    tagline: 'Fünf Kategorien, vier Punktwerte, klare Ansage.',
    description:
      '5×4-Board mit steigenden Werten. Wer zuerst summt, antwortet — falsch kostet den Zellwert. Danach dürfen alle anderen Teams buzzern und stehlen.',
    estimatedMinutes: 22,
    scoresMatchPoint: true,
    accent: 'board',
    status: 'ready',
  },
  {
    id: 'experts',
    name: 'Fachrunde',
    chipLabel: 'Expertise',
    tagline: 'Jede:r bringt ein eigenes Fachgebiet mit.',
    description:
      'Jede:r wählt ein Fachgebiet — oder ihr spielt Heimspiel mit den Fächern aus euren Profilen. Jedes Team bekommt gleich viele Fragen, immer schwerer (100 bis 500 Punkte). Fehler → die anderen Teams dürfen stehlen (halbe Punkte).',
    estimatedMinutes: 9,
    scoresMatchPoint: true,
    accent: 'experts',
    status: 'ready',
  },
  {
    id: 'elimination',
    name: 'Elimination',
    chipLabel: 'Ausdauer',
    tagline: 'Drei Leben pro Team. Wer alle verliert, setzt sich.',
    description:
      'Die Teams antworten reihum, ihre Spieler wechseln sich ab — jede Runde eine Stufe schwerer. Jeder Fehler kostet das Team ein Leben. Wenn nur noch ein Team Leben hat, gibt es den Bonus.',
    estimatedMinutes: 9,
    scoresMatchPoint: true,
    accent: 'sprinter',
    status: 'ready',
  },
  {
    id: 'duel-1v1',
    name: 'Duell 1:1',
    chipLabel: 'Direkt',
    tagline: 'Vertreter gegen Vertreter — wer zuerst summt, antwortet.',
    description:
      'Sechs Duelle, jedes Team tritt gleich oft an. Buzzer entscheidet, wer die Frage bekommt. Fehler → das andere Team darf stehlen (halbe Punkte).',
    estimatedMinutes: 9,
    scoresMatchPoint: true,
    accent: 'duel',
    status: 'ready',
  },
  {
    id: 'sprinter',
    name: 'Sprinter',
    chipLabel: 'Tempo',
    tagline: '90 Sekunden pro Team. Weiter oder Antwort — deine Wahl.',
    description:
      'Jedes Team bekommt einen Zeit-Sprint mit derselben Fragen-Mischung. Wer zurückliegt, startet. Die Punkte der anderen bleiben bis zum Schluss verdeckt. Falsch → die anderen dürfen buzzern.',
    estimatedMinutes: 5,
    scoresMatchPoint: true,
    accent: 'sprinter',
    status: 'ready',
  },
  {
    id: 'points-ladder',
    name: 'Alles oder Nichts',
    chipLabel: 'Spannung',
    tagline: 'Sichern oder weiterspielen?',
    description:
      'Fünf Stufen von leicht bis Experte, die Punkte wandern in euren Topf. Nach jeder richtigen Antwort entscheidet ihr: sichern und aussteigen oder weiterspielen. Falsch = der ungesicherte Topf ist weg.',
    estimatedMinutes: 6,
    scoresMatchPoint: true,
    accent: 'ladder',
    status: 'ready',
  },
  {
    id: 'flash',
    name: 'Blitzrunde',
    chipLabel: 'Speed',
    tagline: 'Wahr oder falsch — schnell entschieden.',
    description:
      'Zehn Behauptungen, die Teams tippen simultan „W" oder „F". 100 Punkte pro Treffer plus Tempo-Bonus für schnelle Antworten.',
    estimatedMinutes: 5,
    scoresMatchPoint: true,
    accent: 'flash',
    status: 'ready',
  },
  {
    id: 'blindguess',
    name: 'Bilderrätsel',
    chipLabel: 'Bilder',
    tagline: 'Erkennst du, was du siehst?',
    description:
      'Ein Bild wird langsam scharf — alle Teams tippen gleichzeitig. Wer früh richtig liegt, kassiert mehr Punkte. Sechs Bilder, von leicht bis knifflig.',
    estimatedMinutes: 7,
    scoresMatchPoint: true,
    accent: 'picture',
    status: 'ready',
  },
  {
    id: 'world-map',
    name: 'Weltkarte',
    chipLabel: 'Geo-Mix',
    tagline: 'Setz die Nadel — wer liegt näher dran?',
    description:
      'Acht Runden gemischt: Orte, historische Ereignisse und gedrehte Länder-Umrisse. Jedes Team setzt seine Nadel, je näher dran, desto mehr Punkte — das nächste Team bekommt einen Bonus.',
    estimatedMinutes: 10,
    scoresMatchPoint: true,
    accent: 'geo',
    status: 'ready',
  },
  {
    id: 'geo-hints',
    name: 'Heißer Draht',
    chipLabel: 'Geo',
    tagline: 'Wer früh die Nadel setzt, kassiert doppelt.',
    description:
      'Kein Ortsname, nur Hinweise — vom vagen „Hier gibt es keine Autos“ bis zum Volltreffer. Der Host deckt Hinweis für Hinweis auf. Je früher eure Nadel sitzt, desto mehr zählt sie (bis ×2).',
    estimatedMinutes: 10,
    scoresMatchPoint: true,
    accent: 'geo',
    status: 'ready',
  },
  {
    id: 'hum-duel',
    name: 'Summ-Duell',
    chipLabel: 'Musik',
    tagline: 'Summ es — dein Team muss es erraten.',
    description:
      'Eine Person sieht auf ihrem Handy einen Songtitel und summt ihn, ohne Worte. Das eigene Team rät laut. Klappt es nicht, darf ein Gegnerteam einmal stehlen. Bei 2 Teams ist jedes Team dreimal dran, bei 3–4 Teams zweimal.',
    estimatedMinutes: 10,
    scoresMatchPoint: true,
    accent: 'music',
    status: 'ready',
  },
  {
    id: 'song-year',
    name: 'Welches Jahr?',
    chipLabel: 'Musik',
    tagline: 'Wann kam dieser Song raus?',
    description:
      'Ein Song wird genannt, jedes Team schätzt das Erscheinungsjahr. Genau getroffen gibt 300 Punkte, ein Jahr daneben noch 200 — das nächste Team bekommt einen Bonus.',
    estimatedMinutes: 6,
    scoresMatchPoint: true,
    accent: 'music',
    status: 'ready',
  },
]

/**
 * Alte Modus-IDs → aktueller Modus. Gespeicherte Räume und Ergebnisse dürfen sie
 * weiter enthalten; neue Auswahlen werden auf die Ziel-ID abgebildet.
 */
export const LEGACY_MODE_IDS: Partial<Record<GameModeId, GameModeId>> = {
  'player-spotlight': 'experts',
  geoguess: 'world-map',
  'geo-shape': 'world-map',
  'geo-history': 'world-map',
}

/** Aktuelle ID zu einer (evtl. alten) Modus-ID. */
export function canonicalModeId(id: GameModeId): GameModeId {
  return LEGACY_MODE_IDS[id] ?? id
}

/** Alte IDs abbilden, Duplikate entfernen, Reihenfolge behalten. */
export function normalizeModeIds(ids: readonly GameModeId[]): GameModeId[] {
  const out: GameModeId[] = []
  for (const id of ids) {
    const c = canonicalModeId(id)
    if (!out.includes(c)) out.push(c)
  }
  return out
}

const BY_ID: Record<string, GameMode> = Object.fromEntries(MODES.map((m) => [m.id, m]))

/** Lookup inkl. alter IDs (zeigen auf den Nachfolger-Modus). */
export const MODES_BY_ID: Record<string, GameMode> = {
  ...BY_ID,
  ...Object.fromEntries(
    Object.entries(LEGACY_MODE_IDS).map(([legacy, target]) => [legacy, BY_ID[target as string]]),
  ),
}

/**
 * Realistische Dauer eines Modus in Minuten für `teamCount` Teams.
 * Modi mit Zügen pro Team (Sprinter, Fachrunde, Summ-Duell) wachsen mit der Teamzahl.
 */
export function modeMinutes(id: GameModeId, teamCount = 2): number {
  const teams = Math.max(2, Math.min(4, teamCount))
  switch (canonicalModeId(id)) {
    case 'sprinter':
      return 1 + 2 * teams // 90 s Sprint + Übergang pro Team
    case 'experts':
      return Math.round(4.5 * teams) // 5 Fragen pro Team à ~55 s
    case 'hum-duel':
      return Math.round(Math.min(8, teams * (teams <= 2 ? 3 : 2)) * 1.6)
    case 'elimination':
      return 5 + 2 * teams
    default:
      return MODES_BY_ID[id]?.estimatedMinutes ?? 10
  }
}

/** Hex-Werte parallel zur Tailwind-`mode.*`-Palette — für inline-Styles. */
export const ACCENT_HEX: Record<GameMode['accent'], string> = {
  duel:      '#27D8FF',
  board:     '#F0B23A',
  sprinter:  '#FF6E5C',
  ladder:    '#E9C46A',
  corner:    '#F4A261',
  experts:   '#B78BFF',
  flash:     '#FF3D8B',
  spotlight: '#FFB84D',
  picture:   '#3FD0FF',
  geo:       '#3FD98B',
  music:     '#FF77B0',
}

/** Summe der realistischen Dauern. */
export function minutesForModes(ids: readonly GameModeId[], teamCount = 2): number {
  return ids.reduce((sum, id) => sum + modeMinutes(id, teamCount), 0)
}
