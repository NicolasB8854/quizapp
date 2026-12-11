/**
 * Sticky Host-Steuerleiste oben im Content während `phase='playing'`.
 *
 * Der Host, der auf seinem Handy mitspielt, muss oft zwischen „Antwort geben"
 * und „Weiter / Auflösen" wechseln. Damit er nicht jedes Mal zum Ende des
 * Modus-Panels scrollen muss, blenden wir die aktuell wichtigste Show-
 * Runner-Aktion kontextabhängig oben in eine schmale Bar ein.
 *
 * Zeigen nur eine Aktion (die vom Modus + Phase logisch die „next big move" ist);
 * modus-spezifische Sonderaktionen (Fach wählen, Zell-Pick, Vertreter etc.)
 * bleiben in den Modus-Views.
 */

import type { GameAction, GameState } from '@quizapp/shared'
import { Button } from '@/components/Button'
import { cn } from '@/lib/classnames'
import { countMissing, revealLabel } from '@/lib/reveal'

interface Props {
  state: GameState
  canDispatch: boolean
  send: (action: GameAction) => void
  /**
   * `true` = alle Modi (Fernbedienung, Bühnen-Dock). Ohne: nur die Modi, deren
   * Ansicht die Aktion nicht schon selbst als großen Knopf zeigt (mitspielender Host).
   */
  complete?: boolean
  /** Kurzer Hinweis unter der Leiste, z. B. für den mitspielenden Host. */
  hint?: string
}

/** Modi, deren eigene Ansicht Auflösen/Weiter bereits groß anbietet. */
const VIEW_OWNS_ACTION = new Set<string>(['blindguess', 'geoguess', 'song-year', 'hum-duel'])

/** Aktion für die Leiste; `null`, wenn die Modus-Ansicht sie schon zeigt. */
export function resolveBarAction(state: GameState, complete: boolean): HostAction | null {
  const live = state.live
  if (!complete && live && (VIEW_OWNS_ACTION.has(live.kind) || (live.kind === 'around-corner' && live.phase === 'guessing'))) {
    return null
  }
  return resolveHostAction(state)
}

export interface HostAction {
  label: string
  action: GameAction
  tone: 'primary' | 'secondary'
}

/**
 * Bestimmt die aktuell wichtigste Meta-Aktion für den Host anhand des Live-
 * States. Gibt `null` zurück, wenn gerade auf Player-Input gewartet wird
 * und der Host nichts zu tun hat.
 */
export function resolveHostAction(state: GameState): HostAction | null {
  const live = state.live
  if (!live) return null
  const teamIds = state.round?.teams.map((t) => t.id) ?? Object.keys('teamAnswers' in live ? live.teamAnswers : {})

  switch (live.kind) {
    case 'flash': {
      const missing = countMissing(teamIds, live.teamAnswers)
      if (live.phase === 'answering') {
        return {
          label: revealLabel(missing),
          action: { type: 'FLASH_REVEAL' },
          tone: missing === 0 ? 'primary' : 'secondary',
        }
      }
      if (live.phase === 'revealed') {
        const done = live.currentIndex + 1 >= live.totalStatements
        return { label: done ? 'Blitzrunde beenden' : 'Nächste Behauptung', action: { type: 'FLASH_NEXT' }, tone: 'primary' }
      }
      return null
    }

    case 'category-duel': {
      if (live.phase === 'pick-topic' && live.pendingTopic) {
        return { label: 'Wahl bestätigen', action: { type: 'CD_CONFIRM_TOPIC' }, tone: 'secondary' }
      }
      if (live.phase === 'steal') {
        return { label: 'Kein Steal — auflösen', action: { type: 'CD_STEAL_PASS' }, tone: 'secondary' }
      }
      if (live.phase === 'revealed') {
        return { label: 'Nächster Zug', action: { type: 'CD_NEXT_TURN' }, tone: 'primary' }
      }
      return null
    }

    case 'points-ladder': {
      const missing = countMissing(teamIds, live.teamAnswers)
      if (live.phase === 'answering') {
        return {
          label: revealLabel(missing),
          action: { type: 'LADDER_REVEAL' },
          tone: missing === 0 ? 'primary' : 'secondary',
        }
      }
      if (live.phase === 'revealed') {
        const nobodyLeft = live.status ? !Object.values(live.status).some((st) => st === 'playing') : false
        const done = live.currentIndex + 1 >= live.totalQuestions || nobodyLeft
        return {
          label: done ? 'Modus beenden' : 'Nächste Stufe (wer nicht entscheidet, sichert)',
          action: { type: 'LADDER_NEXT' },
          tone: 'primary',
        }
      }
      return null
    }

    case 'sprinter': {
      if (live.phase === 'between-teams') {
        return {
          label: 'Nächstes Team starten',
          action: { type: 'SPRINTER_START_NEXT_TEAM' },
          tone: 'primary',
        }
      }
      return null
    }

    case 'elimination': {
      if (live.phase === 'revealed') {
        return { label: 'Nächstes Team', action: { type: 'ELIM_NEXT' }, tone: 'primary' }
      }
      return null
    }

    case 'category-board': {
      if (live.phase === 'steal-buzz') {
        return { label: 'Kein Steal — auflösen', action: { type: 'BOARD_STEAL_PASS' }, tone: 'secondary' }
      }
      if (live.phase === 'revealed') {
        return { label: 'Nächste Zelle', action: { type: 'BOARD_NEXT' }, tone: 'primary' }
      }
      return null
    }

    case 'duel-1v1': {
      if (live.phase === 'revealed') {
        return { label: 'Nächstes Duell', action: { type: 'DUEL_NEXT' }, tone: 'primary' }
      }
      return null
    }

    case 'experts': {
      if (live.phase === 'revealed') {
        return { label: 'Nächster Experte', action: { type: 'EXPERTS_NEXT' }, tone: 'primary' }
      }
      return null
    }

    case 'player-spotlight': {
      if (live.phase === 'revealed') {
        return { label: 'Nächster Spieler', action: { type: 'SPOTLIGHT_NEXT' }, tone: 'primary' }
      }
      return null
    }

    case 'around-corner': {
      if (live.phase === 'guessing') {
        return { label: 'Auflösen', action: { type: 'AC_REVEAL_SOLUTION' }, tone: 'secondary' }
      }
      if (live.phase === 'revealed') {
        const done = live.currentIndex + 1 >= live.totalRiddles
        return {
          label: done ? 'Klick! beenden' : 'Nächstes Rätsel',
          action: { type: 'AC_NEXT' },
          tone: 'primary',
        }
      }
      return null
    }

    case 'blindguess': {
      const missing = countMissing(teamIds, live.teamAnswers)
      if (live.phase === 'answering') {
        return { label: revealLabel(missing), action: { type: 'PICTURE_REVEAL' }, tone: missing === 0 ? 'primary' : 'secondary' }
      }
      if (live.phase === 'revealed') {
        const done = live.currentIndex + 1 >= live.totalQuestions
        return { label: done ? 'Modus beenden' : 'Nächstes Bild', action: { type: 'PICTURE_NEXT' }, tone: 'primary' }
      }
      return null
    }

    case 'geoguess': {
      const missing = countMissing(teamIds, live.pins)
      if (live.phase === 'answering') {
        return { label: revealLabel(missing), action: { type: 'GEO_REVEAL' }, tone: missing === 0 ? 'primary' : 'secondary' }
      }
      if (live.phase === 'revealed') {
        const done = live.currentIndex + 1 >= live.totalRounds
        return { label: done ? 'Modus beenden' : live.variants ? 'Nächste Frage' : 'Nächster Ort', action: { type: 'GEO_NEXT' }, tone: 'primary' }
      }
      return null
    }

    case 'song-year': {
      const missing = countMissing(teamIds, live.guesses)
      if (live.phase === 'answering') {
        return { label: revealLabel(missing), action: { type: 'YEAR_REVEAL' }, tone: missing === 0 ? 'primary' : 'secondary' }
      }
      if (live.phase === 'revealed') {
        const done = live.currentIndex + 1 >= live.totalRounds
        return { label: done ? 'Modus beenden' : 'Nächster Song', action: { type: 'YEAR_NEXT' }, tone: 'primary' }
      }
      return null
    }

    case 'hum-duel': {
      if (live.phase === 'revealed') {
        const done = live.currentIndex + 1 >= live.totalTurns
        return { label: done ? 'Modus beenden' : 'Nächster Song', action: { type: 'HUM_NEXT' }, tone: 'primary' }
      }
      return null
    }

    default:
      return null
  }
}

export function HostActionBar({ hint, ...props }: Props) {
  if (!hint) return <HostActionBarInner {...props} />
  return (
    <div className="space-y-1.5">
      <HostActionBarInner {...props} />
      <p data-testid="host-player-hint" className="px-1 text-center text-xs text-amber-100/90">
        <span aria-hidden>🙈</span> {hint}
      </p>
    </div>
  )
}

function HostActionBarInner({ state, canDispatch, send, complete = false }: Omit<Props, 'hint'>) {
  const action = resolveBarAction(state, complete)
  if (!action) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex items-center gap-2 rounded-xl border border-brand-purple/30 bg-brand-purple/[0.06] px-4 py-2.5 text-xs text-brand-purple-soft"
      >
        <span aria-hidden>🎬</span>
        <span>Host-Steuerung — warte auf die Spieler:innen</span>
      </div>
    )
  }
  return (
    <div
      className={cn(
        'flex items-center gap-3 rounded-xl border px-3 py-2',
        action.tone === 'primary'
          ? 'border-brand-purple/50 bg-brand-purple/10'
          : 'border-white/15 bg-white/[0.03]',
      )}
    >
      <span aria-hidden className="text-lg">
        🎬
      </span>
      <span className="text-xs uppercase tracking-[0.28em] text-brand-purple-soft">
        Host
      </span>
      <Button
        size="md"
        variant={action.tone}
        onClick={() => send(action.action)}
        disabled={!canDispatch}
        className="ml-auto"
      >
        {action.label}
      </Button>
    </div>
  )
}
