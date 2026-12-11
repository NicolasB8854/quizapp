/**
 * `/room` — Einstieg in den Multi-Device-Modus.
 *
 * Zwei Optionen:
 *  1. Neuen Raum eröffnen (Client generiert Room-Code, wird i. d. R. Master
 *     am großen Bildschirm).
 *  2. Bestehenden Raum joinen (Code manuell eingeben, üblicherweise vom
 *     Handy aus als Player).
 *
 * Nach Submit: Redirect zu `/room/:code?name=...&role=...`. Die eigentliche
 * Verbindung baut `RoomLobbyPage` auf.
 *
 * Wenn `VITE_WS_URL` nicht gesetzt ist, zeigt die Seite einen deutlichen
 * Hinweis — der Multi-Device-Modus braucht das deployte Backend.
 */

import { useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { Radio, Users, WifiOff, ArrowRight, ArrowLeft } from 'lucide-react'
import { generateRoomCode } from '@quizapp/shared'
import { ScreenLayout } from '@/components/ScreenLayout'
import { Card } from '@/components/Card'
import { Button } from '@/components/Button'
import { readRoomIdentity } from '@/lib/roomIdentity'
import { readRejoin, rejoinRoomUrl } from '@/lib/rejoin'
import { cn } from '@/lib/classnames'

type Intent = 'create' | 'join'

export default function RoomEntryPage() {
  const navigate = useNavigate()
  const wsUrl = import.meta.env.VITE_WS_URL
  const params = new URLSearchParams(window.location.search)
  const prefilledCode = (params.get('code') ?? '').trim().toUpperCase()
  // Gerade einen Raum verlassen? Dann zuerst „Wieder beitreten" anbieten.
  const [rejoin, setRejoin] = useState(() => readRejoin(window.location.search))

  const identity = useMemo(() => readRoomIdentity(), [])
  const [intent, setIntent] = useState<Intent>(prefilledCode ? 'join' : 'create')
  const [name, setName] = useState(identity.playerName ?? '')
  /**
   * Bühnen-Modus für den Host (nur beim Raum-Erstellen relevant).
   *   `false` (Default) = der Ersteller ist Host + spielt mit auf seinem Handy.
   *   `true`            = der Ersteller ist reine Bühne (TV/Beamer-Setup),
   *                       kein Team-Beitritt, großer Presenter-Screen.
   * Beim Joinen (intent='join') immer false — Gäste sind normale Player.
   */
  const [hostStageOnly, setHostStageOnly] = useState(false)
  const [freshCode] = useState(() => generateRoomCode(4))
  const [joinCode, setJoinCode] = useState(prefilledCode)

  const chosenCode = intent === 'create' ? freshCode : joinCode.trim().toUpperCase()
  // Wer erstellt, ist Host. Wer joint, ist Player.
  const role: 'host' | 'player' = intent === 'create' ? 'host' : 'player'
  const stageOnly = intent === 'create' && hostStageOnly
  // Name-Feld: entfällt nur wenn der Host reine Bühne ist. Sonst braucht
  // jeder einen Namen, weil er als Player im Roster erscheint.
  const nameRequired = !stageOnly
  const effectiveName = nameRequired ? name.trim() : 'Bühne'
  const canSubmit =
    !!wsUrl &&
    (!nameRequired || effectiveName.length > 0) &&
    chosenCode.length >= 3

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!canSubmit) return
    const params = new URLSearchParams({
      name: effectiveName,
      role,
    })
    if (stageOnly) params.set('stageOnly', '1')
    navigate(`/room/${chosenCode}?${params.toString()}`)
  }

  if (rejoin) {
    const rejoinName = rejoin.stageOnly ? 'Bühne' : name.trim()
    const canRejoin = !!wsUrl && rejoinName.length > 0
    return (
      <ScreenLayout variant="home">
        <form
          className="mx-auto w-full max-w-xl space-y-5 px-4 py-4 md:py-8"
          onSubmit={(e) => {
            e.preventDefault()
            if (canRejoin) navigate(rejoinRoomUrl(rejoin, rejoinName))
          }}
        >
          <div>
            <div className="eyebrow">Spieleabend</div>
            <h1 className="mt-1 font-display text-3xl font-bold uppercase tracking-tight text-white md:text-4xl">
              Raum verlassen
            </h1>
            <p className="mt-2 max-w-lg text-sm text-ink-muted">
              Das Spiel läuft ohne dich weiter. Du kannst jederzeit zurück — deine Punkte und dein Team bleiben erhalten.
            </p>
          </div>
          <Card className="space-y-3 p-4 text-center">
            <div className="text-xs uppercase tracking-[0.22em] text-ink-muted">Raum-Code</div>
            <div data-testid="rejoin-code" className="font-mono text-4xl font-bold tracking-[0.4em] text-white">
              {rejoin.code}
            </div>
          </Card>
          {!rejoin.stageOnly && (
            <Card className="space-y-2 p-4">
              <label htmlFor="rejoin-name" className="block text-xs uppercase tracking-[0.22em] text-ink-muted">
                Dein Name
              </label>
              <input
                id="rejoin-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg bg-white/10 px-4 py-3 text-lg text-white placeholder-white/55"
                placeholder="z. B. Sara"
                maxLength={40}
              />
            </Card>
          )}
          <Button
            type="submit"
            variant="primary"
            size="lg"
            trailing={<ArrowRight className="h-4 w-4" />}
            disabled={!canRejoin}
            className="w-full"
          >
            Wieder beitreten
          </Button>
          <div className="grid gap-2 sm:grid-cols-2">
            <Button type="button" variant="ghost" onClick={() => setRejoin(null)}>
              Anderer Raum
            </Button>
            <Button type="button" variant="ghost" onClick={() => navigate('/')}>
              Zur Startseite
            </Button>
          </div>
        </form>
      </ScreenLayout>
    )
  }

  return (
    <ScreenLayout variant="home">
      <div className="mx-auto w-full max-w-xl space-y-5 px-4 py-4 md:py-8">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="md"
            leading={<ArrowLeft className="h-4 w-4" />}
            onClick={() => navigate('/')}
          >
            Zurück
          </Button>
        </div>

        <div>
          <div className="eyebrow">Spieleabend</div>
          <h1 className="mt-1 font-display text-3xl font-bold uppercase tracking-tight text-white md:text-4xl">
            {intent === 'join' ? 'Raum beitreten' : 'Raum eröffnen'}
          </h1>
          <p className="mt-2 max-w-lg text-sm text-ink-muted">
            Jede:r spielt auf dem eigenen Handy. Optional wird ein TV oder Laptop
            zum Master-Screen, der Frage und Punkte groß für alle zeigt.
          </p>
        </div>

        {!wsUrl && (
          <Card className="border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-200">
            <div className="flex items-start gap-3">
              <WifiOff className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <div>
                <strong>Multi-Device ist noch nicht konfiguriert.</strong>{' '}
                Trage <code>VITE_WS_URL</code> in <code>.env.local</code> ein
                und starte <code>npm run dev</code> neu.
              </div>
            </div>
          </Card>
        )}

        <form onSubmit={submit} className="space-y-4">
          {/* Modus-Wahl */}
          <div className="grid gap-3 sm:grid-cols-2">
            <IntentCard
              active={intent === 'create'}
              onClick={() => setIntent('create')}
              icon={<Radio className="h-5 w-5" />}
              title="Neuen Raum eröffnen"
              subtitle={`Code: ${freshCode}`}
            />
            <IntentCard
              active={intent === 'join'}
              onClick={() => setIntent('join')}
              icon={<Users className="h-5 w-5" />}
              title="Bestehendem Raum beitreten"
              subtitle="Code vom Host erfragen"
            />
          </div>

          {intent === 'join' && (
            <Card className="space-y-2 p-4">
              <label htmlFor="join-code" className="block text-xs uppercase tracking-[0.22em] text-ink-muted">
                Raum-Code
              </label>
              <input
                id="join-code"
                autoFocus
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                className="w-full rounded-lg bg-white/10 px-4 py-3 text-center font-mono text-2xl font-bold tracking-[0.4em] text-white placeholder-white/55"
                placeholder="ABCD"
                maxLength={8}
              />
            </Card>
          )}

          {/* Bühnen-Toggle: nur bei Room-Erstellen sichtbar. Default aus —
              der Ersteller spielt mit auf seinem Handy und hat die
              Show-Runner-Buttons in einer Bar oben. Wer einen TV/Beamer
              hat, aktiviert den Toggle und bekommt den großen Presenter-
              Screen; er ist dann NICHT im Team-Roster. */}
          {intent === 'create' && (
            <Card className="space-y-3 p-4">
              <div id="screen-choice" className="text-xs uppercase tracking-[0.22em] text-ink-muted">
                Wo läuft das Spiel?
              </div>
              <div className="grid gap-2 sm:grid-cols-2" role="group" aria-labelledby="screen-choice">
                <RoleButton
                  active={!hostStageOnly}
                  onClick={() => setHostStageOnly(false)}
                  title="Ohne Master-Screen"
                  subtitle="Ich spiele auf diesem Handy mit und steuere die Runde"
                />
                <RoleButton
                  active={hostStageOnly}
                  onClick={() => setHostStageOnly(true)}
                  title="Mit Master-Screen"
                  subtitle="Dieses Gerät ist nur die Bühne (TV/Laptop), alle spielen am Handy"
                />
              </div>
            </Card>
          )}

          {/* Name — bei Bühne-Only unnötig, sonst pflichtbelegt. */}
          {nameRequired && (
            <Card className="space-y-2 p-4">
              <label htmlFor="entry-name" className="block text-xs uppercase tracking-[0.22em] text-ink-muted">
                Dein Name
              </label>
              <input
                id="entry-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg bg-white/10 px-4 py-3 text-lg text-white placeholder-white/55"
                placeholder="z. B. Sara"
                maxLength={40}
              />
            </Card>
          )}

          <Button
            type="submit"
            variant="primary"
            size="lg"
            trailing={<ArrowRight className="h-4 w-4" />}
            disabled={!canSubmit}
            className="w-full"
          >
            Los geht&apos;s
          </Button>
        </form>
      </div>
    </ScreenLayout>
  )
}

function IntentCard({
  active,
  onClick,
  icon,
  title,
  subtitle,
}: {
  active: boolean
  onClick: () => void
  icon: ReactNode
  title: string
  subtitle: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'flex min-h-[44px] items-start gap-3 rounded-2xl border p-4 text-left transition-all focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-cyan/80',
        active
          ? 'border-brand-purple/60 bg-brand-purple/10 shadow-neon-purple'
          : 'border-white/10 bg-white/[0.03] hover:border-white/20',
      )}
    >
      <span
        className={cn(
          'flex h-10 w-10 items-center justify-center rounded-full',
          active
            ? 'bg-brand-purple/25 text-brand-purple-soft'
            : 'bg-white/10 text-white/60',
        )}
      >
        {icon}
      </span>
      <div className="flex-1">
        <div className="font-display text-sm font-bold uppercase tracking-wide text-white">
          {title}
        </div>
        <div className="mt-0.5 font-mono text-xs text-white/75">{subtitle}</div>
      </div>
    </button>
  )
}

function RoleButton({
  active,
  onClick,
  title,
  subtitle,
}: {
  active: boolean
  onClick: () => void
  title: string
  subtitle: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'min-h-[44px] rounded-lg border px-3 py-2 text-left transition-all focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-cyan/80',
        active
          ? 'border-brand-cyan/60 bg-brand-cyan/10'
          : 'border-white/10 bg-white/[0.03] hover:border-white/20',
      )}
    >
      <div className="text-sm font-semibold text-white">{title}</div>
      <div className="text-xs text-ink-muted">{subtitle}</div>
    </button>
  )
}
