/**
 * Kuratierte Abende (Review Dezember 2026, §4). Quelle: `rounds.json`.
 * Der Host wählt im Setup/in der Lobby ein Preset; die Modi lassen sich danach
 * noch anpassen.
 */
import raw from './rounds.json'
import type { GameModeId } from '../types/round'
import { MODES_BY_ID, minutesForModes } from './modes'

export interface EveningPreset {
  id: string
  name: string
  /** Kurzlabel für die empfohlene Teamzahl, z. B. „2–3 Teams". */
  teamsLabel: string
  minTeams: number
  maxTeams: number
  description: string
  modes: GameModeId[]
}

export const EVENING_PRESETS: readonly EveningPreset[] = (raw as EveningPreset[]).map((p) => ({
  ...p,
  modes: p.modes.filter((id) => MODES_BY_ID[id]?.status === 'ready'),
}))

/** Realistische Länge eines Presets für die gegebene Teamzahl. */
export function presetMinutes(preset: EveningPreset, teamCount: number): number {
  return minutesForModes(preset.modes, teamCount)
}
