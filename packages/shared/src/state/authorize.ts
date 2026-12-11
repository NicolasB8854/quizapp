/**
 * Server-seitige Rechteprüfung für Multi-Device-Actions.
 *
 * Der Reducer selbst kennt keinen Absender. Im Raum-Modus schickt jedes Gerät
 * Actions — ohne diese Prüfung konnte jedes Gerät für jedes Team buzzern oder
 * antworten. Regel: Wer als Spieler im Roster steht, darf team-gebundene
 * Actions nur für **sein eigenes Team** auslösen. Ein reines Bühnen-/Master-
 * Gerät ohne Spieler im Roster bleibt frei (Single-Device-Fallback).
 */
import type { GameAction, GameState } from './reducer'
import { getNextTeamId } from '../data/teams'
import { hostPlayerMayJudge, isJudgeAction } from './judge'

export interface ActionActor {
  playerId: string | null
  /** Rolle der Session. Fehlt sie (ältere Aufrufer/Tests), gilt nur die Team-Bindung. */
  role?: 'host' | 'player'
  /**
   * Ist ein Schiedsrichter-Gerät (Host ohne Team) im Raum? Dann bewertet es,
   * nicht der mitspielende Host. Fehlt es, gilt `false`.
   */
  judgeDevicePresent?: boolean
}

/** Die summende Person darf beim Summ-Duell selbst bewerten (auch den Steal). */
function isHummer(state: GameState, playerId: string | null): boolean {
  const live = state.live
  return !!playerId && !!live && live.kind === 'hum-duel' && live.hummerId === playerId
}

/**
 * Show-Runner-Aktionen: Setup, Weiter/Auflösen, Modus beenden, Neustart.
 * Nur der Host (mitspielend oder Bühne) darf sie auslösen — Spieler hätten
 * sonst z. B. einfach die Frage weiterklicken können.
 */
export const HOST_ONLY_ACTIONS: ReadonlySet<GameAction['type']> = new Set<GameAction['type']>([
  'SET_TEAM_NAME', 'ADD_TEAM', 'REMOVE_TEAM', 'TOGGLE_MODE', 'SET_MODE_SELECTION', 'SET_ROUND_MODES',
  'GO_TO_LOBBY', 'INIT_MULTIPLAYER_ROUND', 'START_PLAYING', 'LOBBY_ADVANCE', 'LOBBY_BACK', 'SHUFFLE_PLAYERS',
  'ADD_PLAYER', 'ADD_PLAYER_FROM_LIBRARY', 'REPLACE_PLAYER_FROM_LIBRARY',
  // Bewerten/Aufdecken/Starten ist Show-Runner-Sache, nicht Sache der Spieler.
  'SPOTLIGHT_MARK_PRIMARY', 'AC_REVEAL_HINT', 'EXPERTS_START_ROUND', 'EXPERTS_SET_HOME_GAME',
  'CD_STEAL_PASS', 'BOARD_STEAL_PASS',
  'FINISH_MODE', 'BACK_TO_SETUP', 'RESTART_MATCH',
  'CD_NEXT_TURN', 'FLASH_REVEAL', 'FLASH_NEXT', 'SPOTLIGHT_NEXT', 'AC_REVEAL_SOLUTION', 'AC_NEXT',
  'SPRINTER_START_NEXT_TEAM', 'LADDER_REVEAL', 'LADDER_NEXT', 'PICTURE_REVEAL', 'PICTURE_NEXT', 'GEO_REVEAL', 'GEO_NEXT', 'GEO_HINT', 'HUM_STEAL', 'HUM_NEXT', 'YEAR_REVEAL', 'YEAR_NEXT', 'BOARD_NEXT', 'DUEL_NEXT', 'ELIM_NEXT', 'EXPERTS_NEXT',
])

export type AuthorizeResult = { ok: true } | { ok: false; reason: string }

const OK: AuthorizeResult = { ok: true }

/** Team, das in einer Buzzer-Antwortphase gerade antworten darf. */
export function answeringTeamId(state: GameState): string | null {
  const live = state.live
  if (!live) return null
  if (live.kind === 'category-board' || live.kind === 'duel-1v1') {
    if (!live.buzzingTeamId) return null
    if (live.phase === 'primary-answer') return live.buzzingTeamId
    if (live.phase === 'steal-answer') {
      return live.kind === 'duel-1v1'
        ? live.duelingTeamIds.find((id) => id !== live.buzzingTeamId) ?? null
        : live.stealTeamId ?? getNextTeamId(state.round?.teams ?? [], live.buzzingTeamId)
    }
  }
  return null
}

/** Team, das im Themen-Battle gerade am Zug ist. */
export function categoryDuelTeamId(state: GameState): string | null {
  const live = state.live
  if (!live || live.kind !== 'category-duel') return null
  return state.round?.teams[live.currentTeamIndex]?.id ?? null
}

/** Team, das beim Spotlight-/Fachrunden-Steal antworten darf (Rotation wie im Reducer). */
export function stealTeamId(state: GameState): string | null {
  const live = state.live
  if (!live || (live.kind !== 'player-spotlight' && live.kind !== 'experts')) return null
  const active = state.round?.players.find((p) => p.id === live.activePlayerId)
  if (!active?.teamId) return null
  return getNextTeamId(state.round?.teams ?? [], active.teamId)
}

export function authorizeAction(
  state: GameState,
  action: GameAction,
  actor: ActionActor,
): AuthorizeResult {
  const isHost = actor.role === 'host'
  const hummerJudgesSteal = action.type === 'HUM_STEAL' && isHummer(state, actor.playerId)
  if (actor.role === 'player') {
    if (HOST_ONLY_ACTIONS.has(action.type) && !hummerJudgesSteal) return { ok: false, reason: 'Nur der Host darf das' }
    if (action.type === 'REMOVE_PLAYER' && action.playerId !== actor.playerId) {
      return { ok: false, reason: 'Nur der Host darf Spieler entfernen' }
    }
    if (action.type === 'MOVE_PLAYER_TO_TEAM' && action.playerId !== actor.playerId) {
      return { ok: false, reason: 'Nur der Host darf andere Spieler verschieben' }
    }
  }
  const me = actor.playerId
    ? state.round?.players.find((p) => p.id === actor.playerId) ?? null
    : null
  // Reines Bühnen-/Master-Gerät: keine Team-Bindung.
  if (!me) return OK
  const myTeam = me.teamId ?? null
  // Welle 4: Der mitspielende Host bewertet nur, wenn sein Team bei dieser Frage
  // weder antwortet noch stehlen kann und kein Schiedsrichter-Gerät verbunden ist.
  // Wer summt, bewertet beim Summ-Duell trotzdem selbst.
  if (isHost && myTeam && isJudgeAction(action) && !isHummer(state, me.id)) {
    const judgeDevice = actor.judgeDevicePresent ?? false
    if (!hostPlayerMayJudge(state, myTeam, judgeDevice)) {
      return {
        ok: false,
        reason: judgeDevice
          ? 'Du spielst mit – bewertet wird auf dem Schiedsrichter-Handy'
          : 'Du spielst mit – dein Team ist bei dieser Frage beteiligt, du darfst nicht bewerten',
      }
    }
  }
  // Host darf Show-Aktionen auch dann, wenn er mitspielt.
  if (isHost && HOST_ONLY_ACTIONS.has(action.type)) return OK
  if (hummerJudgesSteal) return OK

  switch (action.type) {
    case 'BOARD_BUZZER':
    case 'LADDER_DECIDE':
    case 'DUEL_BUZZER':
    case 'SPRINTER_REBOUND_BUZZ':
    case 'FLASH_SET_ANSWER':
    case 'LADDER_SET_ANSWER':
    case 'PICTURE_SET_ANSWER':
    case 'GEO_SET_PIN':
    case 'YEAR_SET_GUESS':
      return action.teamId === myTeam
        ? OK
        : { ok: false, reason: 'Nur für das eigene Team erlaubt' }
    case 'BOARD_ANSWER':
    case 'DUEL_ANSWER': {
      const team = answeringTeamId(state)
      return team !== null && team === myTeam
        ? OK
        : { ok: false, reason: 'Dein Team ist gerade nicht dran' }
    }
    case 'SET_PLAYER_AVATAR':
    case 'SET_PLAYER_NAME':
    case 'SET_PLAYER_INTERESTS':
    case 'SET_PLAYER_INTEREST_TAGS':
      // Profilangaben pflegt jede:r nur für sich selbst.
      return action.playerId === me.id ? OK : { ok: false, reason: 'Nur das eigene Profil ist änderbar' }
    case 'CD_CONFIRM_TOPIC': {
      // Bestätigen: Team am Zug oder der Host (Timer läuft ab).
      if (isHost) return OK
      const team = categoryDuelTeamId(state)
      return team !== null && team === myTeam ? OK : { ok: false, reason: 'Dein Team ist gerade nicht dran' }
    }
    case 'CD_STEAL_ANSWER': {
      // Stehlen: nur für das eigene Team, nicht für das Team am Zug.
      const team = categoryDuelTeamId(state)
      return action.teamId === myTeam && team !== myTeam
        ? OK
        : { ok: false, reason: 'Nur andere Teams dürfen stehlen' }
    }
    case 'CD_PICK_TOPIC':
    case 'CD_SELECT_ANSWER': {
      // Themen-Battle: nur das Team am Zug wählt und antwortet.
      const team = categoryDuelTeamId(state)
      return team !== null && team === myTeam ? OK : { ok: false, reason: 'Dein Team ist gerade nicht dran' }
    }
    case 'BOARD_PICK_CELL': {
      const live = state.live
      const picker = live && live.kind === 'category-board' ? live.cellPickerTeamId : null
      return isHost || (picker !== null && picker === myTeam)
        ? OK
        : { ok: false, reason: 'Dein Team wählt gerade nicht' }
    }
    case 'DUEL_SET_PLAYER':
      // Vertreter bestimmt das eigene Team (oder der Host).
      return isHost || action.teamId === myTeam ? OK : { ok: false, reason: 'Nur für das eigene Team erlaubt' }
    case 'ELIM_ANSWER': {
      const live = state.live
      const active = live && live.kind === 'elimination' ? live.activePlayerId : null
      return active !== null && active === me.id ? OK : { ok: false, reason: 'Nur der aktive Spieler antwortet' }
    }
    case 'EXPERTS_SET_EXPERTISE':
      return isHost || action.playerId === me.id ? OK : { ok: false, reason: 'Nur das eigene Fach ist wählbar' }
    case 'EXPERTS_SHOW_OPTIONS':
    case 'EXPERTS_MARK_PRIMARY': {
      if (isHost) return OK
      const live = state.live
      const active = live && live.kind === 'experts' ? live.activePlayerId : null
      // Spieler: nur der aktive Spieler deckt auf bzw. meldet den eigenen Timeout.
      // „Richtig/Falsch" bewertet allein der Host.
      if (action.type === 'EXPERTS_MARK_PRIMARY' && action.outcome !== 'timeout') {
        return { ok: false, reason: 'Nur der Host bewertet' }
      }
      return active !== null && active === me.id ? OK : { ok: false, reason: 'Nur der aktive Spieler' }
    }
    case 'SPRINTER_TIME_UP':
    case 'SPRINTER_REBOUND_PASS': {
      if (isHost) return OK
      const live = state.live
      if (!live || live.kind !== 'sprinter') return OK
      return live.activeTeamId && live.activeTeamId === myTeam
        ? OK
        : { ok: false, reason: 'Nur das sprintende Team (oder der Host)' }
    }
    case 'SPRINTER_ANSWER':
    case 'SPRINTER_SKIP':
    case 'SPRINTER_REBOUND_ANSWER': {
      const live = state.live
      if (!live || live.kind !== 'sprinter') return OK
      const team = action.type === 'SPRINTER_REBOUND_ANSWER' ? live.reboundTeamId : live.activeTeamId
      return team && team === myTeam ? OK : { ok: false, reason: 'Dein Team ist gerade nicht dran' }
    }
    case 'HUM_GUESSED':
    case 'HUM_FAIL': {
      // Bewerten darf die summende Person selbst oder der Host.
      const live = state.live
      const hummer = live && live.kind === 'hum-duel' ? live.hummerId : null
      return isHost || hummer === me.id ? OK : { ok: false, reason: 'Nur wer summt (oder der Host) bewertet' }
    }
    case 'SPOTLIGHT_PRIMARY_ANSWER':
    case 'EXPERTS_PRIMARY_ANSWER': {
      const live = state.live
      const active =
        live && (live.kind === 'player-spotlight' || live.kind === 'experts') ? live.activePlayerId : null
      return active === me.id ? OK : { ok: false, reason: 'Nur der aktive Spieler antwortet' }
    }
    case 'EXPERTS_STEAL_ANSWER':
    case 'SPOTLIGHT_STEAL_ANSWER': {
      if (action.type === 'EXPERTS_STEAL_ANSWER' && action.teamId !== undefined) {
        const live = state.live
        const active = live && live.kind === 'experts' ? state.round?.players.find((p) => p.id === live.activePlayerId) : null
        return action.teamId === myTeam && active?.teamId !== myTeam
          ? OK
          : { ok: false, reason: 'Nur andere Teams dürfen stehlen' }
      }
      // Alte Clients ohne teamId → Rotation wie im Reducer.
      const team = stealTeamId(state)
      return team !== null && team === myTeam
        ? OK
        : { ok: false, reason: 'Dein Team ist gerade nicht dran' }
    }
    default:
      return OK
  }
}
