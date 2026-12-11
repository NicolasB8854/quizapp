/**
 * Welle 2 (Review Dezember 2026): Fairness nach Teamgröße, Weltkarte, Sprinter.
 */
import { describe, expect, it } from 'vitest'
import {
  createReducer,
  EXPERTS_QUESTIONS_PER_TEAM,
  INITIAL_STATE,
  sprintDifficulty,
  SPRINT_CURVE,
  WORLD_MAP_VARIANTS,
  type GameState,
} from './reducer'
import { authorizeAction } from './authorize'
import type { GameModeId } from '../types/round'

const reducer = createReducer({ getAskedQuestionIds: () => new Set<string>() })

/** Lobby mit 2 Teams: `sizes[i]` Spieler in Team i. */
function lobby(modes: GameModeId[], sizes: number[] = [2, 2]): GameState {
  let s = reducer(INITIAL_STATE, { type: 'SET_MODE_SELECTION', modeIds: modes })
  s = reducer(s, { type: 'GO_TO_LOBBY' })
  const total = sizes.reduce((a, b) => a + b, 0)
  while (s.round!.players.length < total) s = reducer(s, { type: 'ADD_PLAYER', teamId: null })
  const teams = s.round!.teams
  let k = 0
  sizes.forEach((n, ti) => {
    for (let i = 0; i < n; i++) {
      s = reducer(s, { type: 'MOVE_PLAYER_TO_TEAM', playerId: s.round!.players[k++].id, teamId: teams[ti].id })
    }
  })
  return s
}

describe('Fachrunde: gleich viele Fragen pro Team', () => {
  it('1er-Team gegen 3er-Team: beide bekommen genau EXPERTS_QUESTIONS_PER_TEAM Fragen', () => {
    let s = reducer(lobby(['experts'], [1, 3]), { type: 'START_PLAYING' })
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    for (const id of s.live.playerOrder) s = reducer(s, { type: 'EXPERTS_SET_EXPERTISE', playerId: id, topic: 'medizin' as never })
    s = reducer(s, { type: 'EXPERTS_START_ROUND' })
    const perTeam: Record<string, number> = {}
    const perPlayer: Record<string, number> = {}
    const steps: number[] = []
    for (let i = 0; i < 40 && s.live?.kind === 'experts'; i++) {
      const live = s.live
      const team = s.round!.players.find((p) => p.id === live.activePlayerId)!.teamId!
      perTeam[team] = (perTeam[team] ?? 0) + 1
      perPlayer[live.activePlayerId!] = (perPlayer[live.activePlayerId!] ?? 0) + 1
      steps.push(live.currentStep)
      s = reducer(s, { type: 'EXPERTS_SHOW_OPTIONS' })
      s = reducer(s, { type: 'EXPERTS_MARK_PRIMARY', outcome: 'timeout' })
      s = reducer(s, { type: 'EXPERTS_STEAL_ANSWER', renderedIndex: 0 })
      s = reducer(s, { type: 'EXPERTS_NEXT' })
    }
    expect(Object.values(perTeam)).toEqual([EXPERTS_QUESTIONS_PER_TEAM, EXPERTS_QUESTIONS_PER_TEAM])
    // Team-alternierend, Stufe steigt pro Runde: 0,0,1,1,2,2,…
    expect(steps).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4])
    // Im 3er-Team wechseln sich die Spieler ab.
    expect(Object.keys(perPlayer)).toHaveLength(4)
    expect(s.results).toHaveLength(1)
  })

  it('Steal offen für alle anderen Teams: wer zuerst antwortet, nicht das aktive Team', () => {
    let s = reducer(lobby(['experts'], [2, 2]), { type: 'START_PLAYING' })
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    for (const id of s.live.playerOrder) s = reducer(s, { type: 'EXPERTS_SET_EXPERTISE', playerId: id, topic: 'medizin' as never })
    s = reducer(s, { type: 'EXPERTS_START_ROUND' })
    s = reducer(s, { type: 'EXPERTS_SHOW_OPTIONS' })
    s = reducer(s, { type: 'EXPERTS_MARK_PRIMARY', outcome: 'wrong' })
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    const live = s.live
    const activeTeam = s.round!.players.find((p) => p.id === live.activePlayerId)!.teamId!
    const other = s.round!.teams.find((t) => t.id !== activeTeam)!.id
    expect(reducer(s, { type: 'EXPERTS_STEAL_ANSWER', teamId: activeTeam, renderedIndex: 0 })).toBe(s)
    const half = Math.floor(live.pointsPerCorrect / 2)
    s = reducer(s, { type: 'EXPERTS_STEAL_ANSWER', teamId: other, renderedIndex: live.correctRenderedIndex })
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    expect(s.live.stealTeamId).toBe(other)
    expect(s.live.scores[other]).toBe(half)
    // Rechte: ein Spieler des aktiven Teams darf nicht für sich stehlen.
    const activePlayer = s.round!.players.find((p) => p.teamId === activeTeam)!
    expect(
      authorizeAction(
        { ...s, live: { ...s.live, phase: 'steal-answer' } },
        { type: 'EXPERTS_STEAL_ANSWER', teamId: activeTeam, renderedIndex: 0 },
        { playerId: activePlayer.id, role: 'player' },
      ).ok,
    ).toBe(false)
  })
})

describe('Weltkarte', () => {
  it('mischt Orte, Ereignisse und Umrisse über 8 Runden', () => {
    expect(WORLD_MAP_VARIANTS.filter((v) => v === 'place')).toHaveLength(3)
    expect(WORLD_MAP_VARIANTS.filter((v) => v === 'history')).toHaveLength(3)
    expect(WORLD_MAP_VARIANTS.filter((v) => v === 'shape')).toHaveLength(2)
    let s = reducer(lobby(['world-map']), { type: 'START_PLAYING' })
    const seen: string[] = []
    for (let i = 0; i < 8; i++) {
      if (s.live?.kind !== 'geoguess') throw new Error('unreachable')
      seen.push(s.live.variant)
      if (s.live.variant === 'history') expect(s.live.place?.prompt).toBeTruthy()
      if (s.live.variant === 'shape') expect(s.live.place?.path).toBeTruthy()
      s = reducer(s, { type: 'GEO_REVEAL' })
      s = reducer(s, { type: 'GEO_NEXT' })
    }
    expect(seen).toEqual([...WORLD_MAP_VARIANTS])
    expect(s.phase).toBe('scoreboard')
  })

  it('alte IDs werden in der Auswahl auf Weltkarte abgebildet', () => {
    const s = reducer(INITIAL_STATE, { type: 'SET_MODE_SELECTION', modeIds: ['geoguess', 'geo-shape', 'geo-history', 'flash'] })
    expect(s.draft.selectedModes).toEqual(['world-map', 'flash'])
    const t = reducer(INITIAL_STATE, { type: 'TOGGLE_MODE', modeId: 'geoguess' })
    expect(t.draft.selectedModes).toEqual(['category-duel', 'world-map'])
  })
})

describe('Sprinter: gleiche Fragen-Mischung für alle Teams', () => {
  it('jedes Team startet die Stufen-Folge von vorn', () => {
    let s = reducer(lobby(['sprinter']), { type: 'START_PLAYING' })
    const diffs: Record<string, number[]> = {}
    for (let team = 0; team < 2; team++) {
      for (let i = 0; i < 6; i++) {
        if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
        const id = s.live.activeTeamId!
        ;(diffs[id] ??= []).push(s.live.activeQuestion!.difficulty ?? 0)
        s = reducer(s, { type: 'SPRINTER_SKIP' })
      }
      s = reducer(s, { type: 'SPRINTER_TIME_UP' })
      if (team === 0) s = reducer(s, { type: 'SPRINTER_START_NEXT_TEAM' })
    }
    const [a, b] = Object.values(diffs)
    expect(a).toEqual(b)
    expect(a).toEqual(SPRINT_CURVE.slice(0, 6).map((_, i) => sprintDifficulty(i)))
  })
})
