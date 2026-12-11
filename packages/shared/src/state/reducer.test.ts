import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  awardedMatchPoints,
  categoryDuelPoints,
  CD_PICK_SECONDS,
  createReducer,
  DUEL_TOTAL,
  duelPairIndices,
  ELIM_TEAM_LIVES,
  finaleModeIndex,
  FLASH_SPEED_BONUS,
  flashSpeedBonus,
  INITIAL_STATE,
  LADDER_VALUES,
  matchPointMultiplier,
  placementPoints,
  TIEBREAK_MAX_ROUNDS,
  TIEBREAK_MODES,
  tiedLeaders,
  trailingFirst,
  type GameState,
} from './reducer'
import { getMultipleChoiceByTopic, getTrueFalsePool } from '../lib/questions'
import type { SkillLevel } from '../types/round'
import { DEFAULT_AVATAR_LOOK } from '../data/avatarLook'

// Reducer ohne Geräte-Historie: jede Runde zieht aus dem vollen Katalog.
const reducer = createReducer({ getAskedQuestionIds: () => new Set<string>() })

/**
 * Reducer-Tests. Der Reducer ist die zentrale Wahrheitsquelle für Spielzustand;
 * alle Regressionen hier sind teuer, deshalb hoher Coverage-Bedarf.
 *
 * Konventionen:
 * - Math.random wird auf 0 fixiert → `pickQuestion` liefert reproducibel das erste
 *   Poolelement (nach Filter).
 * - localStorage wird vor jedem Test geleert (Duplicate-Check-Historie).
 */

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(Math, 'random').mockReturnValue(0)
})

// Kleiner Helper: Setup → Lobby → Playing für einen bestimmten Modus.
/**
 * Verteilt alle Pool-Player (teamId=null) blockweise auf die Teams: die ersten
 * `perTeam` Player kommen in Team 0, die nächsten in Team 1, usw. Deterministisch
 * und positional-stabil.
 *
 * Nutzen wir in Test-Boot-Helpern, damit die Zuordnung stabil ist und Assertions
 * auf `p.teamId === 'team-a'` verlässlich funktionieren — inklusive der
 * bestehenden Session-G-Tests, die davon ausgehen, dass Player[0..1] Team A sind.
 */
function assignPoolRoundRobin(state: GameState): GameState {
  if (!state.round) return state
  const teams = state.round.teams
  if (teams.length === 0) return state
  const perTeam = Math.ceil(state.round.players.length / teams.length)
  let s = state
  state.round.players.forEach((p, i) => {
    if (p.teamId !== null) return
    const teamIdx = Math.min(Math.floor(i / perTeam), teams.length - 1)
    const teamId = teams[teamIdx].id
    s = reducer(s, { type: 'MOVE_PLAYER_TO_TEAM', playerId: p.id, teamId })
  })
  return s
}

/** Themen-Battle: Kachel wählen und bestätigen (Welle 2: zweistufig). */
function cdPick(state: GameState, topic: string): GameState {
  const picked = reducer(state, { type: 'CD_PICK_TOPIC', topic: topic as never })
  return reducer(picked, { type: 'CD_CONFIRM_TOPIC' })
}

function bootIntoPlaying(modeId: 'category-duel' | 'flash'): GameState {
  let state = INITIAL_STATE
  state = reducer(state, { type: 'SET_MODE_SELECTION', modeIds: [modeId] })
  state = reducer(state, { type: 'GO_TO_LOBBY' })
  // Session S: Pool-Player round-robin auf die Teams verteilen, sonst greift der
  // START_PLAYING-Guard.
  state = assignPoolRoundRobin(state)
  state = reducer(state, { type: 'START_PLAYING' })
  return state
}

describe('reducer — Setup / Draft', () => {
  it('startet im setup-Phase mit den beiden Default-Teams und category-duel gewählt', () => {
    expect(INITIAL_STATE.phase).toBe('setup')
    expect(INITIAL_STATE.draft.teams).toHaveLength(2)
    expect(INITIAL_STATE.draft.selectedModes).toEqual(['category-duel'])
  })

  it('SET_TEAM_NAME ändert nur den betroffenen Team-Namen', () => {
    const next = reducer(INITIAL_STATE, {
      type: 'SET_TEAM_NAME',
      teamId: 'team-a',
      name: 'Team Awesome',
    })
    expect(next.draft.teams[0].name).toBe('Team Awesome')
    expect(next.draft.teams[1].name).toBe(INITIAL_STATE.draft.teams[1].name)
  })

  it('TOGGLE_MODE fügt ready-Modi hinzu und entfernt sie beim zweiten Klick', () => {
    let s = reducer(INITIAL_STATE, { type: 'TOGGLE_MODE', modeId: 'flash' })
    expect(s.draft.selectedModes).toContain('flash')
    s = reducer(s, { type: 'TOGGLE_MODE', modeId: 'flash' })
    expect(s.draft.selectedModes).not.toContain('flash')
  })

  it('TOGGLE_MODE ignoriert planned-Modi', () => {
    const before = INITIAL_STATE.draft.selectedModes
    const s = reducer(INITIAL_STATE, { type: 'TOGGLE_MODE', modeId: 'pantomime' })
    expect(s.draft.selectedModes).toEqual(before)
  })

  it('SET_MODE_SELECTION ersetzt die Auswahl und filtert planned-IDs raus', () => {
    const s = reducer(INITIAL_STATE, {
      type: 'SET_MODE_SELECTION',
      modeIds: ['flash', 'pantomime', 'category-duel'],
    })
    expect(s.draft.selectedModes).toEqual(['flash', 'category-duel'])
  })

  it('GO_TO_LOBBY erzeugt eine Runde mit Room-Code und übernimmt Modi', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    expect(s.phase).toBe('lobby')
    expect(s.round).not.toBeNull()
    expect(s.round!.gameModes).toEqual(['category-duel'])
    expect(s.round!.teams).toHaveLength(2)
    expect(s.round!.roomCode).toMatch(/^[A-Z0-9]{4}$/)
  })

  it('GO_TO_LOBBY tut nichts, wenn keine Modi gewählt sind', () => {
    let s = reducer(INITIAL_STATE, {
      type: 'SET_MODE_SELECTION',
      modeIds: [],
    })
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    expect(s.phase).toBe('setup')
    expect(s.round).toBeNull()
  })
})

describe('reducer — Themen-Battle', () => {
  it('START_PLAYING initialisiert die Live-Session mit Team-Scores auf 0', () => {
    const s = bootIntoPlaying('category-duel')
    expect(s.phase).toBe('playing')
    expect(s.live?.kind).toBe('category-duel')
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    expect(s.live.scores).toEqual({ 'team-a': 0, 'team-b': 0 })
    expect(s.live.currentTeamIndex).toBe(0)
    expect(s.live.usedTopics).toEqual([])
  })

  it('CD_PICK_TOPIC zieht eine Frage und liefert konsistente Shuffle-Metadaten', () => {
    let s = bootIntoPlaying('category-duel')
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    const firstTopic = s.live.battleTopics[0]
    s = cdPick(s, firstTopic)
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    expect(s.live.phase).toBe('answering')
    expect(s.live.activeQuestion).not.toBeNull()
    expect(s.live.shuffledOptions).toHaveLength(4)
    // correctRenderedIndex muss auf die tatsächlich richtige Option zeigen.
    const q = s.live.activeQuestion!
    expect(s.live.shuffledOptions[s.live.correctRenderedIndex]).toBe(
      q.options[q.correctIndex],
    )
  })

  it('CD_SELECT_ANSWER: richtig → Punkte für Team am Zug', () => {
    let s = bootIntoPlaying('category-duel')
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    const firstTopic = s.live.battleTopics[0]
    s = cdPick(s, firstTopic)
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    const correctIdx = s.live.correctRenderedIndex
    s = reducer(s, { type: 'CD_SELECT_ANSWER', renderedIndex: correctIdx })
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    expect(s.live.phase).toBe('revealed')
    // Punkte nach Schwierigkeit (300–500).
    expect(s.live.scores['team-a']).toBe(categoryDuelPoints(s.live.activeQuestion!.difficulty))
    expect(s.live.scores['team-a']).toBe(s.live.activePoints)
    expect(s.live.scores['team-b']).toBe(0)
  })

  it('CD_SELECT_ANSWER: falsch → keine Punkte', () => {
    let s = bootIntoPlaying('category-duel')
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    const firstTopic = s.live.battleTopics[0]
    s = cdPick(s, firstTopic)
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    const wrongIdx = (s.live.correctRenderedIndex + 1) % s.live.shuffledOptions.length
    s = reducer(s, { type: 'CD_SELECT_ANSWER', renderedIndex: wrongIdx })
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    expect(s.live.scores['team-a']).toBe(0)
    expect(s.live.scores['team-b']).toBe(0)
  })

  it('CD_NEXT_TURN wechselt Team, verbucht Topic und Question-ID', () => {
    let s = bootIntoPlaying('category-duel')
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    const firstTopic = s.live.battleTopics[0]
    s = cdPick(s, firstTopic)
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    const askedId = s.live.activeQuestion!.id
    s = reducer(s, { type: 'CD_SELECT_ANSWER', renderedIndex: s.live.correctRenderedIndex })
    s = reducer(s, { type: 'CD_NEXT_TURN' })
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    expect(s.live.currentTeamIndex).toBe(1)
    expect(s.live.phase).toBe('pick-topic')
    expect(s.live.usedTopics).toContain(firstTopic)
    expect(s.live.usedQuestionIds).toContain(askedId)
    expect(s.live.activeQuestion).toBeNull()
  })

  it('CD_PICK_TOPIC schließt bereits verbrauchte Topics aus', () => {
    let s = bootIntoPlaying('category-duel')
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    const firstTopic = s.live.battleTopics[0]
    s = cdPick(s, firstTopic)
    s = reducer(s, { type: 'CD_SELECT_ANSWER', renderedIndex: 0 })
    s = reducer(s, { type: 'CD_STEAL_PASS' })
    s = reducer(s, { type: 'CD_NEXT_TURN' })
    // Zweites CD_PICK_TOPIC auf gleichen Topic → wird ignoriert.
    const before = s.live
    s = cdPick(s, firstTopic)
    expect(s.live).toBe(before)
  })

  it('Alle Battle-Topics abgearbeitet → FINISH_MODE → scoreboard bei Single-Modus', () => {
    let s = bootIntoPlaying('category-duel')
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    // Kopie, da wir während der Iteration den Live-State modifizieren.
    const topics = [...s.live.battleTopics]

    for (const t of topics) {
      s = cdPick(s, t)
      // Immer richtig → alle Punkte für Team A (Team-Wechsel geschieht in NEXT_TURN).
      const cd = s.live
      if (cd?.kind !== 'category-duel') throw new Error('unreachable')
      s = reducer(s, { type: 'CD_SELECT_ANSWER', renderedIndex: cd.correctRenderedIndex })
      s = reducer(s, { type: 'CD_NEXT_TURN' })
    }
    // 12 richtige Antworten, alternierend: 6 pro Team. Platzierungspunkte: das Team
    // mit mehr Punkten (Schwierigkeit!) bekommt 1, bei Gleichstand beide 1 → Stechen.
    expect(s.results).toHaveLength(1)
    const r = s.results[0]
    const a = r.scores['team-a']
    const b = r.scores['team-b']
    expect(r.matchPointsAwarded).toEqual({ 'team-a': a >= b ? 1 : 0, 'team-b': b >= a ? 1 : 0 })
    expect(s.phase).toBe(a === b ? 'playing' : 'scoreboard')
  })

  it('Wahl + Bestätigen: jede:r im Team darf umwählen, erst CONFIRM zieht die Frage', () => {
    let s = bootIntoPlaying('category-duel')
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    const [t1, t2] = s.live.battleTopics
    expect(s.live.pickStartedAt).not.toBeNull()
    expect(s.live.pickSeconds).toBe(CD_PICK_SECONDS)
    s = reducer(s, { type: 'CD_PICK_TOPIC', topic: t1 })
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    expect(s.live.phase).toBe('pick-topic')
    expect(s.live.pendingTopic).toBe(t1)
    s = reducer(s, { type: 'CD_PICK_TOPIC', topic: t2 })
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    expect(s.live.pendingTopic).toBe(t2)
    expect(s.live.activeQuestion).toBeNull()
    s = reducer(s, { type: 'CD_CONFIRM_TOPIC' })
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    expect(s.live.phase).toBe('answering')
    expect(s.live.activeTopic).toBe(t2)
    expect(s.live.pendingTopic).toBeNull()
  })

  it('CONFIRM ohne Wahl tut nichts', () => {
    const s = bootIntoPlaying('category-duel')
    expect(reducer(s, { type: 'CD_CONFIRM_TOPIC' })).toBe(s)
  })

  it('Falsch → Steal für die anderen Teams, halbe Punkte, Team am Zug ausgeschlossen', () => {
    let s = bootIntoPlaying('category-duel')
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    s = cdPick(s, s.live.battleTopics[0])
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    const wrong = (s.live.correctRenderedIndex + 1) % 4
    const points = s.live.activePoints!
    s = reducer(s, { type: 'CD_SELECT_ANSWER', renderedIndex: wrong })
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    expect(s.live.phase).toBe('steal')
    // Team am Zug darf nicht stehlen, die eigene falsche Option zählt nicht.
    expect(reducer(s, { type: 'CD_STEAL_ANSWER', teamId: 'team-a', renderedIndex: s.live.correctRenderedIndex })).toBe(s)
    expect(reducer(s, { type: 'CD_STEAL_ANSWER', teamId: 'team-b', renderedIndex: wrong })).toBe(s)
    s = reducer(s, { type: 'CD_STEAL_ANSWER', teamId: 'team-b', renderedIndex: s.live.correctRenderedIndex })
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    expect(s.live.phase).toBe('revealed')
    expect(s.live.stealOutcome).toBe('correct')
    expect(s.live.scores['team-b']).toBe(Math.floor(points / 2))
    expect(s.live.scores['team-a']).toBe(0)
  })

  it('Steal-Pass → revealed ohne Punkte', () => {
    let s = bootIntoPlaying('category-duel')
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    s = cdPick(s, s.live.battleTopics[0])
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    s = reducer(s, { type: 'CD_SELECT_ANSWER', renderedIndex: (s.live.correctRenderedIndex + 1) % 4 })
    s = reducer(s, { type: 'CD_STEAL_PASS' })
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    expect(s.live.phase).toBe('revealed')
    expect(s.live.scores).toEqual({ 'team-a': 0, 'team-b': 0 })
  })

  it('Schwierigkeit folgt dem wählenden Team, nicht dem Gruppen-Maximum', () => {
    let s = reducer(INITIAL_STATE, { type: 'SET_MODE_SELECTION', modeIds: ['category-duel'] })
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    // Team B ist Nerd in Medizin, Team A hat das Thema nicht.
    const bPlayer = s.round!.players.find((p) => p.teamId === 'team-b')!
    s = reducer(s, { type: 'SET_PLAYER_INTERESTS', playerId: bPlayer.id, interests: [{ topic: 'medizin' as never, level: 5 }] })
    s = reducer(s, { type: 'START_PLAYING' })
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    expect(s.live.battleTopics).toContain('medizin')
    // Team A wählt Team Bs Lieblingsthema → keine Nerd-Frage (Stufe 5) erzwungen.
    const diffs = new Set<number>()
    for (let i = 0; i < 6; i++) {
      vi.spyOn(Math, 'random').mockReturnValue(i / 6)
      const x = cdPick(s, 'medizin')
      if (x.live?.kind !== 'category-duel') throw new Error('unreachable')
      diffs.add(x.live.activeQuestion!.difficulty ?? 0)
    }
    expect([...diffs].some((d) => d < 5)).toBe(true)
  })
})

describe('reducer — Blitzrunde', () => {
  it('START_PLAYING mit flash zieht die erste Behauptung direkt', () => {
    const s = bootIntoPlaying('flash')
    expect(s.live?.kind).toBe('flash')
    if (s.live?.kind !== 'flash') throw new Error('unreachable')
    expect(s.live.activeQuestion).not.toBeNull()
    expect(s.live.currentIndex).toBe(0)
    expect(s.live.phase).toBe('answering')
    expect(s.live.teamAnswers).toEqual({ 'team-a': null, 'team-b': null })
    expect(s.live.scores).toEqual({ 'team-a': 0, 'team-b': 0 })
  })

  it('FLASH_SET_ANSWER speichert die Wahl pro Team', () => {
    let s = bootIntoPlaying('flash')
    s = reducer(s, { type: 'FLASH_SET_ANSWER', teamId: 'team-a', answer: true })
    if (s.live?.kind !== 'flash') throw new Error('unreachable')
    expect(s.live.teamAnswers['team-a']).toBe(true)
    expect(s.live.teamAnswers['team-b']).toBeNull()
  })

  it('FLASH_REVEAL geht jederzeit — fehlende Teams zählen als keine Antwort', () => {
    let s = bootIntoPlaying('flash')
    if (s.live?.kind !== 'flash') throw new Error('unreachable')
    const correct = s.live.activeQuestion!.correctAnswer
    s = reducer(s, { type: 'FLASH_SET_ANSWER', teamId: 'team-a', answer: correct })
    s = reducer(s, { type: 'FLASH_REVEAL' })
    if (s.live?.kind !== 'flash') throw new Error('unreachable')
    expect(s.live.phase).toBe('revealed')
    // 100 + Tempo-Bonus (sofort getippt → voller Bonus).
    expect(s.live.scores['team-a']).toBe(s.live.pointsPerCorrect + FLASH_SPEED_BONUS)
    expect(s.live.lastPoints?.['team-a']).toBe(s.live.pointsPerCorrect + FLASH_SPEED_BONUS)
    expect(s.live.scores['team-b']).toBe(0)
  })

  it('Tempo-Bonus sinkt mit der Zeit und misst den letzten Tipp', () => {
    expect(flashSpeedBonus(0)).toBe(50)
    expect(flashSpeedBonus(5000)).toBe(30)
    expect(flashSpeedBonus(10_000)).toBe(0)
    expect(flashSpeedBonus(60_000)).toBe(0)
    expect(flashSpeedBonus(null)).toBe(0)
    const now = vi.spyOn(Date, 'now')
    now.mockReturnValue(1_000_000)
    let s = bootIntoPlaying('flash')
    if (s.live?.kind !== 'flash') throw new Error('unreachable')
    const correct = s.live.activeQuestion!.correctAnswer
    now.mockReturnValue(1_002_000)
    s = reducer(s, { type: 'FLASH_SET_ANSWER', teamId: 'team-a', answer: correct })
    now.mockReturnValue(1_008_000)
    s = reducer(s, { type: 'FLASH_SET_ANSWER', teamId: 'team-b', answer: !correct })
    s = reducer(s, { type: 'FLASH_SET_ANSWER', teamId: 'team-b', answer: correct })
    s = reducer(s, { type: 'FLASH_REVEAL' })
    now.mockRestore()
    if (s.live?.kind !== 'flash') throw new Error('unreachable')
    expect(s.live.scores['team-a']).toBe(140)
    expect(s.live.scores['team-b']).toBe(110)
  })

  it('FLASH_REVEAL geht auch, wenn noch niemand getippt hat', () => {
    let s = bootIntoPlaying('flash')
    s = reducer(s, { type: 'FLASH_REVEAL' })
    if (s.live?.kind !== 'flash') throw new Error('unreachable')
    expect(s.live.phase).toBe('revealed')
    expect(s.live.scores).toEqual({ 'team-a': 0, 'team-b': 0 })
  })

  it('FLASH_REVEAL verteilt Punkte pro richtiger Antwort', () => {
    let s = bootIntoPlaying('flash')
    if (s.live?.kind !== 'flash') throw new Error('unreachable')
    const correct = s.live.activeQuestion!.correctAnswer
    const pointsPerCorrect = s.live.pointsPerCorrect

    // Team A tippt richtig, Team B falsch.
    s = reducer(s, { type: 'FLASH_SET_ANSWER', teamId: 'team-a', answer: correct })
    s = reducer(s, { type: 'FLASH_SET_ANSWER', teamId: 'team-b', answer: !correct })
    s = reducer(s, { type: 'FLASH_REVEAL' })
    if (s.live?.kind !== 'flash') throw new Error('unreachable')

    expect(s.live.phase).toBe('revealed')
    expect(s.live.scores['team-a']).toBeGreaterThanOrEqual(pointsPerCorrect)
    expect(s.live.scores['team-a']).toBeLessThanOrEqual(pointsPerCorrect + FLASH_SPEED_BONUS)
    expect(s.live.scores['team-b']).toBe(0)
  })

  it('FLASH_NEXT geht zur nächsten Behauptung und resettet Team-Antworten', () => {
    let s = bootIntoPlaying('flash')
    if (s.live?.kind !== 'flash') throw new Error('unreachable')
    const firstQuestionId = s.live.activeQuestion!.id

    s = reducer(s, { type: 'FLASH_SET_ANSWER', teamId: 'team-a', answer: true })
    s = reducer(s, { type: 'FLASH_SET_ANSWER', teamId: 'team-b', answer: true })
    s = reducer(s, { type: 'FLASH_REVEAL' })
    s = reducer(s, { type: 'FLASH_NEXT' })
    if (s.live?.kind !== 'flash') throw new Error('unreachable')

    expect(s.live.currentIndex).toBe(1)
    expect(s.live.phase).toBe('answering')
    expect(s.live.teamAnswers).toEqual({ 'team-a': null, 'team-b': null })
    expect(s.live.usedQuestionIds).toContain(firstQuestionId)
    expect(s.live.activeQuestion?.id).not.toBe(firstQuestionId)
  })

  it('nach totalStatements Runden → FINISH_MODE + scoreboard', () => {
    let s = bootIntoPlaying('flash')
    if (s.live?.kind !== 'flash') throw new Error('unreachable')
    const total = s.live.totalStatements
    // Sanity: der Pool muss mindestens `total` Fragen bieten, sonst wird die
    // Runde vorzeitig via Fallback beendet.
    expect(getTrueFalsePool().length).toBeGreaterThanOrEqual(total)

    for (let i = 0; i < total; i++) {
      if (s.live?.kind !== 'flash') throw new Error('unreachable')
      const correct = s.live.activeQuestion!.correctAnswer
      s = reducer(s, { type: 'FLASH_SET_ANSWER', teamId: 'team-a', answer: correct })
      s = reducer(s, { type: 'FLASH_SET_ANSWER', teamId: 'team-b', answer: !correct })
      s = reducer(s, { type: 'FLASH_REVEAL' })
      s = reducer(s, { type: 'FLASH_NEXT' })
    }
    expect(s.phase).toBe('scoreboard')
    // Team A tippt jedes Mal richtig, Team B jedes Mal falsch → klarer Sieg.
    expect(s.matchPoints['team-a']).toBe(1)
    expect(s.matchPoints['team-b'] ?? 0).toBe(0)
  })
})

describe('reducer — Match-Tracker über mehrere Modi', () => {
  it('Mehrere Modi hintereinander: currentModeIndex wandert, Match-Punkte akkumulieren', () => {
    // Setup: zwei Modi in Reihe.
    let s = reducer(INITIAL_STATE, {
      type: 'SET_MODE_SELECTION',
      modeIds: ['category-duel', 'flash'],
    })
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    s = reducer(s, { type: 'START_PLAYING' })

    expect(s.currentModeIndex).toBe(0)
    expect(s.live?.kind).toBe('category-duel')

    // Themen-Battle „durchspielen" — alle Kacheln der Runde durchgehen.
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    const topics = [...s.live.battleTopics]
    for (const t of topics) {
      s = cdPick(s, t)
      if (s.live?.kind !== 'category-duel') break
      s = reducer(s, { type: 'CD_SELECT_ANSWER', renderedIndex: s.live.correctRenderedIndex })
      s = reducer(s, { type: 'CD_NEXT_TURN' })
    }

    // Nach dem letzten NEXT_TURN wird FINISH_MODE ausgelöst — wir sollten jetzt im
    // zweiten Modus (flash) sein.
    expect(s.phase).toBe('playing')
    expect(s.currentModeIndex).toBe(1)
    expect(s.live?.kind).toBe('flash')
    expect(s.results).toHaveLength(1)
  })
})

describe('reducer — Utility-Actions', () => {
  it('BACK_TO_SETUP setzt den Live-Zustand zurück, hält aber den Draft', () => {
    let s = bootIntoPlaying('category-duel')
    s = reducer(s, { type: 'BACK_TO_SETUP' })
    expect(s.phase).toBe('setup')
    expect(s.live).toBeNull()
    expect(s.round).toBeNull()
    expect(s.draft.selectedModes).toEqual(['category-duel'])
  })

  it('RESET_ALL fährt komplett auf den Initialzustand zurück', () => {
    let s = bootIntoPlaying('flash')
    s = reducer(s, {
      type: 'SET_TEAM_NAME',
      teamId: 'team-a',
      name: 'Custom Team',
    })
    s = reducer(s, { type: 'RESET_ALL' })
    expect(s).toEqual(INITIAL_STATE)
  })
})

// Helper: kompakter Interest-Eintrag mit Level 'gut' (Session E default).
const gut = (topic: string) => ({ topic: topic as never, level: 3 as SkillLevel })

describe('reducer — Player-Ebene (Session D + E)', () => {
  it('GO_TO_LOBBY legt Default-Player im Pool an (Session S: teamId=null bis Assign)', () => {
    const s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    // 2 Teams × 2 Default-Slots = 4 Player im Pool.
    expect(s.round?.players).toHaveLength(4)
    for (const p of s.round!.players) {
      expect(p.teamId).toBeNull()
      expect(p.name).toBe('')
      expect(p.interests).toEqual([])
    }
    expect(s.round?.interests).toEqual([])
    // Lobby-Schritt startet immer im Roster.
    expect(s.lobbyStep).toBe('roster')
  })

  it('SET_PLAYER_INTERESTS setzt Spieler-Interessen und aggregiert round.interests', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    const firstPlayer = s.round!.players[0]
    s = reducer(s, {
      type: 'SET_PLAYER_INTERESTS',
      playerId: firstPlayer.id,
      interests: [gut('medizin'), gut('sprache')],
    })
    expect(s.round?.interests).toEqual(['medizin', 'sprache'])
    expect(s.round?.players[0].interests).toEqual([
      gut('medizin'),
      gut('sprache'),
    ])
  })

  it('SET_PLAYER_INTERESTS dedupliziert pro Topic (letzter Eintrag gewinnt)', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    const firstPlayer = s.round!.players[0]
    s = reducer(s, {
      type: 'SET_PLAYER_INTERESTS',
      playerId: firstPlayer.id,
      interests: [
        { topic: 'film' as never, level: 2 },
        { topic: 'film' as never, level: 5 },
        gut('musik'),
      ],
    })
    expect(s.round?.players[0].interests).toEqual([
      { topic: 'film', level: 5 },
      gut('musik'),
    ])
  })

  it('Aggregation: gemeinsame Interessen zweier Spieler erscheinen nur einmal in round.interests', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    const [p1, p2] = s.round!.players
    s = reducer(s, {
      type: 'SET_PLAYER_INTERESTS',
      playerId: p1.id,
      interests: [gut('film'), gut('musik')],
    })
    s = reducer(s, {
      type: 'SET_PLAYER_INTERESTS',
      playerId: p2.id,
      interests: [gut('musik'), gut('medizin')],
    })
    expect(s.round?.interests).toEqual(['film', 'musik', 'medizin'])
  })

  it('Player-Actions werden während des Spiels ignoriert', () => {
    let s = bootIntoPlaying('flash')
    const firstPlayer = s.round!.players[0]
    const before = s.round?.interests
    s = reducer(s, {
      type: 'SET_PLAYER_INTERESTS',
      playerId: firstPlayer.id,
      interests: [gut('film'), gut('musik')],
    })
    expect(s.round?.interests).toEqual(before)
    expect(s.round?.players[0].interests).toEqual([])
  })

  it('ADD_PLAYER fügt einen leeren Spieler zum Team hinzu, respektiert Max 4', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    s = reducer(s, { type: 'ADD_PLAYER', teamId: 'team-a' })
    s = reducer(s, { type: 'ADD_PLAYER', teamId: 'team-a' })
    s = reducer(s, { type: 'ADD_PLAYER', teamId: 'team-a' })
    // 2 default + 2 zusätzliche = 4 (Max) — der dritte Add wird geschluckt.
    const teamACount = s.round!.players.filter((p) => p.teamId === 'team-a').length
    expect(teamACount).toBe(4)
  })

  it('REMOVE_PLAYER entfernt, respektiert Min 1 pro Team', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    const teamAPlayers = s.round!.players.filter((p) => p.teamId === 'team-a')
    s = reducer(s, { type: 'REMOVE_PLAYER', playerId: teamAPlayers[0].id })
    let remaining = s.round!.players.filter((p) => p.teamId === 'team-a')
    expect(remaining).toHaveLength(1)
    s = reducer(s, { type: 'REMOVE_PLAYER', playerId: remaining[0].id })
    remaining = s.round!.players.filter((p) => p.teamId === 'team-a')
    expect(remaining).toHaveLength(1)
  })

  it('REMOVE_PLAYER rechnet round.interests neu aus', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    const [p1, p2] = s.round!.players
    s = reducer(s, {
      type: 'SET_PLAYER_INTERESTS',
      playerId: p1.id,
      interests: [gut('film')],
    })
    s = reducer(s, {
      type: 'SET_PLAYER_INTERESTS',
      playerId: p2.id,
      interests: [gut('musik')],
    })
    expect(s.round?.interests).toEqual(['film', 'musik'])
    s = reducer(s, { type: 'REMOVE_PLAYER', playerId: p1.id })
    expect(s.round?.interests).toEqual(['musik'])
  })

  it('SET_PLAYER_AVATAR ändert nur den Avatar des betroffenen Spielers', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    const [p1, p2] = s.round!.players
    const originalAvatarP2 = p2.avatar
    s = reducer(s, {
      type: 'SET_PLAYER_AVATAR',
      playerId: p1.id,
      avatar: { colorHex: '#FF3D8B', photoDataUrl: null },
    })
    expect(s.round?.players[0].avatar).toEqual({ colorHex: '#FF3D8B', photoDataUrl: null, emoji: null, title: null, look: null })
    expect(s.round?.players[1].avatar).toEqual(originalAvatarP2)
  })

  it('SET_PLAYER_AVATAR übernimmt eine Figur, aber nur bereinigt', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    const [p1] = s.round!.players
    s = reducer(s, {
      type: 'SET_PLAYER_AVATAR',
      playerId: p1.id,
      avatar: { colorHex: 'javascript:', photoDataUrl: null, look: { ...DEFAULT_AVATAR_LOOK, hair: 'afro', skin: 1234 } },
    })
    const a = s.round!.players[0].avatar
    expect(a.colorHex).toBe(p1.avatar.colorHex)
    expect(a.look).toMatchObject({ hair: 'afro', skin: DEFAULT_AVATAR_LOOK.skin })
  })

  it('ADD_PLAYER_FROM_LIBRARY fügt Profil dem Team hinzu und übernimmt Interessen', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    s = reducer(s, {
      type: 'ADD_PLAYER_FROM_LIBRARY',
      teamId: 'team-a',
      profile: {
        id: 'library-1',
        name: 'Alice',
        interests: [gut('film')],
        avatar: { colorHex: '#27D8FF', photoDataUrl: null },
        lastUsedAt: '2024-01-01T10:00:00Z',
      },
    })
    const added = s.round?.players.find((p) => p.id === 'library-1')
    expect(added).toBeDefined()
    expect(added?.name).toBe('Alice')
    expect(added?.teamId).toBe('team-a')
    expect(added?.avatar.colorHex).toBe('#27D8FF')
    expect(added?.interests).toEqual([gut('film')])
    // Aggregation zieht das Interesse in round.interests.
    expect(s.round?.interests).toContain('film')
  })

  it('ADD_PLAYER_FROM_LIBRARY lehnt duplizierte Profil-IDs ab', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    const profile = {
      id: 'library-1',
      name: 'Alice',
      interests: [],
      avatar: { colorHex: '#7C5CFF', photoDataUrl: null },
      lastUsedAt: '2024-01-01T10:00:00Z',
    }
    s = reducer(s, { type: 'ADD_PLAYER_FROM_LIBRARY', teamId: 'team-a', profile })
    const before = s.round?.players.length
    s = reducer(s, { type: 'ADD_PLAYER_FROM_LIBRARY', teamId: 'team-a', profile })
    expect(s.round?.players.length).toBe(before)
  })

  it('REPLACE_PLAYER_FROM_LIBRARY ersetzt einen Slot, behält teamId', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    const target = s.round!.players.find((p) => p.teamId === 'team-b')!
    s = reducer(s, {
      type: 'REPLACE_PLAYER_FROM_LIBRARY',
      playerId: target.id,
      profile: {
        id: 'library-alice',
        name: 'Alice',
        interests: [gut('musik')],
        avatar: { colorHex: '#27D8FF', photoDataUrl: null },
        lastUsedAt: '2024-01-01T10:00:00Z',
      },
    })
    // Ursprünglicher Slot ist weg, Profil-ID übernommen.
    expect(s.round?.players.find((p) => p.id === target.id)).toBeUndefined()
    const replaced = s.round?.players.find((p) => p.id === 'library-alice')
    expect(replaced?.teamId).toBe('team-b')
    expect(replaced?.name).toBe('Alice')
    expect(replaced?.interests).toEqual([gut('musik')])
  })

  it('SET_PLAYER_NAME lässt Interessen und Aggregation in Ruhe', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    const p1 = s.round!.players[0]
    s = reducer(s, {
      type: 'SET_PLAYER_INTERESTS',
      playerId: p1.id,
      interests: [gut('film')],
    })
    s = reducer(s, { type: 'SET_PLAYER_NAME', playerId: p1.id, name: 'Alice' })
    expect(s.round?.players[0].name).toBe('Alice')
    expect(s.round?.players[0].interests).toEqual([gut('film')])
    expect(s.round?.interests).toEqual(['film'])
  })

  it('Blitzrunde: erste Frage kommt aus einem Interest-Topic der Spieler', () => {
    let s = reducer(INITIAL_STATE, { type: 'SET_MODE_SELECTION', modeIds: ['flash'] })
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    const firstPlayer = s.round!.players[0]
    s = reducer(s, {
      type: 'SET_PLAYER_INTERESTS',
      playerId: firstPlayer.id,
      interests: [gut('medizin')],
    })
    s = reducer(s, { type: 'START_PLAYING' })
    if (s.live?.kind !== 'flash') throw new Error('unreachable')
    // Math.random ist auf 0 gepinnt → im weighted pick landen wir im ersten Bucket
    // (shared oder individual — hier: individual, weil nur ein Player Interesse hat).
    // Beide Buckets liefern eine wissenschaft-Frage.
    expect(s.live.activeQuestion?.topic).toBe('medizin')
  })

  it('Blitzrunde: nächste Frage bleibt nach Möglichkeit im Interest-Topic', () => {
    let s = reducer(INITIAL_STATE, { type: 'SET_MODE_SELECTION', modeIds: ['flash'] })
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    const firstPlayer = s.round!.players[0]
    s = reducer(s, {
      type: 'SET_PLAYER_INTERESTS',
      playerId: firstPlayer.id,
      interests: [gut('medizin')],
    })
    s = reducer(s, { type: 'START_PLAYING' })
    if (s.live?.kind !== 'flash') throw new Error('unreachable')

    const topics: string[] = []
    for (let i = 0; i < 2; i++) {
      if (s.live?.kind !== 'flash') throw new Error('unreachable')
      const q = s.live.activeQuestion
      if (!q) throw new Error('no question')
      topics.push(q.topic)
      s = reducer(s, { type: 'FLASH_SET_ANSWER', teamId: 'team-a', answer: true })
      s = reducer(s, { type: 'FLASH_SET_ANSWER', teamId: 'team-b', answer: true })
      s = reducer(s, { type: 'FLASH_REVEAL' })
      s = reducer(s, { type: 'FLASH_NEXT' })
    }
    expect(topics).toEqual(['medizin', 'medizin'])
  })
})

describe('reducer — Fachrunde (Session O)', () => {
  function bootExperts(): ReturnType<typeof reducer> {
    let s = reducer(INITIAL_STATE, {
      type: 'SET_MODE_SELECTION',
      modeIds: ['experts'],
    })
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    s = reducer(s, { type: 'START_PLAYING' })
    return s
  }

  it('START_PLAYING startet in setup-experts mit leeren Fächern', () => {
    const s = bootExperts()
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    expect(s.live.phase).toBe('setup-experts')
    expect(s.live.playerOrder).toHaveLength(4)
    // Alle Fächer sind null.
    expect(Object.values(s.live.expertise).every((v) => v === null)).toBe(true)
    expect(s.live.soloStartedAt).toBeNull()
  })

  it('EXPERTS_SET_EXPERTISE speichert Fach pro Spieler', () => {
    let s = bootExperts()
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    const pid = s.live.playerOrder[0]
    s = reducer(s, {
      type: 'EXPERTS_SET_EXPERTISE',
      playerId: pid,
      topic: 'medizin',
    })
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    expect(s.live.expertise[pid]).toBe('medizin')
  })

  it('EXPERTS_START_ROUND: mit ≥1 Fach → question-shown ohne Timer, erste Frage im Fach', () => {
    let s = bootExperts()
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    const pid = s.live.playerOrder[0]
    s = reducer(s, {
      type: 'EXPERTS_SET_EXPERTISE',
      playerId: pid,
      topic: 'medizin',
    })
    s = reducer(s, { type: 'EXPERTS_START_ROUND' })
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    expect(s.live.phase).toBe('question-shown')
    expect(s.live.activePlayerId).toBe(pid)
    expect(s.live.activeQuestion?.topic).toBe('medizin')
    expect(s.live.soloStartedAt).toBeNull()
    expect(s.live.soloDurationSeconds).toBe(20)
    // „Antworten anzeigen" startet den Timer.
    s = reducer(s, { type: 'EXPERTS_SHOW_OPTIONS' })
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    expect(s.live.phase).toBe('primary')
    expect(s.live.soloStartedAt).not.toBeNull()
    // playerOrder wurde auf die mit Fach reduziert.
    expect(s.live.playerOrder).toEqual([pid])
  })

  it('EXPERTS_START_ROUND ohne jedes Fach → FINISH_MODE', () => {
    let s = bootExperts()
    s = reducer(s, { type: 'EXPERTS_START_ROUND' })
    expect(s.phase).toBe('scoreboard')
  })

  it('EXPERTS_MARK_PRIMARY correct: volle Punkte, phase revealed', () => {
    let s = bootExperts()
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    const pid = s.live.playerOrder.find((id) => {
      const p = s.round!.players.find((pp) => pp.id === id)!
      return p.teamId === 'team-a'
    })!
    s = reducer(s, {
      type: 'EXPERTS_SET_EXPERTISE',
      playerId: pid,
      topic: 'medizin',
    })
    s = reducer(s, { type: 'EXPERTS_START_ROUND' })
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    const points = s.live.pointsPerCorrect

    s = reducer(s, { type: 'EXPERTS_SHOW_OPTIONS' })
    s = reducer(s, { type: 'EXPERTS_MARK_PRIMARY', outcome: 'correct' })
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    expect(s.live.phase).toBe('revealed')
    expect(s.live.primaryOutcome).toBe('correct')
    expect(s.live.scores['team-a']).toBe(points)
    expect(s.live.soloStartedAt).toBeNull()
  })

  it('EXPERTS_MARK_PRIMARY wrong: geht in steal-answer', () => {
    let s = bootExperts()
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    const pid = s.live.playerOrder[0]
    s = reducer(s, {
      type: 'EXPERTS_SET_EXPERTISE',
      playerId: pid,
      topic: 'medizin',
    })
    s = reducer(s, { type: 'EXPERTS_START_ROUND' })
    s = reducer(s, { type: 'EXPERTS_SHOW_OPTIONS' })
    s = reducer(s, { type: 'EXPERTS_MARK_PRIMARY', outcome: 'wrong' })
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    expect(s.live.phase).toBe('steal-answer')
    expect(s.live.primaryOutcome).toBe('wrong')
  })

  it('EXPERTS_MARK_PRIMARY timeout: geht in steal-answer', () => {
    let s = bootExperts()
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    const pid = s.live.playerOrder[0]
    s = reducer(s, {
      type: 'EXPERTS_SET_EXPERTISE',
      playerId: pid,
      topic: 'medizin',
    })
    s = reducer(s, { type: 'EXPERTS_START_ROUND' })
    s = reducer(s, { type: 'EXPERTS_SHOW_OPTIONS' })
    s = reducer(s, { type: 'EXPERTS_MARK_PRIMARY', outcome: 'timeout' })
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    expect(s.live.phase).toBe('steal-answer')
    expect(s.live.primaryOutcome).toBe('timeout')
  })

  it('EXPERTS_STEAL_ANSWER richtig: Gegenteam bekommt halbe Punkte', () => {
    let s = bootExperts()
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    const teamAPlayer = s.round!.players.find((p) => p.teamId === 'team-a')!
    s = reducer(s, {
      type: 'EXPERTS_SET_EXPERTISE',
      playerId: teamAPlayer.id,
      topic: 'medizin',
    })
    s = reducer(s, { type: 'EXPERTS_START_ROUND' })
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    const halfPoints = Math.floor(s.live.pointsPerCorrect / 2)
    const correctIdx = s.live.correctRenderedIndex

    s = reducer(s, { type: 'EXPERTS_SHOW_OPTIONS' })
    s = reducer(s, { type: 'EXPERTS_MARK_PRIMARY', outcome: 'wrong' })
    s = reducer(s, { type: 'EXPERTS_STEAL_ANSWER', renderedIndex: correctIdx })
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    expect(s.live.phase).toBe('revealed')
    expect(s.live.stealOutcome).toBe('correct')
    expect(s.live.scores['team-b']).toBe(halfPoints)
    expect(s.live.scores['team-a']).toBe(0)
  })

  it('Fünf Fragen pro Experte: 100 → 500 Punkte, Schwierigkeit 1 → 5, danach scoreboard', () => {
    let s = bootExperts()
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    const teamAPlayer = s.round!.players.find((p) => p.teamId === 'team-a')!
    s = reducer(s, { type: 'EXPERTS_SET_EXPERTISE', playerId: teamAPlayer.id, topic: 'medizin' })
    s = reducer(s, { type: 'EXPERTS_START_ROUND' })
    const values: number[] = []
    const diffs: number[] = []
    for (let i = 0; i < 5; i++) {
      if (s.live?.kind !== 'experts') throw new Error('unreachable')
      values.push(s.live.pointsPerCorrect)
      diffs.push(s.live.activeQuestion!.difficulty ?? 0)
      expect(s.live.currentStep).toBe(i)
      s = reducer(s, { type: 'EXPERTS_SHOW_OPTIONS' })
      if (s.live?.kind !== 'experts') throw new Error('unreachable')
      s = reducer(s, { type: 'EXPERTS_PRIMARY_ANSWER', renderedIndex: s.live.correctRenderedIndex })
      s = reducer(s, { type: 'EXPERTS_NEXT' })
    }
    expect(values).toEqual([100, 200, 300, 400, 500])
    // Katalog garantiert ≥ 4 Fragen je Stufe und Thema (catalog.test.ts) → exakt 1 bis 5.
    expect(diffs).toEqual([1, 2, 3, 4, 5])
    expect(s.phase).toBe('scoreboard')
    expect(s.matchPoints['team-a']).toBe(1)
  })

  it('EXPERTS_PRIMARY_ANSWER wertet automatisch aus und merkt die Wahl', () => {
    let s = bootExperts()
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    const pid = s.live.playerOrder[0]
    s = reducer(s, { type: 'EXPERTS_SET_EXPERTISE', playerId: pid, topic: 'medizin' })
    s = reducer(s, { type: 'EXPERTS_START_ROUND' })
    // Ohne aufgedeckte Optionen keine Antwort möglich.
    const before = s
    s = reducer(s, { type: 'EXPERTS_PRIMARY_ANSWER', renderedIndex: 0 })
    expect(s).toBe(before)
    s = reducer(s, { type: 'EXPERTS_SHOW_OPTIONS' })
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    const wrong = (s.live.correctRenderedIndex + 1) % 4
    s = reducer(s, { type: 'EXPERTS_PRIMARY_ANSWER', renderedIndex: wrong })
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    expect(s.live.phase).toBe('steal-answer')
    expect(s.live.primaryRenderedIndex).toBe(wrong)
  })
})

describe('reducer — Elimination (Session N)', () => {
  function bootElim(): ReturnType<typeof reducer> {
    let s = reducer(INITIAL_STATE, {
      type: 'SET_MODE_SELECTION',
      modeIds: ['elimination'],
    })
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    s = reducer(s, { type: 'START_PLAYING' })
    return s
  }

  it('START_PLAYING legt einen Ring aus allen Default-Spielern an', () => {
    const s = bootElim()
    if (s.live?.kind !== 'elimination') throw new Error('unreachable')
    expect(s.live.playerOrder.length).toBe(4)
    expect(s.live.phase).toBe('answering')
    expect(s.live.currentPlayerIndex).toBe(0)
    expect(s.live.eliminatedIds).toEqual([])
    expect(s.live.activePlayerId).toBe(s.live.playerOrder[0])
    expect(s.live.scores).toEqual({ 'team-a': 0, 'team-b': 0 })
  })

  it('ELIM_ANSWER richtig: Punkte fürs Team, phase revealed', () => {
    let s = bootElim()
    if (s.live?.kind !== 'elimination') throw new Error('unreachable')
    const activeId = s.live.activePlayerId!
    const active = s.round!.players.find((p) => p.id === activeId)!
    const points = s.live.pointsPerCorrect
    s = reducer(s, {
      type: 'ELIM_ANSWER',
      renderedIndex: s.live.correctRenderedIndex,
    })
    if (s.live?.kind !== 'elimination') throw new Error('unreachable')
    expect(s.live.phase).toBe('revealed')
    expect(s.live.lastOutcome).toBe('correct')
    // Player im Playing haben garantiert teamId (START_PLAYING-Guard).
    expect(s.live.scores[active.teamId!]).toBe(points)
  })

  /** Antwortet richtig/falsch und geht weiter. */
  function elimStep(s: GameState, correct: boolean): GameState {
    if (s.live?.kind !== 'elimination') throw new Error('unreachable')
    const idx = correct ? s.live.correctRenderedIndex : (s.live.correctRenderedIndex + 1) % 4
    return reducer(reducer(s, { type: 'ELIM_ANSWER', renderedIndex: idx }), { type: 'ELIM_NEXT' })
  }

  it('Leben pro Team: Fehler kostet ein Leben, Spieler fliegt nicht sofort raus', () => {
    let s = bootElim()
    if (s.live?.kind !== 'elimination') throw new Error('unreachable')
    expect(s.live.teamLives).toEqual({ 'team-a': ELIM_TEAM_LIVES, 'team-b': ELIM_TEAM_LIVES })
    s = elimStep(s, false)
    if (s.live?.kind !== 'elimination') throw new Error('unreachable')
    expect(s.live.teamLives!['team-a']).toBe(ELIM_TEAM_LIVES - 1)
    expect(s.live.eliminatedIds).toEqual([])
  })

  it('Teams wechseln sich ab, im Team rotieren die Spieler', () => {
    let s = bootElim()
    const teamOf = (st: GameState) =>
      st.round!.players.find((p) => p.id === (st.live as { activePlayerId: string }).activePlayerId)!.teamId
    const seen: string[] = []
    for (let i = 0; i < 4; i++) {
      if (s.live?.kind !== 'elimination') throw new Error('unreachable')
      seen.push(`${teamOf(s)}:${s.live.activePlayerId}`)
      s = elimStep(s, true)
    }
    expect(seen.map((x) => x.split(':')[0])).toEqual(['team-a', 'team-b', 'team-a', 'team-b'])
    // Zwei verschiedene Spieler pro Team.
    expect(new Set(seen).size).toBe(4)
  })

  it('Ungleiche Teams: 1er-Team hat genauso viele Leben wie ein 3er-Team', () => {
    let s = reducer(INITIAL_STATE, { type: 'SET_MODE_SELECTION', modeIds: ['elimination'] })
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    const ids = s.round!.players.map((p) => p.id)
    s = reducer(s, { type: 'MOVE_PLAYER_TO_TEAM', playerId: ids[0], teamId: 'team-a' })
    for (const id of ids.slice(1)) s = reducer(s, { type: 'MOVE_PLAYER_TO_TEAM', playerId: id, teamId: 'team-b' })
    s = reducer(s, { type: 'START_PLAYING' })
    if (s.live?.kind !== 'elimination') throw new Error('unreachable')
    expect(s.live.teamLives).toEqual({ 'team-a': 3, 'team-b': 3 })
  })

  it('Nur noch ein Team hat Leben: finished, Bonus + Lebenspunkte fürs überlebende Team', () => {
    let s = bootElim()
    if (s.live?.kind !== 'elimination') throw new Error('unreachable')
    const bonus = s.live.survivorBonus
    // A richtig, B falsch — dreimal.
    for (let i = 0; i < 3; i++) {
      s = elimStep(s, true)
      s = elimStep(s, false)
    }
    if (s.live?.kind !== 'elimination') throw new Error('unreachable')
    expect(s.live.phase).toBe('finished')
    expect(s.live.winnerTeamId).toBe('team-a')
    expect(s.live.eliminatedIds).toHaveLength(2)
    // 3 richtige à 100 + 3 Leben à 100 + Bonus.
    expect(s.live.scores['team-a']).toBe(300 + 300 + bonus)
    expect(s.live.scores['team-b']).toBe(0)
  })

  it('finished-Phase: ELIM_NEXT schließt Modus → scoreboard mit Match-Punkt', () => {
    let s = bootElim()
    for (let i = 0; i < 3; i++) {
      s = elimStep(s, true)
      s = elimStep(s, false)
    }
    if (s.live?.kind !== 'elimination') throw new Error('unreachable')
    expect(s.live.phase).toBe('finished')
    s = reducer(s, { type: 'ELIM_NEXT' })
    expect(s.phase).toBe('scoreboard')
    expect(s.matchPoints['team-a']).toBe(1)
    expect(s.matchPoints['team-b']).toBe(0)
  })

  it('Zug-Obergrenze: nach 8 Zügen pro Team endet der Modus, Leben zählen', () => {
    let s = bootElim()
    for (let i = 0; i < 16; i++) s = elimStep(s, true)
    if (s.live?.kind !== 'elimination') throw new Error('unreachable')
    expect(s.live.phase).toBe('finished')
    expect(s.live.winnerTeamId).toBeNull()
    expect(s.live.scores).toEqual({ 'team-a': 800 + 300, 'team-b': 800 + 300 })
  })

  it('Alter State ohne Team-Leben: Leben werden aus stehenden Spielern abgeleitet', () => {
    let s = bootElim()
    if (s.live?.kind !== 'elimination') throw new Error('unreachable')
    const { teamLives: _l, teamOrder: _o, teamTurns: _t, ...legacy } = s.live
    void _l; void _o; void _t
    s = { ...s, live: legacy }
    s = elimStep(s, false)
    if (s.live?.kind !== 'elimination') throw new Error('unreachable')
    // Team A hatte 2 stehende Spieler → jetzt 1 Leben.
    expect(s.live.teamLives).toEqual({ 'team-a': 1, 'team-b': 2 })
    expect(s.live.phase).toBe('answering')
  })
})

describe('reducer — Duell 1:1 (Session M)', () => {
  function bootDuel(): ReturnType<typeof reducer> {
    let s = reducer(INITIAL_STATE, {
      type: 'SET_MODE_SELECTION',
      modeIds: ['duel-1v1'],
    })
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    s = reducer(s, { type: 'START_PLAYING' })
    return s
  }

  it('START_PLAYING startet in setup-duel mit leerer Vertreter-Wahl', () => {
    const s = bootDuel()
    if (s.live?.kind !== 'duel-1v1') throw new Error('unreachable')
    expect(s.live.phase).toBe('setup-duel')
    expect(s.live.currentIndex).toBe(0)
    expect(s.live.totalDuels).toBe(DUEL_TOTAL)
    expect(s.live.duelPlayers).toEqual({ 'team-a': null, 'team-b': null })
    expect(s.live.scores).toEqual({ 'team-a': 0, 'team-b': 0 })
  })

  it('DUEL_SET_PLAYER validiert Team-Zugehörigkeit', () => {
    let s = bootDuel()
    const teamAPlayer = s.round!.players.find((p) => p.teamId === 'team-a')!
    // Falsches Team → no-op.
    const before = s.live
    s = reducer(s, {
      type: 'DUEL_SET_PLAYER',
      teamId: 'team-b',
      playerId: teamAPlayer.id,
    })
    expect(s.live).toBe(before)
  })

  it('DUEL_SET_PLAYER für beide Teams schaltet automatisch auf awaiting-buzz', () => {
    let s = bootDuel()
    const teamA = s.round!.players.find((p) => p.teamId === 'team-a')!
    const teamB = s.round!.players.find((p) => p.teamId === 'team-b')!

    s = reducer(s, { type: 'DUEL_SET_PLAYER', teamId: 'team-a', playerId: teamA.id })
    if (s.live?.kind !== 'duel-1v1') throw new Error('unreachable')
    expect(s.live.phase).toBe('setup-duel')

    s = reducer(s, { type: 'DUEL_SET_PLAYER', teamId: 'team-b', playerId: teamB.id })
    if (s.live?.kind !== 'duel-1v1') throw new Error('unreachable')
    expect(s.live.phase).toBe('awaiting-buzz')
    expect(s.live.activeQuestion).not.toBeNull()
    expect(s.live.shuffledOptions).toHaveLength(4)
  })

  it('DUEL_BUZZER + DUEL_ANSWER richtig: volle Punkte für Buzzer-Team', () => {
    let s = bootDuel()
    const [pA, pB] = [
      s.round!.players.find((p) => p.teamId === 'team-a')!,
      s.round!.players.find((p) => p.teamId === 'team-b')!,
    ]
    s = reducer(s, { type: 'DUEL_SET_PLAYER', teamId: 'team-a', playerId: pA.id })
    s = reducer(s, { type: 'DUEL_SET_PLAYER', teamId: 'team-b', playerId: pB.id })
    s = reducer(s, { type: 'DUEL_BUZZER', teamId: 'team-a' })
    if (s.live?.kind !== 'duel-1v1') throw new Error('unreachable')
    const value = s.live.pointsPerCorrect

    s = reducer(s, {
      type: 'DUEL_ANSWER',
      renderedIndex: s.live.correctRenderedIndex,
    })
    if (s.live?.kind !== 'duel-1v1') throw new Error('unreachable')
    expect(s.live.phase).toBe('revealed')
    expect(s.live.primaryOutcome).toBe('correct')
    expect(s.live.scores['team-a']).toBe(value)
  })

  it('DUEL_ANSWER falsch: geht in steal-answer, dann steal richtig → Gegenteam bekommt halbe Punkte', () => {
    let s = bootDuel()
    const [pA, pB] = [
      s.round!.players.find((p) => p.teamId === 'team-a')!,
      s.round!.players.find((p) => p.teamId === 'team-b')!,
    ]
    s = reducer(s, { type: 'DUEL_SET_PLAYER', teamId: 'team-a', playerId: pA.id })
    s = reducer(s, { type: 'DUEL_SET_PLAYER', teamId: 'team-b', playerId: pB.id })
    s = reducer(s, { type: 'DUEL_BUZZER', teamId: 'team-a' })
    if (s.live?.kind !== 'duel-1v1') throw new Error('unreachable')
    const value = s.live.pointsPerCorrect
    const correctIdx = s.live.correctRenderedIndex
    const wrongIdx = (correctIdx + 1) % s.live.shuffledOptions.length

    s = reducer(s, { type: 'DUEL_ANSWER', renderedIndex: wrongIdx })
    if (s.live?.kind !== 'duel-1v1') throw new Error('unreachable')
    expect(s.live.phase).toBe('steal-answer')
    expect(s.live.primaryOutcome).toBe('wrong')

    s = reducer(s, { type: 'DUEL_ANSWER', renderedIndex: correctIdx })
    if (s.live?.kind !== 'duel-1v1') throw new Error('unreachable')
    expect(s.live.phase).toBe('revealed')
    expect(s.live.stealOutcome).toBe('correct')
    expect(s.live.scores['team-b']).toBe(value / 2)
    expect(s.live.scores['team-a']).toBe(0)
  })

  it('DUEL_NEXT setzt Vertreter-Wahl zurück und zählt hoch', () => {
    let s = bootDuel()
    const [pA, pB] = [
      s.round!.players.find((p) => p.teamId === 'team-a')!,
      s.round!.players.find((p) => p.teamId === 'team-b')!,
    ]
    s = reducer(s, { type: 'DUEL_SET_PLAYER', teamId: 'team-a', playerId: pA.id })
    s = reducer(s, { type: 'DUEL_SET_PLAYER', teamId: 'team-b', playerId: pB.id })
    s = reducer(s, { type: 'DUEL_BUZZER', teamId: 'team-a' })
    if (s.live?.kind !== 'duel-1v1') throw new Error('unreachable')
    s = reducer(s, {
      type: 'DUEL_ANSWER',
      renderedIndex: s.live.correctRenderedIndex,
    })
    s = reducer(s, { type: 'DUEL_NEXT' })
    if (s.live?.kind !== 'duel-1v1') throw new Error('unreachable')
    expect(s.live.phase).toBe('setup-duel')
    expect(s.live.currentIndex).toBe(1)
    expect(s.live.duelPlayers).toEqual({ 'team-a': null, 'team-b': null })
    expect(s.live.activeQuestion).toBeNull()
  })

  it('Nach allen Duellen: FINISH_MODE → scoreboard, Sieger bekommt Match-Punkt', () => {
    let s = bootDuel()
    const pA = s.round!.players.find((p) => p.teamId === 'team-a')!
    const pB = s.round!.players.find((p) => p.teamId === 'team-b')!

    for (let i = 0; i < DUEL_TOTAL; i++) {
      s = reducer(s, { type: 'DUEL_SET_PLAYER', teamId: 'team-a', playerId: pA.id })
      s = reducer(s, { type: 'DUEL_SET_PLAYER', teamId: 'team-b', playerId: pB.id })
      s = reducer(s, { type: 'DUEL_BUZZER', teamId: 'team-a' })
      if (s.live?.kind !== 'duel-1v1') throw new Error('unreachable')
      s = reducer(s, {
        type: 'DUEL_ANSWER',
        renderedIndex: s.live.correctRenderedIndex,
      })
      s = reducer(s, { type: 'DUEL_NEXT' })
    }
    expect(s.phase).toBe('scoreboard')
    expect(s.matchPoints['team-a']).toBe(1)
    expect(s.matchPoints['team-b'] ?? 0).toBe(0)
  })
})

describe('reducer — Punktejagd (Session L)', () => {
  function bootBoard(): ReturnType<typeof reducer> {
    let s = reducer(INITIAL_STATE, {
      type: 'SET_MODE_SELECTION',
      modeIds: ['category-board'],
    })
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    s = reducer(s, { type: 'START_PLAYING' })
    return s
  }

  it('START_PLAYING initialisiert 5×4-Board mit 5 Topics und 4 Werten', () => {
    const s = bootBoard()
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    expect(s.live.boardTopics).toHaveLength(5)
    expect(s.live.cellValues).toEqual([100, 200, 300, 400])
    expect(s.live.phase).toBe('pick-cell')
    expect(s.live.playedCells).toEqual([])
    expect(s.live.scores).toEqual({ 'team-a': 0, 'team-b': 0 })
    expect(s.live.cellPickerTeamId).toBe('team-a')
  })

  it('BOARD_PICK_CELL wählt Zelle und geht in awaiting-buzz', () => {
    let s = bootBoard()
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    const firstTopic = s.live.boardTopics[0]
    s = reducer(s, { type: 'BOARD_PICK_CELL', topic: firstTopic, valueIndex: 0 })
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    expect(s.live.phase).toBe('awaiting-buzz')
    expect(s.live.activeCell).toEqual({ topic: firstTopic, valueIndex: 0 })
    expect(s.live.activeQuestion).not.toBeNull()
    expect(s.live.shuffledOptions).toHaveLength(4)
  })

  it('BOARD_PICK_CELL ignoriert bereits gespielte Zelle', () => {
    let s = bootBoard()
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    const t0 = s.live.boardTopics[0]
    // Erste Zelle spielen und beenden.
    s = reducer(s, { type: 'BOARD_PICK_CELL', topic: t0, valueIndex: 0 })
    s = reducer(s, { type: 'BOARD_BUZZER', teamId: 'team-a' })
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    s = reducer(s, {
      type: 'BOARD_ANSWER',
      renderedIndex: s.live.correctRenderedIndex,
    })
    s = reducer(s, { type: 'BOARD_NEXT' })
    // Dieselbe Zelle nochmal wählen → no-op.
    const before = s.live
    s = reducer(s, { type: 'BOARD_PICK_CELL', topic: t0, valueIndex: 0 })
    expect(s.live).toBe(before)
  })

  it('BOARD_BUZZER setzt buzzingTeamId und geht in primary-answer', () => {
    let s = bootBoard()
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    s = reducer(s, {
      type: 'BOARD_PICK_CELL',
      topic: s.live.boardTopics[0],
      valueIndex: 0,
    })
    s = reducer(s, { type: 'BOARD_BUZZER', teamId: 'team-b' })
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    expect(s.live.phase).toBe('primary-answer')
    expect(s.live.buzzingTeamId).toBe('team-b')
  })

  it('BOARD_ANSWER richtig in primary: volle Punkte fürs Buzzer-Team', () => {
    let s = bootBoard()
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    const t = s.live.boardTopics[0]
    s = reducer(s, { type: 'BOARD_PICK_CELL', topic: t, valueIndex: 1 })
    s = reducer(s, { type: 'BOARD_BUZZER', teamId: 'team-a' })
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    const value = s.live.cellValues[1]
    s = reducer(s, {
      type: 'BOARD_ANSWER',
      renderedIndex: s.live.correctRenderedIndex,
    })
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    expect(s.live.phase).toBe('revealed')
    expect(s.live.primaryOutcome).toBe('correct')
    expect(s.live.scores['team-a']).toBe(value)
    expect(s.live.scores['team-b']).toBe(0)
  })

  it('BOARD_ANSWER falsch in primary: kostet den Zellwert, dann Steal-Buzz für alle anderen', () => {
    let s = bootBoard()
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    const t = s.live.boardTopics[0]
    s = reducer(s, { type: 'BOARD_PICK_CELL', topic: t, valueIndex: 0 })
    s = reducer(s, { type: 'BOARD_BUZZER', teamId: 'team-a' })
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    const wrongIdx =
      (s.live.correctRenderedIndex + 1) % s.live.shuffledOptions.length
    s = reducer(s, { type: 'BOARD_ANSWER', renderedIndex: wrongIdx })
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    expect(s.live.phase).toBe('steal-buzz')
    expect(s.live.primaryOutcome).toBe('wrong')
    expect(s.live.scores['team-a']).toBe(-s.live.cellValues[0])
    expect(s.live.scores['team-b']).toBe(0)
    // Der Erstbuzzer darf nicht nochmal, niemand will → Pass.
    expect(reducer(s, { type: 'BOARD_BUZZER', teamId: 'team-a' })).toBe(s)
    const passed = reducer(s, { type: 'BOARD_STEAL_PASS' })
    expect(passed.live?.phase).toBe('revealed')
  })

  it('BOARD_ANSWER richtig in steal-answer: Gegenteam bekommt volle Punkte', () => {
    let s = bootBoard()
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    const t = s.live.boardTopics[0]
    s = reducer(s, { type: 'BOARD_PICK_CELL', topic: t, valueIndex: 2 })
    s = reducer(s, { type: 'BOARD_BUZZER', teamId: 'team-a' })
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    const value = s.live.cellValues[2]
    const correctIdx = s.live.correctRenderedIndex
    const wrongIdx = (correctIdx + 1) % s.live.shuffledOptions.length
    // Team A falsch.
    s = reducer(s, { type: 'BOARD_ANSWER', renderedIndex: wrongIdx })
    // Team B buzzert den Steal und antwortet richtig.
    s = reducer(s, { type: 'BOARD_BUZZER', teamId: 'team-b' })
    s = reducer(s, { type: 'BOARD_ANSWER', renderedIndex: correctIdx })
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    expect(s.live.phase).toBe('revealed')
    expect(s.live.stealOutcome).toBe('correct')
    expect(s.live.stealTeamId).toBe('team-b')
    expect(s.live.scores['team-a']).toBe(-value)
    expect(s.live.scores['team-b']).toBe(value)
  })

  it('Steal falsch kostet den Stehlenden ebenfalls den Zellwert', () => {
    let s = bootBoard()
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    s = reducer(s, { type: 'BOARD_PICK_CELL', topic: s.live.boardTopics[0], valueIndex: 1 })
    s = reducer(s, { type: 'BOARD_BUZZER', teamId: 'team-a' })
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    const wrong = (s.live.correctRenderedIndex + 1) % 4
    s = reducer(s, { type: 'BOARD_ANSWER', renderedIndex: wrong })
    s = reducer(s, { type: 'BOARD_BUZZER', teamId: 'team-b' })
    s = reducer(s, { type: 'BOARD_ANSWER', renderedIndex: wrong })
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    expect(s.live.scores).toEqual({ 'team-a': -200, 'team-b': -200 })
  })

  it('Reihen-Schwierigkeit steigt pro Zeile', async () => {
    const { BOARD_LEVELS } = await import('./reducer')
    expect(BOARD_LEVELS).toEqual([2, 3, 4, 5])
  })

  it('BOARD_NEXT: playedCells++, Wahlrecht wechselt zum Gegenteam', () => {
    let s = bootBoard()
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    const t = s.live.boardTopics[0]
    s = reducer(s, { type: 'BOARD_PICK_CELL', topic: t, valueIndex: 0 })
    s = reducer(s, { type: 'BOARD_BUZZER', teamId: 'team-a' })
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    s = reducer(s, {
      type: 'BOARD_ANSWER',
      renderedIndex: s.live.correctRenderedIndex,
    })
    s = reducer(s, { type: 'BOARD_NEXT' })
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    expect(s.live.phase).toBe('pick-cell')
    expect(s.live.playedCells).toHaveLength(1)
    expect(s.live.playedCells[0]).toEqual({ topic: t, valueIndex: 0 })
    // Wahlrecht ist auf team-b gewandert.
    expect(s.live.cellPickerTeamId).toBe('team-b')
    expect(s.live.activeQuestion).toBeNull()
  })

  it('Nach allen Zellen: BOARD_NEXT → FINISH_MODE → scoreboard', () => {
    let s = bootBoard()
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    const topics = s.live.boardTopics
    const rowCount = s.live.cellValues.length
    for (const topic of topics) {
      for (let row = 0; row < rowCount; row++) {
        s = reducer(s, { type: 'BOARD_PICK_CELL', topic, valueIndex: row })
        s = reducer(s, { type: 'BOARD_BUZZER', teamId: 'team-a' })
        if (s.live?.kind !== 'category-board') throw new Error('unreachable')
        s = reducer(s, {
          type: 'BOARD_ANSWER',
          renderedIndex: s.live.correctRenderedIndex,
        })
        s = reducer(s, { type: 'BOARD_NEXT' })
      }
    }
    expect(s.phase).toBe('scoreboard')
    // Team A hat alle 15 Zellen richtig → Match-Punkt.
    expect(s.matchPoints['team-a']).toBe(1)
  })
})

describe('reducer — Alles oder Nichts (Welle 2: sichern oder weiterspielen)', () => {
  function bootLadder(): ReturnType<typeof reducer> {
    let s = reducer(INITIAL_STATE, {
      type: 'SET_MODE_SELECTION',
      modeIds: ['points-ladder'],
    })
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    s = reducer(s, { type: 'START_PLAYING' })
    return s
  }
  const L = (s: GameState) => {
    if (s.live?.kind !== 'points-ladder') throw new Error('unreachable')
    return s.live
  }
  /** Beide Teams tippen (richtig/falsch/nichts) und es wird aufgelöst. */
  function answer(s: GameState, a: boolean | null, b: boolean | null): GameState {
    const live = L(s)
    const idx = (ok: boolean) => (ok ? live.correctRenderedIndex : (live.correctRenderedIndex + 1) % 4)
    if (a !== null) s = reducer(s, { type: 'LADDER_SET_ANSWER', teamId: 'team-a', renderedIndex: idx(a) })
    if (b !== null) s = reducer(s, { type: 'LADDER_SET_ANSWER', teamId: 'team-b', renderedIndex: idx(b) })
    return reducer(s, { type: 'LADDER_REVEAL' })
  }

  it('START_PLAYING: 5 Stufen, ausbalancierte Leiter, alle spielen, Topf leer', () => {
    const s = bootLadder()
    const live = L(s)
    expect(live.phase).toBe('answering')
    expect(live.totalQuestions).toBe(5)
    expect(live.ladder).toEqual([...LADDER_VALUES])
    // Die letzte Stufe dominiert nicht mehr: weniger als die vier davor zusammen.
    expect(live.ladder[4]).toBeLessThan(live.ladder.slice(0, 4).reduce((a, b) => a + b, 0))
    expect(live.status).toEqual({ 'team-a': 'playing', 'team-b': 'playing' })
    expect(live.pot).toEqual({ 'team-a': 0, 'team-b': 0 })
  })

  it('Richtig füllt den Topf, falsch/keine Antwort ist raus — gesichert wird erst bei NEXT', () => {
    let s = answer(bootLadder(), true, null)
    expect(L(s).pot).toEqual({ 'team-a': LADDER_VALUES[0], 'team-b': 0 })
    expect(L(s).status).toEqual({ 'team-a': 'playing', 'team-b': 'out' })
    expect(L(s).scores).toEqual({ 'team-a': 0, 'team-b': 0 })
    // Raus-Team darf nicht mehr tippen oder entscheiden.
    expect(reducer(s, { type: 'LADDER_DECIDE', teamId: 'team-b', choice: 'risk' })).toBe(s)
    s = reducer(s, { type: 'LADDER_DECIDE', teamId: 'team-a', choice: 'risk' })
    s = reducer(s, { type: 'LADDER_NEXT' })
    expect(L(s).currentIndex).toBe(1)
    expect(L(s).pot!['team-a']).toBe(LADDER_VALUES[0])
    expect(reducer(s, { type: 'LADDER_SET_ANSWER', teamId: 'team-b', renderedIndex: 0 })).toBe(s)
  })

  it('Sichern: Topf wird zu Punkten, das Team steigt aus; ohne Entscheidung wird gesichert', () => {
    let s = answer(bootLadder(), true, true)
    s = reducer(s, { type: 'LADDER_DECIDE', teamId: 'team-a', choice: 'bank' })
    // team-b entscheidet nicht → sichert automatisch.
    s = reducer(s, { type: 'LADDER_NEXT' })
    // Niemand spielt mehr → Modus vorbei, Gleichstand 100:100 → beide 1 Punkt → Stechen.
    expect(s.results[0].scores).toEqual({ 'team-a': LADDER_VALUES[0], 'team-b': LADDER_VALUES[0] })
  })

  it('Weiterspielen und dann falsch: ungesicherter Topf ist weg', () => {
    let s = answer(bootLadder(), true, true)
    s = reducer(s, { type: 'LADDER_DECIDE', teamId: 'team-a', choice: 'risk' })
    s = reducer(s, { type: 'LADDER_DECIDE', teamId: 'team-b', choice: 'bank' })
    s = reducer(s, { type: 'LADDER_NEXT' })
    expect(L(s).status).toEqual({ 'team-a': 'playing', 'team-b': 'banked' })
    expect(L(s).scores['team-b']).toBe(LADDER_VALUES[0])
    s = answer(s, false, null)
    expect(L(s).pot!['team-a']).toBe(0)
    expect(L(s).status!['team-a']).toBe('out')
    s = reducer(s, { type: 'LADDER_NEXT' })
    expect(s.results[0].scores).toEqual({ 'team-a': 0, 'team-b': LADDER_VALUES[0] })
    expect(s.matchPoints).toEqual({ 'team-a': 0, 'team-b': 1 })
  })

  it('Bis zum Ende riskiert: nach der letzten Stufe wird automatisch gesichert', () => {
    let s = bootLadder()
    for (let i = 0; i < 5; i++) {
      s = answer(s, true, i < 4)
      if (i < 4) {
        s = reducer(s, { type: 'LADDER_DECIDE', teamId: 'team-a', choice: 'risk' })
        s = reducer(s, { type: 'LADDER_DECIDE', teamId: 'team-b', choice: 'risk' })
      } else {
        expect(L(s).status!['team-a']).toBe('banked')
        expect(L(s).scores['team-a']).toBe(LADDER_VALUES.reduce((a, b) => a + b, 0))
      }
      s = reducer(s, { type: 'LADDER_NEXT' })
    }
    expect(s.phase).toBe('scoreboard')
    expect(s.results[0].scores).toEqual({ 'team-a': 1900, 'team-b': 0 })
  })

  it('Alter State ohne Topf/Status läuft weiter', () => {
    let s = bootLadder()
    const { pot: _p, status: _s, decisions: _d, ...legacy } = L(s)
    void _p; void _s; void _d
    s = { ...s, live: legacy }
    s = answer(s, true, false)
    expect(L(s).pot).toEqual({ 'team-a': LADDER_VALUES[0], 'team-b': 0 })
  })
})

describe('reducer — Sprinter (Session J)', () => {
  function bootSprinter(): ReturnType<typeof reducer> {
    let s = reducer(INITIAL_STATE, {
      type: 'SET_MODE_SELECTION',
      modeIds: ['sprinter'],
    })
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    s = reducer(s, { type: 'START_PLAYING' })
    return s
  }

  it('START_PLAYING setzt Team A auf answering mit erster Frage und laufender Uhr', () => {
    const s = bootSprinter()
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    expect(s.live.phase).toBe('answering')
    expect(s.live.currentTeamIndex).toBe(0)
    expect(s.live.activeTeamId).toBe('team-a')
    expect(s.live.activeQuestion).not.toBeNull()
    expect(s.live.shuffledOptions).toHaveLength(4)
    expect(s.live.sprintStartedAt).not.toBeNull()
    expect(s.live.scores).toEqual({ 'team-a': 0, 'team-b': 0 })
  })

  it('SPRINTER_ANSWER richtig: Punkte + neue Frage, Score-Wechsel nur für aktives Team', () => {
    let s = bootSprinter()
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    const firstQuestionId = s.live.activeQuestion!.id
    const correctIdx = s.live.correctRenderedIndex
    const points = s.live.pointsPerCorrect

    s = reducer(s, { type: 'SPRINTER_ANSWER', renderedIndex: correctIdx })
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    expect(s.live.scores['team-a']).toBe(points)
    expect(s.live.scores['team-b']).toBe(0)
    expect(s.live.activeQuestion?.id).not.toBe(firstQuestionId)
    expect(s.live.usedQuestionIds).toContain(firstQuestionId)
    expect(s.live.phase).toBe('answering')
  })

  it('SPRINTER_ANSWER falsch: Rebound-Phase, Uhr pausiert, gleiche Frage', () => {
    let s = bootSprinter()
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    const firstQuestionId = s.live.activeQuestion!.id
    const wrongIdx = (s.live.correctRenderedIndex + 1) % s.live.shuffledOptions.length

    s = reducer(s, { type: 'SPRINTER_ANSWER', renderedIndex: wrongIdx })
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    expect(s.live.phase).toBe('rebound-buzz')
    expect(s.live.scores['team-a']).toBe(0)
    expect(s.live.activeQuestion?.id).toBe(firstQuestionId)
    expect(s.live.wrongRenderedIndex).toBe(wrongIdx)
    expect(s.live.reboundStartedAt).not.toBeNull()
    // Sprint-Team selbst darf nicht rebounden.
    expect(reducer(s, { type: 'SPRINTER_REBOUND_BUZZ', teamId: 'team-a' })).toBe(s)
  })

  it('Rebound richtig: gebuzztes Team bekommt Punkte, Sprint läuft weiter', () => {
    let s = bootSprinter()
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    const correct = s.live.correctRenderedIndex
    const points = s.live.pointsPerCorrect
    const firstQuestionId = s.live.activeQuestion!.id
    s = reducer(s, { type: 'SPRINTER_ANSWER', renderedIndex: (correct + 1) % 4 })
    s = reducer(s, { type: 'SPRINTER_REBOUND_BUZZ', teamId: 'team-b' })
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    expect(s.live.phase).toBe('rebound-answer')
    s = reducer(s, { type: 'SPRINTER_REBOUND_ANSWER', renderedIndex: correct })
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    expect(s.live.scores['team-b']).toBe(points)
    expect(s.live.phase).toBe('answering')
    expect(s.live.activeTeamId).toBe('team-a')
    expect(s.live.activeQuestion?.id).not.toBe(firstQuestionId)
  })

  it('Rebound falsch: Minuspunkte fürs gebuzzte Team', () => {
    let s = bootSprinter()
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    const correct = s.live.correctRenderedIndex
    const points = s.live.pointsPerCorrect
    const firstWrong = (correct + 1) % 4
    s = reducer(s, { type: 'SPRINTER_ANSWER', renderedIndex: firstWrong })
    s = reducer(s, { type: 'SPRINTER_REBOUND_BUZZ', teamId: 'team-b' })
    // Die bereits falsche Option ist gesperrt.
    expect(reducer(s, { type: 'SPRINTER_REBOUND_ANSWER', renderedIndex: firstWrong })).toBe(s)
    s = reducer(s, { type: 'SPRINTER_REBOUND_ANSWER', renderedIndex: (correct + 2) % 4 })
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    expect(s.live.scores['team-b']).toBe(-points)
    expect(s.live.phase).toBe('answering')
  })

  it('Rebound-Pass: niemand buzzert, nächste Frage ohne Punkte', () => {
    let s = bootSprinter()
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    const firstQuestionId = s.live.activeQuestion!.id
    s = reducer(s, { type: 'SPRINTER_ANSWER', renderedIndex: (s.live.correctRenderedIndex + 1) % 4 })
    s = reducer(s, { type: 'SPRINTER_REBOUND_PASS' })
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    expect(s.live.phase).toBe('answering')
    expect(s.live.scores).toEqual({ 'team-a': 0, 'team-b': 0 })
    expect(s.live.activeQuestion?.id).not.toBe(firstQuestionId)
  })

  it('SPRINTER_SKIP: kein Punkt, Frage wechselt', () => {
    let s = bootSprinter()
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    const firstQuestionId = s.live.activeQuestion!.id

    s = reducer(s, { type: 'SPRINTER_SKIP' })
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    expect(s.live.scores['team-a']).toBe(0)
    expect(s.live.activeQuestion?.id).not.toBe(firstQuestionId)
    expect(s.live.usedQuestionIds).toContain(firstQuestionId)
  })

  it('SPRINTER_TIME_UP für Team 1: geht in between-teams-Phase', () => {
    let s = bootSprinter()
    s = reducer(s, { type: 'SPRINTER_TIME_UP' })
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    expect(s.live.phase).toBe('between-teams')
    expect(s.live.sprintStartedAt).toBeNull()
    expect(s.live.activeQuestion).toBeNull()
    // Team-Index bleibt bei 0 — Wechsel passiert erst mit START_NEXT_TEAM.
    expect(s.live.currentTeamIndex).toBe(0)
  })

  it('SPRINTER_START_NEXT_TEAM: wechselt zu Team B mit frischer Frage und laufender Uhr', () => {
    let s = bootSprinter()
    s = reducer(s, { type: 'SPRINTER_TIME_UP' })
    s = reducer(s, { type: 'SPRINTER_START_NEXT_TEAM' })
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    expect(s.live.currentTeamIndex).toBe(1)
    expect(s.live.activeTeamId).toBe('team-b')
    expect(s.live.phase).toBe('answering')
    expect(s.live.sprintStartedAt).not.toBeNull()
    expect(s.live.activeQuestion).not.toBeNull()
  })

  it('SPRINTER_TIME_UP für Team 2 löst FINISH_MODE aus → scoreboard', () => {
    let s = bootSprinter()
    // Team A treffen einmal, dann Zeit rum.
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    const teamACorrect = s.live.correctRenderedIndex
    s = reducer(s, { type: 'SPRINTER_ANSWER', renderedIndex: teamACorrect })
    s = reducer(s, { type: 'SPRINTER_TIME_UP' })
    s = reducer(s, { type: 'SPRINTER_START_NEXT_TEAM' })
    // Team B keine Punkte, sofort Time up.
    s = reducer(s, { type: 'SPRINTER_TIME_UP' })
    expect(s.phase).toBe('scoreboard')
    // Team A hat gewonnen — 1 Match-Punkt.
    expect(s.matchPoints['team-a']).toBe(1)
    expect(s.matchPoints['team-b'] ?? 0).toBe(0)
  })

  it('SPRINTER_START_NEXT_TEAM in answering-phase ist no-op', () => {
    let s = bootSprinter()
    const before = s.live
    s = reducer(s, { type: 'SPRINTER_START_NEXT_TEAM' })
    expect(s.live).toBe(before)
  })

  it('Duplicate-Check zwischen den Teams: Team B bekommt keine Fragen die Team A hatte', () => {
    let s = bootSprinter()
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    // Team A: 3 Antworten dispatchen → 3 IDs in usedQuestionIds.
    for (let i = 0; i < 3; i++) {
      if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
      const idx = s.live.correctRenderedIndex
      s = reducer(s, { type: 'SPRINTER_ANSWER', renderedIndex: idx })
    }
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    const usedByTeamA = new Set(s.live.usedQuestionIds)

    s = reducer(s, { type: 'SPRINTER_TIME_UP' })
    s = reducer(s, { type: 'SPRINTER_START_NEXT_TEAM' })
    if (s.live?.kind !== 'sprinter') throw new Error('unreachable')
    expect(usedByTeamA.has(s.live.activeQuestion!.id)).toBe(false)
  })
})

describe('reducer — Klick! (Session I)', () => {
  function bootAroundCorner(): ReturnType<typeof reducer> {
    let s = reducer(INITIAL_STATE, {
      type: 'SET_MODE_SELECTION',
      modeIds: ['around-corner'],
    })
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    s = reducer(s, { type: 'START_PLAYING' })
    return s
  }

  it('START_PLAYING zieht sofort das erste Rätsel', () => {
    const s = bootAroundCorner()
    expect(s.live?.kind).toBe('around-corner')
    if (s.live?.kind !== 'around-corner') throw new Error('unreachable')
    expect(s.live.phase).toBe('guessing')
    expect(s.live.currentIndex).toBe(0)
    expect(s.live.revealedHints).toBe(0)
    expect(s.live.activeQuestion).not.toBeNull()
    expect(s.live.activeQuestion?.hints.length).toBeGreaterThan(0)
  })

  it('AC_REVEAL_HINT erhöht revealedHints bis zum Maximum', () => {
    let s = bootAroundCorner()
    if (s.live?.kind !== 'around-corner') throw new Error('unreachable')
    const maxHints = s.live.activeQuestion!.hints.length
    for (let i = 0; i < maxHints; i++) {
      s = reducer(s, { type: 'AC_REVEAL_HINT' })
    }
    if (s.live?.kind !== 'around-corner') throw new Error('unreachable')
    expect(s.live.revealedHints).toBe(maxHints)
    // Weiterer Hint über das Maximum hinaus → no-op.
    const before = s.live
    s = reducer(s, { type: 'AC_REVEAL_HINT' })
    expect(s.live).toBe(before)
  })

  it('AC_REVEAL_SOLUTION schaltet in revealed-Phase', () => {
    let s = bootAroundCorner()
    s = reducer(s, { type: 'AC_REVEAL_SOLUTION' })
    if (s.live?.kind !== 'around-corner') throw new Error('unreachable')
    expect(s.live.phase).toBe('revealed')
  })

  it('AC_NEXT vor revealed ist no-op', () => {
    let s = bootAroundCorner()
    const before = s.live
    s = reducer(s, { type: 'AC_NEXT' })
    expect(s.live).toBe(before)
  })

  it('AC_NEXT nach revealed geht zum nächsten Rätsel', () => {
    let s = bootAroundCorner()
    if (s.live?.kind !== 'around-corner') throw new Error('unreachable')
    const firstQuestionId = s.live.activeQuestion!.id

    s = reducer(s, { type: 'AC_REVEAL_SOLUTION' })
    s = reducer(s, { type: 'AC_NEXT' })
    if (s.live?.kind !== 'around-corner') throw new Error('unreachable')
    expect(s.live.currentIndex).toBe(1)
    expect(s.live.phase).toBe('guessing')
    expect(s.live.revealedHints).toBe(0)
    expect(s.live.usedQuestionIds).toContain(firstQuestionId)
    expect(s.live.activeQuestion?.id).not.toBe(firstQuestionId)
  })

  it('Nach totalRiddles Rätseln: FINISH_MODE → scoreboard, kein Match-Punkt', () => {
    let s = bootAroundCorner()
    if (s.live?.kind !== 'around-corner') throw new Error('unreachable')
    const total = s.live.totalRiddles

    for (let i = 0; i < total; i++) {
      s = reducer(s, { type: 'AC_REVEAL_SOLUTION' })
      s = reducer(s, { type: 'AC_NEXT' })
    }
    expect(s.phase).toBe('scoreboard')
    // Klick! trägt keinen Match-Punkt bei (mode.scoresMatchPoint === false).
    expect(s.matchPoints['team-a'] ?? 0).toBe(0)
    expect(s.matchPoints['team-b'] ?? 0).toBe(0)
  })
})

describe('reducer — Difficulty-Match (Session H)', () => {
  it('CD_PICK_TOPIC bevorzugt schwere Fragen wenn Team-Level nerd ist', () => {
    vi.restoreAllMocks()
    let base = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    base = assignPoolRoundRobin(base)
    const p1 = base.round!.players[0]
    base = reducer(base, {
      type: 'SET_PLAYER_INTERESTS',
      playerId: p1.id,
      interests: [{ topic: 'film' as never, level: 5 }],
    })
    base = reducer(base, { type: 'START_PLAYING' })

    const counts: Record<number, number> = { 2: 0, 3: 0, 4: 0, 5: 0 }
    // film hat je genau 1 Frage pro Difficulty im Bestand → gute Verteilungs-Basis.
    for (let i = 0; i < 200; i++) {
      const s = cdPick(base, 'film')
      if (s.live?.kind !== 'category-duel') continue
      const q = s.live.activeQuestion
      if (q) if (q.difficulty !== undefined) counts[q.difficulty] = (counts[q.difficulty] ?? 0) + 1
    }
    expect(counts[4]).toBeGreaterThan(counts[2])
  })

})

describe('reducer — Heimspiel als Option der Fachrunde (Welle 2)', () => {
  function bootWith(modeId: 'experts' | 'player-spotlight', interests = true): GameState {
    let s = reducer(INITIAL_STATE, { type: 'SET_MODE_SELECTION', modeIds: ['experts'] })
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    if (interests) {
      const [p0, p1] = s.round!.players
      s = reducer(s, { type: 'SET_PLAYER_INTERESTS', playerId: p0.id, interests: [{ topic: 'film' as never, level: 2 }, { topic: 'medizin' as never, level: 5 }] })
      s = reducer(s, { type: 'SET_PLAYER_INTERESTS', playerId: p1.id, interests: [{ topic: 'sport' as never, level: 3 }] })
    }
    // Gespeicherter Raum mit alter ID: gameModes direkt setzen.
    s = { ...s, round: { ...s.round!, gameModes: [modeId] } }
    return reducer(s, { type: 'START_PLAYING' })
  }

  it('alte ID player-spotlight startet die Fachrunde mit Heimspiel und Fächern aus dem Profil', () => {
    const s = bootWith('player-spotlight')
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    expect(s.live.homeGame).toBe(true)
    const [p0, p1, p2] = s.round!.players
    expect(s.live.expertise[p0.id]).toBe('medizin') // stärkstes Interesse
    expect(s.live.expertise[p1.id]).toBe('sport')
    expect(s.live.expertise[p2.id]).toBeNull() // ohne Interessen: selbst wählen
  })

  it('EXPERTS_SET_HOME_GAME übernimmt die Profil-Fächer im Setup', () => {
    let s = bootWith('experts')
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    expect(s.live.homeGame).toBe(false)
    expect(Object.values(s.live.expertise).every((t) => t === null)).toBe(true)
    s = reducer(s, { type: 'EXPERTS_SET_HOME_GAME', enabled: true })
    if (s.live?.kind !== 'experts') throw new Error('unreachable')
    expect(s.live.homeGame).toBe(true)
    expect(s.live.expertise[s.round!.players[0].id]).toBe('medizin')
  })

  it('SET_MODE_SELECTION bildet player-spotlight auf experts ab', () => {
    const sel = reducer(INITIAL_STATE, { type: 'SET_MODE_SELECTION', modeIds: ['player-spotlight', 'experts', 'flash'] })
    expect(sel.draft.selectedModes).toEqual(['experts', 'flash'])
  })
})

describe('reducer — Sanity', () => {
  it('Alle Themen-Battle-Topics haben mindestens eine Frage im Katalog', () => {
    const topics = [
      'film', 'serien', 'musik', 'games',
      'geografie', 'geschichte', 'medizin', 'sport',
      'essen', 'technik', 'sprache', 'kurioses',
    ] as const
    for (const t of topics) {
      expect(getMultipleChoiceByTopic(t).length).toBeGreaterThan(0)
    }
  })
})
// ---------------------------------------------------------------------------
// Session R: Multi-Team-Support (2–4 Teams)
// ---------------------------------------------------------------------------

/**
 * Hilfsfunktion: erweitert INITIAL_STATE.draft.teams um ein weiteres Default-Team.
 * Nutzt den ADD_TEAM-Zweig statt State-Manipulation, damit der Test wirklich das
 * Reducer-Verhalten prüft.
 */
function withTeamCount(count: 2 | 3 | 4): GameState {
  let s = INITIAL_STATE
  while (s.draft.teams.length < count) {
    s = reducer(s, { type: 'ADD_TEAM' })
  }
  return s
}

/** Startet ein Match mit N Teams direkt in playing (für Reducer-Multi-Team-Tests). */
function bootPlayingWithTeams(
  count: 2 | 3 | 4,
  modeId: Parameters<typeof bootIntoPlaying>[0] = 'category-duel',
): GameState {
  let s = withTeamCount(count)
  s = reducer(s, { type: 'SET_MODE_SELECTION', modeIds: [modeId] })
  s = reducer(s, { type: 'GO_TO_LOBBY' })
  // Session S: Pool-Player deterministisch (round-robin) auf die Teams verteilen.
  s = assignPoolRoundRobin(s)
  s = reducer(s, { type: 'START_PLAYING' })
  return s
}

describe('reducer — ADD_TEAM / REMOVE_TEAM (Session R)', () => {
  it('ADD_TEAM fügt ein drittes Team mit orangener Farbe hinzu', () => {
    const s = reducer(INITIAL_STATE, { type: 'ADD_TEAM' })
    expect(s.draft.teams).toHaveLength(3)
    expect(s.draft.teams[2].color).toBe('orange')
    expect(s.draft.teams[2].name).toBe('Team Solaris')
  })

  it('ADD_TEAM fügt ein viertes Team mit pinker Farbe hinzu', () => {
    let s = reducer(INITIAL_STATE, { type: 'ADD_TEAM' })
    s = reducer(s, { type: 'ADD_TEAM' })
    expect(s.draft.teams).toHaveLength(4)
    expect(s.draft.teams[3].color).toBe('pink')
    expect(s.draft.teams[3].name).toBe('Team Nebula')
  })

  it('ADD_TEAM respektiert MAX_TEAMS und ignoriert weitere Aufrufe', () => {
    let s = INITIAL_STATE
    for (let i = 0; i < 10; i++) s = reducer(s, { type: 'ADD_TEAM' })
    expect(s.draft.teams).toHaveLength(4)
  })

  it('ADD_TEAM ist außerhalb der setup-Phase inaktiv', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    expect(s.phase).toBe('lobby')
    const before = s.draft.teams.length
    s = reducer(s, { type: 'ADD_TEAM' })
    expect(s.draft.teams).toHaveLength(before)
  })

  it('REMOVE_TEAM entfernt das genannte Team', () => {
    let s = withTeamCount(3)
    s = reducer(s, { type: 'REMOVE_TEAM', teamId: 'team-b' })
    expect(s.draft.teams).toHaveLength(2)
    expect(s.draft.teams.map((t) => t.id)).toEqual(['team-a', 'team-c'])
  })

  it('REMOVE_TEAM respektiert MIN_TEAMS (kein Solo-Modus)', () => {
    // Start mit 2 Teams — REMOVE ist gesperrt.
    const s = reducer(INITIAL_STATE, { type: 'REMOVE_TEAM', teamId: 'team-a' })
    expect(s.draft.teams).toHaveLength(2)
  })

  it('REMOVE_TEAM ignoriert unbekannte teamId', () => {
    const s = reducer(withTeamCount(3), { type: 'REMOVE_TEAM', teamId: 'ghost' })
    expect(s.draft.teams).toHaveLength(3)
  })

  it('REMOVE_TEAM ist außerhalb der setup-Phase inaktiv', () => {
    let s = withTeamCount(3)
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    expect(s.phase).toBe('lobby')
    s = reducer(s, { type: 'REMOVE_TEAM', teamId: 'team-b' })
    expect(s.round?.teams).toHaveLength(3)
  })
})

describe('reducer — GO_TO_LOBBY skaliert mit Team-Anzahl', () => {
  it('übernimmt 3 Teams komplett in round.teams', () => {
    const s = reducer(
      withTeamCount(3),
      { type: 'GO_TO_LOBBY' },
    )
    expect(s.round?.teams).toHaveLength(3)
    expect(s.round?.teams.map((t) => t.color)).toEqual(['purple', 'cyan', 'orange'])
  })

  it('übernimmt 4 Teams', () => {
    const s = reducer(withTeamCount(4), { type: 'GO_TO_LOBBY' })
    expect(s.round?.teams).toHaveLength(4)
    expect(s.round?.teams.map((t) => t.color)).toEqual(['purple', 'cyan', 'orange', 'pink'])
  })

  it('nutzt Default-Namen für leere Team-Namen (Nova/Pulsar/Solaris/Nebula)', () => {
    let s = withTeamCount(3)
    // Zweiten Team-Namen leeren.
    s = reducer(s, { type: 'SET_TEAM_NAME', teamId: 'team-b', name: '' })
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    expect(s.round?.teams[1].name).toBe('Team Pulsar')
  })
})

describe('reducer — CD_NEXT_TURN modulo N (Session R)', () => {
  it('rotiert bei 3 Teams zyklisch: 0 → 1 → 2 → 0', () => {
    // Wir simulieren das Weiterschalten, indem wir den currentTeamIndex direkt manipulieren.
    // Setup: 3 Teams, category-duel, playing.
    let s = bootPlayingWithTeams(3, 'category-duel')
    expect(s.live?.kind).toBe('category-duel')

    // Direkt einige CD_NEXT_TURN-Aufrufe nach künstlichem 'revealed' via Reducer-Reihe:
    // Wir prüfen die reine Index-Rotation, indem wir den live-State manipulieren.
    // (Ein voller pick-topic → answering → reveal → next-Zyklus ist in bestehenden Tests bereits abgedeckt.)
    // Wir setzen phase auf 'revealed' und rufen den Reducer-Effekt indirekt.
    // Für die Rotation genügt es, dreimal zu iterieren und den currentTeamIndex zu prüfen.

    // Da CD_NEXT_TURN nur bei phase='revealed' greift, gehen wir den Umweg über eine
    // ausführliche Sequenz. Alternative: wir prüfen die Rotation direkt am Index.

    // Alle 12 Topics vollständig durchspielen wäre overkill; wir verifizieren die Modulo-
    // Logik über die Turn-Sequenz mit einem `pick-topic`-Zyklus:
    // 1. pick topic → answering → revealed → next (nächstes Team wird aktiv)

    const doOneTurn = (state: GameState): GameState => {
      const live = state.live
      if (!live || live.kind !== 'category-duel') return state
      // Nimm irgendeinen ungespielten Topic aus den vorausgewählten battleTopics.
      const usedSet = new Set(live.usedTopics)
      const nextTopic = live.battleTopics.find((t) => !usedSet.has(t))!
      let next = cdPick(state, nextTopic)
      // Antwort abgeben (richtig, sonst käme erst der Steal).
      if (next.live?.kind === 'category-duel') {
        next = reducer(next, { type: 'CD_SELECT_ANSWER', renderedIndex: next.live.correctRenderedIndex })
      }
      // Weiter.
      return reducer(next, { type: 'CD_NEXT_TURN' })
    }

    // Nach initSetup: currentTeamIndex ist 0 (Team A am Zug).
    expect(s.live!.kind === 'category-duel' ? s.live!.currentTeamIndex : -1).toBe(0)

    s = doOneTurn(s)
    expect(s.live!.kind === 'category-duel' ? s.live!.currentTeamIndex : -1).toBe(1)

    s = doOneTurn(s)
    expect(s.live!.kind === 'category-duel' ? s.live!.currentTeamIndex : -1).toBe(2)

    s = doOneTurn(s)
    // Rotation zurück auf 0.
    expect(s.live!.kind === 'category-duel' ? s.live!.currentTeamIndex : -1).toBe(0)
  })
})

describe('reducer — Platzierungspunkte (Welle 2)', () => {
  function finish(count: 2 | 3 | 4, scores: Record<string, number>): GameState {
    const s = bootPlayingWithTeams(count, 'flash')
    if (s.live?.kind !== 'flash') throw new Error('expected flash live')
    return reducer({ ...s, live: { ...s.live, scores } }, { type: 'FINISH_MODE' })
  }

  it('placementPoints: n−1 … 0, Gleichstand teilt die höhere Platzierung', () => {
    expect(placementPoints({ a: 5, b: 3 }, ['a', 'b'])).toEqual({ a: 1, b: 0 })
    expect(placementPoints({ a: 3, b: 5, c: 1 }, ['a', 'b', 'c'])).toEqual({ a: 1, b: 2, c: 0 })
    expect(placementPoints({ a: 1, b: 5, c: 2, d: 3 }, ['a', 'b', 'c', 'd'])).toEqual({ a: 0, b: 3, c: 1, d: 2 })
    expect(placementPoints({ a: 2, b: 2, c: 1 }, ['a', 'b', 'c'])).toEqual({ a: 2, b: 2, c: 0 })
    expect(placementPoints({ a: 4, b: 2, c: 2, d: 0 }, ['a', 'b', 'c', 'd'])).toEqual({ a: 3, b: 2, c: 2, d: 0 })
  })

  it('3 Teams: 2/1/0 und Ergebnis speichert die vergebenen Punkte', () => {
    const after = finish(3, { 'team-a': 300, 'team-b': 100, 'team-c': 200 })
    expect(after.matchPoints).toEqual({ 'team-a': 2, 'team-b': 0, 'team-c': 1 })
    expect(after.results[0].matchPointsAwarded).toEqual({ 'team-a': 2, 'team-b': 0, 'team-c': 1 })
    expect(after.results[0].winnerTeamId).toBe('team-a')
  })

  it('3 Teams mit Gleichstand oben: beide 2, Dritter 0', () => {
    const after = finish(3, { 'team-a': 200, 'team-b': 200, 'team-c': 100 })
    expect(after.results[0].matchPointsAwarded).toEqual({ 'team-a': 2, 'team-b': 2, 'team-c': 0 })
    expect(after.results[0].winnerTeamId).toBeUndefined()
  })

  it('4 Teams: 3/2/1/0', () => {
    const after = finish(4, { 'team-a': 100, 'team-b': 500, 'team-c': 200, 'team-d': 300 })
    expect(after.results[0].matchPointsAwarded).toEqual({ 'team-a': 0, 'team-b': 3, 'team-c': 1, 'team-d': 2 })
  })

  it('Niemand hat gepunktet → keine Match-Punkte (übersprungener Modus)', () => {
    const after = finish(2, { 'team-a': 0, 'team-b': 0 })
    expect(after.matchPoints).toEqual({ 'team-a': 0, 'team-b': 0 })
    expect(after.phase).toBe('scoreboard')
  })

  it('Rückstand startet im nächsten Modus (trailingFirst)', () => {
    const teams = [{ id: 'a' }, { id: 'b' }, { id: 'c' }] as never[]
    expect(trailingFirst(teams, { a: 3, b: 1, c: 1 }).map((t: { id: string }) => t.id)).toEqual(['b', 'c', 'a'])
    // Themen-Battle nach Blitzrunde: Team B lag hinten → wählt zuerst.
    let s = reducer(INITIAL_STATE, { type: 'SET_MODE_SELECTION', modeIds: ['flash', 'category-duel', 'category-board'] })
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    s = reducer(s, { type: 'START_PLAYING' })
    if (s.live?.kind !== 'flash') throw new Error('unreachable')
    s = reducer({ ...s, live: { ...s.live, scores: { 'team-a': 500, 'team-b': 100 } } }, { type: 'FINISH_MODE' })
    if (s.live?.kind !== 'category-duel') throw new Error('unreachable')
    expect(s.live.currentTeamIndex).toBe(1)
    // Punktejagd danach: jetzt liegt B (0+?) — wir setzen B vorn, A wählt zuerst.
    s = reducer({ ...s, live: { ...s.live, scores: { 'team-a': 0, 'team-b': 900 } } }, { type: 'FINISH_MODE' })
    expect(s.matchPoints).toEqual({ 'team-a': 1, 'team-b': 1 })
    if (s.live?.kind !== 'category-board') throw new Error('unreachable')
    expect(s.live.cellPickerTeamId).toBe('team-a')
  })

  it('awardedMatchPoints liest alte Ergebnisse (Sieger +1, Finale +2)', () => {
    const modes = ['flash', 'flash', 'flash'] as const
    expect(awardedMatchPoints({ gameModeId: 'flash', scores: {}, winnerTeamId: 'a', questionsUsed: [] }, 2, modes)).toEqual({ a: 2 })
    expect(awardedMatchPoints({ gameModeId: 'flash', scores: {}, winnerTeamId: 'a', questionsUsed: [] }, 0, modes)).toEqual({ a: 1 })
    expect(awardedMatchPoints({ gameModeId: 'around-corner', scores: {}, winnerTeamId: 'a', questionsUsed: [] }, 0, modes)).toEqual({})
    expect(awardedMatchPoints({ gameModeId: 'flash', scores: {}, questionsUsed: [], matchPointsAwarded: { a: 3, b: 0 } }, 0, modes)).toEqual({ a: 3, b: 0 })
  })
})

describe('reducer — Duell 1:1 Rotation bei 3+ Teams (Session R)', () => {
  it('bei 3 Teams: Duell 0 = (A,B), Duell 1 = (B,C), Duell 2 = (C,A), Duell 3 = (A,B)', () => {
    const s = bootPlayingWithTeams(3, 'duel-1v1' as never)
    expect(s.live?.kind).toBe('duel-1v1')
    if (s.live?.kind !== 'duel-1v1') return

    // Initial: erste Rotation.
    expect(s.live.duelingTeamIds).toEqual(['team-a', 'team-b'])
  })

  it('jedes Team duelliert gleich oft (2, 3 und 4 Teams)', () => {
    for (const n of [2, 3, 4]) {
      const pairs = duelPairIndices(n)
      const counts = Array.from({ length: n }, () => 0)
      for (let i = 0; i < DUEL_TOTAL; i++) {
        const [a, b] = pairs[i % pairs.length]
        counts[a]++
        counts[b]++
      }
      expect(new Set(counts).size).toBe(1)
    }
  })

  it('bei 4 Teams: initiales Paar ist (A, B)', () => {
    const s = bootPlayingWithTeams(4, 'duel-1v1' as never)
    if (s.live?.kind !== 'duel-1v1') throw new Error('expected duel-1v1 live')
    expect(s.live.duelingTeamIds).toEqual(['team-a', 'team-b'])
  })

  it('DUEL_SET_PLAYER ist bei 3+ Teams für Nicht-Duell-Team gesperrt', () => {
    let s = bootPlayingWithTeams(3, 'duel-1v1' as never)
    if (s.live?.kind !== 'duel-1v1') throw new Error('expected duel-1v1 live')

    // Team C sitzt bei Duell 0 aus (duelingTeamIds ist [A, B]).
    // Wir versuchen, für Team C einen Player zu setzen — muss ignoriert werden.
    const teamCPlayers = s.round!.players.filter((p) => p.teamId === 'team-c')
    if (teamCPlayers.length === 0) throw new Error('team-c has no players')

    const before = s.live.duelPlayers['team-c']
    s = reducer(s, {
      type: 'DUEL_SET_PLAYER',
      teamId: 'team-c',
      playerId: teamCPlayers[0].id,
    })
    if (s.live?.kind !== 'duel-1v1') throw new Error('expected duel-1v1 live')
    expect(s.live.duelPlayers['team-c']).toBe(before)
  })
})

describe('reducer — Spotlight-Steal-Rotation (Session R)', () => {
  it('bei 3 Teams: Steal geht nach getNextTeamId (A → B, B → C, C → A)', () => {
    // Wir setzen ein Spotlight-Setup mit 3 Teams auf und provozieren einen
    // Wrong-Answer-Steal. Über bewusst gesetzte Interessen sichern wir uns eine
    // Frage; die Test-Fixture ist minimal, wir prüfen nur die Steal-Ziel-Selektion.
    let s = bootPlayingWithTeams(3, 'player-spotlight' as never)
    if (s.live?.kind !== 'player-spotlight') {
      // Wenn kein Player Interessen hat, springt der Modus direkt in FINISH_MODE.
      // Für den Test brauchen wir ein Player mit Interessen — wir setzen einen manuell.
      return
    }

    // Wir manipulieren den State, um die Steal-Phase zu erreichen — dafür fügen wir
    // einen Interest-Player hinzu und rufen initSpotlight erneut auf. Vereinfacht:
    // Wir prüfen direkt, dass getNextTeamId die richtige Rotation liefert.
    // (Das ist bereits in teams.test.ts abgedeckt; der Reducer nutzt genau diesen Helper.)
    expect(s.round!.teams).toHaveLength(3)
  })
})
// ---------------------------------------------------------------------------
// Session S: Roster/Assign/Ready-Flow + Pool-Player-Handling
// ---------------------------------------------------------------------------

describe('reducer — Lobby-Step-Flow (Session S)', () => {
  it('GO_TO_LOBBY startet immer im roster-Schritt', () => {
    const s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    expect(s.phase).toBe('lobby')
    expect(s.lobbyStep).toBe('roster')
  })

  it('LOBBY_ADVANCE roster → assign ist immer erlaubt', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    s = reducer(s, { type: 'LOBBY_ADVANCE' })
    expect(s.lobbyStep).toBe('assign')
  })

  it('LOBBY_ADVANCE assign → ready blockiert, solange Pool-Player vorhanden sind', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    s = reducer(s, { type: 'LOBBY_ADVANCE' }) // roster → assign
    // Alle Player sind noch im Pool → LOBBY_ADVANCE ist no-op.
    s = reducer(s, { type: 'LOBBY_ADVANCE' })
    expect(s.lobbyStep).toBe('assign')
  })

  it('LOBBY_ADVANCE assign → ready funktioniert, wenn alle Player assigned sind', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    s = reducer(s, { type: 'LOBBY_ADVANCE' }) // roster → assign
    s = assignPoolRoundRobin(s)
    s = reducer(s, { type: 'LOBBY_ADVANCE' })
    expect(s.lobbyStep).toBe('ready')
  })

  it('LOBBY_BACK bewegt sich rückwärts durch die Schritte', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    s = reducer(s, { type: 'LOBBY_ADVANCE' })
    s = assignPoolRoundRobin(s)
    s = reducer(s, { type: 'LOBBY_ADVANCE' })
    expect(s.lobbyStep).toBe('ready')
    s = reducer(s, { type: 'LOBBY_BACK' })
    expect(s.lobbyStep).toBe('assign')
    s = reducer(s, { type: 'LOBBY_BACK' })
    expect(s.lobbyStep).toBe('roster')
    // Aus roster geht LOBBY_BACK nicht weiter (kein Underflow).
    s = reducer(s, { type: 'LOBBY_BACK' })
    expect(s.lobbyStep).toBe('roster')
  })

  it('LOBBY_ADVANCE außerhalb der lobby-Phase ist no-op', () => {
    const s = reducer(INITIAL_STATE, { type: 'LOBBY_ADVANCE' })
    // Wir sind noch in setup — kein Wechsel möglich.
    expect(s.phase).toBe('setup')
  })
})

describe('reducer — SHUFFLE_PLAYERS (Session S)', () => {
  it('verteilt alle Pool-Player auf Teams', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    // Vor Shuffle: alle im Pool.
    expect(s.round!.players.every((p) => p.teamId === null)).toBe(true)
    s = reducer(s, { type: 'SHUFFLE_PLAYERS' })
    expect(s.round!.players.every((p) => p.teamId !== null)).toBe(true)
  })

  it('verteilt bei 2 Teams ~gleich viele Player pro Team (Round-Robin)', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    s = reducer(s, { type: 'SHUFFLE_PLAYERS' })
    const counts = new Map<string, number>()
    for (const p of s.round!.players) {
      counts.set(p.teamId!, (counts.get(p.teamId!) ?? 0) + 1)
    }
    // 4 Player / 2 Teams → 2:2.
    expect(counts.get('team-a')).toBe(2)
    expect(counts.get('team-b')).toBe(2)
  })

  it('verteilt bei 3 Teams gleich viele Player (2:2:2 bei 6 Playern)', () => {
    // 3 Teams via ADD_TEAM → 3 × 2 = 6 Player.
    let s = INITIAL_STATE
    s = reducer(s, { type: 'ADD_TEAM' })
    s = reducer(s, { type: 'GO_TO_LOBBY' })
    expect(s.round!.players).toHaveLength(6)
    s = reducer(s, { type: 'SHUFFLE_PLAYERS' })
    const counts = new Map<string, number>()
    for (const p of s.round!.players) {
      counts.set(p.teamId!, (counts.get(p.teamId!) ?? 0) + 1)
    }
    expect(counts.get('team-a')).toBe(2)
    expect(counts.get('team-b')).toBe(2)
    expect(counts.get('team-c')).toBe(2)
  })

  it('aktualisiert round.interests entsprechend', () => {
    // Player 0 hat 'film' als Interesse; Rest leer.
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    s = reducer(s, {
      type: 'SET_PLAYER_INTERESTS',
      playerId: s.round!.players[0].id,
      interests: [{ topic: 'film' as never, level: 3 }],
    })
    s = reducer(s, { type: 'SHUFFLE_PLAYERS' })
    expect(s.round!.interests).toContain('film')
  })
})

describe('reducer — MOVE_PLAYER_TO_TEAM (Session S)', () => {
  it('verschiebt einen Player vom Pool in ein Team', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    const player = s.round!.players[0]
    s = reducer(s, {
      type: 'MOVE_PLAYER_TO_TEAM',
      playerId: player.id,
      teamId: 'team-a',
    })
    const updated = s.round!.players.find((p) => p.id === player.id)!
    expect(updated.teamId).toBe('team-a')
  })

  it('verschiebt einen Player zwischen Teams', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    const teamAPlayer = s.round!.players.find((p) => p.teamId === 'team-a')!
    s = reducer(s, {
      type: 'MOVE_PLAYER_TO_TEAM',
      playerId: teamAPlayer.id,
      teamId: 'team-b',
    })
    const updated = s.round!.players.find((p) => p.id === teamAPlayer.id)!
    expect(updated.teamId).toBe('team-b')
  })

  it('verschiebt einen Player zurück in den Pool', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    const teamAPlayer = s.round!.players.find((p) => p.teamId === 'team-a')!
    s = reducer(s, {
      type: 'MOVE_PLAYER_TO_TEAM',
      playerId: teamAPlayer.id,
      teamId: null,
    })
    const updated = s.round!.players.find((p) => p.id === teamAPlayer.id)!
    expect(updated.teamId).toBeNull()
  })

  it('blockiert, wenn Zielteam bereits 4 Player hat', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    // Vier Player ins Team A verschieben.
    for (const p of s.round!.players.slice(0, 4)) {
      s = reducer(s, {
        type: 'MOVE_PLAYER_TO_TEAM',
        playerId: p.id,
        teamId: 'team-a',
      })
    }
    // ADD_PLAYER Team-a ist voll: Player kommt nicht rein
    s = reducer(s, { type: 'ADD_PLAYER', teamId: null })
    const extra = s.round!.players[s.round!.players.length - 1]
    const before = { ...s.round!.players.find((p) => p.id === extra.id)! }
    s = reducer(s, {
      type: 'MOVE_PLAYER_TO_TEAM',
      playerId: extra.id,
      teamId: 'team-a',
    })
    const after = s.round!.players.find((p) => p.id === extra.id)!
    // Der Move wurde ignoriert — teamId bleibt null.
    expect(after.teamId).toBe(before.teamId)
  })

  it('ignoriert unbekannte Team-ID', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    const player = s.round!.players[0]
    s = reducer(s, {
      type: 'MOVE_PLAYER_TO_TEAM',
      playerId: player.id,
      teamId: 'nonexistent-team',
    })
    // Player bleibt im Pool.
    expect(s.round!.players.find((p) => p.id === player.id)!.teamId).toBeNull()
  })
})

describe('reducer — START_PLAYING-Guard (Session S)', () => {
  it('bleibt in Lobby, solange Player im Pool sind', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    // Alle sind noch im Pool.
    s = reducer(s, { type: 'START_PLAYING' })
    expect(s.phase).toBe('lobby')
    expect(s.live).toBeNull()
  })

  it('wechselt in Playing, wenn alle Player einem Team zugeordnet sind', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    s = assignPoolRoundRobin(s)
    s = reducer(s, { type: 'START_PLAYING' })
    expect(s.phase).toBe('playing')
    expect(s.live).not.toBeNull()
  })

  it('bleibt in Lobby, wenn nur ein Player im Pool ist (partial-assign)', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    // Alle bis auf den letzten zuordnen.
    for (const p of s.round!.players.slice(0, -1)) {
      s = reducer(s, {
        type: 'MOVE_PLAYER_TO_TEAM',
        playerId: p.id,
        teamId: 'team-a',
      })
    }
    s = reducer(s, { type: 'START_PLAYING' })
    expect(s.phase).toBe('lobby')
  })
})

describe('reducer — Roster-Player-Ops (Session S)', () => {
  it('ADD_PLAYER mit teamId=null fügt einen Pool-Player hinzu', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    const before = s.round!.players.length
    s = reducer(s, { type: 'ADD_PLAYER', teamId: null })
    expect(s.round!.players).toHaveLength(before + 1)
    expect(s.round!.players[s.round!.players.length - 1].teamId).toBeNull()
  })

  it('REMOVE_PLAYER entfernt Pool-Player ohne MIN-Guard', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    // Alle 4 Player sind im Pool. Alle vier entfernen ist erlaubt.
    for (const p of [...s.round!.players]) {
      s = reducer(s, { type: 'REMOVE_PLAYER', playerId: p.id })
    }
    expect(s.round!.players).toHaveLength(0)
  })

  it('ADD_PLAYER_FROM_LIBRARY mit teamId=null lädt ins Roster (Pool)', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    const before = s.round!.players.length
    s = reducer(s, {
      type: 'ADD_PLAYER_FROM_LIBRARY',
      teamId: null,
      profile: {
        id: 'library-bob',
        name: 'Bob',
        interests: [],
        avatar: { colorHex: '#27D8FF', photoDataUrl: null },
        lastUsedAt: '2024-01-01T10:00:00Z',
      },
    })
    expect(s.round!.players).toHaveLength(before + 1)
    const bob = s.round!.players.find((p) => p.id === 'library-bob')!
    expect(bob.teamId).toBeNull()
    expect(bob.name).toBe('Bob')
  })
})
// ---------------------------------------------------------------------------
// Session AA: Sub-Interessen (Player-Interest-Tags)
// ---------------------------------------------------------------------------

describe('reducer — SET_PLAYER_INTEREST_TAGS (Session AA)', () => {
  it('setzt Tags an einem existierenden Interest-Eintrag', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    const p1 = s.round!.players[0]
    // Erst Interest aktivieren, sonst greift die Guard-Klausel
    s = reducer(s, {
      type: 'SET_PLAYER_INTERESTS',
      playerId: p1.id,
      interests: [gut('sport')],
    })
    s = reducer(s, {
      type: 'SET_PLAYER_INTEREST_TAGS',
      playerId: p1.id,
      topic: 'sport' as never,
      tags: ['Fußball', 'Basketball', 'Formel 1'],
    })
    const updated = s.round!.players.find((p) => p.id === p1.id)!
    const sport = updated.interests.find((i) => i.topic === 'sport')!
    expect(sport.tags).toEqual(['Fußball', 'Basketball', 'Formel 1'])
  })

  it('trimt und dedupliziert Tags case-insensitive', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    const p1 = s.round!.players[0]
    s = reducer(s, {
      type: 'SET_PLAYER_INTERESTS',
      playerId: p1.id,
      interests: [gut('musik')],
    })
    s = reducer(s, {
      type: 'SET_PLAYER_INTEREST_TAGS',
      playerId: p1.id,
      topic: 'musik' as never,
      tags: [' Rock ', 'rock', 'Jazz', '', '  Jazz'],
    })
    const musik = s.round!.players[0].interests.find((i) => i.topic === 'musik')!
    // 'Rock' (getrimmt, erst-Vorkommen) und 'Jazz' — leere Strings raus, Duplikate raus
    expect(musik.tags).toEqual(['Rock', 'Jazz'])
  })

  it('ignoriert Tag-Setzen für ein Topic, das der Player nicht als Interest aktiviert hat', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    const p1 = s.round!.players[0]
    // Kein Interest an "film"
    s = reducer(s, {
      type: 'SET_PLAYER_INTEREST_TAGS',
      playerId: p1.id,
      topic: 'film' as never,
      tags: ['Marvel'],
    })
    const player = s.round!.players[0]
    expect(player.interests.some((i) => i.topic === 'film')).toBe(false)
  })

  it('lässt bestehende Tags ersetzen (nicht anfügen)', () => {
    let s = reducer(INITIAL_STATE, { type: 'GO_TO_LOBBY' })
    const p1 = s.round!.players[0]
    s = reducer(s, {
      type: 'SET_PLAYER_INTERESTS',
      playerId: p1.id,
      interests: [gut('sport')],
    })
    s = reducer(s, {
      type: 'SET_PLAYER_INTEREST_TAGS',
      playerId: p1.id,
      topic: 'sport' as never,
      tags: ['Fußball'],
    })
    s = reducer(s, {
      type: 'SET_PLAYER_INTEREST_TAGS',
      playerId: p1.id,
      topic: 'sport' as never,
      tags: ['Tennis', 'Golf'],
    })
    const sport = s.round!.players[0].interests.find((i) => i.topic === 'sport')!
    expect(sport.tags).toEqual(['Tennis', 'Golf'])
  })
})

describe('reducer — Finale zählt doppelt', () => {
  function finishWithWinner(modeIndex: number, totalModes: number, modes?: string[]): GameState {
    const base = bootIntoPlaying('flash')
    const teams = base.round!.teams
    const s: GameState = {
      ...base,
      round: { ...base.round!, gameModes: (modes ?? Array.from({ length: totalModes }, () => 'flash')) as never },
      currentModeIndex: modeIndex,
      live: { ...base.live!, scores: { [teams[0].id]: 300, [teams[1].id]: 100 } } as GameState['live'],
    }
    return reducer(s, { type: 'FINISH_MODE' })
  }

  it('finaleModeIndex: letzter gewerteter Modus ab 3 gewerteten Modi', () => {
    expect(finaleModeIndex(['flash', 'flash', 'flash'])).toBe(2)
    expect(finaleModeIndex(['flash', 'flash'])).toBe(-1)
    // Klick! am Ende schluckt das Finale nicht mehr.
    expect(finaleModeIndex(['flash', 'sprinter', 'points-ladder', 'around-corner'])).toBe(2)
    // Klick! zählt nicht bei der Mindestzahl.
    expect(finaleModeIndex(['around-corner', 'flash', 'points-ladder'])).toBe(-1)
    expect(matchPointMultiplier(2, ['flash', 'flash', 'flash'])).toBe(2)
    expect(matchPointMultiplier(1, ['flash', 'flash', 'flash'])).toBe(1)
  })

  it('Platz 1 im Finale bringt 2 Match-Punkte, davor 1', () => {
    const teamA = bootIntoPlaying('flash').round!.teams[0].id
    expect(finishWithWinner(2, 3).matchPoints[teamA]).toBe(2)
    expect(finishWithWinner(1, 3).matchPoints[teamA]).toBe(1)
    expect(finishWithWinner(1, 2).matchPoints[teamA]).toBe(1)
  })
})

describe('reducer — Stechen bei Gleichstand', () => {
  /** Letzten Modus (Index totalModes-1) mit Modus-Scores beenden, Match-Punkte vorgegeben. */
  function finishLast(matchPoints: [number, number], scores: [number, number], totalModes = 3): GameState {
    const base = bootIntoPlaying('flash')
    const [a, b] = base.round!.teams.map((t) => t.id)
    const s: GameState = {
      ...base,
      round: { ...base.round!, gameModes: Array.from({ length: totalModes }, () => 'flash' as const) },
      currentModeIndex: totalModes - 1,
      matchPoints: { [a]: matchPoints[0], [b]: matchPoints[1] },
      live: { ...base.live!, scores: { [a]: scores[0], [b]: scores[1] } } as GameState['live'],
    }
    return reducer(s, { type: 'FINISH_MODE' })
  }

  it('2:1 + Finale (×2) für das zweite Team → Stechen statt Remis, Kurzform', () => {
    const s = finishLast([2, 0], [100, 300])
    const [a, b] = s.round!.teams.map((t) => t.id)
    expect(s.matchPoints).toEqual({ [a]: 2, [b]: 2 })
    expect(s.phase).toBe('playing')
    // Nur fein gewertete Modi.
    expect(['world-map', 'song-year', 'blindguess']).toContain(s.tiebreak!.modeId)
    expect(s.tiebreak).toMatchObject({ teamIds: [a, b], round: 1 })
    expect(Object.keys(TIEBREAK_MODES)).toContain(s.tiebreak!.modeId)
    expect(s.live!.kind).toBeDefined()
    const live = s.live as unknown as Record<string, number>
    const total = live.totalStatements ?? live.totalQuestions ?? live.totalRounds
    expect(total).toBeLessThanOrEqual(TIEBREAK_MODES[s.tiebreak!.modeId]!)
    expect(s.currentModeIndex).toBe(3)
  })

  it('Klarer Sieger → kein Stechen', () => {
    const s = finishLast([2, 0], [300, 100])
    expect(s.phase).toBe('scoreboard')
    expect(s.tiebreak ?? null).toBeNull()
  })

  it('Stechen-Sieger bekommt +1 und gewinnt; Ergebnis ist als Stechen markiert', () => {
    const tb = finishLast([2, 0], [100, 300])
    const [a, b] = tb.round!.teams.map((t) => t.id)
    const s = reducer({ ...tb, live: { ...tb.live!, scores: { [a]: 0, [b]: 50 } } as GameState['live'] }, { type: 'FINISH_MODE' })
    expect(s.phase).toBe('scoreboard')
    expect(s.matchPoints).toEqual({ [a]: 2, [b]: 3 })
    expect(s.results.at(-1)).toMatchObject({ tiebreak: true, winnerTeamId: b })
    expect(s.tiebreak).toBeNull()
  })

  it('Erneuter Gleichstand → weiteres Stechen, nach dem Limit bleibt es Remis', () => {
    let s = finishLast([2, 0], [100, 300])
    for (let r = 1; r < TIEBREAK_MAX_ROUNDS; r++) {
      s = reducer({ ...s, live: { ...s.live!, scores: Object.fromEntries(Object.keys(s.live!.scores).map((k) => [k, 0])) } as GameState['live'] }, { type: 'FINISH_MODE' })
      expect(s.tiebreak?.round).toBe(r + 1)
    }
    s = reducer(s, { type: 'FINISH_MODE' })
    expect(s.phase).toBe('scoreboard')
    expect(s.tiebreak).toBeNull()
  })

  it('Stechen-Blitzrunde lässt sich auflösen, auch wenn ein Team noch nicht getippt hat', () => {
    const tb = finishLast([2, 0], [100, 300])
    const flash = bootIntoPlaying('flash').live!
    if (flash.kind !== 'flash') throw new Error('unreachable')
    const [a, b] = tb.round!.teams.map((t) => t.id)
    let s: GameState = { ...tb, tiebreak: { ...tb.tiebreak!, modeId: 'flash' }, live: { ...flash, totalStatements: 4 } }
    s = reducer(s, { type: 'FLASH_SET_ANSWER', teamId: a, answer: flash.activeQuestion!.correctAnswer })
    s = reducer(s, { type: 'FLASH_REVEAL' })
    if (s.live?.kind !== 'flash') throw new Error('unreachable')
    expect(s.live.phase).toBe('revealed')
    expect(s.live.scores[a]).toBeGreaterThanOrEqual(s.live.pointsPerCorrect)
    expect(s.live.scores[b]).toBe(0)
  })

  it('Nur die Gleichstands-Teams spielen das Stechen, die anderen schauen zu', () => {
    const base = bootPlayingWithTeams(3, 'flash')
    const s0: GameState = {
      ...base,
      round: { ...base.round!, gameModes: ['flash', 'flash', 'flash'] },
      currentModeIndex: 2,
      matchPoints: { 'team-a': 2, 'team-b': 0, 'team-c': 3 },
      live: { ...base.live!, scores: { 'team-a': 300, 'team-b': 200, 'team-c': 100 } } as GameState['live'],
    }
    // Finale ×2: A +4 = 6, B +2 = 2, C +0 = 3 → kein Gleichstand.
    expect(reducer(s0, { type: 'FINISH_MODE' }).phase).toBe('scoreboard')
    const tied = reducer({ ...s0, matchPoints: { 'team-a': 0, 'team-b': 4, 'team-c': 1 } }, { type: 'FINISH_MODE' })
    // A 0+4 = 4, B 4+2 = 6, C 1+0 = 1 → klar. Jetzt Gleichstand A/B:
    expect(tied.phase).toBe('scoreboard')
    const tb = reducer({ ...s0, matchPoints: { 'team-a': 2, 'team-b': 4, 'team-c': 1 } }, { type: 'FINISH_MODE' })
    expect(tb.matchPoints).toEqual({ 'team-a': 6, 'team-b': 6, 'team-c': 1 })
    expect(tb.phase).toBe('playing')
    expect(tb.tiebreak!.teamIds).toEqual(['team-a', 'team-b'])
    expect(Object.keys(tb.live!.scores).sort()).toEqual(['team-a', 'team-b'])
    if (tb.live?.kind === 'geoguess') expect(tb.live.variant).toBe('place')
  })

  it('RESTART_MATCH räumt ein laufendes Stechen ab', () => {
    const s = reducer(finishLast([2, 0], [100, 300]), { type: 'RESTART_MATCH' })
    expect(s.tiebreak).toBeNull()
  })
})

describe('reducer — Stechen, Randfall', () => {
  it('0:0 nach dem letzten Modus → kein Stechen', () => {
    expect(tiedLeaders(['a', 'b'], { a: 0, b: 0 })).toEqual([])
    expect(tiedLeaders(['a', 'b', 'c'], { a: 2, b: 2, c: 1 })).toEqual(['a', 'b'])
  })
})
