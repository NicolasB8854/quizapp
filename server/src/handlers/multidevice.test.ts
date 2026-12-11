/**
 * Simulierter Multi-Device-Abend: echte WS-Handler (Join, Dispatch, Rechte),
 * nur DynamoDB, Broadcast und Kennzahlen sind durch In-Memory-Fakes ersetzt.
 * Mehrere „Handys" sind einfach mehrere connectionIds.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { APIGatewayProxyWebsocketEventV2 } from 'aws-lambda'
import type { GameState, ServerMessage } from '@quizapp/shared'

const rooms = new Map<string, any>()
const sessions = new Map<string, any>()
const inbox = new Map<string, ServerMessage[]>()
const groupHistory = new Map<string, string[]>()

vi.mock('../db', () => ({
  getRoom: async (code: string) => rooms.get(code) ?? null,
  putRoom: async (r: any) => {
    const full = { ...r, updatedAt: '', expiresAt: 0 }
    rooms.set(r.roomCode, full)
    return full
  },
  saveSession: async (s: any) => {
    sessions.set(s.connectionId, s)
    return s
  },
  getSession: async (id: string) => sessions.get(id) ?? null,
  listConnectionsInRoom: async (code: string) => [...sessions.values()].filter((x) => x.roomCode === code),
}))

vi.mock('../broadcast', () => ({
  sendToConnection: async (_e: unknown, id: string, msg: ServerMessage) => {
    inbox.set(id, [...(inbox.get(id) ?? []), msg])
  },
  broadcastToRoom: async (_e: unknown, roomCode: string, msg: ServerMessage, except?: string) => {
    let sent = 0
    for (const s of sessions.values()) {
      if (s.roomCode !== roomCode || s.connectionId === except) continue
      inbox.set(s.connectionId, [...(inbox.get(s.connectionId) ?? []), msg])
      sent++
    }
    return { sent, gone: 0 }
  },
}))

vi.mock('../insights', () => ({
  countMetric: async () => undefined,
  isValidGroupId: (id: unknown) => typeof id === 'string' && id.length >= 8,
  getGroupHistory: async (id: string) => groupHistory.get(id) ?? [],
  saveGroupHistory: async (id: string, ids: string[]) => {
    groupHistory.set(id, [...ids])
  },
}))

const { handleMessage } = await import('./message')

function ev(connectionId: string, body: unknown): APIGatewayProxyWebsocketEventV2 {
  return { requestContext: { connectionId, routeKey: '$default' }, body: JSON.stringify(body) } as never
}
const send = (conn: string, body: unknown) => handleMessage(ev(conn, body))
const last = (conn: string) => (inbox.get(conn) ?? []).at(-1)
const stateOf = (code: string): GameState => rooms.get(code).state
const errors = (conn: string) => (inbox.get(conn) ?? []).filter((m) => m.type === 'ERROR')

beforeEach(() => {
  rooms.clear()
  sessions.clear()
  inbox.clear()
})

async function setupNight(code = 'TEST') {
  await send('host', { type: 'JOIN_ROOM', roomCode: code, playerName: 'Host', role: 'host', groupId: 'group-1234' })
  await send('ana', { type: 'JOIN_ROOM', roomCode: code, playerName: 'Ana', role: 'player' })
  await send('ben', { type: 'JOIN_ROOM', roomCode: code, playerName: 'Ben', role: 'player' })
  return code
}

describe('Multi-Device-Abend (simuliert)', () => {
  it('Host eröffnet, Spieler treten bei, alle bekommen JOINED/STATE', async () => {
    const code = await setupNight()
    expect(last('host')?.type).toBe('STATE')
    expect(last('ana')?.type).toBe('STATE')
    expect(last('ben')?.type).toBe('JOINED')
    const roles = [...sessions.values()].map((s) => s.role).sort()
    expect(roles).toEqual(['host', 'player', 'player'])
    expect(rooms.get(code).groupId).toBe('group-1234')
  })

  it('Emoji-Reaktion geht an alle im Room, ändert den State nicht, nur Allowlist', async () => {
    const code = await setupNight()
    const before = stateOf(code)
    await send('ana', { type: 'REACT', emoji: '🔥' })
    for (const c of ['host', 'ana', 'ben']) expect(last(c)).toMatchObject({ type: 'REACTION', emoji: '🔥', playerName: 'Ana' })
    expect(stateOf(code)).toEqual(before)
    // Spam direkt hinterher wird gedrosselt, fremde Zeichen abgelehnt.
    const count = () => (inbox.get('host') ?? []).filter((m) => m.type === 'REACTION').length
    await send('ana', { type: 'REACT', emoji: '😂' })
    expect(count()).toBe(1)
    await send('ben', { type: 'REACT', emoji: '<script>' })
    expect(errors('ben').at(-1)).toMatchObject({ code: 'INVALID_MESSAGE' })
    expect(count()).toBe(1)
  })

  it('Spieler können keine Host-Aktionen auslösen, der Host schon', async () => {
    const code = await setupNight()
    await send('ana', { type: 'DISPATCH', action: { type: 'SET_MODE_SELECTION', modeIds: ['flash'] } })
    expect(errors('ana').at(-1)).toMatchObject({ code: 'FORBIDDEN' })
    const before = stateOf(code)
    await send('ana', { type: 'DISPATCH', action: { type: 'GO_TO_LOBBY' } })
    expect(stateOf(code)).toEqual(before)
  })

  it('kompletter Ablauf: Teams, Start, Blitzrunde mit Team-Bindung', async () => {
    const code = await setupNight()
    // Räume starten direkt in der Lobby; Host stellt die Modi dort ein.
    await send('host', { type: 'DISPATCH', action: { type: 'SET_ROUND_MODES', modes: ['flash'] } })
    const s0 = stateOf(code)
    expect(s0.phase).toBe('lobby')
    const [t1, t2] = s0.round!.teams.map((t) => t.id)
    const pid = (c: string) => sessions.get(c).playerId
    await send('ana', { type: 'DISPATCH', action: { type: 'MOVE_PLAYER_TO_TEAM', playerId: pid('ana'), teamId: t1 } })
    await send('ben', { type: 'DISPATCH', action: { type: 'MOVE_PLAYER_TO_TEAM', playerId: pid('ben'), teamId: t2 } })
    // Ben darf Ana nicht umsetzen.
    await send('ben', { type: 'DISPATCH', action: { type: 'MOVE_PLAYER_TO_TEAM', playerId: pid('ana'), teamId: t2 } })
    expect(errors('ben').at(-1)).toMatchObject({ code: 'FORBIDDEN' })
    await send('host', { type: 'DISPATCH', action: { type: 'MOVE_PLAYER_TO_TEAM', playerId: pid('host'), teamId: t1 } })
    await send('host', { type: 'DISPATCH', action: { type: 'START_PLAYING' } })
    const s1 = stateOf(code)
    expect(s1.phase).toBe('playing')
    expect(s1.live?.kind).toBe('flash')
    // Ana tippt für ihr Team — erlaubt; für das andere Team — abgelehnt.
    await send('ana', { type: 'DISPATCH', action: { type: 'FLASH_SET_ANSWER', teamId: t1, answer: true } })
    await send('ana', { type: 'DISPATCH', action: { type: 'FLASH_SET_ANSWER', teamId: t2, answer: false } })
    expect(errors('ana').at(-1)).toMatchObject({ code: 'FORBIDDEN' })
    await send('ben', { type: 'DISPATCH', action: { type: 'FLASH_SET_ANSWER', teamId: t2, answer: false } })
    // Auflösen darf nur der Host.
    await send('ben', { type: 'DISPATCH', action: { type: 'FLASH_REVEAL' } })
    expect(errors('ben').at(-1)).toMatchObject({ code: 'FORBIDDEN' })
    await send('host', { type: 'DISPATCH', action: { type: 'FLASH_REVEAL' } })
    const s2 = stateOf(code)
    if (s2.live?.kind !== 'flash') throw new Error('flash erwartet')
    expect(s2.live.phase).toBe('revealed')
    // Alle drei Handys haben den neuen Stand bekommen.
    for (const c of ['host', 'ana', 'ben']) expect(last(c)).toMatchObject({ type: 'STATE' })
  })

  it('Blitzrunde: vor der Auflösung bekommt kein Gerät die Tipps der anderen Teams', async () => {
    const code = await setupNight()
    await send('host', { type: 'DISPATCH', action: { type: 'SET_ROUND_MODES', modes: ['flash'] } })
    const [t1, t2] = stateOf(code).round!.teams.map((t) => t.id)
    const pid = (c: string) => sessions.get(c).playerId
    await send('ana', { type: 'DISPATCH', action: { type: 'MOVE_PLAYER_TO_TEAM', playerId: pid('ana'), teamId: t1 } })
    await send('ben', { type: 'DISPATCH', action: { type: 'MOVE_PLAYER_TO_TEAM', playerId: pid('ben'), teamId: t2 } })
    await send('host', { type: 'DISPATCH', action: { type: 'MOVE_PLAYER_TO_TEAM', playerId: pid('host'), teamId: t1 } })
    await send('host', { type: 'DISPATCH', action: { type: 'START_PLAYING' } })
    // Zuschauer-Gerät ohne Team (spät beigetreten) sieht ebenfalls nichts.
    await send('stage', { type: 'JOIN_ROOM', roomCode: code, playerName: 'TV', role: 'player' })
    // Ana tippt „Falsch" — das ist der Wert, den niemand sonst sehen darf.
    await send('ana', { type: 'DISPATCH', action: { type: 'FLASH_SET_ANSWER', teamId: t1, answer: false } })
    const seen = (c: string) => ((last(c) as any).state.live as { teamAnswers: Record<string, boolean | null> }).teamAnswers
    expect(seen('ana')[t1]).toBe(false)
    expect(seen('ben')[t1]).not.toBe(false)
    expect(seen('ben')[t1]).not.toBeNull()
    expect(seen('stage')[t1]).not.toBe(false)
    // Server-State ist unverändert echt.
    expect((stateOf(code).live as any).teamAnswers[t1]).toBe(false)
    // Auflösung trotz fehlendem Team, danach sehen alle den echten Tipp.
    await send('host', { type: 'DISPATCH', action: { type: 'FLASH_REVEAL' } })
    for (const c of ['ana', 'ben', 'stage', 'host']) expect(seen(c)[t1]).toBe(false)
    expect(seen('ben')[t2]).toBeNull()
  })

  it('Gruppen-Historie: gestellte Fragen wandern in den nächsten Abend', async () => {
    groupHistory.set('group-9999', ['q-alt-1', 'q-alt-2'])
    await send('host2', { type: 'JOIN_ROOM', roomCode: 'NEXT', playerName: 'Host', role: 'host', groupId: 'group-9999' })
    expect(rooms.get('NEXT').askedQuestionIds).toEqual(expect.arrayContaining(['q-alt-1', 'q-alt-2']))
  })

  it('„Modi neu wählen" → Lobby: echte Spieler bleiben im Roster, keine Platzhalter', async () => {
    const code = await setupNight()
    await send('host', { type: 'DISPATCH', action: { type: 'BACK_TO_SETUP' } })
    expect(stateOf(code).phase).toBe('setup')
    await send('host', { type: 'DISPATCH', action: { type: 'SET_MODE_SELECTION', modeIds: ['sprinter'] } })
    await send('host', { type: 'DISPATCH', action: { type: 'INIT_MULTIPLAYER_ROUND' } })
    const s = stateOf(code)
    expect(s.phase).toBe('lobby')
    expect(s.round!.players.map((p) => p.name).sort()).toEqual(['Ana', 'Ben', 'Host'])
  })

  describe('Host-Fernbedienung (Welle 3)', () => {
    const joined = (c: string) => (inbox.get(c) ?? []).find((m) => m.type === 'JOINED') as any

    it('nur das Host-Gerät bekommt den Kopplungs-Schlüssel, nie im State', async () => {
      const code = await setupNight()
      const key = joined('host').hostRemoteKey
      expect(typeof key).toBe('string')
      expect(key.length).toBeGreaterThanOrEqual(24)
      expect(joined('ana').hostRemoteKey).toBeUndefined()
      expect(joined('ben').hostRemoteKey).toBeUndefined()
      expect(JSON.stringify(stateOf(code))).not.toContain(key)
      // Schlüssel bleibt über Folge-Aktionen erhalten (putRoom ersetzt den ganzen Record).
      await send('host', { type: 'DISPATCH', action: { type: 'SET_ROUND_MODES', modes: ['flash'] } })
      expect(rooms.get(code).hostRemoteKey).toBe(key)
    })

    it('mit richtigem Schlüssel: Host-Rechte ohne Team, steuert die Show', async () => {
      const code = await setupNight()
      const key = joined('host').hostRemoteKey
      await send('remote', { type: 'JOIN_ROOM', roomCode: code, playerName: 'Host-Handy', role: 'host', remoteKey: key })
      expect(joined('remote')).toMatchObject({ role: 'host', remote: true, stageOnly: true })
      expect(joined('remote').hostRemoteKey).toBeUndefined()
      expect(stateOf(code).round!.players.map((p) => p.name)).not.toContain('Host-Handy')
      expect(rooms.get(code).hostPlayerId).toBe(sessions.get('host').playerId)
      await send('remote', { type: 'DISPATCH', action: { type: 'SET_ROUND_MODES', modes: ['flash'] } })
      expect(errors('remote')).toHaveLength(0)
      expect(stateOf(code).round!.gameModes).toEqual(['flash'])
    })

    it('falscher oder fehlender Schlüssel: abgelehnt, kein Beitritt', async () => {
      const code = await setupNight()
      await send('evil', { type: 'JOIN_ROOM', roomCode: code, playerName: 'Evil', role: 'host', remoteKey: 'falsch' })
      expect(errors('evil').at(-1)).toMatchObject({ code: 'FORBIDDEN' })
      expect(sessions.has('evil')).toBe(false)
      await send('evil', { type: 'DISPATCH', action: { type: 'FLASH_REVEAL' } })
      expect(errors('evil').at(-1)).toMatchObject({ code: 'NOT_IN_ROOM' })
      await send('evil2', { type: 'JOIN_ROOM', roomCode: 'NOPE', playerName: 'Evil', role: 'host', remoteKey: 'x' })
      expect(errors('evil2').at(-1)).toMatchObject({ code: 'ROOM_NOT_FOUND' })
      expect(rooms.has('NOPE')).toBe(false)
    })
  })

  describe('Host spielt mit (Welle 4)', () => {
    const joined = (c: string) => (inbox.get(c) ?? []).find((m) => m.type === 'JOINED') as any
    const liveOf = (c: string) => (last(c) as any).state.live
    const pid = (c: string) => sessions.get(c).playerId

    /** Bühne (TV) + Fernbedienung „spielt mit" in Team 2 + Ben in Team 1. */
    async function stageNight(mode: string, code = 'W4') {
      await send('stage', { type: 'JOIN_ROOM', roomCode: code, playerName: 'Bühne', role: 'host', stageOnly: true })
      await send('ben', { type: 'JOIN_ROOM', roomCode: code, playerName: 'Ben', role: 'player' })
      const key = joined('stage').hostRemoteKey
      await send('hostphone', { type: 'JOIN_ROOM', roomCode: code, playerName: 'Host-Handy', role: 'host', remoteKey: key })
      await send('stage', { type: 'DISPATCH', action: { type: 'SET_ROUND_MODES', modes: [mode] } })
      // „Ich spiele mit" auf der Fernbedienung.
      await send('hostphone', { type: 'DISPATCH', action: { type: 'ADD_PLAYER', teamId: null, playerId: pid('hostphone'), playerName: 'Nico' } })
      const [t1, t2] = stateOf(code).round!.teams.map((t) => t.id)
      await send('ben', { type: 'DISPATCH', action: { type: 'MOVE_PLAYER_TO_TEAM', playerId: pid('ben'), teamId: t1 } })
      await send('hostphone', { type: 'DISPATCH', action: { type: 'MOVE_PLAYER_TO_TEAM', playerId: pid('hostphone'), teamId: t2 } })
      await send('hostphone', { type: 'DISPATCH', action: { type: 'START_PLAYING' } })
      expect(errors('hostphone')).toHaveLength(0)
      expect(stateOf(code).phase).toBe('playing')
      return { code, t1, t2 }
    }

    it('automatisch gewertet (Blitzrunde): mitspielender Host bekommt keine Lösung, Bühne schon', async () => {
      const { code } = await stageNight('flash')
      const truth = (stateOf(code).live as any).activeQuestion.correctAnswer
      expect(typeof truth).toBe('boolean')
      expect('correctAnswer' in liveOf('hostphone').activeQuestion).toBe(false)
      expect('correctAnswer' in liveOf('ben').activeQuestion).toBe(false)
      expect(liveOf('stage').activeQuestion.correctAnswer).toBe(truth)
      // Steuern darf er trotzdem.
      await send('hostphone', { type: 'DISPATCH', action: { type: 'FLASH_REVEAL' } })
      expect(errors('hostphone')).toHaveLength(0)
      expect(liveOf('hostphone').activeQuestion.correctAnswer).toBe(truth)
    })

    it('Summ-Duell: kein Titel vor der Auflösung, eine zweite Fernbedienung (Schiedsrichter) bekommt ihn', async () => {
      const { code, t2 } = await stageNight('hum-duel')
      const live = stateOf(code).live as any
      expect(live.hummerId).toBe(pid('ben')) // Team 1 summt zuerst
      const title = live.song.title
      expect(title).toBeTruthy()
      expect(liveOf('hostphone').song.title).toBe('')
      expect(JSON.stringify(last('hostphone'))).not.toContain(JSON.stringify(title))
      expect(liveOf('ben').song.title).toBe(title) // Summer
      // Mitspielender Host darf nicht bewerten — Ben (summt) schon.
      await send('hostphone', { type: 'DISPATCH', action: { type: 'HUM_FAIL' } })
      expect(errors('hostphone').at(-1)).toMatchObject({ code: 'FORBIDDEN' })
      await send('ben', { type: 'DISPATCH', action: { type: 'HUM_FAIL' } })
      expect((stateOf(code).live as any).phase).toBe('steal')
      // Steal-Phase: Team 2 (Host) stiehlt → weiter kein Titel, kein Bewerten des eigenen Steals.
      expect(liveOf('hostphone').song.title).toBe('')
      await send('hostphone', { type: 'DISPATCH', action: { type: 'HUM_STEAL', teamId: t2 } })
      expect(errors('hostphone').at(-1)).toMatchObject({ code: 'FORBIDDEN' })
      // Ein Schiedsrichter-Handy (zweite Fernbedienung ohne Team) sieht den Titel und bewertet.
      const key = joined('stage').hostRemoteKey
      await send('judge', { type: 'JOIN_ROOM', roomCode: code, playerName: 'Schiri', role: 'host', remoteKey: key })
      expect(joined('judge').state.live.song.title).toBe(title)
      await send('judge', { type: 'DISPATCH', action: { type: 'HUM_STEAL', teamId: t2 } })
      expect(errors('judge')).toHaveLength(0)
      expect((stateOf(code).live as any).phase).toBe('revealed')
      expect(liveOf('hostphone').song.title).toBe(title)
    })

    it('Host-Handy (mitspielend, ohne Bühne): bewertet den Steal nur, wenn sein Team nicht stiehlt — bis ein Schiedsrichter-Handy koppelt', async () => {
      const code = await setupNight('W4B')
      await send('host', { type: 'DISPATCH', action: { type: 'SET_ROUND_MODES', modes: ['hum-duel'] } })
      const [t1, t2] = stateOf(code).round!.teams.map((t) => t.id)
      await send('ana', { type: 'DISPATCH', action: { type: 'MOVE_PLAYER_TO_TEAM', playerId: pid('ana'), teamId: t1 } })
      await send('host', { type: 'DISPATCH', action: { type: 'MOVE_PLAYER_TO_TEAM', playerId: pid('host'), teamId: t2 } })
      await send('ben', { type: 'DISPATCH', action: { type: 'MOVE_PLAYER_TO_TEAM', playerId: pid('ben'), teamId: t2 } })
      await send('host', { type: 'DISPATCH', action: { type: 'START_PLAYING' } })
      const hum = () => stateOf(code).live as any
      // Züge 1–3 überspringen (Ana, Host, Ana summen); der Summer bewertet selbst.
      for (let turn = 0; turn < 3; turn++) {
        const hummer = [...sessions.values()].find((x) => x.playerId === hum().hummerId)!.connectionId
        await send(hummer, { type: 'DISPATCH', action: { type: 'HUM_GUESSED' } })
        expect(errors(hummer)).toHaveLength(0)
        await send('host', { type: 'DISPATCH', action: { type: 'HUM_NEXT' } })
      }
      // Zug 4: Team 2 (Ben summt), Host ist im selben Team, summt aber nicht.
      expect(hum().activeTeamId).toBe(t2)
      expect(hum().hummerId).toBe(pid('ben'))
      expect(liveOf('host').song.title).toBe('')
      await send('host', { type: 'DISPATCH', action: { type: 'HUM_FAIL' } })
      expect(errors('host').at(-1)).toMatchObject({ code: 'FORBIDDEN' })
      await send('ben', { type: 'DISPATCH', action: { type: 'HUM_FAIL' } })
      // Steal durch Team 1: Host stiehlt nicht mit → sieht den Titel und darf bewerten.
      const title = hum().song.title
      expect(liveOf('host').song.title).toBe(title)
      expect(liveOf('ana').song.title).toBe('')
      // Schiedsrichter-Handy koppelt → ab jetzt bewertet es, der Host ist wieder geschwärzt.
      const key = joined('host').hostRemoteKey
      await send('remote', { type: 'JOIN_ROOM', roomCode: code, playerName: 'Schiri', role: 'host', remoteKey: key })
      expect(joined('remote').state.live.song.title).toBe(title)
      await send('host', { type: 'DISPATCH', action: { type: 'HUM_STEAL', teamId: t1 } })
      expect(errors('host').at(-1)).toMatchObject({ code: 'FORBIDDEN', message: expect.stringMatching(/Schiedsrichter/) })
      await send('remote', { type: 'DISPATCH', action: { type: 'HUM_STEAL', teamId: t1 } })
      expect(errors('remote')).toHaveLength(0)
      expect(hum().outcome).toMatchObject({ kind: 'steal', teamId: t1 })
    })
  })

  describe('Geo-Modi über echte Geräte', () => {
    /** Host + Ana (Team 1) + Ben (Team 2), Modus starten. */
    async function startGeo(mode: string) {
      const code = await setupNight()
      await send('host', { type: 'DISPATCH', action: { type: 'SET_ROUND_MODES', modes: [mode] } })
      const [t1, t2] = stateOf(code).round!.teams.map((t) => t.id)
      const pid = (c: string) => sessions.get(c).playerId
      await send('ana', { type: 'DISPATCH', action: { type: 'MOVE_PLAYER_TO_TEAM', playerId: pid('ana'), teamId: t1 } })
      await send('ben', { type: 'DISPATCH', action: { type: 'MOVE_PLAYER_TO_TEAM', playerId: pid('ben'), teamId: t2 } })
      await send('host', { type: 'DISPATCH', action: { type: 'MOVE_PLAYER_TO_TEAM', playerId: pid('host'), teamId: t1 } })
      await send('host', { type: 'DISPATCH', action: { type: 'START_PLAYING' } })
      const live = stateOf(code).live as any
      expect(live?.kind).toBe('geoguess')
      return { code, t1, t2 }
    }
    const geo = (code: string) => stateOf(code).live as any

    for (const [mode, variant] of [['world-map', 'place'], ['geo-hints', 'hints']] as const) {
      it(`${mode}: Nadeln, Team-Bindung, Auflösung, Weiter`, async () => {
        const { code, t1, t2 } = await startGeo(mode)
        expect(geo(code).variant).toBe(variant)
        const target = geo(code).place
        // Lösung erst mit der Auflösung: Spieler-Geräte bekommen keine Koordinaten/Fakten.
        const seen = (c: string) => (last(c) as any).state.live.place
        expect(seen('ana').fact).toBe('')
        expect(seen('ana').lat).toBe(0)
        // Welle 4: Der Host spielt hier in Team 1 mit → wie ein Spieler geschwärzt.
        expect(seen('host').fact).toBe('')
        // Ana setzt für ihr Team (erlaubt) und versucht es fürs Gegnerteam (verboten).
        await send('ana', { type: 'DISPATCH', action: { type: 'GEO_SET_PIN', teamId: t1, lat: target.lat, lon: target.lon } })
        await send('ana', { type: 'DISPATCH', action: { type: 'GEO_SET_PIN', teamId: t2, lat: 0, lon: 0 } })
        expect(errors('ana').at(-1)).toMatchObject({ code: 'FORBIDDEN' })
        await send('ben', { type: 'DISPATCH', action: { type: 'GEO_SET_PIN', teamId: t2, lat: target.lat - 20, lon: target.lon } })
        // Nur der Host darf auflösen bzw. Hinweise aufdecken.
        await send('ben', { type: 'DISPATCH', action: { type: 'GEO_REVEAL' } })
        expect(errors('ben').at(-1)).toMatchObject({ code: 'FORBIDDEN' })
        if (variant === 'hints') {
          await send('ben', { type: 'DISPATCH', action: { type: 'GEO_HINT' } })
          expect(geo(code).revealedHints).toBe(1)
          await send('host', { type: 'DISPATCH', action: { type: 'GEO_HINT' } })
          expect(geo(code).revealedHints).toBe(2)
        }
        await send('host', { type: 'DISPATCH', action: { type: 'GEO_REVEAL' } })
        const live = geo(code)
        expect(live.phase).toBe('revealed')
        expect(live.lastResult[t1].closest).toBe(true)
        expect(live.lastResult[t1].points).toBeGreaterThan(live.lastResult[t2].points)
        expect(live.scores[t1]).toBe(live.lastResult[t1].points)
        // Alle drei Geräte haben den neuen Stand bekommen.
        for (const c of ['host', 'ana', 'ben']) expect(last(c)).toMatchObject({ type: 'STATE' })
        // Nach der Auflösung ist die Nadel eingefroren.
        await send('ben', { type: 'DISPATCH', action: { type: 'GEO_SET_PIN', teamId: t2, lat: target.lat, lon: target.lon } })
        expect(geo(code).pins[t2].lat).toBeCloseTo(target.lat - 20, 1)
        await send('host', { type: 'DISPATCH', action: { type: 'GEO_NEXT' } })
        expect(geo(code).currentIndex).toBe(1)
        expect(geo(code).place.id).not.toBe(target.id)
        expect(geo(code).pins[t1]).toBeNull()
      })
    }
  })
})
