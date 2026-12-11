import { describe, it, expect } from 'vitest'
import { countMissing, revealLabel } from './reveal'

describe('revealLabel', () => {
  it('zeigt fehlende Teams an', () => {
    expect(revealLabel(0)).toBe('Auflösen')
    expect(revealLabel(1)).toBe('Auflösen (1 Team fehlt)')
    expect(revealLabel(3)).toBe('Auflösen (3 Teams fehlen)')
  })

  it('zählt null und fehlende Einträge als „fehlt"', () => {
    expect(countMissing(['a', 'b', 'c'], { a: 0, b: null })).toBe(2)
    expect(countMissing(['a'], { a: false })).toBe(0)
  })
})
