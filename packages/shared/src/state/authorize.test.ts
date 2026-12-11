import { describe, it, expect } from 'vitest'
import { answeringTeamId, authorizeAction } from './authorize'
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
]

function stateWith(live: Record<string, unknown>): GameState {
  return { round: { teams, players }, live } as unknown as GameState
}

describe('authorizeAction', () => {
  const board = stateWith({ kind: 'category-board', phase: 'awaiting-buzz', buzzingTeamId: null })

  it('Spieler darf nur für das eigene Team buzzern', () => {
    expect(authorizeAction(board, { type: 'BOARD_BUZZER', teamId: 't1' }, { playerId: 'p1' }).ok).toBe(true)
    expect(authorizeAction(board, { type: 'BOARD_BUZZER', teamId: 't2' }, { playerId: 'p1' }).ok).toBe(false)
    expect(authorizeAction(board, { type: 'DUEL_BUZZER', teamId: 't2' }, { playerId: 'p1' }).ok).toBe(false)
  })

  it('Bühnen-/Master-Gerät ohne Spieler bleibt frei', () => {
    expect(authorizeAction(board, { type: 'BOARD_BUZZER', teamId: 't2' }, { playerId: null }).ok).toBe(true)
    expect(authorizeAction(board, { type: 'BOARD_BUZZER', teamId: 't2' }, { playerId: 'stage-x' }).ok).toBe(true)
  })

  it('Antwort nur vom Team, das gerade dran ist', () => {
    const primary = stateWith({ kind: 'category-board', phase: 'primary-answer', buzzingTeamId: 't1' })
    expect(authorizeAction(primary, { type: 'BOARD_ANSWER', renderedIndex: 0 }, { playerId: 'p1' }).ok).toBe(true)
    expect(authorizeAction(primary, { type: 'BOARD_ANSWER', renderedIndex: 0 }, { playerId: 'p2' }).ok).toBe(false)
  })

  it('Steal geht beim Board an das nächste Team, beim Duell an den Gegner', () => {
    const boardSteal = stateWith({ kind: 'category-board', phase: 'steal-answer', buzzingTeamId: 't1' })
    expect(answeringTeamId(boardSteal)).toBe('t2')
    expect(authorizeAction(boardSteal, { type: 'BOARD_ANSWER', renderedIndex: 1 }, { playerId: 'p3' }).ok).toBe(false)
    const duelSteal = stateWith({
      kind: 'duel-1v1', phase: 'steal-answer', buzzingTeamId: 't1', duelingTeamIds: ['t1', 't3'],
    })
    expect(answeringTeamId(duelSteal)).toBe('t3')
    expect(authorizeAction(duelSteal, { type: 'DUEL_ANSWER', renderedIndex: 1 }, { playerId: 'p3' }).ok).toBe(true)
  })

  it('Team-Tipps (Blitz, Leiter) nur fürs eigene Team', () => {
    const flash = stateWith({ kind: 'flash' })
    expect(authorizeAction(flash, { type: 'FLASH_SET_ANSWER', teamId: 't2', answer: true }, { playerId: 'p1' }).ok).toBe(false)
    expect(authorizeAction(flash, { type: 'LADDER_SET_ANSWER', teamId: 't1', renderedIndex: 2 }, { playerId: 'p1' }).ok).toBe(true)
  })

  it('Spotlight/Fachrunde: nur der aktive Spieler antwortet, Steal nur das nächste Team', () => {
    const experts = stateWith({ kind: 'experts', phase: 'primary', activePlayerId: 'p1' })
    expect(authorizeAction(experts, { type: 'EXPERTS_PRIMARY_ANSWER', renderedIndex: 0 }, { playerId: 'p1' }).ok).toBe(true)
    expect(authorizeAction(experts, { type: 'EXPERTS_PRIMARY_ANSWER', renderedIndex: 0 }, { playerId: 'p2' }).ok).toBe(false)
    const spot = stateWith({ kind: 'player-spotlight', phase: 'steal', activePlayerId: 'p1' })
    expect(authorizeAction(spot, { type: 'SPOTLIGHT_STEAL_ANSWER', renderedIndex: 0 }, { playerId: 'p2' }).ok).toBe(true)
    expect(authorizeAction(spot, { type: 'SPOTLIGHT_STEAL_ANSWER', renderedIndex: 0 }, { playerId: 'p3' }).ok).toBe(false)
  })

  it('Sprinter: Sprint nur aktives Team, Rebound nur das gebuzzte Team', () => {
    const sprint = stateWith({ kind: 'sprinter', phase: 'answering', activeTeamId: 't1', reboundTeamId: null })
    expect(authorizeAction(sprint, { type: 'SPRINTER_ANSWER', renderedIndex: 0 }, { playerId: 'p2' }).ok).toBe(false)
    expect(authorizeAction(sprint, { type: 'SPRINTER_REBOUND_BUZZ', teamId: 't1' }, { playerId: 'p2' }).ok).toBe(false)
    expect(authorizeAction(sprint, { type: 'SPRINTER_REBOUND_BUZZ', teamId: 't2' }, { playerId: 'p2' }).ok).toBe(true)
    const rebound = stateWith({ kind: 'sprinter', phase: 'rebound-answer', activeTeamId: 't1', reboundTeamId: 't2' })
    expect(authorizeAction(rebound, { type: 'SPRINTER_REBOUND_ANSWER', renderedIndex: 0 }, { playerId: 'p2' }).ok).toBe(true)
    expect(authorizeAction(rebound, { type: 'SPRINTER_REBOUND_ANSWER', renderedIndex: 0 }, { playerId: 'p1' }).ok).toBe(false)
  })

  it('Profilangaben nur für den eigenen Spieler', () => {
    const lobby = stateWith({ kind: 'flash' })
    const avatar = { colorHex: '#fff', photoDataUrl: null }
    expect(authorizeAction(lobby, { type: 'SET_PLAYER_AVATAR', playerId: 'p1', avatar }, { playerId: 'p1' }).ok).toBe(true)
    expect(authorizeAction(lobby, { type: 'SET_PLAYER_AVATAR', playerId: 'p2', avatar }, { playerId: 'p1' }).ok).toBe(false)
    expect(authorizeAction(lobby, { type: 'SET_PLAYER_NAME', playerId: 'p2', name: 'x' }, { playerId: null }).ok).toBe(true)
  })

  it('Host-Aktionen: Spieler abgelehnt, Host erlaubt (auch wenn er mitspielt)', () => {
    const st = stateWith({ kind: 'flash' })
    expect(authorizeAction(st, { type: 'FLASH_NEXT' }, { playerId: 'p2', role: 'player' }).ok).toBe(false)
    expect(authorizeAction(st, { type: 'FINISH_MODE' }, { playerId: 'p2', role: 'player' }).ok).toBe(false)
    expect(authorizeAction(st, { type: 'FLASH_NEXT' }, { playerId: 'p1', role: 'host' }).ok).toBe(true)
    expect(authorizeAction(st, { type: 'RESTART_MATCH' }, { playerId: 'stage', role: 'host' }).ok).toBe(true)
  })

  it('Team-Wechsel und Entfernen nur für sich selbst, außer Host', () => {
    const st = stateWith({ kind: 'flash' })
    expect(authorizeAction(st, { type: 'MOVE_PLAYER_TO_TEAM', playerId: 'p2', teamId: 't1' }, { playerId: 'p2', role: 'player' }).ok).toBe(true)
    expect(authorizeAction(st, { type: 'MOVE_PLAYER_TO_TEAM', playerId: 'p3', teamId: 't1' }, { playerId: 'p2', role: 'player' }).ok).toBe(false)
    expect(authorizeAction(st, { type: 'REMOVE_PLAYER', playerId: 'p3' }, { playerId: 'p1', role: 'host' }).ok).toBe(true)
  })

  it('Spieler-Aktionen bleiben für Spieler erlaubt', () => {
    const st = stateWith({ kind: 'experts', phase: 'question-shown', activePlayerId: 'p2' })
    expect(authorizeAction(st, { type: 'EXPERTS_SHOW_OPTIONS' }, { playerId: 'p2', role: 'player' }).ok).toBe(true)
    expect(authorizeAction(st, { type: 'SPRINTER_TIME_UP' }, { playerId: 'p2', role: 'player' }).ok).toBe(true)
  })

  describe('Zug-gebundene Aktionen pro Modus', () => {
    const P = (id: string) => ({ playerId: id, role: 'player' as const })
    const H = (id: string | null) => ({ playerId: id, role: 'host' as const })

    it('Themen-Battle: nur das Team am Zug wählt und antwortet', () => {
      const cd = stateWith({ kind: 'category-duel', phase: 'pick-topic', currentTeamIndex: 1 })
      expect(authorizeAction(cd, { type: 'CD_PICK_TOPIC', topic: 'sport' }, P('p2')).ok).toBe(true)
      expect(authorizeAction(cd, { type: 'CD_PICK_TOPIC', topic: 'sport' }, P('p1')).ok).toBe(false)
      expect(authorizeAction(cd, { type: 'CD_SELECT_ANSWER', renderedIndex: 0 }, P('p2')).ok).toBe(true)
      expect(authorizeAction(cd, { type: 'CD_SELECT_ANSWER', renderedIndex: 0 }, P('p3')).ok).toBe(false)
      // Mitspielender Host aus einem anderen Team darf nicht für das Team am Zug antworten.
      expect(authorizeAction(cd, { type: 'CD_SELECT_ANSWER', renderedIndex: 0 }, H('p1')).ok).toBe(false)
      // Bühne (kein Roster-Eintrag) bleibt frei.
      expect(authorizeAction(cd, { type: 'CD_SELECT_ANSWER', renderedIndex: 0 }, H('stage')).ok).toBe(true)
    })

    it('Themen-Battle (Welle 2): Bestätigen = Team am Zug oder Host, Steal nur andere Teams', () => {
      const cd = stateWith({ kind: 'category-duel', phase: 'pick-topic', currentTeamIndex: 1, pendingTopic: 'sport' })
      expect(authorizeAction(cd, { type: 'CD_CONFIRM_TOPIC' }, P('p2')).ok).toBe(true)
      expect(authorizeAction(cd, { type: 'CD_CONFIRM_TOPIC' }, P('p1')).ok).toBe(false)
      expect(authorizeAction(cd, { type: 'CD_CONFIRM_TOPIC' }, H('p1')).ok).toBe(true)
      const steal = stateWith({ kind: 'category-duel', phase: 'steal', currentTeamIndex: 1 })
      expect(authorizeAction(steal, { type: 'CD_STEAL_ANSWER', teamId: 't1', renderedIndex: 0 }, P('p1')).ok).toBe(true)
      expect(authorizeAction(steal, { type: 'CD_STEAL_ANSWER', teamId: 't2', renderedIndex: 0 }, P('p2')).ok).toBe(false)
      expect(authorizeAction(steal, { type: 'CD_STEAL_ANSWER', teamId: 't3', renderedIndex: 0 }, P('p1')).ok).toBe(false)
      expect(authorizeAction(steal, { type: 'CD_STEAL_PASS' }, P('p1')).ok).toBe(false)
    })

    it('Punktejagd (Welle 2): Steal-Buzz für jedes andere Team, Antwort nur vom Stehler', () => {
      const st = stateWith({ kind: 'category-board', phase: 'steal-answer', buzzingTeamId: 't1', stealTeamId: 't3' })
      expect(answeringTeamId(st)).toBe('t3')
      expect(authorizeAction(st, { type: 'BOARD_ANSWER', renderedIndex: 0 }, P('p3')).ok).toBe(true)
      expect(authorizeAction(st, { type: 'BOARD_ANSWER', renderedIndex: 0 }, P('p2')).ok).toBe(false)
      expect(authorizeAction(st, { type: 'BOARD_STEAL_PASS' }, P('p2')).ok).toBe(false)
    })

    it('Alles oder Nichts: sichern/weiterspielen nur fürs eigene Team', () => {
      const st = stateWith({ kind: 'points-ladder', phase: 'revealed' })
      expect(authorizeAction(st, { type: 'LADDER_DECIDE', teamId: 't1', choice: 'bank' }, P('p1')).ok).toBe(true)
      expect(authorizeAction(st, { type: 'LADDER_DECIDE', teamId: 't2', choice: 'bank' }, P('p1')).ok).toBe(false)
    })

    it('Punktejagd: Zelle wählt nur das Picker-Team (oder der Host)', () => {
      const board = stateWith({ kind: 'category-board', phase: 'pick-cell', cellPickerTeamId: 't1' })
      const pick = { type: 'BOARD_PICK_CELL' as const, topic: 'sport' as const, valueIndex: 0 }
      expect(authorizeAction(board, pick, P('p1')).ok).toBe(true)
      expect(authorizeAction(board, pick, P('p2')).ok).toBe(false)
      expect(authorizeAction(board, pick, H('p3')).ok).toBe(true)
    })

    it('Duell: Vertreter nur fürs eigene Team (oder der Host)', () => {
      const duel = stateWith({ kind: 'duel-1v1', phase: 'setup-duel', duelingTeamIds: ['t1', 't2'] })
      expect(authorizeAction(duel, { type: 'DUEL_SET_PLAYER', teamId: 't1', playerId: 'p1' }, P('p1')).ok).toBe(true)
      expect(authorizeAction(duel, { type: 'DUEL_SET_PLAYER', teamId: 't2', playerId: 'p2' }, P('p1')).ok).toBe(false)
      expect(authorizeAction(duel, { type: 'DUEL_SET_PLAYER', teamId: 't2', playerId: 'p2' }, H('p1')).ok).toBe(true)
    })

    it('Elimination: nur der aktive Spieler antwortet — auch nicht der Host', () => {
      const elim = stateWith({ kind: 'elimination', phase: 'answering', activePlayerId: 'p1' })
      expect(authorizeAction(elim, { type: 'ELIM_ANSWER', renderedIndex: 0 }, P('p1')).ok).toBe(true)
      expect(authorizeAction(elim, { type: 'ELIM_ANSWER', renderedIndex: 0 }, P('p2')).ok).toBe(false)
      expect(authorizeAction(elim, { type: 'ELIM_ANSWER', renderedIndex: 0 }, H('p3')).ok).toBe(false)
    })

    it('Fachrunde: Fach nur für sich, Aufdecken/Timeout nur der Aktive, Bewerten nur der Host', () => {
      const setup = stateWith({ kind: 'experts', phase: 'setup-experts', activePlayerId: null })
      expect(authorizeAction(setup, { type: 'EXPERTS_SET_EXPERTISE', playerId: 'p1', topic: 'sport' }, P('p1')).ok).toBe(true)
      expect(authorizeAction(setup, { type: 'EXPERTS_SET_EXPERTISE', playerId: 'p2', topic: 'sport' }, P('p1')).ok).toBe(false)
      expect(authorizeAction(setup, { type: 'EXPERTS_SET_EXPERTISE', playerId: 'p2', topic: 'sport' }, H('p1')).ok).toBe(true)
      expect(authorizeAction(setup, { type: 'EXPERTS_START_ROUND' }, P('p1')).ok).toBe(false)
      expect(authorizeAction(setup, { type: 'EXPERTS_START_ROUND' }, H('p1')).ok).toBe(true)
      const shown = stateWith({ kind: 'experts', phase: 'question-shown', activePlayerId: 'p2' })
      expect(authorizeAction(shown, { type: 'EXPERTS_SHOW_OPTIONS' }, P('p1')).ok).toBe(false)
      expect(authorizeAction(shown, { type: 'EXPERTS_SHOW_OPTIONS' }, H('p1')).ok).toBe(true)
      const primary = stateWith({ kind: 'experts', phase: 'primary', activePlayerId: 'p2' })
      expect(authorizeAction(primary, { type: 'EXPERTS_MARK_PRIMARY', outcome: 'timeout' }, P('p2')).ok).toBe(true)
      expect(authorizeAction(primary, { type: 'EXPERTS_MARK_PRIMARY', outcome: 'timeout' }, P('p1')).ok).toBe(false)
      expect(authorizeAction(primary, { type: 'EXPERTS_MARK_PRIMARY', outcome: 'correct' }, P('p2')).ok).toBe(false)
      // Welle 4: mitspielender Host bewertet die Fachrunde nicht (Steal offen für alle), Host ohne Team schon.
      expect(authorizeAction(primary, { type: 'EXPERTS_MARK_PRIMARY', outcome: 'correct' }, H('p1')).ok).toBe(false)
      expect(authorizeAction(primary, { type: 'EXPERTS_MARK_PRIMARY', outcome: 'correct' }, H(null)).ok).toBe(true)
    })

    it('Heimspiel: mündliche Bewertung nur durch den Host', () => {
      const spot = stateWith({ kind: 'player-spotlight', phase: 'primary', activePlayerId: 'p1' })
      expect(authorizeAction(spot, { type: 'SPOTLIGHT_MARK_PRIMARY', outcome: 'correct' }, P('p1')).ok).toBe(false)
      // Welle 4: t2 darf gleich stehlen → p2 bewertet nicht; t3 ist unbeteiligt.
      expect(authorizeAction(spot, { type: 'SPOTLIGHT_MARK_PRIMARY', outcome: 'correct' }, H('p2')).ok).toBe(false)
      expect(authorizeAction(spot, { type: 'SPOTLIGHT_MARK_PRIMARY', outcome: 'correct' }, H('p3')).ok).toBe(true)
    })

    it('Klick!: Hinweise deckt nur der Host auf', () => {
      const ac = stateWith({ kind: 'around-corner', phase: 'guessing' })
      expect(authorizeAction(ac, { type: 'AC_REVEAL_HINT' }, P('p1')).ok).toBe(false)
      expect(authorizeAction(ac, { type: 'AC_REVEAL_HINT' }, H('p1')).ok).toBe(true)
    })

    it('Sprinter: Zeit-Ende und Rebound-Pass nur Sprint-Team oder Host', () => {
      const sprint = stateWith({ kind: 'sprinter', phase: 'answering', activeTeamId: 't1', reboundTeamId: null })
      expect(authorizeAction(sprint, { type: 'SPRINTER_TIME_UP' }, P('p1')).ok).toBe(true)
      expect(authorizeAction(sprint, { type: 'SPRINTER_TIME_UP' }, P('p2')).ok).toBe(false)
      expect(authorizeAction(sprint, { type: 'SPRINTER_TIME_UP' }, H('p2')).ok).toBe(true)
      const rebound = stateWith({ kind: 'sprinter', phase: 'rebound-buzz', activeTeamId: 't1', reboundTeamId: null })
      expect(authorizeAction(rebound, { type: 'SPRINTER_REBOUND_PASS' }, P('p2')).ok).toBe(false)
      expect(authorizeAction(rebound, { type: 'SPRINTER_REBOUND_PASS' }, P('p1')).ok).toBe(true)
    })

    it('Summ-Duell: Steal-Vergabe nur Host, Bewertung Summer oder Host', () => {
      const hum = stateWith({ kind: 'hum-duel', phase: 'humming', hummerId: 'p1', activeTeamId: 't1' })
      expect(authorizeAction(hum, { type: 'HUM_GUESSED' }, P('p1')).ok).toBe(true)
      expect(authorizeAction(hum, { type: 'HUM_GUESSED' }, P('p2')).ok).toBe(false)
      expect(authorizeAction(hum, { type: 'HUM_STEAL', teamId: 't2' }, P('p2')).ok).toBe(false)
    })

    it('Parallel-Modi (Bild, Geo, Jahr): nur fürs eigene Team', () => {
      const st = stateWith({ kind: 'geoguess', phase: 'answering' })
      expect(authorizeAction(st, { type: 'GEO_SET_PIN', teamId: 't2', lat: 1, lon: 1 }, P('p1')).ok).toBe(false)
      expect(authorizeAction(st, { type: 'PICTURE_SET_ANSWER', teamId: 't1', renderedIndex: 1 }, P('p1')).ok).toBe(true)
      expect(authorizeAction(st, { type: 'YEAR_SET_GUESS', teamId: 't3', year: 1990 }, P('p1')).ok).toBe(false)
    })

    it('Spieler dürfen keine Spieler hinzufügen', () => {
      const st = stateWith({ kind: 'flash' })
      expect(authorizeAction(st, { type: 'ADD_PLAYER', teamId: 't1', playerName: 'Fake' }, P('p1')).ok).toBe(false)
    })
  })
})

describe('authorizeAction — mitspielender Host bewertet (Welle 4)', () => {
  const host = (playerId: string | null, judgeDevicePresent = false) => ({ playerId, role: 'host' as const, judgeDevicePresent })
  const ok = (st: GameState, action: Parameters<typeof authorizeAction>[1], actor: Parameters<typeof authorizeAction>[2]) =>
    authorizeAction(st, action, actor).ok

  it('Heimspiel: Host aus unbeteiligtem Team bewertet, aus beteiligtem Team nicht', () => {
    // p1 (t1) antwortet, Steal ginge an t2 → nur t3 ist unbeteiligt.
    const st = stateWith({ kind: 'player-spotlight', phase: 'primary', activePlayerId: 'p1' })
    const mark = { type: 'SPOTLIGHT_MARK_PRIMARY', outcome: 'correct' } as const
    expect(ok(st, mark, host('p3'))).toBe(true)
    expect(ok(st, mark, host('p1'))).toBe(false)
    expect(ok(st, mark, host('p2'))).toBe(false)
    const refused = authorizeAction(st, mark, host('p1'))
    expect(refused.ok === false && refused.reason).toMatch(/Du spielst mit/)
    // Schiedsrichter-Gerät verbunden → es bewertet, nicht der mitspielende Host.
    expect(ok(st, mark, host('p3', true))).toBe(false)
    expect(ok(st, mark, host(null, true))).toBe(true)
    // Host ohne Team (Bühne, Fernbedienung) bewertet wie bisher.
    expect(ok(st, mark, host(null))).toBe(true)
    // Normale Spieler nie.
    expect(ok(st, mark, { playerId: 'p3', role: 'player' })).toBe(false)
  })

  it('Fachrunde: Richtig/Falsch nie vom mitspielenden Host, Timeout schon', () => {
    const st = stateWith({ kind: 'experts', phase: 'primary', activePlayerId: 'p1' })
    expect(ok(st, { type: 'EXPERTS_MARK_PRIMARY', outcome: 'correct' }, host('p3'))).toBe(false)
    expect(ok(st, { type: 'EXPERTS_MARK_PRIMARY', outcome: 'timeout' }, host('p3'))).toBe(true)
    expect(ok(st, { type: 'EXPERTS_MARK_PRIMARY', outcome: 'wrong' }, host(null, true))).toBe(true)
  })

  it('Summ-Duell: wer summt, bewertet (auch den Steal); der mitspielende Host nur fair', () => {
    const hum = stateWith({ kind: 'hum-duel', phase: 'humming', activeTeamId: 't1', hummerId: 'p1' })
    expect(ok(hum, { type: 'HUM_GUESSED' }, host('p2'))).toBe(false)
    expect(ok(hum, { type: 'HUM_FAIL' }, host('p3'))).toBe(false)
    expect(ok(hum, { type: 'HUM_GUESSED' }, { playerId: 'p1', role: 'player' })).toBe(true)
    expect(ok(hum, { type: 'HUM_GUESSED' }, host('p1'))).toBe(true) // Host summt selbst
    const steal = stateWith({ kind: 'hum-duel', phase: 'steal', activeTeamId: 't1', hummerId: 'p1' })
    expect(ok(steal, { type: 'HUM_STEAL', teamId: 't2' }, { playerId: 'p1', role: 'player' })).toBe(true)
    expect(ok(steal, { type: 'HUM_STEAL', teamId: 't2' }, { playerId: 'p2', role: 'player' })).toBe(false)
    expect(ok(steal, { type: 'HUM_STEAL', teamId: 't2' }, host('p2'))).toBe(false) // stiehlt selbst mit
    expect(ok(steal, { type: 'HUM_STEAL', teamId: null }, host(null))).toBe(true)
  })

  it('Show-Steuerung bleibt dem mitspielenden Host erlaubt (Klick!, Weiter, Auflösen)', () => {
    const ac = stateWith({ kind: 'around-corner', phase: 'guessing' })
    expect(ok(ac, { type: 'AC_REVEAL_HINT' }, host('p1'))).toBe(true)
    expect(ok(ac, { type: 'AC_REVEAL_SOLUTION' }, host('p1'))).toBe(true)
    expect(ok(stateWith({ kind: 'flash' }), { type: 'FLASH_REVEAL' }, host('p1', true))).toBe(true)
  })
})
