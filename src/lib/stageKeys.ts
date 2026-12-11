/**
 * Tastatur am TV/Beamer (Bühnen-Gerät): Der Host steuert die Show, ohne dass
 * Bedien-Knöpfe im Publikumsbild stehen.
 *
 *   Leertaste / Enter / → / ↓  = wichtigste Host-Aktion (Auflösen bzw. Weiter)
 *   F                          = Vollbild an/aus
 *   H                          = Host-Steuerung kurz einblenden / ausblenden
 */

export type StageKeyCommand = 'primary' | 'fullscreen' | 'controls'

export interface StageKeyInput {
  key: string
  /** Tag des fokussierten Elements (z. B. 'BUTTON', 'INPUT'). */
  targetTag?: string | null
  targetEditable?: boolean
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
}

const TYPING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT'])

export function stageKeyCommand(e: StageKeyInput): StageKeyCommand | null {
  if (e.altKey || e.ctrlKey || e.metaKey) return null
  const tag = (e.targetTag ?? '').toUpperCase()
  // Beim Tippen in Feldern nie die Show steuern.
  if (TYPING_TAGS.has(tag) || e.targetEditable) return null
  switch (e.key) {
    case ' ':
    case 'Spacebar':
    case 'Enter':
      // Ein fokussierter Knopf löst mit Leertaste/Enter schon selbst aus —
      // nicht doppelt schalten.
      if (tag === 'BUTTON' || tag === 'A') return null
      return 'primary'
    case 'ArrowRight':
    case 'ArrowDown':
    case 'PageDown':
      return 'primary'
    case 'f':
    case 'F':
      return 'fullscreen'
    case 'h':
    case 'H':
      return 'controls'
    default:
      return null
  }
}

interface FullscreenDoc {
  fullscreenElement?: Element | null
  webkitFullscreenElement?: Element | null
  exitFullscreen?: () => Promise<void>
  webkitExitFullscreen?: () => void
}
interface FullscreenEl {
  requestFullscreen?: () => Promise<void>
  webkitRequestFullscreen?: () => void
}

/** Ob der Browser Vollbild per API kann (Safari iOS z. B. nicht). */
export function canFullscreen(): boolean {
  if (typeof document === 'undefined') return false
  const el = document.documentElement as unknown as FullscreenEl
  return typeof el.requestFullscreen === 'function' || typeof el.webkitRequestFullscreen === 'function'
}

export function isFullscreen(): boolean {
  if (typeof document === 'undefined') return false
  const d = document as unknown as FullscreenDoc
  return !!(d.fullscreenElement ?? d.webkitFullscreenElement)
}

/** Vollbild umschalten. `false`, wenn die API fehlt (dann F11 / Browser-Menü). */
export async function toggleFullscreen(): Promise<boolean> {
  const d = document as unknown as FullscreenDoc
  const el = document.documentElement as unknown as FullscreenEl
  try {
    if (isFullscreen()) {
      if (d.exitFullscreen) await d.exitFullscreen()
      else d.webkitExitFullscreen?.()
      return true
    }
    if (el.requestFullscreen) {
      await el.requestFullscreen()
      return true
    }
    if (el.webkitRequestFullscreen) {
      el.webkitRequestFullscreen()
      return true
    }
  } catch {
    /* z. B. ohne User-Geste abgelehnt */
  }
  return false
}
