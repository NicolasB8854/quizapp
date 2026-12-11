import { describe, it, expect } from 'vitest'
import { HIDDEN_CORRECT_INDEX, HIDDEN_FLASH_ANSWER, HIDDEN_OPTION_INDEX, HIDDEN_PIN, HIDDEN_YEAR_GUESS, redactStateForViewer } from './redact'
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
    const live = redactStateForViewer(st, 'p1').live as unknown as { teamAnswers: Record<string, boolean | null> }
    expect(live.teamAnswers).toEqual({ t1: false, t2: HIDDEN_FLASH_ANSWER })
  })

  it('Noch nicht getippt bleibt null (Zähler „x / y eingeloggt" stimmt weiter)', () => {
    const st = stateWith({ kind: 'flash', phase: 'answering', teamAnswers: { t1: null, t2: false } })
    const live = redactStateForViewer(st, 'p1').live as unknown as { teamAnswers: Record<string, boolean | null> }
    expect(live.teamAnswers.t1).toBeNull()
    expect(live.teamAnswers.t2).toBe(HIDDEN_FLASH_ANSWER)
  })

  it('Bühne bzw. Spieler ohne Team sehen vor der Auflösung keinen Tipp', () => {
    const st = stateWith({ kind: 'points-ladder', phase: 'answering', teamAnswers: { t1: 2, t2: 3 } })
    for (const viewer of [null, 'stage-device', 'p0']) {
      const live = redactStateForViewer(st, viewer).live as unknown as { teamAnswers: Record<string, number | null> }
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
    expect((redactStateForViewer(pic, 'p2').live as unknown as { teamAnswers: object }).teamAnswers).toEqual({ t1: HIDDEN_OPTION_INDEX, t2: 0 })
    const geo = stateWith({ kind: 'geoguess', phase: 'answering', pins: { t1: { lat: 41, lon: 29 }, t2: null } })
    expect((redactStateForViewer(geo, 'p2').live as unknown as { pins: object }).pins).toEqual({ t1: HIDDEN_PIN, t2: null })
    const year = stateWith({ kind: 'song-year', phase: 'answering', guesses: { t1: 1984, t2: 1991 } })
    expect((redactStateForViewer(year, 'p1').live as unknown as { guesses: object }).guesses).toEqual({ t1: 1984, t2: HIDDEN_YEAR_GUESS })
  })

  it('Original-State bleibt unberührt', () => {
    const st = stateWith({ kind: 'flash', phase: 'answering', teamAnswers: { t1: false, t2: false } })
    redactStateForViewer(st, 'p1')
    expect((st.live as unknown as { teamAnswers: object }).teamAnswers).toEqual({ t1: false, t2: false })
  })

  it('Host-Gerät ohne Team: Modi ohne verdeckte Tipps bleiben identisch', () => {
    const st = stateWith({ kind: 'category-duel', phase: 'answering', correctRenderedIndex: 2, activeQuestion: null })
    expect(redactStateForViewer(st, null, { role: 'host' })).toBe(st)
    expect(redactStateForViewer(st, 'p0', { role: 'host' })).toBe(st)
  })
})

describe('redactStateForViewer — Lösungen erst bei der Auflösung (Welle 2)', () => {
  const mc = { id: 'q', type: 'multiple-choice', options: ['a', 'b', 'c', 'd'], correctIndex: 1, explanation: 'weil', question: '?' }

  it('MC-Modi: Spieler bekommen keine richtige Option, der Host ohne Team schon', () => {
    for (const [kind, phase] of [['category-duel', 'answering'], ['category-duel', 'steal'], ['points-ladder', 'answering'], ['category-board', 'awaiting-buzz'], ['duel-1v1', 'primary-answer'], ['elimination', 'answering'], ['experts', 'primary'], ['blindguess', 'answering'], ['sprinter', 'answering']]) {
      const st = stateWith({ kind, phase, activeQuestion: mc, correctRenderedIndex: 3, teamAnswers: { t1: null, t2: null }, scores: { t1: 0, t2: 0 } })
      const live = redactStateForViewer(st, 'p1').live as unknown as { correctRenderedIndex: number; activeQuestion: typeof mc }
      expect(live.correctRenderedIndex, kind).toBe(HIDDEN_CORRECT_INDEX)
      expect(live.activeQuestion.correctIndex).toBe(HIDDEN_CORRECT_INDEX)
      expect(live.activeQuestion.explanation).toBeUndefined()
      const host = redactStateForViewer(st, null, { role: 'host' }).live as unknown as { correctRenderedIndex: number }
      expect(host.correctRenderedIndex).toBe(3)
    }
  })

  it('nach der Auflösung bekommt jede:r die Lösung', () => {
    const st = stateWith({ kind: 'category-duel', phase: 'revealed', activeQuestion: mc, correctRenderedIndex: 3 })
    expect((redactStateForViewer(st, 'p1').live as unknown as { correctRenderedIndex: number }).correctRenderedIndex).toBe(3)
  })

  it('Blitzrunde: Wahr/Falsch-Lösung fehlt bis zur Auflösung', () => {
    const st = stateWith({ kind: 'flash', phase: 'answering', teamAnswers: { t1: null, t2: null }, activeQuestion: { correctAnswer: true, explanation: 'x', question: '?' } })
    const q = (redactStateForViewer(st, 'p1').live as unknown as { activeQuestion: Record<string, unknown> }).activeQuestion
    expect('correctAnswer' in q).toBe(false)
    expect(q.question).toBe('?')
  })

  it('Geo: Koordinaten, Land, Fakt und (außer beim Ortsnamen) der Name kommen erst mit der Auflösung', () => {
    const place = { id: 'x', name: 'Rom', country: 'Italien', lat: 41.9, lon: 12.5, fact: 'f', hints: ['h1', 'h2', 'h3'], prompt: 'Ereignis' }
    const a = stateWith({ kind: 'geoguess', variant: 'place', phase: 'answering', pins: {}, revealedHints: 1, place })
    const pa = (redactStateForViewer(a, 'p1').live as unknown as { place: typeof place }).place
    expect(pa).toMatchObject({ name: 'Rom', country: '', lat: 0, lon: 0, fact: '', hints: ['h1', '', ''] })
    const b = stateWith({ kind: 'geoguess', variant: 'history', phase: 'answering', pins: {}, revealedHints: 1, place })
    expect((redactStateForViewer(b, 'p1').live as unknown as { place: typeof place }).place).toMatchObject({ name: '', prompt: 'Ereignis' })
    expect((redactStateForViewer(b, null, { role: 'host' }).live as unknown as { place: typeof place }).place.lat).toBe(41.9)
  })

  it('Welches Jahr?: Jahr verdeckt; Summ-Duell: Titel nur für die summende Person', () => {
    const song = { id: 's', title: 'T', artist: 'A', year: 1984, fact: 'f', difficulty: 1 }
    const y = stateWith({ kind: 'song-year', phase: 'answering', guesses: {}, song })
    expect((redactStateForViewer(y, 'p1').live as unknown as { song: typeof song }).song).toMatchObject({ title: 'T', year: 0 })
    const h = stateWith({ kind: 'hum-duel', phase: 'humming', hummerId: 'p1', song })
    expect((redactStateForViewer(h, 'p1').live as unknown as { song: typeof song }).song.title).toBe('T')
    expect((redactStateForViewer(h, 'p2').live as unknown as { song: typeof song }).song.title).toBe('')
    expect((redactStateForViewer(h, null, { role: 'host' }).live as unknown as { song: typeof song }).song.title).toBe('T')
    const r = stateWith({ kind: 'hum-duel', phase: 'revealed', hummerId: 'p1', song })
    expect((redactStateForViewer(r, 'p2').live as unknown as { song: typeof song }).song.title).toBe('T')
  })

  it('Klick!: Lösung und noch nicht aufgedeckte Hinweise fehlen', () => {
    const st = stateWith({ kind: 'around-corner', phase: 'guessing', revealedHints: 1, activeQuestion: { hints: ['a', 'b', 'c'], solution: 'S' } })
    const q = (redactStateForViewer(st, 'p1').live as unknown as { activeQuestion: { hints: string[]; solution: string } }).activeQuestion
    expect(q).toMatchObject({ hints: ['a', '', ''], solution: '' })
  })

  it('Sprinter: fremde Punkte bleiben verdeckt (Zielmarke), eigene und die des Sprint-Teams nicht', () => {
    const st = stateWith({ kind: 'sprinter', phase: 'answering', activeTeamId: 't2', activeQuestion: null, correctRenderedIndex: 0, scores: { t1: 500, t2: 300, t3: 700 } })
    expect((redactStateForViewer(st, 'p1').live as unknown as { scores: object }).scores).toEqual({ t1: 500, t2: 300, t3: 0 })
  })
})

describe('redactStateForViewer — Host spielt mit (Welle 4)', () => {
  const mc = { id: 'q', type: 'multiple-choice', options: ['a', 'b', 'c', 'd'], correctIndex: 1, explanation: 'weil', question: '?' }
  const song = { id: 's', title: 'T', artist: 'A', year: 1984, fact: 'f', difficulty: 1 }
  const three = [...teams, { id: 't3', name: 'Grün', color: 'green' }]
  const threePlayers = [...players, { id: 'p3', name: 'Cem', teamId: 't3' }]
  const st3 = (live: Record<string, unknown>) =>
    ({ round: { teams: three, players: threePlayers }, live }) as unknown as GameState
  const correct = (st: GameState, viewer: string | null, opts = {}) =>
    (redactStateForViewer(st, viewer, opts).live as unknown as { correctRenderedIndex: number }).correctRenderedIndex
  const title = (st: GameState, viewer: string | null, opts = {}) =>
    (redactStateForViewer(st, viewer, opts).live as unknown as { song: typeof song }).song.title
  const host = { role: 'host' as const }

  it('automatisch gewertete Modi: Host mit Team wird exakt wie ein Spieler geschwärzt', () => {
    const cases: Array<Record<string, unknown>> = [
      { kind: 'category-duel', phase: 'answering' },
      { kind: 'points-ladder', phase: 'answering' },
      { kind: 'category-board', phase: 'primary-answer' },
      { kind: 'duel-1v1', phase: 'primary-answer' },
      { kind: 'elimination', phase: 'answering' },
      { kind: 'blindguess', phase: 'answering' },
      { kind: 'sprinter', phase: 'answering', activeTeamId: 't2' },
      { kind: 'flash', phase: 'answering', activeQuestion: { correctAnswer: true, question: '?' } },
      { kind: 'geoguess', variant: 'history', phase: 'answering', pins: {}, revealedHints: 0, place: { id: 'x', name: 'Rom', country: 'I', lat: 41, lon: 12, fact: 'f' } },
      { kind: 'song-year', phase: 'answering', guesses: {}, song },
      { kind: 'around-corner', phase: 'guessing', revealedHints: 0, activeQuestion: { hints: ['a'], solution: 'S' } },
    ]
    for (const c of cases) {
      const st = stateWith({ activeQuestion: mc, correctRenderedIndex: 3, teamAnswers: { t1: null, t2: null }, scores: { t1: 0, t2: 0 }, ...c })
      for (const judgeDevicePresent of [false, true]) {
        expect(redactStateForViewer(st, 'p1', { role: 'host', judgeDevicePresent }), String(c.kind)).toEqual(redactStateForViewer(st, 'p1'))
      }
      // Bühne / Fernbedienung (kein Team) behalten die Lösung.
      expect(redactStateForViewer(st, null, host)).toEqual(st)
    }
  })

  it('Heimspiel (mündlich): Host aus einem unbeteiligten Team sieht die Lösung nur ohne Schiedsrichter-Gerät', () => {
    // p1 (t1) antwortet, t2 darf stealen → t3 ist unbeteiligt.
    const st = st3({ kind: 'player-spotlight', phase: 'primary', activePlayerId: 'p1', activeQuestion: mc, correctRenderedIndex: 2 })
    expect(correct(st, 'p3', host)).toBe(2)
    expect(correct(st, 'p3', { role: 'host', judgeDevicePresent: true })).toBe(HIDDEN_CORRECT_INDEX)
    expect(correct(st, 'p1', host)).toBe(HIDDEN_CORRECT_INDEX) // eigenes Team antwortet
    expect(correct(st, 'p2', host)).toBe(HIDDEN_CORRECT_INDEX) // eigenes Team stiehlt gleich
    expect(correct(st, 'p3')).toBe(HIDDEN_CORRECT_INDEX) // normale Spieler nie
    expect(correct(st, null, host)).toBe(2)
    // Steal-Phase ist Multiple Choice → automatisch gewertet → geschwärzt.
    const steal = st3({ kind: 'player-spotlight', phase: 'steal', activePlayerId: 'p1', activeQuestion: mc, correctRenderedIndex: 2 })
    expect(correct(steal, 'p3', host)).toBe(HIDDEN_CORRECT_INDEX)
  })

  it('Heimspiel mit nur zwei Teams: der mitspielende Host ist immer beteiligt', () => {
    const st = stateWith({ kind: 'player-spotlight', phase: 'primary', activePlayerId: 'p1', activeQuestion: mc, correctRenderedIndex: 2 })
    expect(correct(st, 'p2', host)).toBe(HIDDEN_CORRECT_INDEX)
  })

  it('Fachrunde: Steal ist für alle offen → mitspielender Host sieht nie vorab die Lösung', () => {
    for (const phase of ['question-shown', 'primary', 'steal-answer']) {
      const st = st3({ kind: 'experts', phase, activePlayerId: 'p1', activeQuestion: mc, correctRenderedIndex: 1 })
      expect(correct(st, 'p3', host), phase).toBe(HIDDEN_CORRECT_INDEX)
      expect(correct(st, null, host), phase).toBe(1)
    }
  })

  it('Summ-Duell: beim Summen alle beteiligt; beim Steal sieht nur der Host des summenden Teams den Titel', () => {
    const hum = stateWith({ kind: 'hum-duel', phase: 'humming', activeTeamId: 't1', hummerId: 'p1', song })
    expect(title(hum, 'p2', host)).toBe('')
    expect(title(hum, 'p1', host)).toBe('T') // wer summt, sieht den Titel
    expect(title(hum, null, host)).toBe('T')
    const steal = stateWith({ kind: 'hum-duel', phase: 'steal', activeTeamId: 't1', hummerId: 'p1', song })
    expect(title(steal, 'p2', host)).toBe('') // t2 stiehlt
    expect(title(steal, 'p0', host)).toBe('T') // Host ohne Team
    const steal3 = st3({ kind: 'hum-duel', phase: 'steal', activeTeamId: 't1', hummerId: 'p9', song })
    // p1 ist Host im summenden Team (nicht der Summer): bewertet den Steal fair.
    expect(title(steal3, 'p1', host)).toBe('T')
    expect(title(steal3, 'p1', { role: 'host', judgeDevicePresent: true })).toBe('')
    expect(title(steal3, 'p1')).toBe('') // Spieler-Rolle nie
  })
})
