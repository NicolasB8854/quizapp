/**
 * Welle 4: Host spielt mit — wer darf Lösungen sehen und mündliche Antworten bewerten?
 *
 * Geräte-Rollen werden aus vorhandenen Feldern abgeleitet (Session-Rolle,
 * `stageOnly`, `remote`, Team im Roster), es gibt keinen zusätzlichen State:
 *
 *   - `stage`        Bühne/Master-Screen (TV), kein Team. Hat die Lösungen im
 *                    Payload, zeigt sie aber erst mit der Auflösung (UI).
 *   - `host-remote`  Host-Gerät ohne Team: gekoppelte Fernbedienung oder ein
 *                    Host-Handy ohne Team. Das ist das Schiedsrichter-Gerät.
 *   - `host-player`  Host-Gerät, dessen Spieler in einem Team steht (spielt mit).
 *   - `player`       normales Spieler-Handy.
 *
 * Regel für den mitspielenden Host:
 *   1. Er wird wie ein Spieler geschwärzt (alle automatisch gewerteten Modi).
 *   2. Bewertungsmoment (mündliche Antwort, Summ-Duell): Ist ein
 *      Schiedsrichter-Gerät verbunden, bewertet es — der Host bleibt geschwärzt.
 *   3. Sonst sieht er die Lösung genau dieser Frage nur dann und darf nur dann
 *      bewerten, wenn sein Team bei der Frage weder antwortet noch stehlen kann.
 *      Andernfalls bewertet die App (Antwort-Tippen am Handy des aktiven
 *      Spielers) bzw. beim Summ-Duell die summende Person.
 */
import type { GameAction, GameState } from './reducer'
import { getNextTeamId } from '../data/teams'

export type DeviceRole = 'stage' | 'host-remote' | 'host-player' | 'player'

/** Die Felder einer Session, aus denen sich die Rolle ergibt. */
export interface DeviceSession {
  role?: 'host' | 'player'
  stageOnly?: boolean
  remote?: boolean
  playerId?: string | null
}

/** Hinweis für den mitspielenden Host (Lobby, Host-Leiste). */
export const HOST_PLAYER_HINT = 'Du spielst mit – Lösungen siehst du erst bei der Auflösung'

function teamOf(state: GameState, playerId: string | null | undefined): string | null {
  if (!playerId) return null
  return state.round?.players.find((p) => p.id === playerId)?.teamId ?? null
}

export function deviceRole(state: GameState, session: DeviceSession): DeviceRole {
  if (session.role !== 'host') return 'player'
  if (teamOf(state, session.playerId)) return 'host-player'
  if (session.stageOnly && !session.remote) return 'stage'
  return 'host-remote'
}

/** Ist ein Schiedsrichter-Gerät (Host ohne Team, keine Bühne) im Raum? */
export function hasJudgeDevice(state: GameState, sessions: readonly DeviceSession[]): boolean {
  return sessions.some((s) => deviceRole(state, s) === 'host-remote')
}

/**
 * Actions, mit denen ein Mensch eine Antwort als richtig/falsch wertet.
 * (Klick!-Hinweise/-Auflösen sind Show-Steuerung: dafür muss niemand die Lösung kennen.)
 */
export const JUDGE_ACTIONS: ReadonlySet<GameAction['type']> = new Set<GameAction['type']>([
  'SPOTLIGHT_MARK_PRIMARY', 'EXPERTS_MARK_PRIMARY', 'HUM_GUESSED', 'HUM_FAIL', 'HUM_STEAL',
])

/** Wertet die Action eine Antwort (und nicht nur z. B. einen abgelaufenen Timer)? */
export function isJudgeAction(action: GameAction): boolean {
  if (action.type === 'EXPERTS_MARK_PRIMARY' && action.outcome === 'timeout') return false
  return JUDGE_ACTIONS.has(action.type)
}

/**
 * Bewertungsmoment der laufenden Frage: die Teams, die von der Lösung profitieren
 * würden (antworten jetzt oder dürfen gleich stehlen). `null` = gerade kein
 * menschlicher Bewertungsmoment.
 */
export function judgeContestants(state: GameState): string[] | null {
  const live = state.live
  const teams = state.round?.teams ?? []
  const all = teams.map((t) => t.id)
  if (!live) return null
  switch (live.kind) {
    case 'player-spotlight': {
      if (live.phase !== 'primary') return null
      const active = teamOf(state, live.activePlayerId)
      if (!active) return all
      // Steal geht reihum an genau ein Team (wie im Reducer/authorize).
      const steal = getNextTeamId(teams, active)
      return [active, ...(steal && steal !== active ? [steal] : [])]
    }
    case 'experts':
      // Steal ist für alle anderen Teams offen → alle sind beteiligt.
      return live.phase === 'question-shown' || live.phase === 'primary' ? all : null
    case 'hum-duel':
      if (live.phase === 'humming') return all
      if (live.phase === 'steal') return all.filter((id) => id !== live.activeTeamId)
      return null
    default:
      return null
  }
}

/** Darf ein mitspielender Host aus `teamId` die aktuelle Frage sehen und bewerten? */
export function hostPlayerMayJudge(state: GameState, teamId: string, judgeDevicePresent: boolean): boolean {
  if (judgeDevicePresent) return false
  const contestants = judgeContestants(state)
  return contestants !== null && !contestants.includes(teamId)
}
