import { describe, it, expect } from 'vitest'
import { deviceRole, hasJudgeDevice, hostPlayerMayJudge, isJudgeAction, judgeContestants } from './judge'
import type { GameState } from './reducer'

const teams = [
  { id: 't1', name: 'Rot', color: 'red' },
  { id: 't2', name: 'Blau', color: 'blue' },
  { id: 't3', name: 'Grün', color: 'green' },
]
const players = [
  { id: 'p1', name: 'Ana', teamId: 't1' },
  { id: 'p2', name: 'Ben', teamId: 't2' },
  { id: 'p3', name: 'Cem', teamId: 't3' },
  { id: 'p0', name: 'Pool', teamId: null },
]
const stateWith = (live: Record<string, unknown> | null) => ({ round: { teams, players }, live }) as unknown as GameState

describe('deviceRole', () => {
  const st = stateWith(null)
  it('leitet die Rolle aus Session und Roster ab', () => {
    expect(deviceRole(st, { role: 'player', playerId: 'p1' })).toBe('player')
    expect(deviceRole(st, { role: 'host', playerId: 'p1' })).toBe('host-player')
    expect(deviceRole(st, { role: 'host', stageOnly: true, playerId: 'stage' })).toBe('stage')
    expect(deviceRole(st, { role: 'host', stageOnly: true, remote: true, playerId: 'r' })).toBe('host-remote')
    // Fernbedienung mit „Ich spiele mit" steht im Team → spielt mit.
    expect(deviceRole(st, { role: 'host', stageOnly: true, remote: true, playerId: 'p2' })).toBe('host-player')
    // Host-Handy ohne Team = Spielleiter.
    expect(deviceRole(st, { role: 'host', playerId: 'p0' })).toBe('host-remote')
  })
  it('Schiedsrichter-Gerät = Host ohne Team, Bühne zählt nicht', () => {
    expect(hasJudgeDevice(st, [{ role: 'host', stageOnly: true, playerId: 'stage' }, { role: 'host', playerId: 'p1' }])).toBe(false)
    expect(hasJudgeDevice(st, [{ role: 'host', stageOnly: true, remote: true, playerId: 'r' }])).toBe(true)
  })
})

describe('judgeContestants / hostPlayerMayJudge', () => {
  it('automatisch gewertete Modi haben keinen Bewertungsmoment', () => {
    for (const kind of ['flash', 'category-duel', 'geoguess', 'song-year', 'blindguess', 'sprinter', 'around-corner']) {
      expect(judgeContestants(stateWith({ kind, phase: 'answering' })), kind).toBeNull()
      expect(hostPlayerMayJudge(stateWith({ kind, phase: 'answering' }), 't3', false)).toBe(false)
    }
  })
  it('Heimspiel: aktives Team + Steal-Team', () => {
    const st = stateWith({ kind: 'player-spotlight', phase: 'primary', activePlayerId: 'p2' })
    expect(judgeContestants(st)).toEqual(['t2', 't3'])
    expect(hostPlayerMayJudge(st, 't1', false)).toBe(true)
    expect(hostPlayerMayJudge(st, 't1', true)).toBe(false)
  })
  it('Fachrunde und Summ-Duell', () => {
    expect(judgeContestants(stateWith({ kind: 'experts', phase: 'primary' }))).toEqual(['t1', 't2', 't3'])
    expect(judgeContestants(stateWith({ kind: 'hum-duel', phase: 'humming', activeTeamId: 't1' }))).toEqual(['t1', 't2', 't3'])
    expect(judgeContestants(stateWith({ kind: 'hum-duel', phase: 'steal', activeTeamId: 't1' }))).toEqual(['t2', 't3'])
    expect(judgeContestants(stateWith({ kind: 'hum-duel', phase: 'revealed', activeTeamId: 't1' }))).toBeNull()
  })
  it('Timeout ist keine Bewertung', () => {
    expect(isJudgeAction({ type: 'EXPERTS_MARK_PRIMARY', outcome: 'timeout' })).toBe(false)
    expect(isJudgeAction({ type: 'EXPERTS_MARK_PRIMARY', outcome: 'wrong' })).toBe(true)
    expect(isJudgeAction({ type: 'FLASH_REVEAL' })).toBe(false)
  })
})
