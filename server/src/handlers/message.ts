/**
 * `$default` — verarbeitet alle Client-Messages (JOIN_ROOM, DISPATCH, LEAVE_ROOM, PING).
 *
 * Ablauf für die relevanteste Message `DISPATCH`:
 *   1. Session zur eingehenden connectionId laden
 *   2. Room-State aus DDB laden
 *   3. Reducer anwenden (Deps mit getAskedQuestionIds aus Room-Record)
 *   4. `askedQuestionIds` mit den neu genutzten Frage-IDs mergen (dedup)
 *   5. Aktualisierten Room speichern
 *   6. `STATE`-Broadcast an alle Sessions im Room
 *
 * Beim `JOIN_ROOM` legen wir Session + ggf. neuen Room an und senden dem
 * joinenden Client `JOINED` mit dem aktuellen State zurück.
 */

import type {
  APIGatewayProxyResultV2,
  APIGatewayProxyWebsocketEventV2,
} from 'aws-lambda'
import { countMetric, getGroupHistory, isValidGroupId, saveGroupHistory } from '../insights'
import {
  authorizeAction,
  parseClientMessage,
  createReducer,
  hasJudgeDevice,
  INITIAL_STATE,
  isJudgeAction,
  redactStateForViewer,
  type ClientMessage,
  type GameState,
  type ServerMessage,
} from '@quizapp/shared'

import { randomBytes } from 'node:crypto'
import { getRoom, getSession, listConnectionsInRoom, putRoom, saveSession } from '../db'
import { broadcastToRoom, sendToConnection } from '../broadcast'

/** Rolle einer Session für die Schwärzung (Host-Fernbedienung zählt als Host). */
function sessionRole(s: { role?: string }): 'host' | 'player' {
  return s.role === 'host' ? 'host' : 'player'
}

/**
 * STATE an alle Verbindungen im Raum — pro Gerät geschwärzt, damit vor der
 * Auflösung niemand die Tipps der anderen Teams mitlesen kann. Ein
 * mitspielender Host wird wie ein Spieler geschwärzt (Welle 4).
 */
async function broadcastState(
  event: APIGatewayProxyWebsocketEventV2,
  roomCode: string,
  state: GameState,
  exceptConnectionId?: string,
): Promise<{ sent: number; gone: number }> {
  const sessions = await listConnectionsInRoom(roomCode)
  const judgeDevicePresent = hasJudgeDevice(state, sessions)
  const results = await Promise.all(
    sessions
      .filter((s) => s.connectionId !== exceptConnectionId)
      .map((s) =>
        sendToConnection(event, s.connectionId, {
          type: 'STATE',
          state: redactStateForViewer(state, s.playerId ?? null, { role: sessionRole(s), judgeDevicePresent }),
        }),
      ),
  )
  return {
    sent: results.filter((r) => r === 'sent').length,
    gone: results.filter((r) => r === 'gone').length,
  }
}

/** Schickt eine ERROR-Message an den Absender. */
async function replyError(
  event: APIGatewayProxyWebsocketEventV2,
  connectionId: string,
  code: Extract<ServerMessage, { type: 'ERROR' }>['code'],
  message: string,
): Promise<void> {
  await sendToConnection(event, connectionId, { type: 'ERROR', code, message })
}

/**
 * Extrahiert alle Frage-IDs, die in diesem Match bereits verbraucht wurden.
 *
 * Zwei Quellen werden gemergt, weil beide zusammen erst das vollständige
 * Bild liefern:
 *
 *  1. `state.results[*].questionsUsed` — die abgeschlossenen Modi. Der
 *     Reducer pushed beim letzten `..._NEXT` die aktive Frage in
 *     `advancedBase.usedQuestionIds`, bevor er `FINISH_MODE` triggert;
 *     `FINISH_MODE` speichert das Array in `GameResult.questionsUsed`.
 *     Ohne diesen Zweig würde pro abgeschlossenem Modus die letzte
 *     Frage verloren gehen, weil `state.live` beim Modus-Wechsel sofort
 *     durch den neuen Modus mit leerem `usedQuestionIds` ersetzt wird.
 *
 *  2. `state.live.usedQuestionIds` — der aktuell laufende Modus. Enthält
 *     alle bereits abgehakten Fragen, aber (per Design) noch nicht die
 *     `activeQuestion` — die kommt erst beim nächsten `_NEXT` dazu.
 *
 * Der Merge ist idempotent: Fragen, die bereits in `askedQuestionIds`
 * stecken, werden im Aufrufer via Set-Semantik nicht doppelt eingefügt.
 */
function collectUsedIdsFromState(state: GameState): string[] {
  const ids = new Set<string>()
  for (const result of state.results ?? []) {
    for (const id of result.questionsUsed ?? []) ids.add(id)
  }
  if (state.live?.usedQuestionIds) {
    for (const id of state.live.usedQuestionIds) ids.add(id)
  }
  return Array.from(ids)
}

/**
 * Merged neue Frage-IDs in das Room-persistente `askedQuestionIds`-Array,
 * dedupliziert. Reihenfolge egal — es geht nur um Set-Semantik.
 */
function mergeAskedIds(existing: string[], additions: readonly string[]): string[] {
  if (additions.length === 0) return existing
  const set = new Set(existing)
  for (const id of additions) set.add(id)
  return Array.from(set)
}

/** Zufälliger Kopplungs-Schlüssel für die Host-Fernbedienung (≥ 122 Bit). */
function newRemoteKey(): string {
  return randomBytes(24).toString('base64url')
}

/** Vergleich in konstanter Zeit (kein Timing-Leck beim Schlüssel-Check). */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** Generiert eine neue Player-ID im gleichen Format wie im Reducer. */
function newPlayerId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return `player-${crypto.randomUUID()}`
  }
  return `player-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

// ---------- Message-Dispatch ---------------------------------------------

async function handleJoinRoom(
  event: APIGatewayProxyWebsocketEventV2,
  connectionId: string,
  msg: Extract<ClientMessage, { type: 'JOIN_ROOM' }>,
): Promise<void> {
  const roomCode = msg.roomCode.trim().toUpperCase()
  if (!roomCode) {
    await replyError(event, connectionId, 'INVALID_MESSAGE', 'roomCode fehlt')
    return
  }

  // Room laden oder neu anlegen (leerer State, leere Historie).
  let room = await getRoom(roomCode)
  if (!room && msg.remoteKey !== undefined) {
    // Fernbedienung für einen Raum, den es nicht (mehr) gibt: nichts anlegen.
    await replyError(event, connectionId, 'ROOM_NOT_FOUND', 'Raum existiert nicht mehr')
    return
  }
  if (!room) {
    room = await putRoom({
      roomCode,
      state: INITIAL_STATE,
      askedQuestionIds: [],
      hostPlayerId: null,
    })
    await countMetric('room_created')
  }

  const playerId = msg.playerId ?? newPlayerId()

  // Host-Fernbedienung: nur mit gültigem Kopplungs-Schlüssel. Sie bekommt die
  // Host-Rechte, steht aber in keinem Team und ist keine Bühne. Ein falscher
  // Schlüssel wird abgelehnt — kein stiller Beitritt als Spieler.
  if (msg.remoteKey !== undefined) {
    const expected = room.hostRemoteKey ?? ''
    if (!expected || !safeEqual(msg.remoteKey, expected)) {
      await replyError(event, connectionId, 'FORBIDDEN', 'Kopplungs-Link ungültig — am TV neu koppeln')
      console.log(JSON.stringify({ level: 'warn', msg: 'remote-key-rejected', connectionId, roomCode }))
      return
    }
    await saveSession({
      connectionId,
      roomCode,
      playerId,
      role: 'host',
      stageOnly: true,
      remote: true,
      playerName: msg.playerName,
    })
    await sendToConnection(event, connectionId, {
      type: 'JOINED',
      roomCode,
      playerId,
      role: 'host',
      stageOnly: true,
      remote: true,
      // Die Fernbedienung kann selbst mitspielen („Ich spiele mit") — dann wird sie geschwärzt.
      state: redactStateForViewer(room.state, playerId, {
        role: 'host',
        judgeDevicePresent: hasJudgeDevice(room.state, await listConnectionsInRoom(roomCode)),
      }),
    })
    console.log(JSON.stringify({ level: 'info', msg: 'join-room-remote', connectionId, roomCode, playerId }))
    return
  }

  // Rolle & Bühnen-Modus finalisieren (Server ist authoritativ):
  //   - Erst-Host wird angenommen; ist bereits ein Host mit anderer playerId
  //     im Room, wird der neue Host-Anfrager zum Player degradiert.
  //   - Reconnect derselben playerId behält Host-Status.
  //   - Auto-Host-Promotion: joint ein Player in einen Room ohne Host, wird
  //     er automatisch zum Host (praktisch für Solo-Player, die als erstes
  //     joinen und nicht dachten, sich als Host anzumelden).
  //   - `stageOnly` ist bei `player` immer false, bei `host` übernimmt der
  //     vom Client vorgeschlagene Wert (Default false).
  let effectiveRole: 'player' | 'host' = msg.role
  let effectiveStageOnly = false
  let nextHostPlayerId: string | null | undefined = room.hostPlayerId ?? null
  let autoPromoted = false

  const existingHost = room.hostPlayerId ?? null

  if (msg.role === 'host') {
    if (!existingHost || existingHost === playerId) {
      effectiveRole = 'host'
      effectiveStageOnly = msg.stageOnly === true
      nextHostPlayerId = playerId
    } else {
      // Bereits ein anderer Host im Room → als Player registrieren.
      effectiveRole = 'player'
      effectiveStageOnly = false
    }
  } else if (msg.role === 'player') {
    if (!existingHost) {
      // Kein Host im Room — der erste Player übernimmt den Show-Runner-Job.
      // Er kann trotzdem im Team-Roster mitspielen (stageOnly bleibt false).
      effectiveRole = 'host'
      effectiveStageOnly = false
      nextHostPlayerId = playerId
      autoPromoted = true
    } else if (existingHost === playerId) {
      // Reconnect eines früher als Host promoted Player. Host-Status
      // wiederherstellen — auch wenn der Client die Rolle heruntergestuft
      // hätte (der Server ist Quelle der Wahrheit).
      effectiveRole = 'host'
      effectiveStageOnly = false
    }
  }

  // Player-Roster-Registrierung: gilt für alle nicht-Bühnen-Sessions,
  // also normale Player UND mitspielende Hosts.
  //   1. Noch keine Runde aktiv (`phase='setup'`): erst INIT_MULTIPLAYER_ROUND.
  //   2. In Lobby-Phase: ADD_PLAYER (idempotent via playerId).
  const shouldRegisterAsPlayer = !effectiveStageOnly
  let currentState = room.state
  let stateChanged = false

  if (shouldRegisterAsPlayer) {
    const reducer = createReducer({
      getAskedQuestionIds: () => new Set(room.askedQuestionIds),
    })

    if (currentState.phase === 'setup' && currentState.round === null) {
      const initialised = reducer(currentState, { type: 'INIT_MULTIPLAYER_ROUND' })
      if (initialised !== currentState) {
        currentState = initialised
        stateChanged = true
      }
    }

    if (currentState.phase === 'lobby' && currentState.round) {
      const withPlayer = reducer(currentState, {
        type: 'ADD_PLAYER',
        teamId: null,
        playerId,
        playerName: msg.playerName,
      })
      if (withPlayer !== currentState) {
        currentState = withPlayer
        stateChanged = true
      }
    }
  }

  // Gruppen-Historie: Der Host bringt die Fragen früherer Abende mit,
  // damit der Reducer sie ausschließt.
  let groupId = room.groupId ?? null
  let askedQuestionIds = room.askedQuestionIds
  let groupChanged = false
  if (effectiveRole === 'host' && !groupId && isValidGroupId(msg.groupId)) {
    groupId = msg.groupId
    try {
      const history = await getGroupHistory(groupId)
      askedQuestionIds = mergeAskedIds(history, askedQuestionIds)
    } catch (err) {
      console.error(JSON.stringify({ level: 'warn', msg: 'group-history-load-failed', err: String(err) }))
    }
    groupChanged = true
  }
  if (stateChanged && shouldRegisterAsPlayer) await countMetric('player_joined')

  // Das Host-Gerät bekommt einen Kopplungs-Schlüssel für die Fernbedienung.
  const isRoomHost = effectiveRole === 'host' && nextHostPlayerId === playerId
  let hostRemoteKey = room.hostRemoteKey ?? null
  let keyChanged = false
  if (isRoomHost && !hostRemoteKey) {
    hostRemoteKey = newRemoteKey()
    keyChanged = true
  }

  // Room speichern, wenn State, Host, Gruppe oder Schlüssel geändert.
  const hostChanged = (room.hostPlayerId ?? null) !== (nextHostPlayerId ?? null)
  if (stateChanged || hostChanged || groupChanged || keyChanged) {
    await putRoom({
      roomCode,
      state: currentState,
      askedQuestionIds,
      hostPlayerId: nextHostPlayerId,
      groupId,
      hostRemoteKey,
    })
  }

  await saveSession({
    connectionId,
    roomCode,
    playerId,
    role: effectiveRole,
    stageOnly: effectiveStageOnly,
    playerName: msg.playerName,
  })

  // JOINED an den joinenden Client mit dem finalen State.
  await sendToConnection(event, connectionId, {
    type: 'JOINED',
    roomCode,
    playerId,
    role: effectiveRole,
    stageOnly: effectiveStageOnly,
    ...(isRoomHost && hostRemoteKey ? { hostRemoteKey } : {}),
    state: redactStateForViewer(currentState, effectiveStageOnly ? null : playerId, {
      role: effectiveRole,
      judgeDevicePresent: hasJudgeDevice(currentState, await listConnectionsInRoom(roomCode)),
    }),
  })

  // STATE-Broadcast an alle anderen Sessions im Raum, damit Master und
  // vorhandene Player den neuen Player sofort sehen.
  if (stateChanged) {
    await broadcastState(event, roomCode, currentState, connectionId)
  }

  console.log(
    JSON.stringify({
      level: 'info',
      msg: 'join-room',
      connectionId,
      roomCode,
      playerId,
      role: effectiveRole,
      stageOnly: effectiveStageOnly,
      hostDemotedToPlayer: msg.role === 'host' && effectiveRole !== 'host',
      autoPromotedToHost: autoPromoted,
      phase: currentState.phase,
      players: currentState.round?.players.length ?? 0,
    }),
  )
}

async function handleDispatch(
  event: APIGatewayProxyWebsocketEventV2,
  connectionId: string,
  msg: Extract<ClientMessage, { type: 'DISPATCH' }>,
): Promise<void> {
  const session = await getSession(connectionId)
  if (!session) {
    await replyError(event, connectionId, 'NOT_IN_ROOM', 'Bitte erst JOIN_ROOM senden')
    return
  }
  // Master darf dispatchen — im Party-Kontext ist er der Show-Runner, der
  // Reveals auslöst, Modi wechselt und die Runde führt. Player können
  // natürlich auch dispatchen (buzzern, antworten, ihr eigenes Profil pflegen).

  const room = await getRoom(session.roomCode)
  if (!room) {
    await replyError(event, connectionId, 'ROOM_NOT_FOUND', 'Room existiert nicht mehr')
    return
  }

  // Team-Bindung prüfen: Spieler dürfen nur für ihr eigenes Team buzzern/antworten.
  // Bewerten: Ist ein Schiedsrichter-Gerät verbunden, bewertet nicht der mitspielende Host.
  const judgeDevicePresent = isJudgeAction(msg.action)
    ? hasJudgeDevice(room.state, await listConnectionsInRoom(session.roomCode))
    : false
  const auth = authorizeAction(room.state, msg.action, {
    playerId: session.playerId ?? null,
    role: sessionRole(session),
    judgeDevicePresent,
  })
  if (!auth.ok) {
    await replyError(event, connectionId, 'FORBIDDEN', auth.reason)
    return
  }

  // Reducer mit DB-basierten Deps ausführen.
  const reducer = createReducer({
    getAskedQuestionIds: () => new Set(room.askedQuestionIds),
  })

  let nextState: GameState
  try {
    nextState = reducer(room.state, msg.action)
    // Setup → Lobby (z. B. nach „Modi neu wählen"): alle verbundenen Handys
    // wieder ins Roster holen — sie haben ja schon beigetreten.
    if (room.state.phase === 'setup' && nextState.phase === 'lobby') {
      for (const s of await listConnectionsInRoom(session.roomCode)) {
        if (s.stageOnly) continue
        nextState = reducer(nextState, { type: 'ADD_PLAYER', teamId: null, playerId: s.playerId, playerName: s.playerName })
      }
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'reducer-threw',
        action: msg.action.type,
        err: err instanceof Error ? err.message : String(err),
      }),
    )
    await replyError(event, connectionId, 'REDUCER_REJECTED', 'Reducer hat die Action nicht akzeptiert')
    return
  }

  // Neue Frage-IDs mergen (idempotent — wenn Action nichts gezogen hat, no-op).
  const newIds = collectUsedIdsFromState(nextState)
  const askedQuestionIds = mergeAskedIds(room.askedQuestionIds, newIds)

  await putRoom({
    roomCode: room.roomCode,
    state: nextState,
    askedQuestionIds,
    hostPlayerId: room.hostPlayerId ?? null,
    groupId: room.groupId ?? null,
    hostRemoteKey: room.hostRemoteKey ?? null,
  })

  // Fragen-Historie der Gruppe fortschreiben (nur wenn neue Fragen dazukamen).
  if (room.groupId && askedQuestionIds.length !== room.askedQuestionIds.length) {
    try {
      await saveGroupHistory(room.groupId, askedQuestionIds)
    } catch (err) {
      console.error(JSON.stringify({ level: 'warn', msg: 'group-history-save-failed', err: String(err) }))
    }
  }

  // Kennzahlen (anonym, Tageszähler).
  if (room.state.phase !== 'playing' && nextState.phase === 'playing') {
    await countMetric('night_started')
    await countMetric('players_in_nights', nextState.round?.players.length ?? 0)
  }
  const modesDone = nextState.results.length - room.state.results.length
  if (modesDone > 0) await countMetric('mode_played', modesDone)
  if (room.state.phase !== 'scoreboard' && nextState.phase === 'scoreboard') await countMetric('night_finished')

  const { sent, gone } = await broadcastState(event, session.roomCode, nextState)

  console.log(
    JSON.stringify({
      level: 'info',
      msg: 'dispatch',
      connectionId,
      roomCode: session.roomCode,
      action: msg.action.type,
      broadcast: { sent, gone },
    }),
  )
}

/** Mindestabstand zwischen zwei Reaktionen einer Verbindung (best effort pro Lambda-Container). */
const REACT_MIN_GAP_MS = 700
const lastReactAt = new Map<string, number>()

async function handleReact(
  event: APIGatewayProxyWebsocketEventV2,
  connectionId: string,
  msg: Extract<ClientMessage, { type: 'REACT' }>,
): Promise<void> {
  const now = Date.now()
  if (now - (lastReactAt.get(connectionId) ?? 0) < REACT_MIN_GAP_MS) return
  lastReactAt.set(connectionId, now)
  if (lastReactAt.size > 5000) lastReactAt.clear()
  const session = await getSession(connectionId)
  if (!session) return
  // Flüchtig: kein putRoom, nur an alle im Room weiterreichen.
  await broadcastToRoom(event, session.roomCode, {
    type: 'REACTION',
    playerId: session.playerId ?? null,
    playerName: session.playerName,
    emoji: msg.emoji,
  })
}

async function handlePing(
  event: APIGatewayProxyWebsocketEventV2,
  connectionId: string,
): Promise<void> {
  await sendToConnection(event, connectionId, { type: 'PONG' })
}

// ---------- Public Entry --------------------------------------------------

export async function handleMessage(
  event: APIGatewayProxyWebsocketEventV2,
): Promise<APIGatewayProxyResultV2> {
  const connectionId = event.requestContext.connectionId
  const body = event.body ?? ''
  const parsed = parseClientMessage(body)

  if (!parsed) {
    await replyError(event, connectionId, 'INVALID_MESSAGE', 'Message ist kein gültiges ClientMessage-JSON')
    return { statusCode: 200 }
  }

  try {
    switch (parsed.type) {
      case 'JOIN_ROOM':
        await handleJoinRoom(event, connectionId, parsed)
        break
      case 'DISPATCH':
        await handleDispatch(event, connectionId, parsed)
        break
      case 'LEAVE_ROOM':
        // Session wird ohnehin via $disconnect entsorgt. Explizites LEAVE
        // signalisiert nur den Wechselwunsch — aktuell no-op.
        break
      case 'PING':
        await handlePing(event, connectionId)
        break
      case 'REACT':
        await handleReact(event, connectionId, parsed)
        break
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'handler-threw',
        type: parsed.type,
        connectionId,
        err: err instanceof Error ? err.message : String(err),
      }),
    )
    await replyError(event, connectionId, 'INTERNAL_ERROR', 'Serverseitiger Fehler')
  }

  return { statusCode: 200 }
}
