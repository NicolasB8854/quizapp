import { describe, expect, it } from 'vitest'
import type { GameState } from '@quizapp/shared'
import { resolveBarAction, resolveHostAction } from './HostActionBar'

const teams = [{ id: 'a' }, { id: 'b' }]
const state = (live: Record<string, unknown>) =>
  ({ round: { teams, players: [] }, live: { scores: {}, ...live } }) as unknown as GameState

describe('resolveHostAction (Leertaste an der Bühne, Fernbedienung)', () => {
  it('Bilderrätsel: erst auflösen, dann nächstes Bild bzw. Modus beenden', () => {
    expect(resolveHostAction(state({ kind: 'blindguess', phase: 'answering', teamAnswers: { a: 1, b: null }, currentIndex: 0, totalQuestions: 6 }))?.action)
      .toEqual({ type: 'PICTURE_REVEAL' })
    expect(resolveHostAction(state({ kind: 'blindguess', phase: 'revealed', teamAnswers: {}, currentIndex: 5, totalQuestions: 6 }))?.label)
      .toBe('Modus beenden')
  })
  it('Weltkarte und Welches Jahr?: auflösen, dann weiter', () => {
    expect(resolveHostAction(state({ kind: 'geoguess', phase: 'answering', pins: { a: null, b: null }, currentIndex: 0, totalRounds: 8 }))?.action)
      .toEqual({ type: 'GEO_REVEAL' })
    expect(resolveHostAction(state({ kind: 'song-year', phase: 'revealed', guesses: {}, currentIndex: 0, totalRounds: 8 }))?.action)
      .toEqual({ type: 'YEAR_NEXT' })
  })
  it('Summ-Duell: nur nach der Auflösung weiter (bewerten bleibt Sache der Ansicht)', () => {
    expect(resolveHostAction(state({ kind: 'hum-duel', phase: 'humming', currentIndex: 0, totalTurns: 6 }))).toBeNull()
    expect(resolveHostAction(state({ kind: 'hum-duel', phase: 'revealed', currentIndex: 0, totalTurns: 6 }))?.action).toEqual({ type: 'HUM_NEXT' })
  })
  it('Klick!: Auflösen während des Ratens', () => {
    expect(resolveHostAction(state({ kind: 'around-corner', phase: 'guessing', currentIndex: 0, totalRiddles: 5 }))?.action)
      .toEqual({ type: 'AC_REVEAL_SOLUTION' })
  })
})

describe('resolveBarAction (Leiste des mitspielenden Hosts)', () => {
  it('zeigt keine Doppel-Knöpfe für Modi, deren Ansicht die Aktion schon groß anbietet', () => {
    const s = state({ kind: 'geoguess', phase: 'answering', pins: { a: null, b: null }, currentIndex: 0, totalRounds: 8 })
    expect(resolveBarAction(s, false)).toBeNull()
    expect(resolveBarAction(s, true)?.action).toEqual({ type: 'GEO_REVEAL' })
  })
  it('Blitzrunde bleibt in der Leiste', () => {
    const s = state({ kind: 'flash', phase: 'answering', teamAnswers: { a: true, b: true } })
    expect(resolveBarAction(s, false)?.action).toEqual({ type: 'FLASH_REVEAL' })
  })
})
