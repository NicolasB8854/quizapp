import { describe, expect, it } from 'vitest'
import { SONGS, YEAR_MAX, YEAR_MIN } from './songs'
import events from './geoEvents.json'

type Event = { id: string; lat: number; lon: number; difficulty: number; source?: string; aiGenerated?: boolean }

describe('Inhalte Welle 3', () => {
  it('Songs: mindestens 150, Jahre im Regler-Bereich, eindeutige IDs', () => {
    expect(SONGS.length).toBeGreaterThanOrEqual(150)
    expect(new Set(SONGS.map((s) => s.id)).size).toBe(SONGS.length)
    for (const s of SONGS) {
      expect(s.year, s.id).toBeGreaterThanOrEqual(YEAR_MIN)
      expect(s.year, s.id).toBeLessThanOrEqual(YEAR_MAX)
    }
  })

  it('jedes Jahrzehnt der Musik-Modi hat mindestens 10 Songs', () => {
    const byDecade = new Map<number, number>()
    for (const s of SONGS) byDecade.set(Math.floor(s.year / 10) * 10, (byDecade.get(Math.floor(s.year / 10) * 10) ?? 0) + 1)
    for (const decade of [1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020]) {
      expect(byDecade.get(decade) ?? 0, `${decade}er`).toBeGreaterThanOrEqual(10)
    }
  })

  it('KI-generierte Songs und Ereignisse tragen eine Quell-URL', () => {
    for (const s of SONGS.filter((x) => x.aiGenerated)) expect(s.source, s.id).toMatch(/^https:\/\//)
    for (const e of (events as Event[]).filter((x) => x.aiGenerated)) expect(e.source, e.id).toMatch(/^https:\/\//)
  })

  it('Ereignisse: gültige Koordinaten, eindeutige IDs, Stufe 1–5', () => {
    const list = events as Event[]
    expect(list.length).toBeGreaterThanOrEqual(100)
    expect(new Set(list.map((e) => e.id)).size).toBe(list.length)
    for (const e of list) {
      expect(Math.abs(e.lat), e.id).toBeLessThanOrEqual(90)
      expect(Math.abs(e.lon), e.id).toBeLessThanOrEqual(180)
      expect([1, 2, 3, 4, 5]).toContain(e.difficulty)
    }
  })
})
