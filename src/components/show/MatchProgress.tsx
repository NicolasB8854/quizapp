/**
 * Schmale Match-Leiste während des Spiels (alle Geräte): Modus X / Y, Match-Stand
 * und der Hinweis auf die Platzierungspunkte bzw. das Finale (×2).
 * Ohne den Hinweis wirkt ein Remis nach 2:1 wie ein Fehler.
 */
import type { GameModeId, GameState } from '@quizapp/shared'
import { finaleModeIndex, getTeamColorHex } from '@quizapp/shared'
import { cn } from '@/lib/classnames'

/** Platzierungspunkte als Text, z. B. „3/2/1/0". */
export function placementLabel(teamCount: number): string {
  return Array.from({ length: teamCount }, (_, i) => teamCount - 1 - i).join('/')
}

export function finaleHint(modeIndex: number, gameModes: readonly GameModeId[], teamCount = 2): string | null {
  const finale = finaleModeIndex(gameModes)
  const top = Math.max(1, teamCount - 1)
  if (finale < 0) return `Platzierung zählt: ${placementLabel(teamCount)} Punkte`
  if (modeIndex === finale) return `Finale: doppelte Punkte (${placementLabel(teamCount).split('/').map((n) => Number(n) * 2).join('/')})`
  return `Platz 1 = ${top} ${top === 1 ? 'Punkt' : 'Punkte'} · Finale (Modus ${finale + 1}) ×2`
}

export function MatchProgress({ state, stage }: { state: GameState; stage: boolean }) {
  const round = state.round
  if (!round || (round.gameModes.length < 2 && !state.tiebreak)) return null
  const total = round.gameModes.length
  const idx = state.currentModeIndex
  const tb = state.tiebreak ?? null
  const isFinale = !tb && finaleModeIndex(round.gameModes) === idx
  const hint = tb
    ? `Stechen — nur ${round.teams.filter((t) => tb.teamIds.includes(t.id)).map((t) => t.name).join(' & ')} spielen, die anderen schauen zu`
    : finaleHint(idx, round.gameModes, round.teams.length)
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border px-3 py-2',
        isFinale || tb ? 'border-amber-300/60 bg-amber-300/10' : 'border-white/10 bg-white/[0.03]',
        stage ? 'text-base' : 'text-xs',
      )}
      role="status"
    >
      <span className="font-semibold uppercase tracking-[0.2em] text-white/60">
        {tb ? `⚔️ Stechen${tb.round > 1 ? ` ${tb.round}` : ''}` : `Modus ${idx + 1} / ${total}`}
      </span>
      <span className="flex flex-wrap items-center gap-2">
        {round.teams.map((t) => (
          <span key={t.id} className="inline-flex items-center gap-1.5 text-white/85">
            <span className="h-2 w-2 rounded-full" style={{ background: getTeamColorHex(t.color) }} />
            {t.name} <span className="font-mono font-bold text-white">{state.matchPoints[t.id] ?? 0}</span>
          </span>
        ))}
      </span>
      {hint && (
        <span className={cn('ml-auto font-semibold', isFinale || tb ? 'text-amber-200' : 'text-white/55')}>
          {isFinale ? '×2 ' : ''}
          {hint}
        </span>
      )}
    </div>
  )
}
