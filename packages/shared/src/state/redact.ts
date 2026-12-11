/**
 * Sicht pro Gerät: Bevor eine Frage aufgelöst ist, darf niemand die Tipps der
 * anderen Teams sehen — auch nicht im WebSocket-Payload (sonst reicht ein Blick
 * in die DevTools zum Abschreiben). Der Server schickt jedem Gerät deshalb eine
 * geschwärzte Kopie: Eigene Tipps bleiben, fremde werden durch einen Platzhalter
 * ersetzt, der nur noch „eingeloggt" bedeutet. Bühne/Master ohne Team sieht
 * gar keine Tipps, bis aufgelöst ist.
 *
 * Der echte State bleibt auf dem Server; der Client wendet keinen Reducer an,
 * deshalb ist der Platzhalter für die Wertung ohne Bedeutung.
 */
import type { GameState, LiveGame } from './reducer'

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

/**
 * Liefert den State so, wie ihn das Gerät von `viewerPlayerId` sehen darf.
 * `viewerPlayerId` ohne Roster-Eintrag (Bühne) bzw. ohne Team sieht keine Tipps.
 */
export function redactStateForViewer(state: GameState, viewerPlayerId: string | null): GameState {
  if (!state.live) return state
  const me = viewerPlayerId ? state.round?.players.find((p) => p.id === viewerPlayerId) : null
  const myTeamId = me?.teamId ?? null
  const live = redactLive(state.live, myTeamId)
  return live === state.live ? state : { ...state, live }
}
