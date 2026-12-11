/**
 * Sicht pro Gerät: Bevor eine Frage aufgelöst ist, darf niemand die Tipps der
 * anderen Teams sehen — auch nicht im WebSocket-Payload (sonst reicht ein Blick
 * in die DevTools zum Abschreiben). Der Server schickt jedem Gerät deshalb eine
 * geschwärzte Kopie: Eigene Tipps bleiben, fremde werden durch einen Platzhalter
 * ersetzt, der nur noch „eingeloggt" bedeutet. Bühne/Master ohne Team sieht
 * gar keine Tipps, bis aufgelöst ist.
 *
 * Welle 2: Auch die Lösungen (richtige Option, Ort-Koordinaten, Songjahr,
 * Summ-Duell-Titel, ungeöffnete Hinweise) bekommen Spieler-Geräte erst mit der
 * Auflösung. Host-Geräte ohne Team (Bühne, Fernbedienung) behalten sie, weil sie
 * mündliche Antworten bewerten und die Show steuern.
 *
 * Welle 4: Ein mitspielender Host (Host-Gerät mit Team) wird wie ein Spieler
 * geschwärzt — außer in einem Bewertungsmoment, in dem sein Team weder antwortet
 * noch stehlen kann und kein Schiedsrichter-Gerät verbunden ist (siehe judge.ts).
 *
 * Der echte State bleibt auf dem Server; der Client wendet keinen Reducer an,
 * deshalb ist der Platzhalter für die Wertung ohne Bedeutung.
 */
import type { GameState, LiveGame } from './reducer'
import type { MultipleChoiceQuestion } from '../types/question'
import { hostPlayerMayJudge } from './judge'

/** Platzhalter für einen fremden Tipp (Blitzrunde: Wahr/Falsch). */
export const HIDDEN_FLASH_ANSWER = true
/** Platzhalter für einen fremden Options-Tipp (Leiter, Bilderrätsel). */
export const HIDDEN_OPTION_INDEX = -1
/** Platzhalter für eine fremde Jahres-Schätzung. */
export const HIDDEN_YEAR_GUESS = 0
/** Platzhalter für eine fremde Nadel. */
export const HIDDEN_PIN = { lat: 0, lon: 0 } as const

function hideOthers<T>(
  answers: Record<string, T | null>,
  myTeamId: string | null,
  placeholder: T,
): Record<string, T | null> {
  return Object.fromEntries(
    Object.entries(answers).map(([teamId, value]) => [
      teamId,
      value === null || value === undefined || teamId === myTeamId ? value : placeholder,
    ]),
  )
}

/** Platzhalter für eine verdeckte richtige Option. */
export const HIDDEN_CORRECT_INDEX = -1

function stripMc(q: MultipleChoiceQuestion | null): MultipleChoiceQuestion | null {
  if (!q) return q
  return { ...q, correctIndex: HIDDEN_CORRECT_INDEX, explanation: undefined, gmNote: undefined }
}

function hideMc<T extends { activeQuestion: MultipleChoiceQuestion | null; correctRenderedIndex: number }>(live: T): T {
  return { ...live, activeQuestion: stripMc(live.activeQuestion), correctRenderedIndex: HIDDEN_CORRECT_INDEX }
}

/**
 * Ungeöffnete Hinweise leeren, die Anzahl aber behalten: Der Host-Knopf
 * „Nächster Hinweis (n / m)" braucht sie auch auf einem mitspielenden Host-Handy.
 */
function blankUnrevealed(hints: string[] | undefined, revealed: number): string[] | undefined {
  return hints?.map((h, i) => (i < revealed ? h : ''))
}

/** Lösungen ausblenden, solange die Frage nicht aufgelöst ist (nur Spieler-Geräte). */
function hideSolutions(live: LiveGame, viewerPlayerId: string | null, myTeamId: string | null): LiveGame {
  switch (live.kind) {
    case 'category-duel':
      return live.phase === 'revealed' ? live : hideMc(live)
    case 'player-spotlight':
      return live.phase === 'primary' || live.phase === 'steal' ? hideMc(live) : live
    case 'sprinter': {
      // Zielmarke verdeckt: fremde Punkte (außer dem sprintenden Team) erst nach dem Modus.
      const scores = Object.fromEntries(
        Object.entries(live.scores).map(([id, v]) => [id, id === myTeamId || id === live.activeTeamId ? v : 0]),
      )
      return { ...hideMc(live), scores }
    }
    case 'points-ladder':
    case 'blindguess':
      return live.phase === 'answering' ? hideMc(live) : live
    case 'elimination':
      return live.phase === 'answering' ? hideMc(live) : live
    case 'category-board':
    case 'duel-1v1':
      return live.phase === 'revealed' || !live.activeQuestion ? live : hideMc(live)
    case 'experts':
      return live.phase === 'question-shown' || live.phase === 'primary' || live.phase === 'steal-answer'
        ? hideMc(live)
        : live
    case 'flash': {
      if (live.phase !== 'answering' || !live.activeQuestion) return live
      const { correctAnswer: _hidden, ...rest } = live.activeQuestion
      void _hidden
      return { ...live, activeQuestion: { ...rest, explanation: undefined } as typeof live.activeQuestion }
    }
    case 'around-corner': {
      if (live.phase !== 'guessing' || !live.activeQuestion) return live
      const q = live.activeQuestion
      return {
        ...live,
        activeQuestion: { ...q, solution: '', explanation: undefined, hints: blankUnrevealed(q.hints, live.revealedHints) ?? [] },
      }
    }
    case 'geoguess': {
      if (live.phase !== 'answering' || !live.place) return live
      const p = live.place
      return {
        ...live,
        place: {
          ...p,
          lat: 0,
          lon: 0,
          fact: '',
          country: '',
          // Beim Ortsnamen ist der Name die Aufgabe, sonst die Lösung.
          name: live.variant === 'place' ? p.name : '',
          hints: blankUnrevealed(p.hints, live.revealedHints),
        },
      }
    }
    case 'song-year':
      return live.phase === 'answering' && live.song ? { ...live, song: { ...live.song, year: 0, fact: '' } } : live
    case 'hum-duel': {
      // Den Titel sieht nur, wer summt (und der Host).
      if (live.phase === 'revealed' || !live.song || live.hummerId === viewerPlayerId) return live
      return { ...live, song: { ...live.song, title: '', artist: '', fact: '', year: 0 } }
    }
    default:
      return live
  }
}

function redactLive(live: LiveGame, myTeamId: string | null): LiveGame {
  switch (live.kind) {
    case 'flash':
      if (live.phase !== 'answering') return live
      return { ...live, teamAnswers: hideOthers(live.teamAnswers, myTeamId, HIDDEN_FLASH_ANSWER) }
    case 'points-ladder':
      if (live.phase !== 'answering') return live
      return { ...live, teamAnswers: hideOthers(live.teamAnswers, myTeamId, HIDDEN_OPTION_INDEX) }
    case 'blindguess':
      if (live.phase !== 'answering') return live
      return { ...live, teamAnswers: hideOthers(live.teamAnswers, myTeamId, HIDDEN_OPTION_INDEX) }
    case 'geoguess':
      if (live.phase !== 'answering') return live
      return { ...live, pins: hideOthers(live.pins, myTeamId, { ...HIDDEN_PIN }) }
    case 'song-year':
      if (live.phase !== 'answering') return live
      return { ...live, guesses: hideOthers(live.guesses, myTeamId, HIDDEN_YEAR_GUESS) }
    default:
      return live
  }
}

export interface RedactOptions {
  /**
   * Rolle der Session. `host` ohne Team behält die Lösungen; `host` mit Team
   * (spielt mit) nur in einem fairen Bewertungsmoment. Fehlt sie, gilt `player`.
   */
  role?: 'host' | 'player'
  /** Ist ein Schiedsrichter-Gerät (Host ohne Team, keine Bühne) verbunden? */
  judgeDevicePresent?: boolean
}

/** Darf dieses Gerät die Lösungen der laufenden Frage bekommen? */
export function viewerSeesSolutions(state: GameState, myTeamId: string | null, opts: RedactOptions): boolean {
  if (opts.role !== 'host') return false
  if (!myTeamId) return true
  return hostPlayerMayJudge(state, myTeamId, opts.judgeDevicePresent ?? false)
}

/**
 * Liefert den State so, wie ihn das Gerät von `viewerPlayerId` sehen darf.
 * `viewerPlayerId` ohne Roster-Eintrag (Bühne) bzw. ohne Team sieht keine Tipps.
 * Spieler-Geräte sehen außerdem keine Lösungen vor der Auflösung.
 */
export function redactStateForViewer(
  state: GameState,
  viewerPlayerId: string | null,
  opts: RedactOptions = {},
): GameState {
  if (!state.live) return state
  const me = viewerPlayerId ? state.round?.players.find((p) => p.id === viewerPlayerId) : null
  const myTeamId = me?.teamId ?? null
  let live = redactLive(state.live, myTeamId)
  if (!viewerSeesSolutions(state, myTeamId, opts)) live = hideSolutions(live, viewerPlayerId, myTeamId)
  return live === state.live ? state : { ...state, live }
}
