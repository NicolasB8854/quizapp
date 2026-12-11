/**
 * Bühnen-Steuerung am TV: Host-Knöpfe sind fürs Publikum verborgen und
 * erscheinen nur, wenn der Host die Maus bewegt, tippt oder H drückt.
 * Dazu Tastatur-Shortcuts (siehe `stageKeyCommand`) und Vollbild.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { isFullscreen, stageKeyCommand, toggleFullscreen } from '@/lib/stageKeys'

/** So lange bleiben die Host-Knöpfe nach der letzten Bewegung sichtbar. */
export const STAGE_CONTROLS_MS = 4000

export interface StageControls {
  /** Host-Knöpfe gerade eingeblendet. */
  visible: boolean
  fullscreen: boolean
  /** Vollbild-API fehlte beim letzten Versuch (Hinweis „F11"). */
  fullscreenUnsupported: boolean
  toggleFullscreen: () => void
}

export function useStageControls(opts: { enabled: boolean; onPrimary: () => void }): StageControls {
  const [visible, setVisible] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [fullscreen, setFullscreen] = useState(isFullscreen)
  const [unsupported, setUnsupported] = useState(false)
  const timerRef = useRef<number | null>(null)
  const primaryRef = useRef(opts.onPrimary)
  primaryRef.current = opts.onPrimary

  const flash = useCallback(() => {
    setVisible(true)
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => setVisible(false), STAGE_CONTROLS_MS)
  }, [])

  const doToggleFullscreen = useCallback(() => {
    void toggleFullscreen().then((ok) => setUnsupported(!ok))
  }, [])

  useEffect(() => {
    if (!opts.enabled) return
    const onMove = () => flash()
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const cmd = stageKeyCommand({
        key: e.key,
        targetTag: target?.tagName ?? null,
        targetEditable: !!target?.isContentEditable,
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
      })
      if (e.key === 'Tab') flash()
      if (!cmd) return
      e.preventDefault()
      if (cmd === 'primary') primaryRef.current()
      else if (cmd === 'fullscreen') doToggleFullscreen()
      else setPinned((p) => !p)
    }
    const onFs = () => setFullscreen(isFullscreen())
    window.addEventListener('mousemove', onMove)
    window.addEventListener('pointerdown', onMove)
    window.addEventListener('keydown', onKey)
    document.addEventListener('fullscreenchange', onFs)
    document.addEventListener('webkitfullscreenchange', onFs)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('pointerdown', onMove)
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('fullscreenchange', onFs)
      document.removeEventListener('webkitfullscreenchange', onFs)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [opts.enabled, flash, doToggleFullscreen])

  return {
    visible: visible || pinned,
    fullscreen,
    fullscreenUnsupported: unsupported,
    toggleFullscreen: doToggleFullscreen,
  }
}
