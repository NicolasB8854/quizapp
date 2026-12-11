import { describe, it, expect } from 'vitest'
import { HIDDEN_FLASH_ANSWER, HIDDEN_OPTION_INDEX, HIDDEN_PIN, HIDDEN_YEAR_GUESS, redactStateForViewer } from './redact'
import type { GameState } from './reducer'

const teams = [
  { id: 't1', name: 'Rot', color: 'red' },
  { id: 't2', name: 'Blau', color: 'blue' },
]
const players = [
  { id: 'p1', name: 'Ana', teamId: 't1' },
  { id: 'p2', name: 'Ben', teamId: 't2' },
  { id: 'p0', name: 'Neu', teamId: null },
]

function stateWith(live: Record<string, unknown>): GameState {
  return { round: { teams, players }, live } as unknown as GameState
}

describe('redactStateForViewer', () => {
  it('Blitzrunde: eigener Tipp bleibt, fremder wird zu „eingeloggt"', () => {
    const st = stateWith({ kind: 'flash', phase: 'answering', teamAnswers: { t1: false, t2: false } })
    const live = redactStateForViewer(st, 'p1').live as { teamAnswers: Record<string, boolean | null> }
    expect(live.teamAnswers).toEqual({ t1: false, t2: HIDDEN_FLASH_ANSWER })
  })

  it('Noch nicht getippt bleibt null (Zähler „x / y eingeloggt" stimmt weiter)', () => {
    const st = stateWith({ kind: 'flash', phase: 'answering', teamAnswers: { t1: null, t2: false } })
    const live = redactStateForViewer(st, 'p1').live as { teamAnswers: Record<string, boolean | null> }
    expect(live.teamAnswers.t1).toBeNull()
    expect(live.teamAnswers.t2).toBe(HIDDEN_FLASH_ANSWER)
  })

  it('Bühne bzw. Spieler ohne Team sehen vor der Auflösung keinen Tipp', () => {
    const st = stateWith({ kind: 'points-ladder', phase: 'answering', teamAnswers: { t1: 2, t2: 3 } })
    for (const viewer of [null, 'stage-device', 'p0']) {
      const live = redactStateForViewer(st, viewer).live as { teamAnswers: Record<string, number | null> }
      expect(live.teamAnswers).toEqual({ t1: HIDDEN_OPTION_INDEX, t2: HIDDEN_OPTION_INDEX })
    }
  })

  it('Nach der Auflösung sieht jede:r alle Tipps (State unverändert)', () => {
    const st = stateWith({ kind: 'flash', phase: 'revealed', teamAnswers: { t1: true, t2: false } })
    expect(redactStateForViewer(st, 'p1')).toBe(st)
    expect(redactStateForViewer(st, null)).toBe(st)
  })

  it('Bilderrätsel, Geo und Jahr werden ebenfalls geschwärzt', () => {
    const pic = stateWith({ kind: 'blindguess', phase: 'answering', teamAnswers: { t1: 1, t2: 0 } })
    expect((redactStateForViewer(pic, 'p2').live as { teamAnswers: object }).teamAnswers).toEqual({ t1: HIDDEN_OPTION_INDEX, t2: 0 })
    const geo = stateWith({ kind: 'geoguess', phase: 'answering', pins: { t1: { lat: 41, lon: 29 }, t2: null } })
    expect((redactStateForViewer(geo, 'p2').live as { pins: object }).pins).toEqual({ t1: HIDDEN_PIN, t2: null })
    const year = stateWith({ kind: 'song-year', phase: 'answering', guesses: { t1: 1984, t2: 1991 } })
    expect((redactStateForViewer(year, 'p1').live as { guesses: object }).guesses).toEqual({ t1: 1984, t2: HIDDEN_YEAR_GUESS })
  })

  it('Original-State bleibt unberührt', () => {
    const st = stateWith({ kind: 'flash', phase: 'answering', teamAnswers: { t1: false, t2: false } })
    redactStateForViewer(st, 'p1')
    expect((st.live as unknown as { teamAnswers: object }).teamAnswers).toEqual({ t1: false, t2: false })
  })

  it('Modi ohne verdeckte Tipps bleiben identisch', () => {
    const st = stateWith({ kind: 'category-duel', phase: 'answering' })
    expect(redactStateForViewer(st, 'p1')).toBe(st)
  })
})
