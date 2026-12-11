/**
 * Rückfrage vor dem Verlassen eines laufenden Spiels. Der „Verlassen"-Knopf
 * sitzt oben links, genau da, wo der Daumen „zurück" sucht — ein Fehltipp darf
 * niemanden aus dem Abend werfen.
 */
import { useEffect } from 'react'
import { Button } from '@/components/Button'

interface Props {
  roomCode: string
  onStay: () => void
  onLeave: () => void
}

export function LeaveRoomDialog({ roomCode, onStay, onLeave }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onStay()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onStay])

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/60 p-4 backdrop-blur-sm sm:items-center"
      onClick={onStay}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="leave-room-title"
        aria-describedby="leave-room-desc"
        className="w-full max-w-sm space-y-4 rounded-card border border-white/15 bg-navy-800 p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div>
          <h2 id="leave-room-title" className="font-display text-xl font-bold text-white">
            Spiel wirklich verlassen?
          </h2>
          <p id="leave-room-desc" className="mt-1 text-sm text-ink-muted">
            Das Spiel läuft weiter. Mit dem Code <span className="font-mono font-bold text-white">{roomCode}</span>{' '}
            kannst du jederzeit wieder beitreten.
          </p>
        </div>
        <div className="grid gap-2">
          <Button autoFocus variant="primary" size="lg" onClick={onStay}>
            Weiterspielen
          </Button>
          <Button variant="secondary" size="lg" onClick={onLeave}>
            Verlassen
          </Button>
        </div>
      </div>
    </div>
  )
}
