import { describe, it, expect } from 'vitest'
import { directEvening, minutesOf } from './director'
import { MODES_BY_ID, modeMinutes } from '../data/modes'
import { EVENING_PRESETS, presetMinutes } from '../data/presets'

const seq = (vals: number[]) => {
  let i = 0
  return () => vals[i++ % vals.length]
}

describe('Quiz Director', () => {
  const base = { playerCount: 6, teamCount: 2, playersWithInterests: 5, random: seq([0.1, 0.7, 0.3, 0.9, 0.5]) }

  it('baut einen Abend mit Opener und Finale', () => {
    const plan = directEvening({ ...base, minutes: 60 })
    expect(plan[0]).toBe('around-corner')
    expect(plan[plan.length - 1]).toBe('points-ladder')
    expect(new Set(plan).size).toBe(plan.length)
  })

  it('hält die Wunschdauer ungefähr ein', () => {
    for (const minutes of [30, 45, 60, 90]) {
      const total = minutesOf(directEvening({ ...base, minutes }))
      expect(total).toBeGreaterThanOrEqual(minutes - 15)
      expect(total).toBeLessThanOrEqual(minutes + 10)
    }
  })

  it('kurzer Abend: Blitzrunde als Opener, Alles oder Nichts als Finale', () => {
    const plan = directEvening({ ...base, minutes: 30 })
    expect(plan[0]).toBe('flash')
    expect(plan[plan.length - 1]).toBe('points-ladder')
  })

  it('höchstens ein Karten-Modus, keine zwei Musik-Modi hintereinander, keine alten IDs', () => {
    for (let s = 0; s < 20; s++) {
      const plan = directEvening({ ...base, minutes: 90, random: seq([s / 20, 0.3, 0.8 - s / 40]) })
      expect(plan.filter((id) => id === 'world-map' || id === 'geo-hints').length).toBeLessThanOrEqual(1)
      for (let i = 1; i < plan.length; i++) {
        const music = new Set(['hum-duel', 'song-year'])
        expect(music.has(plan[i]) && music.has(plan[i - 1])).toBe(false)
      }
      for (const legacy of ['player-spotlight', 'geoguess', 'geo-shape', 'geo-history']) expect(plan).not.toContain(legacy)
    }
  })

  it('3–4 Teams: kein Duell und keine Elimination', () => {
    for (const teamCount of [3, 4]) {
      const plan = directEvening({ ...base, teamCount, playerCount: 12, minutes: 120 })
      expect(plan).not.toContain('duel-1v1')
      expect(plan).not.toContain('elimination')
    }
  })

  it('realistische Minuten: Sprinter und Fachrunde wachsen mit der Teamzahl', () => {
    expect(modeMinutes('sprinter', 2)).toBe(5)
    expect(modeMinutes('sprinter', 4)).toBe(9)
    expect(modeMinutes('experts', 4)).toBeGreaterThan(modeMinutes('experts', 2))
    expect(modeMinutes('points-ladder', 2)).toBe(6)
    expect(minutesOf(['sprinter', 'experts'], 4)).toBe(modeMinutes('sprinter', 4) + modeMinutes('experts', 4))
  })

  it('Presets: drei Abende aus rounds.json, nur aktuelle Modi, Länge plausibel', () => {
    expect(EVENING_PRESETS.map((p) => p.id)).toEqual(['klassiker', 'kurz-knackig', 'grosser-abend'])
    for (const p of EVENING_PRESETS) {
      expect(p.modes.at(-1)).toBe('points-ladder')
      for (const id of p.modes) expect(MODES_BY_ID[id]?.id).toBe(id)
    }
    expect(presetMinutes(EVENING_PRESETS[0], 2)).toBeGreaterThanOrEqual(50)
    expect(presetMinutes(EVENING_PRESETS[0], 2)).toBeLessThanOrEqual(75)
    expect(presetMinutes(EVENING_PRESETS[1], 2)).toBeLessThanOrEqual(50)
    expect(presetMinutes(EVENING_PRESETS[2], 4)).toBeGreaterThanOrEqual(70)
  })

  it('nie zwei Buzzer-Modi direkt hintereinander', () => {
    const buzzer = new Set(['category-board', 'duel-1v1'])
    for (let s = 0; s < 20; s++) {
      const plan = directEvening({ ...base, minutes: 120, random: seq([s / 20, 0.5, 0.9 - s / 40]) })
      for (let i = 1; i < plan.length; i++) {
        expect(buzzer.has(plan[i]) && buzzer.has(plan[i - 1])).toBe(false)
      }
    }
  })

  it('berücksichtigt die Gruppe', () => {
    const fewPlayers = directEvening({ ...base, minutes: 120, playerCount: 3 })
    expect(fewPlayers).not.toContain('duel-1v1')
  })
})
