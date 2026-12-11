import { describe, expect, it } from 'vitest'
import { awardLine, hostLine, rankStandings, splashDurationMs, STANDINGS_MS, tiebreakLine } from './ModeTransitionSplash'

const t = (id: string, points: number) => ({ id, name: id, colorHex: '#fff', points })

describe('Zwischenstand im Modus-Splash', () => {
  it('Überholen: Sieger des letzten Modus rutscht an der Konkurrenz vorbei', () => {
    // Vorher: A 2, B 1, C 2  →  B gewinnt im Finale doppelt → B 3
    const r = rankStandings([t('A', 2), t('B', 3), t('C', 2)], { B: 2 })
    expect(r.before).toEqual(['A', 'C', 'B'])
    expect(r.after).toEqual(['B', 'A', 'C'])
    expect([...r.overtook]).toEqual(['B'])
  })

  it('Gleichstand bleibt stabil in Eingangsreihenfolge, ohne Sieger kein Platztausch', () => {
    const r = rankStandings([t('A', 1), t('B', 1)], {})
    expect(r.before).toEqual(['A', 'B'])
    expect(r.after).toEqual(['A', 'B'])
    expect(r.overtook.size).toBe(0)
  })

  it('Finale-Moderation nennt doppelte Punkte nur im Finale', () => {
    expect(hostLine(2, 3, 'Quiz', true)).toContain('doppelt')
    expect(hostLine(1, 2, 'Quiz')).not.toContain('doppelt')
  })

  it('Platzierungspunkte: alle Teams rutschen nach ihren Punkten, Zeile nennt Platz 1', () => {
    // Vorher A 3, B 2, C 2 → Modus: B +2, C +1, A +0 → B 4, A 3, C 3
    const st = [t('A', 3), t('B', 4), t('C', 3)]
    const r = rankStandings(st, { A: 0, B: 2, C: 1 })
    expect(r.before).toEqual(['A', 'B', 'C'])
    expect(r.after).toEqual(['B', 'A', 'C'])
    expect(awardLine(st, { A: 0, B: 2, C: 1 })).toBe('B holt Platz 1!')
    expect(awardLine(st, { A: 2, B: 2, C: 0 })).toBe('A und B teilen sich Platz 1!')
    expect(awardLine(st, {})).toContain('keine Punkte')
  })

  it('Dauer: Zwischenstand verlängert nur ab dem zweiten Modus', () => {
    expect(splashDurationMs(true) - splashDurationMs(false)).toBe(STANDINGS_MS)
  })

  it('Stechen-Moderation nennt Modus und die Gleichstands-Teams', () => {
    expect(tiebreakLine('Blitzrunde', ['Nova', 'Pulsar'])).toBe(
      'Gleichstand! Stechen in Blitzrunde (Kurzform) — nur Nova und Pulsar können gewinnen.',
    )
  })
})
