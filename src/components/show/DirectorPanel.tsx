/**
 * Quiz Director im UI: fertigen Abend (Preset) wählen oder Dauer wählen → Abend
 * wird zusammengestellt. Im Setup (noch ohne Spieler) mit Schätzwerten, in der
 * Lobby mit der echten Gruppe. Minuten sind realistisch pro Teamzahl.
 */
import { useState } from 'react'
import { ListChecks, Wand2 } from 'lucide-react'
import {
  directEvening,
  EVENING_PRESETS,
  finaleModeIndex,
  MODES_BY_ID,
  minutesOf,
  presetMinutes,
  type EveningPreset,
  type GameModeId,
} from '@quizapp/shared'
import { Button } from '@/components/Button'
import { track } from '@/lib/insightsApi'
import { cn } from '@/lib/classnames'

const DURATIONS = [30, 45, 60, 90] as const

export function DirectorPanel({
  playerCount,
  teamCount,
  playersWithInterests,
  disabled,
  onApply,
  hint,
}: {
  playerCount: number
  teamCount: number
  playersWithInterests: number
  disabled?: boolean
  onApply: (modes: GameModeId[]) => void
  hint?: string
}) {
  const [minutes, setMinutes] = useState<(typeof DURATIONS)[number]>(60)
  const [preview, setPreview] = useState<GameModeId[] | null>(null)
  const [presetId, setPresetId] = useState<string | null>(null)

  const compose = () => {
    const plan = directEvening({ minutes, playerCount, teamCount, playersWithInterests })
    setPreview(plan)
    setPresetId(null)
    onApply(plan)
    track('director_used')
  }

  const applyPreset = (preset: EveningPreset) => {
    setPreview(preset.modes)
    setPresetId(preset.id)
    onApply(preset.modes)
    track('director_used')
  }

  return (
    <div className="space-y-3 rounded-2xl border-2 border-brand-purple/50 bg-brand-purple/10 p-4 shadow-[0_0_28px_-10px_rgba(139,61,255,0.8)]">
      <div className="flex items-center gap-2">
        <Wand2 className="h-5 w-5 text-brand-purple-soft" aria-hidden />
        <div>
          <div className="font-display text-base font-bold text-white">Quiz Director</div>
          <div className="text-xs text-ink-muted">{hint ?? 'Wir stellen euren Abend zusammen — mit Warm-up und Finale.'}</div>
        </div>
      </div>
      <div className="space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.18em] text-ink-muted">
          <ListChecks className="h-3.5 w-3.5" aria-hidden /> Fertige Abende
        </div>
        <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Fertiger Abend">
          {EVENING_PRESETS.map((preset) => {
            const fits = teamCount >= preset.minTeams && teamCount <= preset.maxTeams
            const active = presetId === preset.id
            return (
              <button
                key={preset.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={disabled}
                onClick={() => applyPreset(preset)}
                className={cn(
                  'rounded-xl border-2 p-3 text-left transition-colors disabled:opacity-50',
                  active
                    ? 'border-brand-purple bg-brand-purple/30'
                    : fits
                      ? 'border-white/20 bg-navy-900/60 hover:border-brand-purple-soft'
                      : 'border-white/10 bg-navy-900/40 opacity-75 hover:opacity-100',
                )}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-display text-sm font-bold text-white">{preset.name}</span>
                  <span className="font-mono text-xs text-ink-muted">≈ {presetMinutes(preset, teamCount)} min</span>
                </div>
                <div className={cn('mt-0.5 text-xs', fits ? 'text-brand-cyan-soft' : 'text-ink-muted')}>
                  {preset.teamsLabel}
                  {fits ? ' · passt zu euch' : ''}
                </div>
                <div className="mt-1 text-xs leading-snug text-white/70">{preset.description}</div>
              </button>
            )
          })}
        </div>
      </div>
      <div className="text-xs font-semibold uppercase tracking-[0.18em] text-ink-muted">Oder nach Dauer</div>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Dauer des Abends">
        {DURATIONS.map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={minutes === m}
            onClick={() => setMinutes(m)}
            className={cn(
              'h-10 rounded-full border-2 px-4 text-sm font-semibold transition-colors',
              minutes === m ? 'border-brand-purple bg-brand-purple/30 text-white' : 'border-white/15 text-ink-muted hover:text-white',
            )}
          >
            {m} min
          </button>
        ))}
      </div>
      <Button variant="primary" className="w-full" onClick={compose} disabled={disabled} leading={<Wand2 className="h-4 w-4" />}>
        Abend zusammenstellen
      </Button>
      {preview && (
        <ol className="space-y-1 text-sm">
          {preview.map((id, i) => (
            <li key={id} className="flex items-center gap-2 text-white/85">
              <span className="w-5 text-right font-mono text-xs text-ink-muted">{i + 1}.</span>
              {MODES_BY_ID[id]?.name}
              {i === 0 && <span className="text-xs text-brand-cyan-soft">Warm-up</span>}
              {i === finaleModeIndex(preview) && <span className="text-xs text-amber-200">Finale · Punkte ×2</span>}
            </li>
          ))}
          <li className="pt-1 text-xs text-ink-muted">
            ≈ {minutesOf(preview, teamCount)} Minuten bei {teamCount} Teams · du kannst unten noch anpassen
          </li>
        </ol>
      )}
    </div>
  )
}
