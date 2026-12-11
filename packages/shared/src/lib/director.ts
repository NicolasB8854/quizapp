/**
 * Quiz Director (Businessplan-USP): stellt einen Spieleabend zusammen.
 *
 * Dramaturgie statt Zufall:
 *   1. Opener — locker, alle zusammen (Klick! oder Blitzrunde)
 *   2. Hauptteil — abwechselnde Mechaniken (nie zwei Buzzer-Modi oder zwei
 *      Musik-Modi direkt hintereinander, höchstens ein Karten-Modus)
 *   3. Finale — Alles oder Nichts mit „Sichern oder weiterspielen"
 * Die Gruppe fließt ein: Fachrunde ab 2 Spielern; Duell 1:1 erst ab 2 Spielern
 * pro Team; bei 3–4 Teams keine Modi, die von der Teamgröße abhängen.
 * Die Minuten sind realistische Schätzungen pro Teamzahl (`modeMinutes`).
 */
import { MODES_BY_ID, minutesForModes, modeMinutes } from '../data/modes'
import type { GameModeId } from '../types/round'

export interface DirectorInput {
  /** Gewünschte Länge des Abends in Minuten. */
  minutes: number
  playerCount: number
  teamCount: number
  /** Spieler mit mindestens einem gepflegten Interesse. */
  playersWithInterests: number
  /** Zufallsquelle (für Tests deterministisch). */
  random?: () => number
}

type Mechanic = 'calm' | 'turns' | 'buzzer' | 'speed' | 'stakes' | 'personal' | 'map' | 'music'

const MECHANIC: Partial<Record<GameModeId, Mechanic>> = {
  'around-corner': 'calm',
  flash: 'speed',
  'category-duel': 'turns',
  'category-board': 'buzzer',
  'duel-1v1': 'buzzer',
  sprinter: 'speed',
  experts: 'personal',
  elimination: 'stakes',
  'points-ladder': 'stakes',
  blindguess: 'speed',
  'world-map': 'map',
  'geo-hints': 'map',
  'hum-duel': 'music',
  'song-year': 'music',
}

/** Realistische Gesamtdauer (Standard: 2 Teams). */
export function minutesOf(modes: readonly GameModeId[], teamCount = 2): number {
  return minutesForModes(modes, teamCount)
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const a = [...items]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

export function directEvening(input: DirectorInput): GameModeId[] {
  const random = input.random ?? Math.random
  const target = Math.max(15, input.minutes)
  const teams = input.teamCount
  const available = new Set<GameModeId>(
    (Object.keys(MECHANIC) as GameModeId[]).filter((id) => MODES_BY_ID[id]?.status === 'ready'),
  )
  if (input.playerCount < 2) available.delete('experts')
  if (input.playerCount < teams * 2) available.delete('duel-1v1')
  // Bei 3–4 Teams sind teamgrößenabhängige Modi unfair bzw. lang (Review §4).
  if (teams >= 3) {
    available.delete('duel-1v1')
    available.delete('elimination')
  }

  // 1. Opener: bei kurzen Abenden die schnelle Blitzrunde, sonst das Warm-up.
  const opener: GameModeId = target >= 45 && available.has('around-corner') ? 'around-corner' : 'flash'
  // 3. Finale: immer die Leiter mit Sichern-Mechanik.
  const finale: GameModeId = 'points-ladder'
  available.delete(opener)
  available.delete(finale)
  available.delete('elimination') // kein Hauptteil-Modus mehr, nur noch manuell wählbar

  const plan: GameModeId[] = [opener]
  let budget = target - minutesOf([opener, finale], teams)

  // 2. Hauptteil: persönliche Modi zuerst einplanen (das ist der USP), dann Vielfalt.
  const preferred = shuffled(
    [...available].filter((id) => MECHANIC[id] === 'personal'),
    random,
  )
  const rest = shuffled(
    [...available].filter((id) => MECHANIC[id] !== 'personal'),
    random,
  )
  let maps = 0
  for (const id of [...preferred.slice(0, 1), ...rest, ...preferred.slice(1)]) {
    const mins = modeMinutes(id, teams)
    if (mins > budget + 4) continue
    const prev = plan[plan.length - 1]
    if (MECHANIC[prev] === MECHANIC[id] && (MECHANIC[id] === 'buzzer' || MECHANIC[id] === 'music')) continue
    if (MECHANIC[id] === 'map' && maps >= 1) continue
    if (MECHANIC[id] === 'map') maps++
    plan.push(id)
    budget -= mins
    if (budget <= 2) break
  }
  plan.push(finale)
  return plan
}
