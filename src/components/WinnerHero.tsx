/**
 * Sieger-Moment: Krone über dem Gewinner-Team plus Mitglieder.
 * Wird im Single-Device-Scoreboard und im Multi-Device-Endstand genutzt.
 */
import { Crown } from 'lucide-react'
import type { Player, Team } from '@quizapp/shared'
import { getTeamColorHex } from '@quizapp/shared'
import { AvatarBadge } from '@/components/AvatarBadge'
import { cn } from '@/lib/classnames'

/** Team mit den meisten Match-Punkten; null bei Gleichstand an der Spitze. */
export function findMatchWinner(teams: readonly Team[], matchPoints: Record<string, number>): Team | null {
  if (teams.length === 0) return null
  const sorted = [...teams].sort((a, b) => (matchPoints[b.id] ?? 0) - (matchPoints[a.id] ?? 0))
  const top = matchPoints[sorted[0].id] ?? 0
  const second = sorted[1] ? matchPoints[sorted[1].id] ?? 0 : -1
  return top > second ? sorted[0] : null
}

export function WinnerHero({
  winner,
  players,
  subtitle,
  large = false,
  stage = false,
}: {
  winner: Team | null
  players: readonly Player[]
  subtitle?: string
  large?: boolean
  /** TV-Bühne: Teamname ≥ 120 px, große Avatare — lesbar quer durch den Raum. */
  stage?: boolean
}) {
  const hex = winner ? getTeamColorHex(winner.color) : null
  const members = winner ? players.filter((p) => p.teamId === winner.id) : []
  return (
    <div className="text-center">
      <div className="relative mx-auto inline-flex flex-col items-center">
        {winner && (
          <Crown
            aria-hidden
            className={cn(
              'animate-titleIn text-amber-300 drop-shadow-[0_0_18px_rgba(252,211,77,0.75)]',
              stage ? 'h-28 w-28' : large ? 'h-16 w-16 md:h-20 md:w-20' : 'h-12 w-12',
            )}
            fill="currentColor"
          />
        )}
        <div className={cn('mt-2 eyebrow', stage && '!text-2xl', !winner && 'text-ink-muted')}>
          {winner ? 'Sieger des Abends' : 'Unentschieden'}
        </div>
        <h2
          className={cn(
            'mt-2 font-display font-bold uppercase leading-[0.9] tracking-tight',
            stage ? 'text-[clamp(7.5rem,11vw,12rem)]' : large ? 'text-5xl md:text-7xl' : 'text-4xl',
          )}
          style={hex ? { color: hex, textShadow: `0 0 24px ${hex}88` } : undefined}
        >
          {winner ? winner.name : 'Ehrenvolles Remis'}
        </h2>
      </div>
      {members.length > 0 && (
        <div className={cn('flex flex-wrap justify-center', stage ? 'mt-8 gap-8' : 'mt-4 gap-3')}>
          {members.map((p) => (
            <div key={p.id} className="flex flex-col items-center gap-1">
              <div className="relative">
                <Crown
                  aria-hidden
                  className={cn(
                    'absolute left-1/2 -translate-x-1/2 text-amber-300',
                    stage ? '-top-6 h-8 w-8' : '-top-3 h-4 w-4',
                  )}
                  fill="currentColor"
                />
                <AvatarBadge avatar={p.avatar} size={stage ? 'xl' : 'sm'} teamHex={hex ?? undefined} name={p.name} />
              </div>
              <span className={cn('text-white/85', stage ? 'text-3xl font-semibold' : 'text-xs')}>{p.name || 'Namenlos'}</span>
            </div>
          ))}
        </div>
      )}
      {subtitle && <p className={cn('mt-3 text-ink-muted', stage ? 'text-2xl' : 'text-sm')}>{subtitle}</p>}
    </div>
  )
}
