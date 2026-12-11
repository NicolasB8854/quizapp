/**
 * `/room/:code` — die aktive Room-Ansicht.
 *
 * Verantwortlich für:
 *  - Verbindungsaufbau via `useRoomSync`
 *  - Persistieren der `playerId` in `localStorage`, damit Reconnect denselben
 *    Player wiedererkennt.
 *  - Phase-abhängiges Rendering des Room-States (setup/lobby/playing/scoreboard).
 *
 * Bewusst als eigenständige Seite ohne Wiederverwendung der Offline-Pages
 * (SetupPage, LobbyPage, GamePage, ScoreboardPage). Die nutzen absolute
 * Route-Navigation, was hier stören würde. Die volle UI-Angleichung kommt
 * in einer späteren Phase — für den ersten Party-Abend reicht dieser
 * Server-authoritative Basis-View.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  ArrowLeft,
  Copy,
  ListOrdered,
  Loader2,
  RefreshCw,
  Volume2,
  VolumeX,
  Crown,
  Maximize2,
  Minimize2,
} from 'lucide-react'
import type {
  AroundCornerLive,
  CategoryBoardLive,
  CategoryDuelLive,
  DuelLive,
  EliminationLive,
  ExpertsLive,
  FlashLive,
  GameAction,
  GameState,
  GeoLive,
  HumLive,
  YearLive,
  PictureLive,
  PointsLadderLive,
  SpotlightLive,
  SprinterLive,
} from '@quizapp/shared'
import type { GameModeId, Player, Team, Topic } from '@quizapp/shared'
import {
  answeringTeamId,
  MODES,
  MODES_BY_ID,
  awardedMatchPoints,
  CD_PICK_SECONDS,
  ELIM_TEAM_LIVES,
  finaleModeIndex,
  minutesForModes,
  TOPICS_ALPHABETICAL,
  TOPICS_BY_ID,
  getTeamColorHex,
  formatKm,
  HUM_SECONDS,
  HIDDEN_CORRECT_INDEX,
  HOST_PLAYER_HINT,
  HUM_STEAL_POINTS,
  HUM_TEAM_POINTS,
  YEAR_MAX,
  YEAR_MIN,
} from '@quizapp/shared'
import { WorldMap, type MapPin } from '@/components/geo/WorldMap'
import { GeoPrompt } from '@/components/geo/GeoPrompt'
import { ScreenLayout } from '@/components/ScreenLayout'
import { Card } from '@/components/Card'
import { AvatarBadge } from '@/components/AvatarBadge'
import { LobbySteps, ModeTile, PlayerLine, ShowPanel, StickyCta, TeamCard } from '@/components/show/LobbyBlocks'
import { BuzzerButton, ShowAnswers, ShowQuestion, ShowStatus, ShowTimer, useRevealHold } from '@/components/show/ShowBlocks'
import { Button } from '@/components/Button'
import { Badge } from '@/components/Badge'
import { PlayerInterestsPanel } from '@/components/PlayerInterestsPanel'
import { ConfettiBurst } from '@/components/ConfettiBurst'
import { ModeTransitionSplash } from '@/components/ModeTransitionSplash'
import { ConnectionToast } from '@/components/ConnectionToast'
import { PlayerTeamMatesPanel } from '@/components/PlayerTeamMatesPanel'
import { HostActionBar, resolveHostAction } from '@/components/HostActionBar'
import { useStageControls } from '@/hooks/useStageControls'
import { findMatchWinner, WinnerHero } from '@/components/WinnerHero'
import { useRoomSync } from '@/hooks/useRoomSync'
import { useDeviceProfileSync } from '@/hooks/useDeviceProfileSync'
import { InviteButton } from '@/components/InviteButton'
import { DirectorPanel } from '@/components/show/DirectorPanel'
import { useSoundEnabled } from '@/hooks/useSoundEnabled'
import { playSound } from '@/lib/audio'
import { haptic } from '@/lib/haptics'
import { countMissing, isSuspenseKind, revealLabel, REVEAL_SUSPENSE_MS } from '@/lib/reveal'
import { ReactionBar, ReactionLayer } from '@/components/show/Reactions'
import { MatchProgress } from '@/components/show/MatchProgress'
import { useWakeLock } from '@/hooks/useWakeLock'
import { prefetchCatalogWhenIdle } from '@/hooks/useCatalogReady'
import { readRoomIdentity, saveRoomIdentity } from '@/lib/roomIdentity'
import { leaveRoomUrl } from '@/lib/rejoin'
import { LeaveRoomDialog } from '@/components/LeaveRoomDialog'
import { cn } from '@/lib/classnames'
import { readRemotePlayerId, remoteLink, saveRemotePlayerId, takeRemoteKey } from '@/lib/hostRemote'

export default function RoomLobbyPage() {
  const { code } = useParams<{ code: string }>()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()

  const roomCode = (code ?? '').trim().toUpperCase()
  const wsUrl = import.meta.env.VITE_WS_URL

  // Host-Fernbedienung? Schlüssel kommt aus `#remote=…` (wird sofort aus der
  // Adresszeile entfernt) bzw. aus dem sessionStorage dieses Tabs.
  const [remoteKey] = useState(() => takeRemoteKey(roomCode))
  const isRemote = !!remoteKey

  // Query-Params haben Vorrang, sonst Fallback auf gespeicherte Identity.
  const identity = useMemo(() => readRoomIdentity(), [])
  const playerName = isRemote ? 'Host-Handy' : searchParams.get('name') ?? identity.playerName ?? ''
  // URL-Parsing für Rolle & Bühnen-Modus. Legacy: alte Bookmarks/URLs mit
  // `role=master` werden als "Host + reine Bühne" interpretiert.
  const rawRole = searchParams.get('role') ?? 'player'
  const legacyMaster = rawRole === 'master'
  const requestedRole: 'player' | 'host' =
    rawRole === 'host' || legacyMaster ? 'host' : 'player'
  const requestedStageOnly =
    searchParams.get('stageOnly') === '1' || legacyMaster

  const room = useRoomSync({
    wsUrl,
    roomCode,
    playerName,
    role: isRemote ? 'host' : requestedRole,
    stageOnly: isRemote ? false : requestedStageOnly,
    playerId: (isRemote ? readRemotePlayerId(roomCode) : identity.playerId) ?? undefined,
    remoteKey: remoteKey ?? undefined,
    enabled: !!wsUrl && !!roomCode && !!playerName,
  })

  // Effektive Rolle & Bühnen-Modus: vom Server bestätigt (im JOINED
  // beantwortet). Solange wir noch nicht verbunden sind, verwenden wir die
  // angefragten Werte als Vorschau — sonst würde die UI zwischen Player-
  // und Host-Optik hin- und herflackern beim Reconnect.
  const role: 'player' | 'host' = isRemote ? 'host' : room.role ?? requestedRole
  // Die Fernbedienung ist serverseitig „ohne Team"; sie zeigt aber kein Bühnen-Layout.
  const stageOnly: boolean = isRemote ? false : room.stageOnly ?? requestedStageOnly
  const isHost = role === 'host'

  // Bei erstem JOINED die Server-bestätigte playerId in localStorage merken.
  useEffect(() => {
    if (room.status === 'joined' && room.playerId) {
      if (isRemote) saveRemotePlayerId(roomCode, room.playerId)
      else saveRoomIdentity({ playerId: room.playerId, playerName })
    }
  }, [room.status, room.playerId, playerName, isRemote, roomCode])

  // Fragenkatalog erst nach dem Beitreten und nur beim Host vorladen (Einrichtung,
  // Fragen-Editor). Spieler laden ihn nur, wenn sie die Interessen-Suche öffnen.
  useEffect(() => {
    if (room.status === 'joined' && room.role === 'host') prefetchCatalogWhenIdle()
  }, [room.status, room.role])

  // Kein Name → zurück auf Entry.
  useEffect(() => {
    if (!playerName || !roomCode) {
      navigate('/room', { replace: true })
    }
  }, [playerName, roomCode, navigate])

  // Master + Player dürfen dispatchen — Master ist der Show-Runner
  // (Modi wählen, Reveals auslösen), Player interagieren via ihrem Handy.
  const canDispatch = room.status === 'joined'

  const send = (action: GameAction) => {
    if (!canDispatch) return
    room.dispatch(action)
  }

  // Verlassen: im laufenden Spiel erst nachfragen, danach auf die Rejoin-Seite
  // mit vorbefülltem Code (nicht auf „Raum eröffnen").
  const [confirmLeave, setConfirmLeave] = useState(false)
  const leaveRoom = () => navigate(leaveRoomUrl({ code: roomCode, role, stageOnly }))

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(roomCode)
    } catch {
      /* silent */
    }
  }

  // Team-Farb-Präsenz: sobald der eigene Player einem Team beigetreten ist,
  // ziehen wir seine Team-Farbe als dünnen Balken über den Content. Gilt für
  // alle, die im Roster stehen — also normale Player UND mitspielende Hosts.
  // Nur Stage-Only-Bühnen haben keinen eigenen Player-Eintrag.
  const myPlayer =
    !stageOnly && room.playerId && room.state?.round
      ? room.state.round.players.find((p) => p.id === room.playerId) ?? null
      : null
  const myTeam = myPlayer
    ? room.state?.round?.teams.find((t) => t.id === myPlayer.teamId) ?? null
    : null
  const myTeamColor = myTeam ? getTeamColorHex(myTeam.color) : null

  // Bildschirm im Raum wach halten — 20-s-Timer ohne Berührung sonst = Display aus.
  useWakeLock(room.status === 'joined' || room.status === 'reconnecting')

  // Geräte-Profil: Avatar/Titel übernehmen, eigene Antworten + Abende zählen.
  useDeviceProfileSync({ state: room.state ?? null, myPlayer, roomCode, canDispatch, send })

  // ---- Confetti-Feedback -----------------------------------------------
  // Kleiner Burst bei jedem Score-Anstieg im Playing (Team-Farbe der Punkte-
  // Gewinner), großer Burst beim Übergang in die Scoreboard-Phase (Winner-
  // Team-Farbe). Token-Timestamp erzwingt neuen Burst pro Trigger.
  const [burst, setBurst] = useState<{
    colors: string[]
    intensity: 'small' | 'large'
    token: number
  } | null>(null)
  const prevScoresRef = useRef<Record<string, number> | null>(null)
  const prevPhaseRef = useRef<string | null>(null)

  const liveScores =
    room.state?.live && 'scores' in room.state.live ? room.state.live.scores : null
  const teamsForBurst = room.state?.round?.teams ?? null
  const currentPhase = room.state?.phase ?? null

  useEffect(() => {
    // Score-Diff nur während Playing tracken; das Reset-Vermeidungs-Setzen
    // von prevScoresRef läuft aber immer, damit wir beim Wechsel in
    // playing keine Diffs auf 0-Referenzen bekommen.
    if (!liveScores || !teamsForBurst) {
      prevScoresRef.current = liveScores
      return
    }
    const previous = prevScoresRef.current
    prevScoresRef.current = { ...liveScores }
    if (!previous || currentPhase !== 'playing') return
    const winners = teamsForBurst.filter(
      (t) => (liveScores[t.id] ?? 0) > (previous[t.id] ?? 0),
    )
    if (winners.length === 0) return
    setBurst({
      colors: winners.map((t) => getTeamColorHex(t.color)),
      intensity: 'small',
      token: performance.now(),
    })
  }, [liveScores, teamsForBurst, currentPhase])

  useEffect(() => {
    const previousPhase = prevPhaseRef.current
    prevPhaseRef.current = currentPhase
    if (currentPhase !== 'scoreboard' || previousPhase === 'scoreboard') return
    const round = room.state?.round
    const matchPoints = room.state?.matchPoints ?? {}
    if (!round || round.teams.length === 0) return
    const maxPoints = Math.max(...round.teams.map((t) => matchPoints[t.id] ?? 0))
    if (maxPoints <= 0) return // Ohne Punkte: kein Winner-Burst.
    const winners = round.teams.filter((t) => (matchPoints[t.id] ?? 0) === maxPoints)
    playSound('fanfare')
    setBurst({
      colors: winners.map((t) => getTeamColorHex(t.color)),
      intensity: 'large',
      token: performance.now(),
    })
  }, [currentPhase, room.state?.round, room.state?.matchPoints])

  // ---- Sound-Feedback --------------------------------------------------
  // Watchte einen kompakten Snapshot der Live-Situation und feuere Sounds
  // bei bestimmten Übergängen:
  //   correct — sobald der Score-Summenwert steigt (jede richtige Antwort).
  //   wrong   — beim Wechsel in 'revealed', wenn die Punktesumme unverändert.
  //   buzz    — beim Wechsel von 'awaiting-buzz' auf 'primary-answer'/'steal-answer'.
  //   timeUp  — Sprinter 'answering' → 'between-teams' oder Experts primaryOutcome='timeout'.
  const { enabled: soundEnabled, toggle: toggleSound } = useSoundEnabled()
  const prevSoundSnapshotRef = useRef<{
    kind: string
    phase: string
    scoresSum: number
    expertsPrimaryOutcome: string | null
    lockedCount: number
  } | null>(null)
  // Verzögerter Ergebnis-Sound nach dem Trommelwirbel.
  const revealTimerRef = useRef<number | null>(null)
  useEffect(() => () => {
    if (revealTimerRef.current !== null) window.clearTimeout(revealTimerRef.current)
  }, [])

  useEffect(() => {
    const live = room.state?.live
    if (!live || currentPhase !== 'playing') {
      prevSoundSnapshotRef.current = null
      return
    }
    const scoresSum = Object.values(live.scores).reduce((s, n) => s + n, 0)
    const expertsPrimaryOutcome =
      live.kind === 'experts' ? (live as ExpertsLive).primaryOutcome ?? null : null
    const teamAnswers = 'teamAnswers' in live ? (live.teamAnswers as Record<string, unknown>) : null
    const lockedCount = teamAnswers
      ? Object.values(teamAnswers).filter((a) => a !== null && a !== undefined).length
      : 0
    const snapshot = {
      kind: live.kind,
      phase: live.phase,
      scoresSum,
      expertsPrimaryOutcome,
      lockedCount,
    }
    const prev = prevSoundSnapshotRef.current
    prevSoundSnapshotRef.current = snapshot
    if (!prev || prev.kind !== snapshot.kind) return // erster Snapshot oder Modus-Wechsel

    // 0. Auflösung mit Spannung (parallele Antwort-Modi): erst Trommelwirbel,
    //    dann — synchron zum grünen Aufleuchten in ShowAnswers — das Ergebnis.
    if (isSuspenseKind(snapshot.kind) && snapshot.phase === 'revealed' && prev.phase !== 'revealed') {
      const gained = scoresSum > prev.scoresSum
      playSound('drumroll')
      if (revealTimerRef.current !== null) window.clearTimeout(revealTimerRef.current)
      revealTimerRef.current = window.setTimeout(() => {
        playSound(gained ? 'correct' : 'wrong')
        haptic(gained ? 'correct' : 'wrong')
      }, REVEAL_SUSPENSE_MS)
      return
    }
    // 0b. Ein Team hat eingeloggt.
    if (snapshot.phase === prev.phase && snapshot.lockedCount > prev.lockedCount) {
      playSound('lockIn')
      return
    }

    // 1. Score-Anstieg — passt für alle Modi.
    if (scoresSum > prev.scoresSum) {
      playSound('correct')
      haptic('correct')
      return // ein Sound pro Snapshot reicht.
    }
    // 2. Reveal ohne Punktzuwachs — falsche Antwort.
    if (snapshot.phase === 'revealed' && prev.phase !== 'revealed') {
      playSound('wrong')
      haptic('wrong')
      return
    }
    // 3. Buzzer klick.
    if (
      ((snapshot.phase === 'primary-answer' || snapshot.phase === 'steal-answer') &&
        prev.phase === 'awaiting-buzz') ||
      (snapshot.phase === 'rebound-answer' && prev.phase === 'rebound-buzz')
    ) {
      playSound('buzz')
      haptic('buzz')
      return
    }
    // 4a. Sprinter-Timer abgelaufen.
    if (
      snapshot.kind === 'sprinter' &&
      snapshot.phase === 'between-teams' &&
      prev.phase === 'answering'
    ) {
      playSound('timeUp')
      return
    }
    // 4b. Experts-Solo-Timeout — Übergang primaryOutcome null → 'timeout'.
    if (
      snapshot.kind === 'experts' &&
      snapshot.expertsPrimaryOutcome === 'timeout' &&
      prev.expertsPrimaryOutcome !== 'timeout'
    ) {
      playSound('timeUp')
      return
    }
  }, [room.state?.live, currentPhase])

  // ---- Modus-Übergangs-Splash ------------------------------------------
  // Sobald wir in Playing sind und `live.kind` sich ändert (inklusive
  // dem ersten Übergang von null auf einen Modus), zeigen wir für ~1.6 s
  // einen Vollbild-Splash mit Modus-Name + Tagline. Beim Wechsel in
  // scoreboard kein Splash — dort feuert schon der Winner-Confetti-Burst.
  const [splash, setSplash] = useState<{
    mode: import('@quizapp/shared').GameMode
    modeIndex: number
    totalModes: number
    token: number
    lastAwards: Record<string, number>
    isFinale: boolean
    tiebreakTeams: string[] | null
  } | null>(null)
  const prevLiveKindRef = useRef<string | null>(null)
  const currentLiveKind = room.state?.live?.kind ?? null
  const currentModeIndex = room.state?.currentModeIndex ?? 0

  useEffect(() => {
    // Schlüssel aus Index + Art: zwei Geo-Varianten hintereinander teilen sich `kind`.
    const key = currentLiveKind ? `${currentModeIndex}:${currentLiveKind}` : null
    const previous = prevLiveKindRef.current
    prevLiveKindRef.current = key
    if (currentPhase !== 'playing' || !currentLiveKind) return
    if (previous === key) return
    // Modus für den Splash aus der Runden-Modes-Sequenz beziehen.
    const round = room.state?.round
    if (!round) return
    const tiebreak = room.state?.tiebreak ?? null
    const modeId = tiebreak ? tiebreak.modeId : round.gameModes[currentModeIndex]
    const mode = modeId ? MODES_BY_ID[modeId] : null
    if (!mode) return
    // Platzierungspunkte des gerade beendeten Modus fürs „+N" im Zwischenstand.
    const results = room.state?.results ?? []
    const lastResult = results.at(-1)
    const lastAwards = lastResult ? awardedMatchPoints(lastResult, results.length - 1, round.gameModes) : {}
    setSplash({
      mode,
      modeIndex: currentModeIndex,
      totalModes: round.gameModes.length,
      token: performance.now(),
      lastAwards,
      isFinale: !tiebreak && finaleModeIndex(round.gameModes) === currentModeIndex,
      tiebreakTeams: tiebreak
        ? round.teams.filter((t) => tiebreak.teamIds.includes(t.id)).map((t) => t.name)
        : null,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentLiveKind, currentPhase, currentModeIndex, room.state?.round])

  // ---- TV als Bühne ------------------------------------------------------
  // Auf dem Bühnen-Gerät: keine Website-Navigation, große Schrift, Host-Knöpfe
  // fürs Publikum verborgen (erscheinen bei Mausbewegung oder H), Tastatur-
  // Shortcuts und Vollbild.
  const isStageDevice = stageOnly && isHost
  const stageControls = useStageControls({
    enabled: isStageDevice,
    onPrimary: () => {
      if (!room.state || currentPhase !== 'playing') return
      const next = resolveHostAction(room.state)
      if (next) send(next.action)
    },
  })
  const audienceMode = isStageDevice && (currentPhase === 'playing' || currentPhase === 'scoreboard')

  if (isRemote) {
    return (
      <HostRemoteView
        roomCode={roomCode}
        status={room.status}
        state={room.state}
        playerId={room.playerId}
        lastError={room.lastError}
        canDispatch={canDispatch}
        send={send}
        onReconnect={room.reconnectNow}
      />
    )
  }

  return (
    <ScreenLayout
      variant="stage"
      hideNav={stageOnly}
      hideFooter={stageOnly}
      className={cn(
        stageOnly && 'stage-screen',
        audienceMode && 'stage-audience',
        stageControls.visible && 'stage-controls-visible',
      )}
    >
      {confirmLeave && (
        <LeaveRoomDialog roomCode={roomCode} onStay={() => setConfirmLeave(false)} onLeave={leaveRoom} />
      )}
      {myTeamColor && (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-x-0 top-0 z-40 h-[3px]"
          style={{
            background: myTeamColor,
            boxShadow: `0 0 12px ${myTeamColor}, 0 0 24px ${myTeamColor}80`,
          }}
        />
      )}
      <ReactionLayer reactions={room.reactions} stage={!!stageOnly} />
      {!stageOnly && room.playerId && (currentPhase === 'playing' || currentPhase === 'scoreboard') && (
        <ReactionBar onReact={room.react} />
      )}
      {burst && (
        <ConfettiBurst
          colors={burst.colors}
          intensity={burst.intensity}
          token={burst.token}
          onDone={() => setBurst(null)}
        />
      )}
      {splash && (
        <ModeTransitionSplash
          mode={splash.mode}
          modeIndex={splash.modeIndex}
          totalModes={splash.totalModes}
          token={splash.token}
          lastAwards={splash.lastAwards}
          isFinale={splash.isFinale}
          tiebreakTeams={splash.tiebreakTeams}
          onDone={() => setSplash(null)}
          standings={room.state?.round?.teams.map((t) => ({
            id: t.id,
            name: t.name,
            colorHex: getTeamColorHex(t.color),
            points: room.state?.matchPoints[t.id] ?? 0,
          }))}
        />
      )}
      <div
        className={cn(
          'mx-auto space-y-4 p-4 md:p-6',
          stageOnly ? 'max-w-[min(112rem,94vw)]' : 'max-w-3xl',
        )}
      >
        {/* Header — auf der Bühne Teil der Host-Steuerung (im Spiel verborgen). */}
        <div className="flex flex-nowrap items-center gap-2 sm:gap-3" {...(stageOnly ? { 'data-host-control': '' } : {})}>
          <Button
            variant="ghost"
            size="md"
            className="flex-shrink-0 px-3 sm:px-5"
            leading={<ArrowLeft className="h-4 w-4" />}
            onClick={() => (currentPhase === 'playing' ? setConfirmLeave(true) : leaveRoom())}
          >
            Verlassen
          </Button>
          <div className="min-w-0 flex-1" />
          {isStageDevice && room.hostRemoteKey && <HostRemotePairing roomCode={roomCode} remoteKey={room.hostRemoteKey} />}
          {isStageDevice && (
            <button
              type="button"
              onClick={stageControls.toggleFullscreen}
              aria-pressed={stageControls.fullscreen}
              title="Vollbild (F)"
              className="inline-flex h-11 flex-shrink-0 items-center gap-2 rounded-lg border border-white/20 bg-white/[0.06] px-3 text-sm font-semibold text-white hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-cyan"
            >
              {stageControls.fullscreen ? <Minimize2 className="h-4 w-4" aria-hidden /> : <Maximize2 className="h-4 w-4" aria-hidden />}
              {stageControls.fullscreen ? 'Vollbild beenden' : stageControls.fullscreenUnsupported ? 'Vollbild: F11' : 'Vollbild'}
            </button>
          )}
          <button
            type="button"
            onClick={toggleSound}
            aria-pressed={soundEnabled}
            aria-label={soundEnabled ? 'Sound aus' : 'Sound an'}
            title={soundEnabled ? 'Sound aus' : 'Sound an'}
            className={cn(
              'flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-cyan',
              soundEnabled
                ? 'border-brand-purple/40 bg-brand-purple/10 text-brand-purple-soft hover:bg-brand-purple/20'
                : 'border-white/10 bg-white/[0.03] text-white/75 hover:text-white',
            )}
          >
            {soundEnabled ? (
              <Volume2 className="h-4 w-4" />
            ) : (
              <VolumeX className="h-4 w-4" />
            )}
          </button>
          <StatusBadge status={room.status} />
        </div>

        {/* Header-Variante nach Bühnen-Modus + Phase:
             - Stage + setup/lobby → Hero mit QR (Onboarding-Phase)
             - Stage + playing/scoreboard → kompakter Header (Content dominiert)
             - Player oder mitspielender Host → immer compact-Streifen */}
        {stageOnly &&
        (room.state?.phase === 'setup' || room.state?.phase === 'lobby') ? (
          <MasterHero
            roomCode={roomCode}
            playerCount={room.state?.round?.players.length ?? 0}
            onCopyCode={copyCode}
          />
        ) : currentPhase === 'playing' ? (
          // Während der Fragen: kein Room-Code — voller Fokus auf Frage und Antworten.
          !stageOnly && <PlayerInGameStrip teamName={myTeam?.name ?? null} teamColor={myTeamColor} playerName={playerName} />
        ) : stageOnly ? (
          <MasterCompactHeader
            roomCode={roomCode}
            onCopyCode={copyCode}
          />
        ) : (
          <Card
            className="space-y-3 p-4"
            style={
              myTeamColor
                ? { borderColor: `${myTeamColor}66`, boxShadow: `inset 0 1px 0 ${myTeamColor}55` }
                : undefined
            }
          >
            <div className="flex flex-wrap items-center gap-4">
              <div>
                <div className="text-xs uppercase tracking-[0.32em] text-ink-muted">
                  Raum-Code
                </div>
                <button
                  onClick={copyCode}
                  className="mt-1 inline-flex items-center gap-2 font-mono text-3xl font-bold tracking-[0.32em] text-white hover:text-brand-purple-soft"
                >
                  {roomCode}
                  <Copy className="h-4 w-4 text-white/60" />
                </button>
              </div>
              <div className="flex-1" />
              <div className="text-right">
                <div className="text-xs uppercase tracking-[0.32em] text-ink-muted">
                  {myTeam ? myTeam.name : 'Spieler:in'}
                </div>
                <div className="mt-1 flex items-center justify-end gap-2 font-semibold text-white">
                  {myTeamColor && (
                    <span
                      className="h-2.5 w-2.5 rounded-full"
                      style={{
                        background: myTeamColor,
                        boxShadow: `0 0 8px ${myTeamColor}`,
                      }}
                      aria-hidden
                    />
                  )}
                  <span>{playerName}</span>
                </div>
              </div>
            </div>
          </Card>
        )}

        {/* Verbindungs-Feedback: bleibt so lange wie möglich als schmaler
             Toast; Content darunter bleibt sichtbar, damit Reconnects nicht
             die ganze Bühne wegwischen. Priorität: Error > Reconnect > Config. */}
        {room.lastError ? (
          <ConnectionToast
            tone="error"
            label="Fehler"
            message={room.lastError}
          />
        ) : room.status === 'reconnecting' ? (
          <ConnectionToast
            tone="info"
            label="Verbindung"
            message="Wird wiederhergestellt …"
            showSpinner
            action={
              <button
                type="button"
                onClick={room.reconnectNow}
                className="min-h-[44px] flex-shrink-0 rounded-lg border border-white/30 bg-white/10 px-3 text-sm font-semibold hover:bg-white/20"
              >
                Jetzt verbinden
              </button>
            }
          />
        ) : !wsUrl ? (
          <ConnectionToast
            tone="warn"
            label="Config"
            message="VITE_WS_URL fehlt — Multi-Device deaktiviert."
          />
        ) : null}


        {/* Teammates-Streifen: für alle mit Team im Playing (Player + mitspielender Host). */}
        {!stageOnly &&
          currentPhase === 'playing' &&
          myPlayer &&
          myTeam &&
          room.state?.round && (
            <PlayerTeamMatesPanel
              team={myTeam}
              myPlayer={myPlayer}
              teamPlayers={room.state.round.players.filter(
                (p) => p.teamId === myTeam.id,
              )}
            />
          )}

        {/* Content nach Status. Bei reconnecting mit vorhandenem State
             behalten wir die letzte Bühne — Buttons sind über canDispatch
             ohnehin deaktiviert. */}
        {currentPhase === 'playing' && room.state && (
          <MatchProgress state={room.state} stage={!!stageOnly} />
        )}

        {/* Welle 4: Host spielt am Handy mit → Status + Schiedsrichter-Handy anbieten. */}
        {isHost && !stageOnly && currentPhase === 'lobby' && (
          <HostPlaysCard
            playing
            pairing={room.hostRemoteKey ? <HostRemotePairing roomCode={roomCode} remoteKey={room.hostRemoteKey} judge /> : null}
          />
        )}

        {(room.status === 'joined' || room.status === 'reconnecting') && room.state ? (
          <PhaseView
            state={room.state}
            role={role}
            stageOnly={stageOnly}
            playerId={room.playerId}
            canDispatch={canDispatch}
            send={send}
          />
        ) : room.status === 'connecting' || room.status === 'joining' ? (
          <LoadingCard label="Verbinde …" />
        ) : (
          <LoadingCard label="Warte auf Server …" />
        )}

        {/* Host-Steuerung fest unten im Daumenbereich (mitspielender Host). */}
        {isHost &&
          !stageOnly &&
          currentPhase === 'playing' &&
          room.state && (
            <div className="sticky bottom-0 z-30 -mx-4 bg-gradient-to-t from-navy-900 via-navy-900/95 to-transparent px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-4 md:-mx-6 md:px-6">
              <HostActionBar state={room.state} canDispatch={canDispatch} send={send} hint={myPlayer?.teamId ? HOST_PLAYER_HINT : undefined} />
            </div>
          )}
      </div>

      {/* Bühne: Tastatur-Hinweis. Die Host-Knöpfe der Modus-Ansicht erscheinen
          bei Mausbewegung/H an Ort und Stelle (data-host-control). */}
      {isStageDevice && (
        <StageKeyHint audience={audienceMode} />
      )}
    </ScreenLayout>
  )
}

// ---------- Sub-Komponenten -------------------------------------------------

/**
 * Kopplung der Host-Fernbedienung am TV: zeigt den Kopplungs-QR nur auf
 * Knopfdruck und blendet ihn nach einer Minute wieder aus. Wer ihn scannt,
 * bekommt die volle Host-Steuerung — deshalb nie dauerhaft im Bild.
 */
const PAIRING_VISIBLE_MS = 60_000

function HostRemotePairing({ roomCode, remoteKey, judge = false }: { roomCode: string; remoteKey: string; judge?: boolean }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const t = window.setTimeout(() => setOpen(false), PAIRING_VISIBLE_MS)
    return () => window.clearTimeout(t)
  }, [open])
  const link = remoteLink(window.location.origin, roomCode, remoteKey)
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-11 flex-shrink-0 items-center gap-2 rounded-lg border border-white/20 bg-white/[0.06] px-3 text-sm font-semibold text-white hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-cyan"
      >
        <span aria-hidden>📱</span> {judge ? 'Schiedsrichter-Handy koppeln' : 'Host-Handy koppeln'}
      </button>
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pair-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-navy-900/85 p-6 backdrop-blur"
          onClick={() => setOpen(false)}
        >
          <Card className="max-w-md space-y-4 p-6 text-center" onClick={(e) => e.stopPropagation()}>
            <h2 id="pair-title" className="font-display text-2xl font-bold text-white">
              {judge ? 'Schiedsrichter-Handy koppeln' : 'Host-Handy koppeln'}
            </h2>
            <p className="text-sm text-ink-muted">
              {judge
                ? 'Gib dieses Handy jemandem, der nicht mitspielt: Es sieht die Lösungen und bewertet mündliche Antworten (Heimspiel, Summ-Duell). Du siehst dann keine Lösung vor der Auflösung.'
                : 'Nur der Host scannt diesen Code: Das Handy wird zur Fernbedienung mit voller Steuerung (Auflösen, Weiter, Modi). Spielst du selbst mit, tippe dort „Ich spiele mit“.'}{' '}
              Der Code verschwindet nach einer Minute.
            </p>
            <div className="mx-auto inline-block rounded-xl bg-white p-3" data-remote-link={link}>
              <QRCodeSVG value={link} size={240} level="M" marginSize={0} />
            </div>
            <Button variant="secondary" className="w-full" onClick={() => setOpen(false)} autoFocus>
              Schließen
            </Button>
          </Card>
        </div>
      )}
    </>
  )
}

/**
 * Welle 4: Status „Ich spiele mit" für den Host. Auf der Fernbedienung ist es ein
 * Schalter (Roster-Eintrag an/aus), auf dem mitspielenden Host-Handy ein Status
 * mit dem Angebot, ein Schiedsrichter-Handy zu koppeln.
 */
function HostPlaysCard({
  playing,
  onToggle,
  disabled = false,
  pairing,
}: {
  playing: boolean
  onToggle?: (next: boolean) => void
  disabled?: boolean
  pairing?: React.ReactNode
}) {
  return (
    <Card className="space-y-3 p-4" data-testid="host-plays-card">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-xs uppercase tracking-[0.22em] text-ink-muted">Host</div>
          <div className="font-semibold text-white">{playing ? 'Ich spiele mit' : 'Ich leite nur (spiele nicht mit)'}</div>
        </div>
        {onToggle && (
          <button
            type="button"
            role="switch"
            aria-checked={playing}
            aria-label="Ich spiele mit"
            disabled={disabled}
            onClick={() => onToggle(!playing)}
            className={cn(
              'relative inline-flex h-8 w-14 flex-shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-cyan disabled:opacity-50',
              playing ? 'border-brand-purple bg-brand-purple/60' : 'border-white/25 bg-white/10',
            )}
          >
            <span className={cn('inline-block h-6 w-6 rounded-full bg-white transition-transform', playing ? 'translate-x-7' : 'translate-x-1')} aria-hidden />
          </button>
        )}
      </div>
      {playing ? (
        <p className="text-sm text-amber-100/90">
          <span aria-hidden>🙈</span> {HOST_PLAYER_HINT}. Mündliche Antworten (Heimspiel, Summ-Duell) bewertest du nur,
          wenn dein Team dabei nicht dran ist – fairer ist ein Schiedsrichter-Handy bei jemandem, der nicht mitspielt.
        </p>
      ) : (
        <p className="text-sm text-ink-muted">Dieses Handy sieht die Lösungen und bewertet mündliche Antworten.</p>
      )}
      {pairing}
    </Card>
  )
}

/**
 * Host-Fernbedienung am Handy: Show-Steuerung ohne Team, ohne Bühnen-Layout.
 * Setup, Lobby und Endstand nutzen die normalen Host-Ansichten; im Spiel steht
 * die wichtigste Aktion groß oben, alle übrigen Bedienelemente darunter.
 */
function HostRemoteView({
  roomCode,
  status,
  state,
  playerId,
  lastError,
  canDispatch,
  send,
  onReconnect,
}: {
  roomCode: string
  status: ReturnType<typeof useRoomSync>['status']
  state: GameState | null
  playerId: string | null
  lastError: string | null
  canDispatch: boolean
  send: (a: GameAction) => void
  onReconnect: () => void
}) {
  const navigate = useNavigate()
  const phase = state?.phase ?? null
  // Welle 4: „Ich spiele mit" — die Fernbedienung steht dann selbst im Roster und
  // bekommt die normale Spieler-Ansicht samt Host-Leiste (und wird geschwärzt).
  const me = playerId ? state?.round?.players.find((p) => p.id === playerId) ?? null : null
  const inRoster = !!me
  const [ownName, setOwnName] = useState(() => readRoomIdentity().playerName ?? '')
  const togglePlaying = (next: boolean) => {
    if (!playerId) return
    if (next) {
      send({ type: 'ADD_PLAYER', teamId: null, playerId, playerName: ownName.trim() || 'Host' })
    } else {
      if (me?.teamId) send({ type: 'MOVE_PLAYER_TO_TEAM', playerId, teamId: null })
      send({ type: 'REMOVE_PLAYER', playerId })
    }
  }
  return (
    <ScreenLayout variant="stage" hideNav hideFooter>
      <div className="mx-auto max-w-3xl space-y-4 p-4" data-testid="host-remote">
        <div className="flex flex-nowrap items-center gap-2">
          <Button variant="ghost" size="md" className="flex-shrink-0 px-3" leading={<ArrowLeft className="h-4 w-4" />} onClick={() => navigate('/')}>
            Beenden
          </Button>
          <div className="min-w-0 flex-1 text-center leading-tight">
            <div className="truncate text-xs uppercase tracking-[0.2em] text-brand-purple-soft">🎬 Fernbedienung</div>
            <div className="font-mono text-sm font-bold text-white">{roomCode}</div>
          </div>
          <StatusBadge status={status} />
        </div>
        {status === 'error' ? (
          <ConnectionToast tone="error" label="Kopplung" message={lastError ?? 'Kopplungs-Link ungültig — am TV „Host-Handy koppeln" neu öffnen.'} />
        ) : lastError ? (
          <ConnectionToast tone="error" label="Fehler" message={lastError} />
        ) : status === 'reconnecting' ? (
          <ConnectionToast
            tone="info"
            label="Verbindung"
            message="Wird wiederhergestellt …"
            showSpinner
            action={
              <button type="button" onClick={onReconnect} className="min-h-[44px] flex-shrink-0 rounded-lg border border-white/30 bg-white/10 px-3 text-sm font-semibold hover:bg-white/20">
                Jetzt verbinden
              </button>
            }
          />
        ) : null}
        {state && phase === 'lobby' && (
          <HostPlaysCard
            playing={inRoster}
            onToggle={togglePlaying}
            disabled={!canDispatch || (!inRoster && !ownName.trim())}
            pairing={
              inRoster ? null : (
                <label className="block space-y-1 text-sm text-ink-muted">
                  <span>Dein Name (falls du mitspielst)</span>
                  <input
                    value={ownName}
                    onChange={(e) => setOwnName(e.target.value)}
                    maxLength={24}
                    className="w-full rounded-lg bg-white/10 px-3 py-2 text-white placeholder-white/55"
                    placeholder="Name"
                  />
                </label>
              )
            }
          />
        )}
        {!state ? (
          status === 'error' ? null : <LoadingCard label="Verbinde …" />
        ) : phase === 'playing' && me?.teamId ? (
          <>
            <MatchProgress state={state} stage={false} />
            <PhaseView state={state} role="host" stageOnly={false} playerId={playerId} canDispatch={canDispatch} send={send} />
            <div className="sticky bottom-0 z-30 -mx-4 bg-gradient-to-t from-navy-900 via-navy-900/95 to-transparent px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-4">
              <HostActionBar state={state} canDispatch={canDispatch} send={send} hint={HOST_PLAYER_HINT} />
            </div>
          </>
        ) : phase === 'playing' ? (
          <>
            <MatchProgress state={state} stage={false} />
            <div className="sticky top-0 z-30 -mx-4 bg-navy-900/95 px-4 py-2 backdrop-blur">
              <HostActionBar state={state} canDispatch={canDispatch} send={send} complete />
            </div>
            <details className="rounded-card border-2 border-white/10 bg-navy-900/80 p-3">
              <summary className="min-h-[44px] cursor-pointer py-2 text-sm font-semibold text-white">
                Alle Bedienelemente (wie am TV)
              </summary>
              <div className="mt-3">
                <PhaseView state={state} role="host" stageOnly playerId={playerId} canDispatch={canDispatch} send={send} />
              </div>
            </details>
          </>
        ) : (
          <PhaseView state={state} role="host" stageOnly={!inRoster} playerId={playerId} canDispatch={canDispatch} send={send} />
        )}
      </div>
    </ScreenLayout>
  )
}

/**
 * Tastatur-Hinweis für den Host am TV. Vor dem Spiel immer sichtbar, im Spiel
 * nur, solange die Host-Steuerung eingeblendet ist (Publikum sieht ihn nicht).
 */
function StageKeyHint({ audience }: { audience: boolean }) {
  return (
    <div
      {...(audience ? { 'data-host-control': '' } : {})}
      className="fixed bottom-4 left-4 z-40 rounded-xl border border-white/15 bg-navy-900/90 px-3 py-2 text-xs text-ink-muted backdrop-blur"
      data-testid="stage-key-hint"
    >
      <kbd className="font-mono text-white">Leertaste</kbd>/<kbd className="font-mono text-white">→</kbd> auflösen & weiter ·{' '}
      <kbd className="font-mono text-white">F</kbd> Vollbild · <kbd className="font-mono text-white">H</kbd> Steuerung
    </div>
  )
}

/**
 * Presentation-Hero für die Master-Rolle: großer Room-Code, QR-Code für
 * Handy-Scan, kompakte Join-URL + Player-Zähler.
 *
 * Wird auf dem großen Bildschirm (TV/Beamer) angezeigt, damit die Gäste
 * mit ihrem Handy einfach den QR scannen können — er zeigt auf
 * `<origin>/room?code=<CODE>`, wo die Entry-Page den Code bereits
 * vorbelegt und nur nach dem Namen fragt.
 */
function MasterHero({
  roomCode,
  playerCount,
  onCopyCode,
}: {
  roomCode: string
  playerCount: number
  onCopyCode: () => void
}) {
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  const joinUrl = `${origin}/room?code=${roomCode}`
  return (
    <Card className="border-brand-purple/40 bg-brand-purple/[0.06] p-4 md:p-6">
      <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-center md:gap-6">
        <div className="min-w-0 space-y-3">
          <div className="text-xs uppercase tracking-[0.32em] text-brand-purple-soft">
            Master-Screen · Handy scannen zum Beitreten
          </div>
          <button
            onClick={onCopyCode}
            title="Kopieren"
            className="group flex items-center gap-3 text-left"
          >
            <span className="font-mono text-6xl font-bold tracking-[0.16em] text-white md:text-7xl">
              {roomCode}
            </span>
            <Copy className="h-5 w-5 text-white/60 transition-colors group-hover:text-brand-purple-soft" />
          </button>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-white/70">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              {playerCountLabel(playerCount)}
            </span>
            <span className="font-mono text-white/75">{joinUrl}</span>
          </div>
        </div>
        <div className="flex flex-col items-center gap-1">
          <div className="rounded-xl bg-white p-2">
            <QRCodeSVG
              value={joinUrl}
              size={300}
              level="M"
              marginSize={0}
            />
          </div>
          <div className="text-sm uppercase tracking-[0.22em] text-white/80">
            Mit dem Handy scannen
          </div>
        </div>
      </div>
    </Card>
  )
}

/**
 * Kompakter Master-Header während Playing/Scoreboard: nur der Room-Code,
 * damit spät-joinende Gäste ihn noch abtippen könnten. Der QR fliegt raus —
 * die Show soll dominieren.
 */
/** Schmaler Identitäts-Streifen für Spieler während der Fragen (ohne Room-Code). */
function PlayerInGameStrip({
  teamName,
  teamColor,
  playerName,
}: {
  teamName: string | null
  teamColor: string | null | undefined
  playerName: string
}) {
  return (
    <div className="flex items-center justify-end gap-2 px-1 text-sm font-semibold text-white">
      {teamColor && (
        <span
          className="h-2.5 w-2.5 rounded-full"
          style={{ background: teamColor, boxShadow: `0 0 8px ${teamColor}` }}
          aria-hidden
        />
      )}
      <span className="text-ink-muted">{teamName ?? 'Spieler:in'}</span>
      <span>· {playerName}</span>
    </div>
  )
}

function MasterCompactHeader({
  roomCode,
  onCopyCode,
}: {
  roomCode: string
  onCopyCode: () => void
}) {
  return (
    <Card className="border-brand-purple/30 bg-brand-purple/[0.04] p-3">
      <div className="flex items-center gap-3">
        <div className="text-xs uppercase tracking-[0.32em] text-brand-purple-soft">
          Raum
        </div>
        <button
          type="button"
          onClick={onCopyCode}
          className="inline-flex items-center gap-2 font-mono text-2xl font-bold tracking-[0.24em] text-white hover:text-brand-purple-soft"
        >
          {roomCode}
          <Copy className="h-3.5 w-3.5 text-white/60" />
        </button>
      </div>
    </Card>
  )
}

function StatusBadge({ status }: { status: ReturnType<typeof useRoomSync>['status'] }) {
  const map = {
    idle: { label: 'Warte', tone: 'bg-white/10 text-white/60' },
    connecting: { label: 'Verbindung', tone: 'bg-blue-500/20 text-blue-200' },
    joining: { label: 'Betrete Raum', tone: 'bg-blue-500/20 text-blue-200' },
    joined: { label: 'Verbunden', tone: 'bg-emerald-500/20 text-emerald-200' },
    reconnecting: {
      label: 'Reconnect',
      tone: 'bg-amber-500/20 text-amber-200',
    },
    error: { label: 'Fehler', tone: 'bg-red-500/20 text-red-200' },
  }[status]
  return (
    <span
      className={cn(
        // Feste Breite: Statuswechsel („Verbunden" ↔ „Betrete Raum") verschiebt den Header nicht.
        'inline-flex w-24 flex-shrink-0 items-center justify-center gap-1.5 rounded-full px-2 py-1 text-xs font-medium whitespace-nowrap sm:w-28',
        map.tone,
      )}
    >
      {(status === 'connecting' || status === 'joining' || status === 'reconnecting') && (
        <Loader2 className="h-3 w-3 animate-spin" />
      )}
      {map.label}
    </span>
  )
}

function LoadingCard({ label }: { label: string }) {
  return (
    <Card className="flex items-center gap-3 p-6 text-white/80">
      <Loader2 className="h-5 w-5 animate-spin text-brand-purple-soft" />
      <span>{label}</span>
    </Card>
  )
}

function PhaseView({
  state,
  role,
  stageOnly,
  playerId,
  canDispatch,
  send,
}: {
  state: GameState
  role: 'player' | 'host'
  stageOnly: boolean
  playerId: string | null
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  const isHost = role === 'host'
  switch (state.phase) {
    case 'setup':
      return (
        <SetupPhaseView
          state={state}
          isHost={isHost}
          canDispatch={canDispatch}
          send={send}
        />
      )
    case 'lobby':
      return (
        <LobbyPhaseView
          state={state}
          role={role}
          stageOnly={stageOnly}
          playerId={playerId}
          canDispatch={canDispatch}
          send={send}
        />
      )
    case 'playing': {
      // Stechen: nur die Gleichstands-Teams spielen. Die anderen sehen zu
      // (Views bekommen nur die beteiligten Teams, Zuschauer können nicht tippen).
      const tb = state.tiebreak ?? null
      if (tb && state.round) {
        const me = playerId ? state.round.players.find((p) => p.id === playerId) : null
        const spectator = !!me && !tb.teamIds.includes(me.teamId ?? '')
        const tbState: GameState = {
          ...state,
          tiebreak: null,
          round: { ...state.round, teams: state.round.teams.filter((t) => tb.teamIds.includes(t.id)) },
        }
        return (
          <div className="space-y-3">
            {spectator && (
              <Card className="p-3 text-center text-sm text-amber-100" role="status" data-testid="tiebreak-spectator">
                ⚔️ Stechen — euer Team schaut diesmal zu.
              </Card>
            )}
            <PhaseView
              state={tbState}
              role={role}
              stageOnly={stageOnly}
              playerId={playerId}
              canDispatch={canDispatch && (!spectator || isHost)}
              send={send}
            />
          </div>
        )
      }
      // Pro live.kind ein optimierter View. Fallback: generischer State-Dump.
      const live = state.live
      if (live?.kind === 'flash') {
        return (
          <FlashRoomView
            state={state}
            live={live}
            playerId={playerId}
            isHost={isHost}
            canDispatch={canDispatch}
            send={send}
          />
        )
      }
      if (live?.kind === 'category-duel') {
        return (
          <CategoryDuelRoomView
            state={state}
            live={live}
            playerId={playerId}
            isHost={isHost}
            canDispatch={canDispatch}
            send={send}
          />
        )
      }
      if (live?.kind === 'player-spotlight') {
        return (
          <SpotlightRoomView
            state={state}
            live={live}
            playerId={playerId}
            isHost={isHost}
            canDispatch={canDispatch}
            send={send}
          />
        )
      }
      if (live?.kind === 'around-corner') {
        return (
          <AroundCornerRoomView
            live={live}
            playerId={playerId}
            state={state}
            isHost={isHost}
            canDispatch={canDispatch}
            send={send}
          />
        )
      }
      if (live?.kind === 'points-ladder') {
        return <LadderRoomView state={state} live={live} playerId={playerId} isHost={isHost} canDispatch={canDispatch} send={send} />
      }
      if (live?.kind === 'sprinter') {
        return <SprinterRoomView state={state} live={live} playerId={playerId} isHost={isHost} canDispatch={canDispatch} send={send} />
      }
      if (live?.kind === 'elimination') {
        return <EliminationRoomView state={state} live={live} playerId={playerId} isHost={isHost} canDispatch={canDispatch} send={send} />
      }
      if (live?.kind === 'category-board') {
        return <BoardRoomView state={state} live={live} playerId={playerId} isHost={isHost} canDispatch={canDispatch} send={send} />
      }
      if (live?.kind === 'duel-1v1') {
        return <DuelRoomView state={state} live={live} playerId={playerId} isHost={isHost} canDispatch={canDispatch} send={send} />
      }
      if (live?.kind === 'experts') {
        return <ExpertsRoomView state={state} live={live} playerId={playerId} isHost={isHost} canDispatch={canDispatch} send={send} />
      }
      if (live?.kind === 'hum-duel') {
        return <HumRoomView state={state} live={live} playerId={playerId} isHost={isHost} canDispatch={canDispatch} send={send} />
      }
      if (live?.kind === 'song-year') {
        return <YearRoomView state={state} live={live} playerId={playerId} isHost={isHost} canDispatch={canDispatch} send={send} />
      }
      if (live?.kind === 'geoguess') {
        return <GeoRoomView state={state} live={live} playerId={playerId} isHost={isHost} canDispatch={canDispatch} send={send} />
      }
      if (live?.kind === 'blindguess') {
        return <PictureRoomView state={state} live={live} playerId={playerId} isHost={isHost} canDispatch={canDispatch} send={send} />
      }
      return <PlayingPhaseView state={state} canDispatch={canDispatch} send={send} />
    }
    case 'scoreboard':
      return (
        <ScoreboardPhaseView
          state={state}
          isHost={isHost}
          stage={stageOnly}
          canDispatch={canDispatch}
          send={send}
        />
      )
  }
}

/** „1 Spieler:in im Raum" / „3 Spieler:innen im Raum" — ein Begriff überall. */
function playerCountLabel(n: number): string {
  return `${n} ${n === 1 ? 'Spieler:in' : 'Spieler:innen'} im Raum`
}

/** Room-Code aus der URL (/room/ABCD) — für Teilen-Links in Unterkomponenten. */
function roomCodeFromPath(): string {
  const m = window.location.pathname.match(/\/room\/([^/?#]+)/)
  return m ? decodeURIComponent(m[1]).toUpperCase() : ''
}

function SetupPhaseView({
  state,
  isHost,
  canDispatch,
  send,
}: {
  state: GameState
  isHost: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  const readyModes = MODES.filter((m) => m.status === 'ready')
  const selectedCount = state.draft.selectedModes.length
  const minutes = minutesForModes(state.draft.selectedModes, state.draft.teams.length)
  // Setup ist Show-Runner-Territorium — Player warten, bis der Host die Lobby öffnet.
  if (!isHost) {
    return (
      <div className="space-y-4">
        <LobbySteps current={0} />
        <ShowPanel accent eyebrow="Gleich geht’s los" title="Der Host wählt die Spielmodi">
          <p className="text-sm text-ink-muted">
            Sobald die Lobby offen ist, wählst du dein Team und deine Interessen. Bis dahin kannst du
            dein Profil anpassen.
          </p>
          <Link to="/profil" className="inline-flex text-sm font-semibold text-brand-cyan-soft hover:text-brand-cyan">
            Avatar & Profil bearbeiten →
          </Link>
          <div className="flex justify-center gap-1.5 pt-2" aria-hidden>
            {[0, 1, 2].map((i) => (
              <span
                key={i}
                className="h-2 w-2 animate-pulse rounded-full bg-brand-purple"
                style={{ animationDelay: `${i * 200}ms` }}
              />
            ))}
          </div>
        </ShowPanel>
      </div>
    )
  }
  return (
    <div className="space-y-4">
      <LobbySteps current={0} />
      <DirectorPanel
        playerCount={6}
        teamCount={state.draft.teams.length}
        playersWithInterests={0}
        disabled={!canDispatch}
        onApply={(modes) => send({ type: 'SET_MODE_SELECTION', modeIds: modes })}
        hint="Wähl die Dauer — in der Lobby kannst du mit den Interessen der Gruppe neu mischen."
      />
      <ShowPanel
        eyebrow="Schritt 1"
        title="Welche Modi spielt ihr?"
        action={<span className="text-xs text-ink-muted">{selectedCount} gewählt · ~{minutes} min</span>}
      >
        <div className="grid gap-2 sm:grid-cols-2">
          {readyModes.map((mode) => (
            <ModeTile
              key={mode.id}
              mode={mode}
              selected={state.draft.selectedModes.includes(mode.id)}
              onToggle={() => send({ type: 'TOGGLE_MODE', modeId: mode.id })}
              disabled={!canDispatch}
            />
          ))}
        </div>
      </ShowPanel>

      <ShowPanel
        eyebrow="Teams"
        title={`${state.draft.teams.length} Teams`}
        action={
          <Button size="md" variant="secondary" onClick={() => send({ type: 'ADD_TEAM' })} disabled={!canDispatch}>
            + Team
          </Button>
        }
      >
        <div className="flex flex-wrap gap-2">
          {state.draft.teams.map((team) => {
            const hex = getTeamColorHex(team.color)
            return (
              <span
                key={team.id}
                className="inline-flex items-center gap-2 rounded-full border-2 bg-navy-900/70 py-1 pl-3 pr-1"
                style={{ borderColor: `${hex}99` }}
              >
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: hex }} />
                <span className="text-sm font-semibold text-white">{team.name}</span>
                <button
                  type="button"
                  aria-label={`${team.name} entfernen`}
                  onClick={() => send({ type: 'REMOVE_TEAM', teamId: team.id })}
                  disabled={!canDispatch || state.draft.teams.length <= 2}
                  className="flex h-7 w-7 items-center justify-center rounded-full text-ink-muted hover:bg-white/10 hover:text-white disabled:opacity-30"
                >
                  ×
                </button>
              </span>
            )
          })}
        </div>
      </ShowPanel>

      <StickyCta hint={!canDispatch ? 'Verbindung wird aufgebaut …' : selectedCount === 0 ? 'Wähle mindestens einen Modus' : undefined}>
        <Button
          size="lg"
          variant="primary"
          onClick={() => send({ type: 'INIT_MULTIPLAYER_ROUND' })}
          disabled={!canDispatch || selectedCount === 0}
          className="w-full"
        >
          Lobby öffnen
        </Button>
      </StickyCta>
    </div>
  )
}

function LobbyPhaseView({
  state,
  role,
  stageOnly,
  playerId,
  canDispatch,
  send,
}: {
  state: GameState
  role: 'player' | 'host'
  stageOnly: boolean
  playerId: string | null
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  if (!state.round) return <LoadingCard label="Lade Spiel …" />
  const round = state.round
  const isHost = role === 'host'
  const pool = round.players.filter((p) => p.teamId === null)
  const readyToStart = round.players.length > 0 && pool.length === 0
  const myPlayer =
    !stageOnly && playerId ? round.players.find((p) => p.id === playerId) ?? null : null
  const modeNames = round.gameModes.map((id) => MODES_BY_ID[id]?.name).filter(Boolean)

  return (
    <div className="space-y-4">
      <LobbySteps current={readyToStart ? 2 : 1} />

      {/* Handy: Team-Wahl zuerst (große, ganz tippbare Karten), dann Profil,
          Interessen optional und eingeklappt, Raum-Infos zuletzt. */}
      <ShowPanel eyebrow="Teams" title={readyToStart ? 'Alle sind eingeteilt' : myPlayer && !myPlayer.teamId ? 'Wähl dein Team' : 'Wählt eure Teams'}>
        <div className="grid gap-2 sm:grid-cols-2">
          {round.teams.map((team) => (
            <TeamCard
              key={team.id}
              team={team}
              members={round.players.filter((p) => p.teamId === team.id)}
              myPlayerId={playerId}
              onJoin={
                myPlayer
                  ? () => send({ type: 'MOVE_PLAYER_TO_TEAM', playerId: myPlayer.id, teamId: team.id })
                  : undefined
              }
              joinDisabled={!canDispatch}
            />
          ))}
        </div>
        {pool.length > 0 && (
          <div className="rounded-2xl border-2 border-dashed border-white/15 p-3">
            <div className="eyebrow mb-2 text-ink-muted">Noch ohne Team ({pool.length})</div>
            <ul className="space-y-1.5">
              {pool.map((p) => (
                <PlayerLine key={p.id} player={p} isMe={p.id === playerId} />
              ))}
            </ul>
          </div>
        )}
        {isHost && round.players.length > 1 && (
          <Button data-host-control variant="ghost" size="md" onClick={() => send({ type: 'SHUFFLE_PLAYERS' })} disabled={!canDispatch} className="w-full">
            Teams zufällig auslosen
          </Button>
        )}
      </ShowPanel>

      {myPlayer && (
        <>
          <PlayerSelfCard state={state} me={myPlayer} canDispatch={canDispatch} send={send} />
          <PlayerInterestsPanel me={myPlayer} send={send} disabled={!canDispatch} defaultCollapsed />
        </>
      )}

      <ShowPanel eyebrow={round.name} title={playerCountLabel(round.players.length)}>
        <InviteButton roomCode={roomCodeFromPath()} />
        <div className="flex flex-wrap gap-1.5">
          {modeNames.map((name) => (
            <span key={name} className="rounded-full border border-brand-purple/40 bg-brand-purple/10 px-2.5 py-0.5 text-xs text-brand-purple-soft">
              {name}
            </span>
          ))}
        </div>
      </ShowPanel>

      {isHost && (
        <DirectorPanel
          playerCount={round.players.length}
          teamCount={round.teams.length}
          playersWithInterests={round.players.filter((p) => p.interests.length > 0).length}
          disabled={!canDispatch}
          onApply={(modes) => send({ type: 'SET_ROUND_MODES', modes })}
          hint="Mischt den Abend mit den Interessen eurer Gruppe neu."
        />
      )}
      {isHost && <LobbyModesPanel selected={round.gameModes} canDispatch={canDispatch} send={send} />}

      <StickyCta
        hint={
          !readyToStart
            ? `${pool.length} ${pool.length === 1 ? 'Spieler:in wählt' : 'Spieler:innen wählen'} noch ein Team`
            : !isHost
              ? 'Alle bereit — der Host startet'
              : stageOnly
                ? 'Alle bereit — starte das Spiel'
                : undefined
        }
      >
        <Button data-host-control
          size="lg"
          variant="primary"
          onClick={() => send({ type: 'START_PLAYING' })}
          disabled={!canDispatch || !readyToStart || !isHost}
          className="w-full"
        >
          {isHost ? 'Spiel starten' : readyToStart ? 'Wartet auf den Host' : 'Wartet auf Team-Auswahl'}
        </Button>
      </StickyCta>
    </div>
  )
}

/** Host darf in der Lobby noch Modi anpassen — ohne Roster-Reset. */
function LobbyModesPanel({
  selected,
  canDispatch,
  send,
}: {
  selected: readonly GameModeId[]
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  const readyModes = useMemo(() => MODES.filter((m) => m.status === 'ready'), [])
  const selectedSet = useMemo(() => new Set(selected), [selected])
  const toggle = (id: GameModeId) => {
    if (!canDispatch) return
    const next = selectedSet.has(id) ? selected.filter((m) => m !== id) : [...selected, id]
    if (next.length === 0) return // mindestens ein Modus
    send({ type: 'SET_ROUND_MODES', modes: next })
  }
  return (
    <ShowPanel eyebrow="Host" title={`Modi (${selected.length})`}>
      <div className="grid gap-2 sm:grid-cols-2">
        {readyModes.map((mode) => (
          <ModeTile
            key={mode.id}
            mode={mode}
            compact
            selected={selectedSet.has(mode.id)}
            onToggle={() => toggle(mode.id)}
            disabled={!canDispatch}
          />
        ))}
      </div>
    </ShowPanel>
  )
}

/**
 * Karte für den eigenen Player: Avatar, Name, Titel, aktuelles Team.
 * Team-Wechsel läuft über „Beitreten" an den Team-Karten, Avatar über /profil.
 */
function PlayerSelfCard({
  state,
  me,
  canDispatch,
  send,
}: {
  state: GameState
  me: Player
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  if (!state.round) return null
  const team = state.round.teams.find((t) => t.id === me.teamId) ?? null
  const hex = team ? getTeamColorHex(team.color) : undefined
  return (
    <ShowPanel accent eyebrow="Das bist du">
      <div className="flex items-center gap-3">
        <AvatarBadge avatar={me.avatar} size="lg" teamHex={hex} name={me.name} className="flex-shrink-0" />
        <div className="min-w-0 flex-1 space-y-1">
          <label className="block">
            <span className="sr-only">Anzeige-Name</span>
            <input
              value={me.name}
              onChange={(e) => send({ type: 'SET_PLAYER_NAME', playerId: me.id, name: e.target.value })}
              disabled={!canDispatch}
              className="w-full rounded-xl bg-white/10 px-3 py-2 text-lg font-semibold text-white placeholder-white/55 disabled:opacity-50"
              placeholder="Dein Name"
              maxLength={40}
            />
          </label>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {me.avatar.title && (
              <span className="rounded-full bg-amber-300/15 px-2 py-0.5 font-semibold text-amber-200">{me.avatar.title}</span>
            )}
            {team ? (
              <span className="font-semibold" style={{ color: hex }}>
                {team.name}
              </span>
            ) : (
              <span className="text-brand-cyan-soft">Noch kein Team — oben eins wählen</span>
            )}
            <Link to="/profil" className="ml-auto text-brand-cyan-soft hover:text-brand-cyan">
              Avatar ändern
            </Link>
          </div>
        </div>
      </div>
    </ShowPanel>
  )
}

/**
 * Themen-Battle: 12-Kategorien-Grid × Multiple Choice.
 *
 * Ablauf pro Zug:
 *   1. Team-am-Zug wählt eine noch nicht gespielte Kategorie aus dem 12er-Grid
 *   2. Frage erscheint auf allen Screens (Options gemischt)
 *   3. Team-am-Zug klickt eine Option → State geht zu 'revealed'
 *   4. Alle sehen richtige + gewählte Antwort. Master (oder jeder) klickt „Weiter"
 *   5. Nächstes Team ist dran. Nach 12 Kategorien: FINISH_MODE
 *
 * Player-am-Zug = Player, deren `teamId === teams[currentTeamIndex].id`.
 * Master + andere Team-Spieler sehen den Status, dürfen aber nicht dispatchen
 * (server-seitig kein Block, aber UI-mäßig gesperrt).
 */
function CategoryDuelRoomView({
  state,
  live,
  playerId,
  isHost,
  canDispatch,
  send,
}: {
  state: GameState
  live: CategoryDuelLive
  playerId: string | null
  isHost: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  if (!state.round) return <LoadingCard label="Lade Spiel …" />

  const teams = state.round.teams
  const currentTeam = teams[live.currentTeamIndex] ?? null
  const myPlayer = playerId
    ? state.round.players.find((p) => p.id === playerId)
    : null
  // Zug-Berechtigung: eigener Player im Team-am-Zug (Player-Rolle) ODER Master.
  const isMyTurn = !!myPlayer && myPlayer.teamId === currentTeam?.id
  const isMaster = !myPlayer // Master ist nicht als Player im State
  const canPlayThisTurn = canDispatch && (isMyTurn || isMaster)

  return (
    <div className="space-y-3">
      {/* Header: Team-am-Zug + Scores */}
      <Card className="p-3">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <div className="text-xs uppercase tracking-[0.32em] text-brand-purple-soft">
              Themen-Battle
            </div>
            <div className="mt-0.5 flex items-center gap-2">
              {currentTeam && (
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ background: getTeamColorHex(currentTeam.color) }}
                />
              )}
              <span className="text-sm font-semibold text-white">
                {currentTeam?.name} am Zug
              </span>
              <span className="font-mono text-xs text-ink-muted">
                · {live.usedTopics.length} / {live.battleTopics.length}
              </span>
            </div>
          </div>
          <div className="ml-auto flex flex-wrap gap-2">
            {teams.map((team) => (
              <div
                key={team.id}
                className="flex items-center gap-1.5 rounded-lg bg-white/[0.04] px-2 py-1"
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ background: getTeamColorHex(team.color) }}
                />
                <span className="text-xs text-white/80">{team.name}</span>
                <span className="font-mono text-sm font-bold text-white">
                  {live.scores[team.id] ?? 0}
                </span>
              </div>
            ))}
          </div>
        </div>
      </Card>

      {/* Phase-abhängige Sub-View */}
      {live.phase === 'pick-topic' && (
        <CDPickTopicView
          live={live}
          canPlay={canPlayThisTurn}
          isMyTurn={isMyTurn}
          isMaster={isMaster}
          isHost={isHost}
          canDispatch={canDispatch}
          currentTeamName={currentTeam?.name ?? ''}
          send={send}
        />
      )}
      {live.phase === 'steal' && (
        <CDStealView
          live={live}
          myTeamId={myPlayer?.teamId ?? null}
          turnTeamId={currentTeam?.id ?? null}
          isMaster={isMaster}
          isHost={isHost}
          canDispatch={canDispatch}
          currentTeamName={currentTeam?.name ?? ''}
          send={send}
        />
      )}
      {live.phase === 'answering' && (
        <CDAnsweringView
          live={live}
          canPlay={canPlayThisTurn}
          isMyTurn={isMyTurn}
          isMaster={isMaster}
          currentTeamName={currentTeam?.name ?? ''}
          send={send}
        />
      )}
      {live.phase === 'revealed' && (
        <CDRevealedView
          teams={teams}
          live={live}
          isMaster={isMaster}
          isHost={isHost}
          canDispatch={canDispatch}
          send={send}
        />
      )}
    </div>
  )
}

function CDPickTopicView({
  live,
  canPlay,
  isMyTurn,
  isMaster,
  isHost,
  canDispatch,
  currentTeamName,
  send,
}: {
  live: CategoryDuelLive
  canPlay: boolean
  isMyTurn: boolean
  isMaster: boolean
  isHost: boolean
  canDispatch: boolean
  currentTeamName: string
  send: (a: GameAction) => void
}) {
  const used = new Set<Topic>(live.usedTopics)
  const pending = live.pendingTopic ?? null
  const pendingDef = pending ? TOPICS_BY_ID[pending] : null
  const pickSeconds = live.pickSeconds ?? CD_PICK_SECONDS
  // Timer: läuft die Zeit ab, bestätigt das Team am Zug bzw. der Host die aktuelle Wahl.
  const remaining = useSprintCountdown(live.pickStartedAt ?? null, pickSeconds, () => {
    if (canDispatch && (isMyTurn || isHost) && live.pendingTopic) send({ type: 'CD_CONFIRM_TOPIC' })
  })
  const secondsLeft = Math.max(0, Math.ceil(remaining))
  const canConfirm = canDispatch && !!pending && (isMyTurn || isHost)
  return (
    <div className="space-y-3">
      <Card className={cn(isMaster ? 'p-6' : 'p-4')}>
        <div
          className={cn(
            'text-center text-white/80',
            isMaster ? 'text-xl md:text-2xl' : 'text-sm',
          )}
        >
          {isMyTurn ? (
            <>Wählt eine Kategorie — jede:r im Team darf umwählen, dann bestätigen.</>
          ) : isMaster ? (
            <>
              <strong className="text-white">{currentTeamName}</strong> wählt eine Kategorie
            </>
          ) : (
            <>{currentTeamName} wählt eine Kategorie …</>
          )}
        </div>
        <div className="mt-2 flex items-center justify-center gap-3 text-xs text-ink-muted" aria-live="polite">
          <span className={cn('font-mono font-bold', secondsLeft <= 5 ? 'text-wrong' : 'text-white/80', isMaster && 'text-lg')}>
            ⏱ {secondsLeft} s
          </span>
          <span>
            {pendingDef ? (
              <>
                Gewählt: <strong className="text-white">{pendingDef.emoji} {pendingDef.label}</strong>
              </>
            ) : (
              'Noch nichts gewählt'
            )}
          </span>
        </div>
        <div className="mt-1 text-center text-[11px] text-ink-muted">
          300–500 Punkte je nach Schwierigkeit · euer Lieblingsthema ist schwerer, bringt aber mehr
        </div>
      </Card>
      <div
        className={cn(
          'grid gap-2',
          isMaster
            ? 'grid-cols-3 md:grid-cols-4 md:gap-4'
            : 'grid-cols-3 sm:grid-cols-4',
        )}
      >
        {live.battleTopics.map((topicId) => {
          const topic = TOPICS_BY_ID[topicId]
          if (!topic) return null
          const isUsed = used.has(topic.id)
          const isPending = pending === topic.id
          const disabled = isUsed || !canPlay
          return (
            <button
              key={topic.id}
              type="button"
              aria-pressed={isPending}
              onClick={() => send({ type: 'CD_PICK_TOPIC', topic: topic.id })}
              disabled={disabled}
              className={cn(
                'flex flex-col items-center rounded-lg border-2 text-center transition-all backdrop-blur-sm',
                isMaster ? 'gap-2 px-3 py-6' : 'gap-1 px-2 py-3',
                isUsed
                  ? 'border-white/10 bg-navy-900/80 opacity-40'
                  : isPending
                    ? 'border-amber-300 bg-amber-300/15 text-white shadow-[0_0_22px_-6px_#FCD34D]'
                    : canPlay
                      ? 'border-brand-purple/70 bg-navy-800/90 text-white shadow-[0_0_18px_-8px_#7C5CFF] hover:border-brand-purple-soft hover:bg-navy-700/95'
                      : 'border-white/20 bg-navy-800/85 text-white/75',
              )}
            >
              <span
                className={isMaster ? 'text-5xl md:text-6xl' : 'text-2xl'}
                aria-hidden
              >
                {topic.emoji}
              </span>
              <span
                className={cn(
                  'font-medium',
                  isMaster ? 'text-base md:text-lg' : 'text-xs',
                )}
              >
                {topic.label}
              </span>
              {isUsed && (
                <span
                  className={cn(
                    'uppercase tracking-wider text-white/60',
                    'text-xs',
                  )}
                >
                  gespielt
                </span>
              )}
            </button>
          )
        })}
      </div>
      {(isMyTurn || isHost) && (
        <Button data-host-control
          size="lg"
          variant="primary"
          onClick={() => send({ type: 'CD_CONFIRM_TOPIC' })}
          disabled={!canConfirm}
          className={cn('w-full', isMaster && 'h-16 text-lg')}
        >
          {pendingDef ? `${pendingDef.label} bestätigen` : 'Erst eine Kategorie wählen'}
        </Button>
      )}
    </div>
  )
}

/** Themen-Battle: falsch beantwortet — die anderen Teams dürfen stehlen. */
function CDStealView({
  live,
  myTeamId,
  turnTeamId,
  isMaster,
  isHost,
  canDispatch,
  currentTeamName,
  send,
}: {
  live: CategoryDuelLive
  myTeamId: string | null
  turnTeamId: string | null
  isMaster: boolean
  isHost: boolean
  canDispatch: boolean
  currentTeamName: string
  send: (a: GameAction) => void
}) {
  const question = live.activeQuestion
  const topicDef = live.activeTopic ? TOPICS_BY_ID[live.activeTopic] : null
  if (!question) return <LoadingCard label="Lade Frage …" />
  const canSteal = canDispatch && !!myTeamId && myTeamId !== turnTeamId
  const half = Math.floor((live.activePoints ?? live.pointsPerQuestion) / 2)
  return (
    <>
      <QuestionCard
        text={question.question}
        isMaster={isMaster}
        revealedTone={null}
        eyebrow={topicDef ? `${topicDef.emoji} ${topicDef.label}` : null}
      />
      <Card className="border-amber-300/50 bg-amber-300/10 p-3 text-center text-sm text-amber-100" role="status">
        {currentTeamName} lag falsch. <strong>Steal!</strong>{' '}
        {canSteal ? `Wer zuerst richtig antwortet, holt ${half} Punkte.` : `Die anderen Teams dürfen stehlen (${half} Punkte).`}
      </Card>
      <ShowAnswers
        options={live.shuffledOptions}
        correctIdx={null}
        disabledIdx={live.selectedRenderedIndex}
        onSelect={(idx) => myTeamId && send({ type: 'CD_STEAL_ANSWER', teamId: myTeamId, renderedIndex: idx })}
        canClick={canSteal}
        stage={isMaster}
      />
      {isHost && (
        <Button data-host-control size="lg" variant="secondary" onClick={() => send({ type: 'CD_STEAL_PASS' })} disabled={!canDispatch} className="w-full">
          Niemand stiehlt — auflösen
        </Button>
      )}
    </>
  )
}

function CDAnsweringView({
  live,
  canPlay,
  isMyTurn,
  isMaster,
  currentTeamName,
  send,
}: {
  live: CategoryDuelLive
  canPlay: boolean
  isMyTurn: boolean
  isMaster: boolean
  currentTeamName: string
  send: (a: GameAction) => void
}) {
  const question = live.activeQuestion
  const topicDef = live.activeTopic ? TOPICS_BY_ID[live.activeTopic] : null
  if (!question) return <LoadingCard label="Lade Frage …" />

  return (
    <>
      <QuestionCard
        text={question.question}
        isMaster={isMaster}
        revealedTone={null}
        eyebrow={topicDef ? `${topicDef.emoji} ${topicDef.label}` : null}
      />

      <ShowAnswers
        options={live.shuffledOptions}
        correctIdx={null}
        onSelect={(idx) => send({ type: 'CD_SELECT_ANSWER', renderedIndex: idx })}
        canClick={canPlay}
        stage={isMaster}
      />

      {!canPlay && (
        <p className="text-center text-xs text-ink-muted">
          {isMyTurn ? (
            <>Verbindung nicht bereit …</>
          ) : isMaster ? (
            <>{currentTeamName} beantwortet die Frage.</>
          ) : (
            <>{currentTeamName} beantwortet die Frage. Warten …</>
          )}
        </p>
      )}
    </>
  )
}

function CDRevealedView({
  teams,
  live,
  isMaster,
  isHost,
  canDispatch,
  send,
}: {
  teams: readonly Team[]
  live: CategoryDuelLive
  isMaster: boolean
  isHost: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  const question = live.activeQuestion
  const topicDef = live.activeTopic ? TOPICS_BY_ID[live.activeTopic] : null
  if (!question) return <LoadingCard label="Reveal …" />

  const selectedIdx = live.selectedRenderedIndex
  const correctIdx = live.correctRenderedIndex
  const wasCorrect = selectedIdx === correctIdx
  const stealTeam = live.stealTeamId ? teams.find((t) => t.id === live.stealTeamId) : null
  const points = live.activePoints ?? live.pointsPerQuestion

  return (
    <>
      <Card className="p-3 text-center text-sm text-white/85" role="status">
        {wasCorrect
          ? `Richtig! +${points} Punkte`
          : stealTeam
            ? live.stealOutcome === 'correct'
              ? `Steal geglückt: ${stealTeam.name} +${Math.floor(points / 2)}`
              : `Steal von ${stealTeam.name} daneben`
            : 'Leider falsch — kein Steal'}
      </Card>
      <QuestionCard
          questionId={question?.id}
        text={question.question}
        isMaster={isMaster}
        revealedTone={wasCorrect ? 'correct' : 'wrong'}
        explanation={question.explanation}
        eyebrow={topicDef ? `${topicDef.emoji} ${topicDef.label}` : null}
      />

      <ShowAnswers
        options={live.shuffledOptions}
        correctIdx={correctIdx}
        myPick={selectedIdx ?? undefined}
        onSelect={() => {}}
        canClick={false}
        stage={isMaster}
      />

      <Button data-host-control
        size="lg"
        variant="primary"
        onClick={() => send({ type: 'CD_NEXT_TURN' })}
        disabled={!canDispatch || !isHost}
        className={cn('w-full', isMaster && 'h-16 text-lg')}
      >
        {live.usedTopics.length >= live.battleTopics.length ? 'Modus beenden' : 'Nächster Zug'}
      </Button>
    </>
  )
}

// ---------- Spotlight (Player-Heimspiel) -----------------------------------

/**
 * Spotlight-Modus („Heimspiel"): jeder Spieler mit Interessen bekommt eine
 * Frage aus einem seiner Topics. Er antwortet zuerst frei (mündlich), Master
 * markiert richtig oder falsch. Bei falsch: Gegenteam bekommt Multiple-Choice
 * (halbe Punkte).
 *
 * Semantik im Multi-Device:
 *   - Master oder aktueller Player klickt „Richtig!"/„Falsch"
 *   - Nur Nicht-Team-Mitglieder des aktiven Spielers sehen Steal-Options
 *   - Alle sehen die Auflösung
 */
function SpotlightRoomView({
  state,
  live,
  playerId,
  isHost,
  canDispatch,
  send,
}: {
  state: GameState
  live: SpotlightLive
  playerId: string | null
  isHost: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  if (!state.round) return <LoadingCard label="Lade Spiel …" />

  const activePlayer = live.activePlayerId
    ? state.round.players.find((p) => p.id === live.activePlayerId)
    : null
  const activeTeam = activePlayer
    ? state.round.teams.find((t) => t.id === activePlayer.teamId) ?? null
    : null
  const topicDef = live.activeTopic ? TOPICS_BY_ID[live.activeTopic] : null
  const question = live.activeQuestion

  const myPlayer = playerId
    ? state.round.players.find((p) => p.id === playerId)
    : null
  const isMaster = !myPlayer
  const isMyTurn = !!myPlayer && myPlayer.id === live.activePlayerId
  const isTeamMate = !!myPlayer && !isMyTurn && myPlayer.teamId === activePlayer?.teamId
  const isOpponent = !!myPlayer && myPlayer.teamId !== activePlayer?.teamId
  // Welle 4: Ein mitspielender Host bekommt die Lösung nur, wenn er fair bewerten darf.
  const hostJudges = isHost && !isMaster && live.correctRenderedIndex !== HIDDEN_CORRECT_INDEX

  if (live.phase === 'empty') {
    return (
      <Card className="space-y-2 p-6 text-center">
        <div className="text-lg text-white/80">
          Keine spielbaren Interessen im Roster.
        </div>
        <Button data-host-control
          size="lg"
          variant="primary"
          onClick={() => send({ type: 'FINISH_MODE' })}
          disabled={!canDispatch || !isHost}
          className={cn('w-full', isMaster && 'h-16 text-lg')}
        >
          Modus überspringen
        </Button>
      </Card>
    )
  }

  return (
    <div className="space-y-3">
      {/* Header */}
      <Card className={cn('p-3', isMaster && 'p-4')}>
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <div className="text-xs uppercase tracking-[0.32em] text-brand-pink-soft">
              Spotlight
            </div>
            <div
              className={cn(
                'mt-0.5 font-mono text-white',
                isMaster ? 'text-lg' : 'text-sm',
              )}
            >
              Zug {live.currentIndex + 1} / {live.playerOrder.length}
            </div>
          </div>
          <div className="ml-auto flex flex-wrap gap-2">
            {state.round.teams.map((team) => (
              <div
                key={team.id}
                className={cn(
                  'flex items-center gap-1.5 rounded-lg bg-white/[0.04]',
                  isMaster ? 'px-3 py-2' : 'px-2 py-1',
                )}
              >
                <span
                  className={cn('rounded-full', isMaster ? 'h-3 w-3' : 'h-2 w-2')}
                  style={{ background: getTeamColorHex(team.color) }}
                />
                <span className={cn('text-white/80', isMaster ? 'text-sm' : 'text-xs')}>
                  {team.name}
                </span>
                <span
                  className={cn(
                    'font-mono font-bold text-white tabular-nums',
                    isMaster ? 'text-2xl' : 'text-sm',
                  )}
                >
                  {live.scores[team.id] ?? 0}
                </span>
              </div>
            ))}
          </div>
        </div>
      </Card>

      {/* Aktiver Spieler + Topic */}
      {activePlayer && (
        <Card
          className={cn(
            'flex items-center gap-3 border-brand-pink/40 bg-brand-pink/[0.06]',
            isMaster ? 'p-6' : 'p-3',
          )}
        >
          <AvatarBadge
            avatar={activePlayer.avatar}
            size={isMaster ? 'xl' : 'lg'}
            teamHex={activeTeam ? getTeamColorHex(activeTeam.color) : undefined}
            name={activePlayer.name}
            className="flex-shrink-0"
          />
          <div className="min-w-0 flex-1">
            <div
              className={cn(
                'font-semibold text-white',
                isMaster ? 'text-2xl md:text-3xl' : 'text-base',
              )}
            >
              {activePlayer.name || 'Namenlos'}
              {activePlayer.avatar.title && (
                <span className="ml-2 rounded-full bg-amber-300/15 px-2 py-0.5 align-middle text-xs font-semibold text-amber-200">
                  {activePlayer.avatar.title}
                </span>
              )}
            </div>
            <div className={cn('text-white/70', isMaster ? 'text-base' : 'text-xs')}>
              {activeTeam?.name}
              {topicDef && (
                <>
                  {' · '}
                  <span aria-hidden>{topicDef.emoji}</span> {topicDef.label}
                </>
              )}
            </div>
          </div>
        </Card>
      )}

      {/* Frage */}
      {question ? (
        <QuestionCard
          questionId={question?.id}
          text={question.question}
          isMaster={isMaster}
          revealedTone={
            live.phase === 'revealed' ? (live.primaryOutcome === 'correct' ? 'correct' : 'wrong') : null
          }
          explanation={question.explanation}
          eyebrow={topicDef ? `${topicDef.emoji} ${topicDef.label}` : null}
        />
      ) : (
        <LoadingCard label="Frage wird geladen …" />
      )}

      {/* Phase-abhängige Interaktion */}
      {live.phase === 'primary' && question && (
        <SpotlightPrimaryPanel
          isMaster={isMaster}
          hostJudgeSolution={hostJudges ? live.shuffledOptions[live.correctRenderedIndex] ?? null : null}
          isMyTurn={isMyTurn}
          isTeamMate={isTeamMate}
          canDispatch={canDispatch}
          playerName={activePlayer?.name ?? ''}
          shuffledOptions={live.shuffledOptions}
          send={send}
        />
      )}

      {live.phase === 'steal' && question && (
        <SpotlightStealPanel
          isMaster={isMaster}
          isOpponent={isOpponent}
          canDispatch={canDispatch}
          shuffledOptions={live.shuffledOptions}
          send={send}
        />
      )}

      {live.phase === 'revealed' && question && (
        <>
          <SpotlightRevealPanel
            isMaster={isMaster}
            live={live}
          />
          <Button data-host-control
            size="lg"
            variant="primary"
            onClick={() => send({ type: 'SPOTLIGHT_NEXT' })}
            disabled={!canDispatch || !isHost}
            className={cn('w-full', isMaster && 'h-16 text-lg')}
          >
            {live.currentIndex + 1 >= live.playerOrder.length
              ? 'Modus beenden'
              : 'Nächster Spieler'}
          </Button>
        </>
      )}
    </div>
  )
}

function SpotlightPrimaryPanel({
  isMaster,
  hostJudgeSolution,
  isMyTurn,
  isTeamMate,
  canDispatch,
  playerName,
  shuffledOptions,
  send,
}: {
  isMaster: boolean
  /** Lösung für den mitspielenden Host, wenn er diese Frage fair bewerten darf. */
  hostJudgeSolution: string | null
  isMyTurn: boolean
  isTeamMate: boolean
  canDispatch: boolean
  playerName: string
  shuffledOptions: string[]
  send: (a: GameAction) => void
}) {
  // Alle sehen die Optionen, der aktive Spieler tippt; die Bühne kann
  // stellvertretend tippen oder eine mündliche Antwort bewerten.
  return (
    <div className="space-y-3">
      <ShowStatus tone={isMyTurn ? 'active' : 'neutral'} stage={isMaster}>
        {isMyTurn
          ? 'Du bist dran — tippe deine Antwort'
          : isTeamMate
            ? `${playerName} antwortet — kein Reinreden`
            : `${playerName} antwortet`}
      </ShowStatus>
      <ShowAnswers
        options={shuffledOptions}
        correctIdx={null}
        onSelect={(idx) => send({ type: 'SPOTLIGHT_PRIMARY_ANSWER', renderedIndex: idx })}
        canClick={canDispatch && (isMyTurn || isMaster)}
        stage={isMaster}
      />
      {hostJudgeSolution !== null && (
        <div role="note" data-testid="host-judge-solution" className="rounded-xl border border-amber-300/40 bg-amber-300/10 px-3 py-2 text-sm text-amber-100">
          Du bewertest diese Antwort – dein Team ist hier nicht beteiligt. Lösung (nur für dich):{' '}
          <strong className="text-white">{hostJudgeSolution}</strong>
        </div>
      )}
      {(isMaster || hostJudgeSolution !== null) && (
        <div className="grid grid-cols-2 gap-2">
          <Button data-host-control variant="secondary" onClick={() => send({ type: 'SPOTLIGHT_MARK_PRIMARY', outcome: 'correct' })} disabled={!canDispatch}>
            Mündlich richtig
          </Button>
          <Button data-host-control variant="secondary" onClick={() => send({ type: 'SPOTLIGHT_MARK_PRIMARY', outcome: 'wrong' })} disabled={!canDispatch}>
            Mündlich falsch
          </Button>
        </div>
      )}
    </div>
  )
}

function SpotlightStealPanel({
  isMaster,
  isOpponent,
  canDispatch,
  shuffledOptions,
  send,
}: {
  isMaster: boolean
  isOpponent: boolean
  canDispatch: boolean
  shuffledOptions: string[]
  send: (a: GameAction) => void
}) {
  return (
    <div className="space-y-3">
      <ShowStatus tone={isOpponent ? 'active' : 'warn'} stage={isMaster}>
        {isOpponent ? 'Steal! Ihr dürft antworten — halbe Punkte' : 'Falsch — das Gegenteam darf stealen'}
      </ShowStatus>
      <ShowAnswers
        options={shuffledOptions}
        correctIdx={null}
        onSelect={(idx) => send({ type: 'SPOTLIGHT_STEAL_ANSWER', renderedIndex: idx })}
        canClick={canDispatch && (isMaster || isOpponent)}
        stage={isMaster}
      />
    </div>
  )
}

function SpotlightRevealPanel({ isMaster, live }: { isMaster: boolean; live: SpotlightLive }) {
  const wrongPicks: Record<number, string[]> = {}
  if (live.primaryRenderedIndex != null && live.primaryRenderedIndex !== live.correctRenderedIndex) {
    wrongPicks[live.primaryRenderedIndex] = ['primary']
  }
  if (live.stealRenderedIndex != null && live.stealRenderedIndex !== live.correctRenderedIndex) {
    wrongPicks[live.stealRenderedIndex] = [...(wrongPicks[live.stealRenderedIndex] ?? []), 'steal']
  }
  return (
    <ShowAnswers
      options={live.shuffledOptions}
      correctIdx={live.correctRenderedIndex}
      picksByIndex={wrongPicks}
      onSelect={() => {}}
      canClick={false}
      stage={isMaster}
    />
  )
}

/**
 * Klick! / Around-Corner: fünf Rätsel-Fragen mit stufenweisen Hinweisen.
 * Alle beraten gemeinsam (kein Team-Match). Master (oder jeder) klickt sich
 * durch die Hinweise, bis jemand die Lösung ruft — dann „Auflösen" und
 * weiter zum nächsten Rätsel.
 */
function AroundCornerRoomView({
  live,
  playerId,
  state,
  isHost,
  canDispatch,
  send,
}: {
  live: AroundCornerLive
  playerId: string | null
  state: GameState
  isHost: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  const myPlayer = playerId
    ? state.round?.players.find((p) => p.id === playerId)
    : null
  const isMaster = !myPlayer
  const question = live.activeQuestion

  if (live.phase === 'empty' || !question) {
    return (
      <Card className="space-y-2 p-6 text-center">
        <div className="text-lg text-white/80">Kein Rätsel mehr im Katalog.</div>
        <Button data-host-control
          size="lg"
          variant="primary"
          onClick={() => send({ type: 'AC_NEXT' })}
          disabled={!canDispatch || !isHost}
          className={cn('w-full', isMaster && 'h-16 text-lg')}
        >
          Modus beenden
        </Button>
      </Card>
    )
  }

  const revealedHints = question.hints.slice(0, live.revealedHints)
  const remainingHints = question.hints.length - live.revealedHints

  return (
    <div className="space-y-3">
      {/* Header */}
      <Card className={cn('p-3', isMaster && 'p-4')}>
        <div className="flex items-center gap-3">
          <div className="text-xs uppercase tracking-[0.32em] text-brand-cyan-soft">
            Klick!
          </div>
          <div className={cn('font-mono text-white', isMaster ? 'text-lg' : 'text-sm')}>
            Rätsel {live.currentIndex + 1} / {live.totalRiddles}
          </div>
        </div>
      </Card>

      {/* Frage */}
      <QuestionCard
        text={question.question}
        isMaster={isMaster}
        revealedTone={live.phase === 'revealed' ? 'correct' : null}
      />

      {/* Hinweise (progressiv) */}
      {revealedHints.length > 0 && (
        <div className="space-y-2">
          {revealedHints.map((hint, i) => (
            <Card
              key={i}
              className={cn(
                'flex items-start gap-3 border-brand-cyan/30 bg-brand-cyan/[0.04]',
                isMaster ? 'p-5' : 'p-3',
              )}
            >
              <span
                className={cn(
                  'flex flex-shrink-0 items-center justify-center rounded-full bg-brand-cyan/25 font-mono font-bold text-brand-cyan-soft',
                  isMaster ? 'h-10 w-10 text-lg' : 'h-7 w-7 text-sm',
                )}
              >
                {i + 1}
              </span>
              <span
                className={cn(
                  'flex-1 text-white',
                  isMaster ? 'text-lg md:text-xl' : 'text-sm md:text-base',
                )}
              >
                {hint}
              </span>
            </Card>
          ))}
        </div>
      )}

      {/* Lösung (bei revealed) */}
      {live.phase === 'revealed' && (
        <Card
          className={cn(
            'space-y-1 border-correct/60 bg-correct/10',
            isMaster ? 'p-6' : 'p-4',
          )}
        >
          <div className="text-xs uppercase tracking-[0.32em] text-correct">
            Lösung
          </div>
          <div
            className={cn(
              'font-bold text-white',
              isMaster ? 'text-3xl md:text-4xl' : 'text-lg md:text-xl',
            )}
          >
            {question.solution}
          </div>
        </Card>
      )}

      {/* Aktionen */}
      {live.phase === 'guessing' ? (
        <div className={cn('space-y-2', isMaster && 'md:grid md:grid-cols-2 md:gap-3 md:space-y-0')}>
          <Button data-host-control
            size="lg"
            variant="secondary"
            onClick={() => send({ type: 'AC_REVEAL_HINT' })}
            disabled={!canDispatch || !isHost || remainingHints === 0}
            className={cn('w-full', isMaster && 'h-16 text-lg')}
          >
            {remainingHints > 0
              ? `Hinweis aufdecken (${remainingHints} übrig)`
              : 'Keine Hinweise mehr'}
          </Button>
          <Button data-host-control
            size="lg"
            variant="primary"
            onClick={() => send({ type: 'AC_REVEAL_SOLUTION' })}
            disabled={!canDispatch || !isHost}
            className={cn('w-full', isMaster && 'h-16 text-lg')}
          >
            Auflösen
          </Button>
        </div>
      ) : (
        <Button data-host-control
          size="lg"
          variant="primary"
          onClick={() => send({ type: 'AC_NEXT' })}
          disabled={!canDispatch || !isHost}
          className={cn('w-full', isMaster && 'h-16 text-lg')}
        >
          {live.currentIndex + 1 >= live.totalRiddles
            ? 'Klick! beenden'
            : 'Nächstes Rätsel'}
        </Button>
      )}
    </div>
  )
}

/**
 * Blitzrunde: der erste voll spielbare Modus im Multi-Device-Room.
 *
 * Auf dem Handy: aktuelle Behauptung, für das eigene Team die zwei Buttons
 * „Stimmt" / „Falsch". Nach der Antwort: Warten-Zustand oder Auflösen. Alle
 * Teams (Player wie Master) können den Reveal auslösen — im Party-Kontext
 * ist meistens der Master, aber wir sperren nichts.
 */
function FlashRoomView({
  state,
  live,
  playerId,
  isHost,
  canDispatch,
  send,
}: {
  state: GameState
  live: FlashLive
  playerId: string | null
  isHost: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  if (!state.round) return <LoadingCard label="Lade Spiel …" />

  const question = live.activeQuestion
  const myPlayer = playerId
    ? state.round.players.find((p) => p.id === playerId)
    : null
  const isMaster = !myPlayer // Master hat keinen Player-Eintrag im State.
  const myTeamId = myPlayer?.teamId ?? null
  const myTeamAnswer = myTeamId ? live.teamAnswers[myTeamId] : null
  const allTeamsAnswered = state.round.teams.every(
    (t) => live.teamAnswers[t.id] !== null && live.teamAnswers[t.id] !== undefined,
  )

  return (
    <div className="space-y-3">
      {/* Header: Zähler + Punkte-Übersicht (bei Master gr\u00f6\u00dfer) */}
      <Card className={cn('p-3', isMaster && 'p-4')}>
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <div className="text-xs uppercase tracking-[0.32em] text-brand-cyan-soft">
              Blitzrunde
            </div>
            <div
              className={cn(
                'mt-0.5 font-mono text-white',
                isMaster ? 'text-lg' : 'text-sm',
              )}
            >
              Behauptung {live.currentIndex + 1} / {live.totalStatements}
            </div>
          </div>
          <div className="ml-auto flex flex-wrap gap-2">
            {state.round.teams.map((team) => (
              <div
                key={team.id}
                className={cn(
                  'flex items-center gap-1.5 rounded-lg bg-white/[0.04]',
                  isMaster ? 'px-3 py-2' : 'px-2 py-1',
                )}
              >
                <span
                  className={cn(
                    'rounded-full',
                    isMaster ? 'h-3 w-3' : 'h-2 w-2',
                  )}
                  style={{ background: getTeamColorHex(team.color) }}
                />
                <span
                  className={cn(
                    'text-white/80',
                    isMaster ? 'text-sm' : 'text-xs',
                  )}
                >
                  {team.name}
                </span>
                <span
                  className={cn(
                    'font-mono font-bold text-white tabular-nums',
                    isMaster ? 'text-2xl' : 'text-sm',
                  )}
                >
                  {live.scores[team.id] ?? 0}
                </span>
              </div>
            ))}
          </div>
        </div>
      </Card>

      {/* Frage — gr\u00f6\u00dfer im Master-Presenter-Mode */}
      {question ? (
        <QuestionCard
          questionId={question?.id}
          text={question.question}
          isMaster={isMaster}
          revealedTone={live.phase === 'revealed' ? 'neutral' : null}
          explanation={question.explanation}
          eyebrow={live.phase === 'revealed' ? (question.correctAnswer ? 'Auflösung: Stimmt ✓' : 'Auflösung: Falsch ✗') : 'Wahr oder falsch?'}
        />
      ) : (
        <LoadingCard label="Keine Frage geladen." />
      )}

      {/* Wahr/Falsch-Buttons f\u00fcr Player-am-Zug. Master klickt nicht selbst. */}
      {live.phase === 'answering' && myTeamId && !isMaster && (
        <Card className="space-y-2 p-4">
          <div className="text-xs uppercase tracking-[0.32em] text-ink-muted">
            Antwort für dein Team ·{' '}
            {state.round.teams.find((t) => t.id === myTeamId)?.name}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <TfButton
              label="Stimmt"
              tone="correct"
              active={myTeamAnswer === true}
              onClick={() =>
                send({
                  type: 'FLASH_SET_ANSWER',
                  teamId: myTeamId,
                  answer: true,
                })
              }
              disabled={!canDispatch}
            />
            <TfButton
              label="Falsch"
              tone="wrong"
              active={myTeamAnswer === false}
              onClick={() =>
                send({
                  type: 'FLASH_SET_ANSWER',
                  teamId: myTeamId,
                  answer: false,
                })
              }
              disabled={!canDispatch}
            />
          </div>
        </Card>
      )}

      {/* Team-Antworten-Panel: wer hat schon geantwortet */}
      <Card className={cn('space-y-2', isMaster ? 'p-5' : 'p-3')}>
        <div
          className={cn(
            'uppercase tracking-[0.32em] text-ink-muted',
            'text-xs',
          )}
        >
          Team-Antworten
        </div>
        <div
          className={cn(
            'grid gap-1.5',
            // Bühne: Kacheln so breit, dass Teamname und „✓ eingeloggt" in eine Zeile passen.
            isMaster ? 'grid-cols-[repeat(auto-fit,minmax(min(100%,24rem),1fr))]' : 'sm:grid-cols-2',
          )}
        >
          {state.round.teams.map((team) => {
            const answer = live.teamAnswers[team.id]
            const isRevealed = live.phase === 'revealed' && question
            const correct = isRevealed && answer === question.correctAnswer
            const wrong = isRevealed && answer !== null && answer !== undefined && !correct
            // Vor der Auflösung sehen TV und andere Teams nur „eingeloggt" — sonst
            // schreibt man beim Gegner ab. Das eigene Team sieht seinen Tipp.
            const hidden = !isRevealed && team.id !== myTeamId
            return (
              <div
                key={team.id}
                className={cn(
                  'flex items-center gap-2 rounded-lg border',
                  isMaster ? 'px-3 py-3 text-base' : 'px-2 py-1.5 text-sm',
                  correct && 'border-correct/40 bg-correct/[0.08]',
                  wrong && 'border-wrong/40 bg-wrong/[0.08]',
                  !isRevealed && 'border-white/10 bg-white/[0.03]',
                )}
              >
                <span
                  className={cn(
                    'rounded-full',
                    isMaster ? 'h-3 w-3' : 'h-2 w-2',
                  )}
                  style={{ background: getTeamColorHex(team.color) }}
                />
                <span className="min-w-0 flex-1 truncate text-white/85">{team.name}</span>
                {answer === null || answer === undefined ? (
                  <span
                    className={cn(
                      'text-white/60',
                      isMaster ? 'text-lg' : 'text-xs',
                    )}
                  >
                    {isRevealed ? 'keine Antwort' : '…'}
                  </span>
                ) : hidden ? (
                  <span
                    data-testid="flash-team-locked"
                    className={cn('shrink-0 whitespace-nowrap font-mono font-bold text-white', isMaster ? 'text-lg' : 'text-xs')}
                  >
                    ✓ eingeloggt
                  </span>
                ) : (
                  <span
                    className={cn(
                      'font-mono font-bold uppercase',
                      isMaster ? 'text-lg' : 'text-xs',
                      correct
                        ? 'text-correct'
                        : wrong
                          ? 'text-wrong'
                          : 'text-white/70',
                    )}
                  >
                    {answer ? 'Stimmt' : 'Falsch'}
                  </span>
                )}
                {correct && (live.lastPoints?.[team.id] ?? 0) > live.pointsPerCorrect && (
                  <span className={cn('rounded-full bg-amber-300/15 px-2 font-mono font-bold text-amber-200', isMaster ? 'text-base' : 'text-xs')}>
                    +{live.lastPoints![team.id]} ⚡
                  </span>
                )}
              </div>
            )
          })}
        </div>
        <p className="text-xs text-ink-muted">100 pro Treffer, bis +50 Tempo-Bonus für schnelle Antworten.</p>
      </Card>

      {/* Footer: Aktion */}
      {live.phase === 'answering' ? (
        <Button data-host-control
          size="lg"
          variant={allTeamsAnswered ? 'primary' : 'secondary'}
          onClick={() => send({ type: 'FLASH_REVEAL' })}
          disabled={!canDispatch || !isHost}
          className={cn('w-full', isMaster && 'h-16 text-lg')}
        >
          {revealLabel(countMissing(state.round.teams.map((t) => t.id), live.teamAnswers))}
        </Button>
      ) : (
        <Button data-host-control
          size="lg"
          variant="primary"
          onClick={() => send({ type: 'FLASH_NEXT' })}
          disabled={!canDispatch || !isHost}
          className={cn('w-full', isMaster && 'h-16 text-lg')}
        >
          {live.currentIndex + 1 >= live.totalStatements
            ? 'Blitzrunde beenden'
            : 'Nächste Behauptung'}
        </Button>
      )}
    </div>
  )
}

/** Kleiner True/False-Button, groß genug fürs Handy. */
function TfButton({
  label,
  tone,
  active,
  onClick,
  disabled,
}: {
  label: string
  tone: 'correct' | 'wrong'
  active: boolean
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'flex h-16 items-center justify-center rounded-xl border text-lg font-bold uppercase tracking-wider transition-all disabled:opacity-40',
        active
          ? tone === 'correct'
            ? 'border-correct/70 bg-correct/20 text-correct'
            : 'border-wrong/70 bg-wrong/20 text-wrong'
          : tone === 'correct'
            ? 'border-correct/30 bg-correct/[0.05] text-correct hover:bg-correct/10'
            : 'border-wrong/30 bg-wrong/[0.05] text-wrong hover:bg-wrong/10',
      )}
    >
      {label}
    </button>
  )
}

// ============================================================================
// Weitere Modi (Ladder / Sprinter / Elimination / Board / Duel / Experts)
// ============================================================================
//
// Alle sechs folgen dem gleichen Aufbau wie Flash/Themen-Battle/Spotlight/
// AroundCorner: eine Root-Komponente pro `live.kind`, phase-abhängige
// Sub-Views, kompaktes Master-Presenter-Styling. Der Reducer + alle Actions
// existieren bereits — hier ist reine UI-Verdrahtung.

// ---------- Ladder (Alles oder Nichts) --------------------------------------

function LadderRoomView({
  state,
  live,
  playerId,
  isHost,
  canDispatch,
  send,
}: {
  state: GameState
  live: PointsLadderLive
  playerId: string | null
  isHost: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  const { holding, shownScores } = useHeldReveal(live.phase === 'revealed', live.scores)
  if (!state.round) return <LoadingCard label="Lade Spiel …" />
  const question = live.activeQuestion
  const myPlayer = playerId ? state.round.players.find((p) => p.id === playerId) : null
  const isMaster = !myPlayer
  const myTeamId = myPlayer?.teamId ?? null
  const currentStake = live.ladder[live.currentIndex] ?? 0
  const status = live.status ?? {}
  const isPlaying = (teamId: string) => (status[teamId] ?? 'playing') === 'playing'
  const playingIds = state.round.teams.map((t) => t.id).filter(isPlaying)
  const allAnswered = playingIds.every(
    (id) => live.teamAnswers[id] !== null && live.teamAnswers[id] !== undefined,
  )

  if (live.phase === 'empty' || !question) {
    return (
      <Card className="space-y-2 p-6 text-center">
        <div className="text-lg text-white/80">Keine Fragen im Katalog.</div>
        <Button data-host-control
          size="lg"
          variant="primary"
          onClick={() => send({ type: 'FINISH_MODE' })}
          disabled={!canDispatch || !isHost}
          className="w-full"
        >
          Modus überspringen
        </Button>
      </Card>
    )
  }

  const myTeamAnswer = myTeamId ? live.teamAnswers[myTeamId] : null

  return (
    <div className="space-y-3">
      {/* Header */}
      <Card className={cn(isMaster ? 'p-5' : 'p-3')}>
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0">
            <div
              className={cn(
                'uppercase tracking-[0.32em] text-mode-ladder',
                'text-xs',
              )}
            >
              Alles oder Nichts
            </div>
            <div
              className={cn(
                'mt-1 font-mono text-white',
                isMaster ? 'text-2xl md:text-3xl' : 'text-sm',
              )}
            >
              Stufe {live.currentIndex + 1} / {live.totalQuestions}
            </div>
          </div>
          {/* Stake-Prominenz: die Punkte, um die es geht, sind hier
              die Herz-Info und dürfen groß werden. */}
          <div
            className={cn(
              'rounded-xl border border-mode-ladder/40 bg-mode-ladder/[0.08] text-mode-ladder',
              isMaster ? 'px-5 py-3' : 'px-3 py-1.5',
            )}
          >
            <div
              className={cn(
                'uppercase tracking-[0.32em]',
                'text-xs',
              )}
            >
              {live.pot ? 'Stufe' : 'Einsatz'}
            </div>
            <div
              className={cn(
                'font-mono font-bold tabular-nums',
                isMaster ? 'text-4xl md:text-5xl' : 'text-xl',
              )}
            >
              {live.pot ? `+${currentStake}` : currentStake}
            </div>
          </div>
          <div className={cn('flex flex-wrap gap-2', isMaster ? 'w-full pt-1' : 'ml-auto')}>
            {state.round.teams.map((team) => (
              <TeamScoreChip key={team.id} team={team} score={shownScores[team.id] ?? 0} isMaster={isMaster} />
            ))}
          </div>
        </div>
      </Card>

      {/* Frage */}
      <QuestionCard
          questionId={question?.id}
          explanation={question?.explanation}
        text={question.question}
        isMaster={isMaster}
        revealedTone={
          live.phase === 'revealed' && !holding
            ? myTeamAnswer === live.correctRenderedIndex
              ? 'correct'
              : 'neutral'
            : null
        }
      />

      {/* Optionen */}
      <OptionsGrid
        options={live.shuffledOptions}
        correctIdx={live.phase === 'revealed' ? live.correctRenderedIndex : null}
        selectedIdxByTeam={
          live.phase === 'revealed'
            ? Object.entries(live.teamAnswers).reduce<Record<number, string[]>>(
                (acc, [teamId, idx]) => {
                  if (idx === null || idx === undefined) return acc
                  acc[idx] = acc[idx] ? [...acc[idx], teamId] : [teamId]
                  return acc
                },
                {},
              )
            : {}
        }
        teams={state.round.teams}
        onSelect={(idx) => {
          if (!myTeamId || live.phase !== 'answering') return
          send({ type: 'LADDER_SET_ANSWER', teamId: myTeamId, renderedIndex: idx })
        }}
        canClick={
          live.phase === 'answering' && !isMaster && !!myTeamId && canDispatch && isPlaying(myTeamId)
        }
        isMaster={isMaster}
        highlightMyPick={myTeamAnswer ?? undefined}
        suspense
      />

      {live.pot && (
        <LadderPotPanel
          live={live}
          teams={state.round.teams}
          myTeamId={myTeamId}
          isMaster={isMaster}
          holding={holding}
          canDispatch={canDispatch}
          send={send}
        />
      )}

      {/* Team-Antworten-Panel */}
      <TeamAnswersPanel
        teams={state.round.teams}
        teamAnswers={Object.fromEntries(
          Object.entries(live.teamAnswers).map(([k, v]) => {
            if (v === null || v === undefined) return [k, null]
            // Vor der Auflösung nur „eingeloggt" zeigen — sonst schaut man beim Gegner ab.
            // Das eigene Team sieht seinen Buchstaben weiterhin.
            if (live.phase !== 'revealed' && k !== myTeamId) return [k, '✓ eingeloggt']
            return [k, `Antwort ${String.fromCharCode(65 + (v as number))}`]
          }),
        )}
        isMaster={isMaster}
      />

      {/* Footer */}
      {live.phase === 'answering' ? (
        <Button data-host-control
          size="lg"
          variant={allAnswered ? 'primary' : 'secondary'}
          onClick={() => send({ type: 'LADDER_REVEAL' })}
          disabled={!canDispatch || !isHost}
          className={cn('w-full', isMaster && 'h-16 text-lg')}
        >
          {revealLabel(countMissing(playingIds, live.teamAnswers))}
        </Button>
      ) : (
        <Button data-host-control
          size="lg"
          variant="primary"
          onClick={() => send({ type: 'LADDER_NEXT' })}
          disabled={!canDispatch || !isHost}
          className={cn('w-full', isMaster && 'h-16 text-lg')}
        >
          {live.currentIndex + 1 >= live.totalQuestions ? 'Modus beenden' : 'Nächste Stufe'}
        </Button>
      )}
    </div>
  )
}

/**
 * Alles oder Nichts: Topf, Status und „Sichern oder weiterspielen" pro Team.
 * Nach einer richtigen Antwort entscheidet jedes noch spielende Team; wer nicht
 * entscheidet, sichert, wenn der Host weiterschaltet.
 */
function LadderPotPanel({
  live,
  teams,
  myTeamId,
  isMaster,
  holding,
  canDispatch,
  send,
}: {
  live: PointsLadderLive
  teams: readonly Team[]
  myTeamId: string | null
  isMaster: boolean
  holding: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  const revealed = live.phase === 'revealed' && !holding
  const isLast = live.currentIndex + 1 >= live.totalQuestions
  return (
    <Card className={cn('space-y-2', isMaster ? 'p-5' : 'p-3')} data-testid="ladder-pot">
      <div className="text-xs uppercase tracking-[0.32em] text-mode-ladder">Topf · sichern oder weiterspielen</div>
      <div className={cn('grid gap-2', isMaster ? 'md:grid-cols-2' : '')}>
        {teams.map((team) => {
          const st = live.status?.[team.id] ?? 'playing'
          const pot = live.pot?.[team.id] ?? 0
          const decision = live.decisions?.[team.id] ?? null
          const canDecide = revealed && !isLast && st === 'playing' && pot > 0
          const mine = team.id === myTeamId
          const hex = getTeamColorHex(team.color)
          return (
            <div key={team.id} className="rounded-xl border bg-navy-900/60 px-3 py-2" style={{ borderColor: `${hex}66` }}>
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: hex }} aria-hidden />
                <span className={cn('flex-1 font-semibold text-white', isMaster ? 'text-lg' : 'text-sm')}>{team.name}</span>
                <span className={cn('text-xs', st === 'out' ? 'text-wrong' : st === 'banked' ? 'text-correct' : 'text-white/70')}>
                  {st === 'out' ? 'verzockt' : st === 'banked' ? `gesichert: ${live.scores[team.id] ?? 0}` : `Topf: ${pot}`}
                </span>
              </div>
              {canDecide && (
                mine && !isMaster ? (
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <Button
                      size="md"
                      variant={decision === 'bank' ? 'primary' : 'secondary'}
                      aria-pressed={decision === 'bank'}
                      onClick={() => send({ type: 'LADDER_DECIDE', teamId: team.id, choice: 'bank' })}
                      disabled={!canDispatch}
                    >
                      Sichern ({pot})
                    </Button>
                    <Button
                      size="md"
                      variant={decision === 'risk' ? 'primary' : 'secondary'}
                      aria-pressed={decision === 'risk'}
                      onClick={() => send({ type: 'LADDER_DECIDE', teamId: team.id, choice: 'risk' })}
                      disabled={!canDispatch}
                    >
                      Weiterspielen (+{live.ladder[live.currentIndex + 1] ?? 0})
                    </Button>
                  </div>
                ) : (
                  <div className="mt-1 text-xs text-ink-muted">
                    {decision === 'bank' ? 'will sichern' : decision === 'risk' ? 'spielt weiter!' : 'entscheidet …'}
                  </div>
                )
              )}
            </div>
          )
        })}
      </div>
      {revealed && !isLast && (
        <p className="text-xs text-ink-muted">Wer bis zum Weiterschalten nicht entscheidet, sichert seinen Topf.</p>
      )}
    </Card>
  )
}

// ---------- Sprinter (Team-Sprint mit Timer) -------------------------------

function SprinterRoomView({
  state,
  live,
  playerId,
  isHost,
  canDispatch,
  send,
}: {
  state: GameState
  live: SprinterLive
  playerId: string | null
  isHost: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  if (!state.round) return <LoadingCard label="Lade Spiel …" />
  const myPlayer = playerId ? state.round.players.find((p) => p.id === playerId) : null
  const isMaster = !myPlayer
  const activeTeam = state.round.teams.find((t) => t.id === live.activeTeamId)
  const isMyTeam = !!myPlayer && myPlayer.teamId === live.activeTeamId
  const canAnswer =
    live.phase === 'answering' && (isMaster || isMyTeam) && canDispatch
  const reboundTeam = live.reboundTeamId
    ? state.round.teams.find((t) => t.id === live.reboundTeamId) ?? null
    : null
  const isMyRebound = !!myPlayer && myPlayer.teamId === live.reboundTeamId
  const inRebound = live.phase === 'rebound-buzz' || live.phase === 'rebound-answer'

  // Countdown-Timer im Frontend. Master oder der aktive Player dispatcht
  // SPRINTER_TIME_UP wenn die Zeit vorbei ist.
  const remainingSecs = useSprintCountdown(
    live.phase === 'answering' ? live.sprintStartedAt : null,
    live.sprintDurationSeconds,
    () => {
      if (isMaster || isMyTeam) send({ type: 'SPRINTER_TIME_UP' })
    },
  )

  // Zielmarke verdeckt: fremde Sprint-Punkte erst nach dem letzten Sprint (Scoreboard).
  const myTeamIdSprint = playerId ? state.round.players.find((p) => p.id === playerId)?.teamId ?? null : null
  const sprintScore = (teamId: string): number | null =>
    teamId === myTeamIdSprint || (live.phase !== 'between-teams' && teamId === live.activeTeamId)
      ? live.scores[teamId] ?? 0
      : null

  if (live.phase === 'between-teams') {
    const nextTeam =
      live.currentTeamIndex + 1 < live.teamOrder.length
        ? state.round.teams.find((t) => t.id === live.teamOrder[live.currentTeamIndex + 1])
        : null
    return (
      <div className="space-y-3">
        <Card className={cn('space-y-3 text-center', isMaster ? 'p-8' : 'p-5')}>
          <div className="text-xs uppercase tracking-[0.32em] text-brand-orange-soft">
            Sprinter · Punkte bleiben bis zum Schluss verdeckt
          </div>
          <div className={cn('space-y-2', isMaster ? 'text-base' : 'text-sm')}>
            {state.round.teams.map((team) => (
              <div key={team.id} className="flex items-center justify-center gap-3">
                <span
                  className="h-3 w-3 rounded-full"
                  style={{ background: getTeamColorHex(team.color) }}
                />
                <span className="text-white/80">{team.name}</span>
                <span
                  className={cn(
                    'font-mono font-bold text-white',
                    isMaster ? 'text-3xl' : 'text-xl',
                  )}
                >
                  {sprintScore(team.id) ?? '🔒'}
                </span>
              </div>
            ))}
          </div>
        </Card>
        <Button data-host-control
          size="lg"
          variant="primary"
          onClick={() => send({ type: 'SPRINTER_START_NEXT_TEAM' })}
          disabled={!canDispatch || !isHost}
          className={cn('w-full', isMaster && 'h-16 text-lg')}
        >
          {nextTeam ? `${nextTeam.name} startet` : 'Modus beenden'}
        </Button>
      </div>
    )
  }

  const question = live.activeQuestion
  if (!question) return <LoadingCard label="Lade Frage …" />

  return (
    <div className="space-y-3">
      {/* Header: aktives Team + Timer */}
      <Card
        className={cn(
          'flex flex-wrap items-center gap-3',
          isMaster ? 'p-5' : 'p-3',
        )}
      >
        <div className="min-w-0">
          <div
            className={cn(
              'uppercase tracking-[0.32em] text-brand-orange-soft',
              'text-xs',
            )}
          >
            Sprinter
          </div>
          {activeTeam && (
            <div
              className={cn(
                'mt-1 flex items-center gap-3',
                isMaster ? 'text-2xl md:text-3xl' : 'text-sm',
              )}
            >
              <span
                className={cn('rounded-full', isMaster ? 'h-4 w-4' : 'h-2.5 w-2.5')}
                style={{
                  background: getTeamColorHex(activeTeam.color),
                  boxShadow: isMaster ? `0 0 12px ${getTeamColorHex(activeTeam.color)}` : undefined,
                }}
              />
              <span className="font-semibold text-white">{activeTeam.name} sprintet</span>
            </div>
          )}
        </div>
        <div className="ml-auto">
          <ShowTimer
            stage={isMaster}
            paused={inRebound}
            critical={!inRebound && remainingSecs <= 10}
            seconds={
              inRebound && live.sprintStartedAt && live.reboundStartedAt
                ? live.sprintDurationSeconds - (live.reboundStartedAt - live.sprintStartedAt) / 1000
                : remainingSecs
            }
          />
        </div>
        <div className="w-full">
          <div className="flex flex-wrap gap-2">
            {state.round.teams
              .filter((team) => sprintScore(team.id) !== null)
              .map((team) => (
                <TeamScoreChip key={team.id} team={team} score={sprintScore(team.id) ?? 0} isMaster={isMaster} />
              ))}
            <span className="self-center text-xs text-ink-muted">Andere Teams: verdeckt</span>
          </div>
        </div>
      </Card>

      <QuestionCard
          questionId={question?.id}
          explanation={question?.explanation} text={question.question} isMaster={isMaster} revealedTone={null} />

      {live.phase === 'rebound-buzz' && (
        <Card className={cn('space-y-2', isMaster ? 'p-5' : 'p-4')}>
          <div className={cn('uppercase tracking-[0.32em] text-wrong', 'text-xs')}>
            Falsch! Rebound — wer weiß es? Falsch = Minuspunkte
          </div>
          <div className={cn('grid gap-2', isMaster ? 'grid-cols-2' : 'grid-cols-1')}>
            {state.round.teams
              .filter((team) => team.id !== live.activeTeamId)
              // Spieler sehen nur den Buzzer ihres eigenen Teams.
              .filter((team) => isMaster || team.id === myPlayer?.teamId)
              .map((team) => (
                <BuzzerButton
                  key={team.id}
                  team={team}
                  onBuzz={() => send({ type: 'SPRINTER_REBOUND_BUZZ', teamId: team.id })}
                  disabled={!canDispatch}
                  stage={isMaster}
                />
              ))}
          </div>
          {(isMaster || isHost || isMyTeam) && (
            <Button data-host-control
              size="md"
              variant="ghost"
              onClick={() => send({ type: 'SPRINTER_REBOUND_PASS' })}
              disabled={!canDispatch}
              className="w-full"
            >
              Keiner buzzt — weiter sprinten
            </Button>
          )}
        </Card>
      )}

      {live.phase === 'rebound-answer' && reboundTeam && (
        <p className={cn('text-center text-ink-muted', isMaster ? 'text-base md:text-lg' : 'text-xs')}>
          {reboundTeam.name} antwortet — richtig +{live.pointsPerCorrect}, falsch −{live.pointsPerCorrect}
        </p>
      )}

      <OptionsGrid
        options={live.shuffledOptions}
        correctIdx={null}
        selectedIdxByTeam={
          inRebound && live.wrongRenderedIndex != null && activeTeam
            ? { [live.wrongRenderedIndex]: [activeTeam.id] }
            : {}
        }
        teams={state.round.teams}
        onSelect={(idx) =>
          live.phase === 'rebound-answer'
            ? send({ type: 'SPRINTER_REBOUND_ANSWER', renderedIndex: idx })
            : send({ type: 'SPRINTER_ANSWER', renderedIndex: idx })
        }
        canClick={
          canAnswer ||
          (live.phase === 'rebound-answer' && canDispatch && (isMaster || isMyRebound))
        }
        isMaster={isMaster}
      />

      <div className={cn('grid gap-2', isMaster && 'md:grid-cols-2')}>
        <Button
          size="lg"
          variant="secondary"
          onClick={() => send({ type: 'SPRINTER_SKIP' })}
          disabled={!canAnswer}
          className={cn('w-full', isMaster && 'h-16 text-lg')}
        >
          Weiter / Skip
        </Button>
        {isMaster && (
          <Button data-host-control
            size="lg"
            variant="ghost"
            onClick={() => send({ type: 'SPRINTER_TIME_UP' })}
            disabled={!canDispatch || !isHost}
            className="w-full h-16 text-lg"
          >
            Timer stoppen
          </Button>
        )}
      </div>
    </div>
  )
}

/**
 * Kleiner Hook für Frontend-Countdown im Sprinter/Experts. Läuft nur wenn
 * `startedAt` gesetzt ist; ruft `onExpire` genau einmal beim ersten
 * Unterschreiten von 0.
 */
function useSprintCountdown(
  startedAt: number | null,
  duration: number,
  onExpire: () => void,
): number {
  const [now, setNow] = useState(() => Date.now())
  const fired = useRef(false)
  useEffect(() => {
    fired.current = false
  }, [startedAt])
  useEffect(() => {
    if (startedAt === null) return
    const id = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(id)
  }, [startedAt])
  if (startedAt === null) return duration
  const elapsed = (now - startedAt) / 1000
  const remaining = duration - elapsed
  if (remaining <= 0 && !fired.current) {
    fired.current = true
    onExpire()
  }
  return remaining
}

// ---------- Elimination (Last-Player-Standing) -----------------------------

function EliminationRoomView({
  state,
  live,
  playerId,
  isHost,
  canDispatch,
  send,
}: {
  state: GameState
  live: EliminationLive
  playerId: string | null
  isHost: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  if (!state.round) return <LoadingCard label="Lade Spiel …" />
  const myPlayer = playerId ? state.round.players.find((p) => p.id === playerId) : null
  const isMaster = !myPlayer
  const activePlayer = state.round.players.find((p) => p.id === live.activePlayerId)
  const activeTeam = activePlayer ? state.round.teams.find((t) => t.id === activePlayer.teamId) : null
  const isMyTurn = !!myPlayer && myPlayer.id === live.activePlayerId
  const canAnswer = live.phase === 'answering' && (isMaster || isMyTurn) && canDispatch

  if (live.phase === 'empty' || live.phase === 'finished') {
    const winner = live.winnerTeamId
      ? state.round.teams.find((t) => t.id === live.winnerTeamId)
      : null
    return (
      <div className="space-y-3">
        <Card className={cn('space-y-3 text-center', isMaster ? 'p-8' : 'p-5')}>
          <div className="text-xs uppercase tracking-[0.32em] text-brand-pink-soft">
            Elimination
          </div>
          <div className={cn('font-bold text-white', isMaster ? 'text-4xl' : 'text-2xl')}>
            {winner ? `${winner.name} gewinnt!` : 'Modus beendet'}
          </div>
          <div className={cn('space-y-1', isMaster ? 'text-base' : 'text-sm')}>
            {state.round.teams.map((team) => (
              <div key={team.id} className="flex items-center justify-center gap-3">
                <span className="h-3 w-3 rounded-full" style={{ background: getTeamColorHex(team.color) }} />
                <span className="text-white/80">{team.name}</span>
                <span className={cn('font-mono font-bold text-white', isMaster ? 'text-2xl' : 'text-lg')}>
                  {live.scores[team.id] ?? 0}
                </span>
              </div>
            ))}
          </div>
        </Card>
        <Button data-host-control
          size="lg"
          variant="primary"
          onClick={() => send({ type: 'FINISH_MODE' })}
          disabled={!canDispatch || !isHost}
          className={cn('w-full', isMaster && 'h-16 text-lg')}
        >
          Runde abschließen
        </Button>
      </div>
    )
  }

  const question = live.activeQuestion
  if (!question) return <LoadingCard label="Lade Frage …" />

  return (
    <div className="space-y-3">
      {/* Header */}
      <Card className={cn(isMaster ? 'p-5' : 'p-3')}>
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0">
            <div
              className={cn(
                'uppercase tracking-[0.32em] text-brand-pink-soft',
                'text-xs',
              )}
            >
              Elimination
            </div>
            {live.teamLives ? (
              <div className={cn('mt-1 flex flex-wrap gap-x-4 gap-y-1 text-white', isMaster ? 'text-xl md:text-2xl' : 'text-sm')} data-testid="elim-lives">
                {state.round.teams.map((team) => {
                  const lives = live.teamLives?.[team.id] ?? 0
                  return (
                    <span key={team.id} className={cn('inline-flex items-center gap-1.5', lives === 0 && 'opacity-40 line-through')}>
                      <span className="h-2.5 w-2.5 rounded-full" style={{ background: getTeamColorHex(team.color) }} aria-hidden />
                      {team.name}
                      <span aria-label={`${lives} Leben`} className="tracking-tight text-brand-pink-soft">
                        {'♥'.repeat(lives)}
                        <span className="text-white/20">{'♥'.repeat(Math.max(0, ELIM_TEAM_LIVES - lives))}</span>
                      </span>
                    </span>
                  )
                })}
              </div>
            ) : (
              <div className={cn('mt-1 font-mono text-white', isMaster ? 'text-2xl md:text-3xl' : 'text-sm')}>
                {live.playerOrder.length - live.eliminatedIds.length} von {live.playerOrder.length} noch dabei
              </div>
            )}
          </div>
          <div className={cn('flex flex-wrap gap-2', isMaster ? 'w-full pt-1' : 'ml-auto')}>
            {state.round.teams.map((team) => (
              <TeamScoreChip key={team.id} team={team} score={live.scores[team.id] ?? 0} isMaster={isMaster} />
            ))}
          </div>
        </div>
      </Card>

      {/* Aktiver Player */}
      {activePlayer && (
        <Card
          className={cn(
            'flex items-center gap-3 border-brand-pink/40 bg-brand-pink/[0.06]',
            isMaster ? 'p-5' : 'p-3',
          )}
        >
          <AvatarBadge
            avatar={activePlayer.avatar}
            size={isMaster ? 'xl' : 'lg'}
            teamHex={activeTeam ? getTeamColorHex(activeTeam.color) : undefined}
            name={activePlayer.name}
            className="flex-shrink-0"
          />
          <div>
            <div className={cn('font-semibold text-white', isMaster ? 'text-2xl' : 'text-base')}>
              {activePlayer.name || 'Namenlos'}
              {activePlayer.avatar.title && (
                <span className="ml-2 rounded-full bg-amber-300/15 px-2 py-0.5 align-middle text-xs font-semibold text-amber-200">
                  {activePlayer.avatar.title}
                </span>
              )}
            </div>
            <div className={cn('text-white/70', isMaster ? 'text-base' : 'text-xs')}>
              {activeTeam?.name}
            </div>
          </div>
        </Card>
      )}

      <QuestionCard
          questionId={question?.id}
          explanation={question?.explanation}
        text={question.question}
        isMaster={isMaster}
        revealedTone={
          live.phase === 'revealed'
            ? live.lastOutcome === 'correct'
              ? 'correct'
              : 'wrong'
            : null
        }
      />

      <OptionsGrid
        options={live.shuffledOptions}
        correctIdx={live.phase === 'revealed' ? live.correctRenderedIndex : null}
        selectedIdxByTeam={{}}
        teams={state.round.teams}
        onSelect={(idx) => send({ type: 'ELIM_ANSWER', renderedIndex: idx })}
        canClick={canAnswer}
        isMaster={isMaster}
      />

      {/* Ausgeschieden-Liste */}
      {live.eliminatedIds.length > 0 && (
        <Card className={cn('space-y-1', isMaster ? 'p-4' : 'p-3')}>
          <div
            className={cn(
              'uppercase tracking-[0.32em] text-ink-muted',
              'text-xs',
            )}
          >
            Ausgeschieden ({live.eliminatedIds.length})
          </div>
          <div className="flex flex-wrap gap-1">
            {live.eliminatedIds.map((id) => {
              const p = state.round?.players.find((x) => x.id === id)
              return (
                <Badge key={id} tone="muted">
                  {p?.name || 'Namenlos'}
                </Badge>
              )
            })}
          </div>
        </Card>
      )}

      {live.phase === 'revealed' && live.lastOutcome === 'wrong' && live.teamLives && (
        <p className="text-center text-sm text-wrong" role="status">
          Falsch — {activeTeam?.name} verliert ein Leben.
        </p>
      )}

      {live.phase === 'revealed' && (
        <Button data-host-control
          size="lg"
          variant="primary"
          onClick={() => send({ type: 'ELIM_NEXT' })}
          disabled={!canDispatch || !isHost}
          className={cn('w-full', isMaster && 'h-16 text-lg')}
        >
          Nächstes Team
        </Button>
      )}
    </div>
  )
}

// ---------- Category Board (5×4-Punktebrett) -------------------------------

function BoardRoomView({
  state,
  live,
  playerId,
  isHost,
  canDispatch,
  send,
}: {
  state: GameState
  live: CategoryBoardLive
  playerId: string | null
  isHost: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  if (!state.round) return <LoadingCard label="Lade Spiel …" />
  const myPlayer = playerId ? state.round.players.find((p) => p.id === playerId) : null
  const isMaster = !myPlayer
  const cellPickerTeam = live.cellPickerTeamId
    ? state.round.teams.find((t) => t.id === live.cellPickerTeamId)
    : null
  const buzzingTeam = live.buzzingTeamId
    ? state.round.teams.find((t) => t.id === live.buzzingTeamId)
    : null
  const isMyPick = !!myPlayer && myPlayer.teamId === live.cellPickerTeamId
  const isMyBuzz = !!myPlayer && myPlayer.teamId === live.buzzingTeamId
  const isMySteal =
    !!myPlayer && live.phase === 'steal-answer' && answeringTeamId(state) === myPlayer.teamId

  return (
    <div className="space-y-3">
      {/* Header */}
      <Card className={cn(isMaster ? 'p-5' : 'p-3')}>
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0">
            <div
              className={cn(
                'uppercase tracking-[0.32em] text-mode-board',
                'text-xs',
              )}
            >
              Punktejagd
            </div>
            {cellPickerTeam && live.phase === 'pick-cell' && (
              <div className={cn('mt-1', isMaster ? 'text-2xl md:text-3xl' : 'text-sm')}>
                <span className="font-semibold text-white">{cellPickerTeam.name}</span>{' '}
                <span className="text-white/60">wählt eine Zelle</span>
              </div>
            )}
          </div>
          <div className={cn('flex flex-wrap gap-2', isMaster ? 'w-full pt-1' : 'ml-auto')}>
            {state.round.teams.map((team) => (
              <TeamScoreChip key={team.id} team={team} score={live.scores[team.id] ?? 0} isMaster={isMaster} />
            ))}
          </div>
        </div>
      </Card>

      {/* Board-Grid */}
      <Card className={cn(isMaster ? 'p-5' : 'p-3')}>
        <div
          className={cn('grid', isMaster ? 'gap-2' : 'gap-1')}
          style={{ gridTemplateColumns: `repeat(${live.boardTopics.length}, minmax(0, 1fr))` }}
        >
          {live.boardTopics.map((topic) => {
            const topicDef = TOPICS_BY_ID[topic]
            return (
              <div
                key={topic}
                className={cn(
                  'text-center uppercase tracking-wider text-white/70',
                  isMaster ? 'text-sm md:text-base pb-1' : 'text-xs',
                )}
              >
                <div aria-hidden className={isMaster ? 'text-4xl md:text-5xl leading-none' : 'text-lg'}>
                  {topicDef?.emoji}
                </div>
                <div className={cn('truncate', isMaster && 'mt-1')}>{topicDef?.label}</div>
              </div>
            )
          })}
          {live.cellValues.map((value, rowIdx) => (
            <BoardRow
              key={rowIdx}
              boardTopics={live.boardTopics}
              rowIdx={rowIdx}
              value={value}
              playedCells={live.playedCells}
              activeCell={live.activeCell}
              canPick={live.phase === 'pick-cell' && canDispatch && (isMaster || isMyPick)}
              onPick={(topic, valueIndex) => send({ type: 'BOARD_PICK_CELL', topic, valueIndex })}
              isMaster={isMaster}
            />
          ))}
        </div>
      </Card>

      {/* Frage + Buzzer + Answer */}
      {live.phase !== 'pick-cell' && live.activeQuestion && (
        <>
          <QuestionCard
          questionId={live.activeQuestion?.id}
          explanation={live.activeQuestion?.explanation}
            text={live.activeQuestion.question}
            isMaster={isMaster}
            revealedTone={
              live.phase === 'revealed'
                ? live.primaryOutcome === 'correct' || live.stealOutcome === 'correct'
                  ? 'correct'
                  : 'wrong'
                : null
            }
          />

          {live.phase === 'awaiting-buzz' && (
            <Card className={cn('space-y-2', isMaster ? 'p-5' : 'p-4')}>
              <div
                className={cn(
                  'uppercase tracking-[0.32em] text-ink-muted',
                  'text-xs',
                )}
              >
                Wer buzzert zuerst?
              </div>
              <div className={cn('grid gap-2', isMaster ? 'grid-cols-2' : 'grid-cols-1')}>
                {state.round.teams
                  // Spieler sehen nur den Buzzer ihres eigenen Teams.
                  .filter((team) => isMaster || team.id === myPlayer?.teamId)
                  .map((team) => (
                  <BuzzerButton
                    key={team.id}
                    team={team}
                    onBuzz={() => send({ type: 'BOARD_BUZZER', teamId: team.id })}
                    disabled={!canDispatch}
                    stage={isMaster}
                  />
                ))}
              </div>
            </Card>
          )}

          {(live.phase === 'primary-answer' || live.phase === 'steal-answer') && (
            <OptionsGrid
              options={live.shuffledOptions}
              correctIdx={null}
              selectedIdxByTeam={{}}
              teams={state.round.teams}
              onSelect={(idx) => send({ type: 'BOARD_ANSWER', renderedIndex: idx })}
              canClick={
                canDispatch &&
                (isMaster ||
                  (live.phase === 'primary-answer' && isMyBuzz) ||
                  (live.phase === 'steal-answer' && isMySteal))
              }
              isMaster={isMaster}
            />
          )}

          {live.phase === 'steal-buzz' && (
            <Card className={cn('space-y-2 border-amber-300/50 bg-amber-300/10', isMaster ? 'p-5' : 'p-4')}>
              <div className="text-xs uppercase tracking-[0.32em] text-amber-200">
                {buzzingTeam?.name} lag falsch (−{live.activeCell ? live.cellValues[live.activeCell.valueIndex] : 0}) · Steal für alle!
              </div>
              <div className={cn('grid gap-2', isMaster ? 'grid-cols-2' : 'grid-cols-1')}>
                {state.round.teams
                  .filter((team) => team.id !== live.buzzingTeamId)
                  .filter((team) => isMaster || team.id === myPlayer?.teamId)
                  .map((team) => (
                    <BuzzerButton
                      key={team.id}
                      team={team}
                      onBuzz={() => send({ type: 'BOARD_BUZZER', teamId: team.id })}
                      disabled={!canDispatch}
                      stage={isMaster}
                    />
                  ))}
              </div>
              {isHost && (
                <Button data-host-control variant="secondary" onClick={() => send({ type: 'BOARD_STEAL_PASS' })} disabled={!canDispatch} className="w-full">
                  Niemand stiehlt — auflösen
                </Button>
              )}
            </Card>
          )}

          {(live.phase === 'primary-answer' || live.phase === 'steal-answer') && buzzingTeam && (
            <p
              className={cn(
                'text-center text-ink-muted',
                isMaster ? 'text-base md:text-lg' : 'text-xs',
              )}
            >
              {live.phase === 'primary-answer'
                ? `${buzzingTeam.name} antwortet — falsch kostet die Punkte der Zelle`
                : `Steal — ${state.round.teams.find((t) => t.id === answeringTeamId(state))?.name ?? 'Gegenteam'} antwortet`}
            </p>
          )}

          {live.phase === 'revealed' && (
            <>
              <OptionsGrid
                options={live.shuffledOptions}
                correctIdx={live.correctRenderedIndex}
                selectedIdxByTeam={{}}
                teams={state.round.teams}
                onSelect={() => {}}
                canClick={false}
                isMaster={isMaster}
              />
              <Button data-host-control
                size="lg"
                variant="primary"
                onClick={() => send({ type: 'BOARD_NEXT' })}
                disabled={!canDispatch || !isHost}
                className={cn('w-full', isMaster && 'h-16 text-lg')}
              >
                {live.playedCells.length + 1 >= live.boardTopics.length * live.cellValues.length
                  ? 'Modus beenden'
                  : 'Nächste Zelle'}
              </Button>
            </>
          )}
        </>
      )}
    </div>
  )
}

function BoardRow({
  boardTopics,
  rowIdx,
  value,
  playedCells,
  activeCell,
  canPick,
  onPick,
  isMaster,
}: {
  boardTopics: Topic[]
  rowIdx: number
  value: number
  playedCells: Array<{ topic: Topic; valueIndex: number }>
  activeCell: { topic: Topic; valueIndex: number } | null
  canPick: boolean
  onPick: (topic: Topic, valueIndex: number) => void
  isMaster: boolean
}) {
  return (
    <>
      {boardTopics.map((topic) => {
        const isPlayed = playedCells.some((c) => c.topic === topic && c.valueIndex === rowIdx)
        const isActive = activeCell?.topic === topic && activeCell?.valueIndex === rowIdx
        return (
          <button
            key={topic}
            type="button"
            onClick={() => onPick(topic, rowIdx)}
            disabled={isPlayed || !canPick}
            className={cn(
              'rounded-md border text-center font-mono font-bold tabular-nums transition-all',
              isMaster ? 'py-5 text-3xl md:text-4xl' : 'py-2 text-sm',
              isActive
                ? 'border-mode-board bg-mode-board/25 text-mode-board'
                : isPlayed
                  ? 'border-white/5 bg-white/[0.02] text-white/20'
                  : canPick
                    ? 'border-mode-board/40 bg-mode-board/[0.08] text-mode-board hover:border-mode-board/70 hover:bg-mode-board/15'
                    : 'border-white/10 bg-white/[0.03] text-white/60',
            )}
          >
            {isPlayed ? '×' : value}
          </button>
        )
      })}
    </>
  )
}

// ---------- Duel 1v1 -------------------------------------------------------

function DuelRoomView({
  state,
  live,
  playerId,
  isHost,
  canDispatch,
  send,
}: {
  state: GameState
  live: DuelLive
  playerId: string | null
  isHost: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  if (!state.round) return <LoadingCard label="Lade Spiel …" />
  const myPlayer = playerId ? state.round.players.find((p) => p.id === playerId) : null
  const isMaster = !myPlayer
  const buzzingTeam = live.buzzingTeamId
    ? state.round.teams.find((t) => t.id === live.buzzingTeamId)
    : null
  const isDuelingTeam = !!myPlayer && live.duelingTeamIds.includes(myPlayer.teamId ?? '')
  const isMyBuzz = !!myPlayer && myPlayer.teamId === live.buzzingTeamId
  const isMySteal =
    !!myPlayer && isDuelingTeam && myPlayer.teamId !== live.buzzingTeamId

  return (
    <div className="space-y-3">
      {/* Header */}
      <Card className={cn(isMaster ? 'p-5' : 'p-3')}>
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0">
            <div
              className={cn(
                'uppercase tracking-[0.32em] text-mode-duel',
                'text-xs',
              )}
            >
              Duell 1:1
            </div>
            <div
              className={cn(
                'mt-1 font-mono text-white',
                isMaster ? 'text-2xl md:text-3xl' : 'text-sm',
              )}
            >
              Duell {live.currentIndex + 1} / {live.totalDuels}
            </div>
          </div>
          <div className={cn('flex flex-wrap gap-2', isMaster ? 'w-full pt-1' : 'ml-auto')}>
            {state.round.teams.map((team) => (
              <TeamScoreChip key={team.id} team={team} score={live.scores[team.id] ?? 0} isMaster={isMaster} />
            ))}
          </div>
        </div>
      </Card>

      {/* Duelierende Teams */}
      <Card className={cn('space-y-2', isMaster ? 'p-5' : 'p-3')}>
        <div
          className={cn(
            'uppercase tracking-[0.32em] text-ink-muted',
            'text-xs',
          )}
        >
          Duellierende Teams
        </div>
        <div className="grid grid-cols-2 gap-2">
          {live.duelingTeamIds.map((teamId) => {
            const team = state.round?.teams.find((t) => t.id === teamId)
            const chosen = live.duelPlayers[teamId]
            const chosenPlayer = chosen ? state.round?.players.find((p) => p.id === chosen) : null
            const teamPlayers = state.round?.players.filter((p) => p.teamId === teamId) ?? []
            return (
              <div
                key={teamId}
                className={cn('rounded-lg border p-2', isMaster && 'p-4')}
                style={{
                  borderColor: team ? `${getTeamColorHex(team.color)}66` : undefined,
                  background: team ? `${getTeamColorHex(team.color)}0d` : undefined,
                }}
              >
                <div
                  className={cn(
                    'font-semibold text-white',
                    isMaster ? 'text-xl md:text-2xl' : 'text-sm',
                  )}
                >
                  {team?.name}
                </div>
                {live.phase === 'setup-duel' ? (
                  <div className={cn('mt-2 space-y-1', isMaster && 'space-y-1.5')}>
                    {teamPlayers.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() =>
                          send({ type: 'DUEL_SET_PLAYER', teamId, playerId: p.id })
                        }
                        disabled={!canDispatch}
                        className={cn(
                          'w-full rounded text-left transition-all disabled:opacity-40',
                          isMaster ? 'px-3 py-2 text-base md:text-lg' : 'px-2 py-1 text-xs',
                          chosen === p.id
                            ? 'bg-white/15 text-white'
                            : 'bg-white/[0.03] text-white/70 hover:bg-white/10',
                        )}
                      >
                        {chosen === p.id && '✓ '}
                        {p.name || 'Namenlos'}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div
                    className={cn(
                      'mt-2 text-white/85',
                      isMaster ? 'text-lg md:text-xl font-semibold' : 'text-xs',
                    )}
                  >
                    {chosenPlayer?.name || '—'}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </Card>

      {live.phase === 'setup-duel' && (
        <p
          className={cn(
            'text-center text-ink-muted',
            isMaster ? 'text-base md:text-lg' : 'text-xs',
          )}
        >
          Beide Teams wählen ihre Vertreter — dann startet der Buzzer.
        </p>
      )}

      {/* Frage + Buzzer + Answer analog Board */}
      {live.phase !== 'setup-duel' && live.activeQuestion && (
        <>
          <QuestionCard
          questionId={live.activeQuestion?.id}
          explanation={live.activeQuestion?.explanation}
            text={live.activeQuestion.question}
            isMaster={isMaster}
            revealedTone={
              live.phase === 'revealed'
                ? live.primaryOutcome === 'correct' || live.stealOutcome === 'correct'
                  ? 'correct'
                  : 'wrong'
                : null
            }
          />

          {live.phase === 'awaiting-buzz' && (
            <Card className={cn('space-y-2', isMaster ? 'p-5' : 'p-4')}>
              <div
                className={cn(
                  'uppercase tracking-[0.32em] text-ink-muted',
                  'text-xs',
                )}
              >
                Buzzer!
              </div>
              <div className={cn('grid gap-2', isMaster ? 'grid-cols-2' : 'grid-cols-1')}>
                {live.duelingTeamIds
                  // Spieler sehen nur den Buzzer ihres eigenen Teams.
                  .filter((teamId) => isMaster || teamId === myPlayer?.teamId)
                  .map((teamId) => {
                  const team = state.round?.teams.find((t) => t.id === teamId)
                  if (!team) return null
                  return (
                    <BuzzerButton
                      key={teamId}
                      team={team}
                      onBuzz={() => send({ type: 'DUEL_BUZZER', teamId: teamId })}
                      disabled={!canDispatch}
                      stage={isMaster}
                    />
                  )
                })}
              </div>
            </Card>
          )}

          {(live.phase === 'primary-answer' || live.phase === 'steal-answer') && (
            <OptionsGrid
              options={live.shuffledOptions}
              correctIdx={null}
              selectedIdxByTeam={{}}
              teams={state.round.teams}
              onSelect={(idx) => send({ type: 'DUEL_ANSWER', renderedIndex: idx })}
              canClick={
                canDispatch &&
                (isMaster ||
                  (live.phase === 'primary-answer' && isMyBuzz) ||
                  (live.phase === 'steal-answer' && isMySteal))
              }
              isMaster={isMaster}
            />
          )}

          {(live.phase === 'primary-answer' || live.phase === 'steal-answer') && buzzingTeam && (
            <p
              className={cn(
                'text-center text-ink-muted',
                isMaster ? 'text-base md:text-lg' : 'text-xs',
              )}
            >
              {live.phase === 'primary-answer'
                ? `${buzzingTeam.name} antwortet`
                : `Steal — Gegenteam antwortet`}
            </p>
          )}

          {live.phase === 'revealed' && (
            <>
              <OptionsGrid
                options={live.shuffledOptions}
                correctIdx={live.correctRenderedIndex}
                selectedIdxByTeam={{}}
                teams={state.round.teams}
                onSelect={() => {}}
                canClick={false}
                isMaster={isMaster}
              />
              <Button data-host-control
                size="lg"
                variant="primary"
                onClick={() => send({ type: 'DUEL_NEXT' })}
                disabled={!canDispatch || !isHost}
                className={cn('w-full', isMaster && 'h-16 text-lg')}
              >
                {live.currentIndex + 1 >= live.totalDuels ? 'Duelle beenden' : 'Nächstes Duell'}
              </Button>
            </>
          )}
        </>
      )}
    </div>
  )
}

// ---------- Experts (Fachrunde mit Timer) ----------------------------------

function ExpertsRoomView({
  state,
  live,
  playerId,
  isHost,
  canDispatch,
  send,
}: {
  state: GameState
  live: ExpertsLive
  playerId: string | null
  isHost: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  if (!state.round) return <LoadingCard label="Lade Spiel …" />
  const myPlayer = playerId ? state.round.players.find((p) => p.id === playerId) : null
  const isMaster = !myPlayer
  const activePlayer = state.round.players.find((p) => p.id === live.activePlayerId)
  const activeTeam = activePlayer ? state.round.teams.find((t) => t.id === activePlayer.teamId) : null
  const isMyTurn = !!myPlayer && myPlayer.id === live.activePlayerId
  const isOpponent = !!myPlayer && !isMyTurn && myPlayer.teamId !== activePlayer?.teamId

  const remainingSecs = useSprintCountdown(
    live.phase === 'primary' ? live.soloStartedAt : null,
    live.soloDurationSeconds,
    () => {
      // Mehrfach-Dispatch ist harmlos (Reducer prüft die Phase) — so feuert der
      // Timeout auch, wenn das Gerät des aktiven Spielers gerade weg ist.
      if (isMaster || isMyTurn || isHost) send({ type: 'EXPERTS_MARK_PRIMARY', outcome: 'timeout' })
    },
  )

  if (live.phase === 'empty') {
    return (
      <Card className="space-y-2 p-6 text-center">
        <div className="text-lg text-white/80">Keine spielbaren Fachrunden.</div>
        <Button data-host-control
          size="lg"
          variant="primary"
          onClick={() => send({ type: 'FINISH_MODE' })}
          disabled={!canDispatch || !isHost}
          className="w-full"
        >
          Modus überspringen
        </Button>
      </Card>
    )
  }

  if (live.phase === 'setup-experts') {
    const allChosen = Object.values(live.expertise).every((v) => v !== null)
    return (
      <div className="space-y-3">
        <Card className={cn(isMaster ? 'p-5' : 'p-3')}>
          <div
            className={cn(
              'uppercase tracking-[0.32em] text-mode-experts',
              'text-xs',
            )}
          >
            Fachrunde · Setup{live.homeGame ? ' · Heimspiel' : ''}
          </div>
          <div
            className={cn(
              'mt-1 text-white',
              isMaster ? 'text-2xl md:text-3xl font-semibold' : 'text-sm',
            )}
          >
            Jeder Spieler wählt ein Fachgebiet
          </div>
          <div className={cn('mt-1 text-ink-muted', isMaster ? 'text-base' : 'text-xs')}>
            Jedes Team bekommt {live.questionsPerTeam ?? live.questionsPerPlayer} Fragen, egal wie groß es ist — im Team wechselt ihr euch ab.
          </div>
          {isHost && (
            <Button data-host-control
              variant={live.homeGame ? 'primary' : 'secondary'}
              size="md"
              className="mt-3"
              aria-pressed={!!live.homeGame}
              onClick={() => send({ type: 'EXPERTS_SET_HOME_GAME', enabled: !live.homeGame })}
              disabled={!canDispatch}
            >
              {live.homeGame ? '🏠 Heimspiel an: Fächer aus den Profilen' : '🏠 Heimspiel: Fächer aus den Profilen übernehmen'}
            </Button>
          )}
        </Card>
        <div className="space-y-2">
          {live.playerOrder.map((id) => {
            const player = state.round?.players.find((p) => p.id === id)
            if (!player) return null
            const chosen = live.expertise[id]
            const isMe = player.id === playerId
            const canEdit = canDispatch && (isMaster || isMe)
            return (
              <Card key={id} className={cn('space-y-2', isMaster ? 'p-5' : 'p-3')}>
                <div
                  className={cn(
                    'font-semibold text-white',
                    isMaster ? 'text-xl md:text-2xl' : 'text-sm',
                  )}
                >
                  {player.name || 'Namenlos'}
                  {isMe && (
                    <span
                      className={cn(
                        'ml-2 text-brand-purple-soft uppercase tracking-wider',
                        'text-xs',
                      )}
                    >
                      du
                    </span>
                  )}
                </div>
                {canEdit ? (
                  <select
                    value={chosen ?? ''}
                    onChange={(e) =>
                      e.target.value &&
                      send({ type: 'EXPERTS_SET_EXPERTISE', playerId: id, topic: e.target.value as Topic })
                    }
                    aria-label={`Fachgebiet für ${player.name || 'Spieler'}`}
                    className={cn(
                      'w-full rounded-lg border border-white/15 bg-white/[0.04] text-white focus:border-mode-experts/60 focus:outline-none',
                      isMaster ? 'px-4 py-3 text-lg' : 'px-3 py-2.5 text-base',
                    )}
                  >
                    <option value="" disabled>
                      Fachgebiet wählen …
                    </option>
                    {TOPICS_ALPHABETICAL.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.emoji} {t.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className={cn('text-white/80', isMaster ? 'text-lg' : 'text-sm')}>
                    {chosen ? `${TOPICS_BY_ID[chosen].emoji} ${TOPICS_BY_ID[chosen].label}` : 'wählt noch …'}
                  </div>
                )}
              </Card>
            )
          })}
        </div>
        <Button data-host-control
          size="lg"
          variant="primary"
          onClick={() => send({ type: 'EXPERTS_START_ROUND' })}
          disabled={!canDispatch || !isHost || !allChosen}
          className={cn('w-full', isMaster && 'h-16 text-lg')}
        >
          {!allChosen ? 'Warte auf alle Fachgebiete' : isHost ? 'Fachrunde starten' : 'Der Host startet die Fachrunde …'}
        </Button>
      </div>
    )
  }

  // primary / steal-answer / revealed
  const question = live.activeQuestion
  const topicId = activePlayer ? live.expertise[activePlayer.id] : null
  const topicDef = topicId ? TOPICS_BY_ID[topicId] : null

  return (
    <div className="space-y-3">
      <Card className={cn(isMaster ? 'p-5' : 'p-3')}>
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0">
            <div
              className={cn(
                'uppercase tracking-[0.32em] text-mode-experts',
                'text-xs',
              )}
            >
              Fachrunde
            </div>
            <div
              className={cn(
                'mt-1 font-mono text-white',
                isMaster ? 'text-2xl md:text-3xl' : 'text-sm',
              )}
            >
              Frage {live.currentStep + 1} / {live.questionsPerTeam ?? live.questionsPerPlayer} · {live.pointsPerCorrect} Punkte
            </div>
          </div>
          {live.phase === 'primary' && (
            <div className="ml-auto">
              <ShowTimer seconds={remainingSecs} stage={isMaster} />
            </div>
          )}
          <div className="w-full flex flex-wrap gap-2">
            {state.round.teams.map((team) => (
              <TeamScoreChip key={team.id} team={team} score={live.scores[team.id] ?? 0} isMaster={isMaster} />
            ))}
          </div>
        </div>
      </Card>

      {activePlayer && (
        <Card
          className={cn(
            'flex items-center gap-3 border-mode-experts/40 bg-mode-experts/[0.06]',
            isMaster ? 'p-5' : 'p-3',
          )}
        >
          <AvatarBadge
            avatar={activePlayer.avatar}
            size={isMaster ? 'xl' : 'lg'}
            teamHex={activeTeam ? getTeamColorHex(activeTeam.color) : undefined}
            name={activePlayer.name}
            className="flex-shrink-0"
          />
          <div className="min-w-0 flex-1">
            <div className={cn('font-semibold text-white', isMaster ? 'text-xl md:text-2xl' : 'text-base')}>
              {activePlayer.name || 'Namenlos'}
              {activePlayer.avatar.title && (
                <span className="ml-2 rounded-full bg-amber-300/15 px-2 py-0.5 align-middle text-xs font-semibold text-amber-200">
                  {activePlayer.avatar.title}
                </span>
              )}
            </div>
            <div className={cn('text-white/70', isMaster ? 'text-base' : 'text-xs')}>
              {activeTeam?.name}
              {topicDef && (
                <>
                  {' · '}
                  <span aria-hidden>{topicDef.emoji}</span> {topicDef.label}
                </>
              )}
            </div>
          </div>
        </Card>
      )}

      {question && (
        <QuestionCard
          questionId={question?.id}
          explanation={question?.explanation}
          text={question.question}
          isMaster={isMaster}
          revealedTone={
            live.phase === 'revealed'
              ? live.primaryOutcome === 'correct'
                ? 'correct'
                : 'wrong'
              : null
          }
        />
      )}

      {live.phase === 'question-shown' && (
        <Card className={cn('space-y-3', isMaster ? 'p-5' : 'p-4')}>
          <div
            className={cn(
              'uppercase tracking-[0.32em] text-ink-muted',
              'text-xs',
            )}
          >
            {isMyTurn ? 'Lies die Frage — dann Antworten aufdecken' : `${activePlayer?.name ?? 'Experte'} liest die Frage`}
          </div>
          <Button data-host-control
            size="lg"
            variant="primary"
            onClick={() => send({ type: 'EXPERTS_SHOW_OPTIONS' })}
            disabled={!canDispatch || !(isMyTurn || isMaster || isHost)}
            className={cn('w-full', isMaster && 'h-16 text-lg')}
          >
            Antworten anzeigen · {live.soloDurationSeconds}s
          </Button>
        </Card>
      )}

      {live.phase === 'primary' && (
        <>
          <Card className={cn(isMaster ? 'p-5' : 'p-3')}>
            <div
              className={cn(
                'uppercase tracking-[0.32em] text-ink-muted',
                'text-xs',
              )}
            >
              {isMyTurn ? 'Du bist dran — tippe deine Antwort' : `${activePlayer?.name ?? 'Experte'} antwortet`}
            </div>
          </Card>
          <OptionsGrid
            options={live.shuffledOptions}
            correctIdx={null}
            selectedIdxByTeam={{}}
            teams={state.round.teams}
            onSelect={(idx) => send({ type: 'EXPERTS_PRIMARY_ANSWER', renderedIndex: idx })}
            canClick={canDispatch && (isMyTurn || isMaster)}
            isMaster={isMaster}
          />
        </>
      )}

      {live.phase === 'steal-answer' && (
        <>
          <Card className={cn(isMaster ? 'p-5' : 'p-3')}>
            <div
              className={cn(
                'uppercase tracking-[0.32em] text-brand-orange-soft',
                'text-xs',
              )}
            >
              Steal — alle anderen Teams dürfen, wer zuerst tippt (halbe Punkte)
            </div>
          </Card>
          <OptionsGrid
            options={live.shuffledOptions}
            correctIdx={null}
            selectedIdxByTeam={{}}
            teams={state.round.teams}
            onSelect={(idx) =>
              send(
                myPlayer?.teamId && isOpponent
                  ? { type: 'EXPERTS_STEAL_ANSWER', renderedIndex: idx, teamId: myPlayer.teamId }
                  : { type: 'EXPERTS_STEAL_ANSWER', renderedIndex: idx },
              )
            }
            canClick={canDispatch && (isMaster || isOpponent)}
            isMaster={isMaster}
          />
        </>
      )}

      {live.phase === 'revealed' && (
        <>
          {live.stealOutcome && live.stealTeamId && (
            <p className="text-center text-sm text-white/80" role="status">
              Steal von {state.round.teams.find((t) => t.id === live.stealTeamId)?.name}:{' '}
              {live.stealOutcome === 'correct' ? `richtig, +${Math.floor(live.pointsPerCorrect / 2)}` : 'daneben'}
            </p>
          )}
          <OptionsGrid
            options={live.shuffledOptions}
            correctIdx={live.correctRenderedIndex}
            selectedIdxByTeam={{}}
            teams={state.round.teams}
            onSelect={() => {}}
            canClick={false}
            isMaster={isMaster}
            highlightMyPick={live.primaryRenderedIndex ?? undefined}
          />
          <Button data-host-control
            size="lg"
            variant="primary"
            onClick={() => send({ type: 'EXPERTS_NEXT' })}
            disabled={!canDispatch || !(isHost || isMaster)}
            className={cn('w-full', isMaster && 'h-16 text-lg')}
          >
            {live.currentIndex + 1 >=
            (live.teamOrder ? live.teamOrder.length * (live.questionsPerTeam ?? live.questionsPerPlayer) : live.playerOrder.length * live.questionsPerPlayer)
              ? 'Modus beenden'
              : 'Nächste Frage'}
          </Button>
        </>
      )}
    </div>
  )
}

// ---------- Shared Sub-Building-Blocks -------------------------------------

/**
 * Wiederverwendbare Frage-Card: einheitliches Styling für alle Modi mit MC.
 * `revealedTone` färbt den Rand: 'correct' → grün, 'wrong' → rot, null → neutral.
 */
function QuestionCard({
  text,
  isMaster,
  revealedTone,
  explanation,
  eyebrow,
  questionId,
}: {
  text: string
  isMaster: boolean
  revealedTone: 'correct' | 'wrong' | 'neutral' | null
  explanation?: string | null
  eyebrow?: string | null
  questionId?: string
}) {
  return (
    <ShowQuestion
      text={text}
      stage={isMaster}
      tone={revealedTone}
      explanation={explanation}
      eyebrow={eyebrow ?? undefined}
      questionId={questionId}
    />
  )
}

/**
 * Wiederverwendbare MC-Optionen-Grid. Zeigt richtige Antwort bei
 * `correctIdx` gesetzt, und Team-Auswahlen bei `selectedIdxByTeam`.
 */
function OptionsGrid({
  options,
  correctIdx,
  selectedIdxByTeam,
  teams,
  onSelect,
  canClick,
  isMaster,
  highlightMyPick,
  disabledIdx,
  suspense,
}: {
  options: string[]
  correctIdx: number | null
  selectedIdxByTeam: Record<number, string[]>
  teams: Array<{ id: string; color: import('@quizapp/shared').TeamColor; name: string }>
  onSelect: (idx: number) => void
  canClick: boolean
  isMaster: boolean
  highlightMyPick?: number
  disabledIdx?: number | null
  /** Auflösung mit Spannungs-Pause (parallele Antwort-Modi). */
  suspense?: boolean
}) {
  return (
    <ShowAnswers
      suspense={suspense}
      options={options}
      correctIdx={correctIdx}
      picksByIndex={selectedIdxByTeam}
      teams={teams}
      onSelect={onSelect}
      canClick={canClick}
      stage={isMaster}
      myPick={highlightMyPick}
      disabledIdx={disabledIdx}
    />
  )
}

/**
 * Auflösung mit Spannung für ganze Views: solange die Pause läuft, zeigen die
 * Score-Chips noch den Stand vor der Auflösung (sonst verrät der „+300"-Toast
 * das Ergebnis vor dem grünen Aufleuchten).
 */
function useHeldReveal(revealed: boolean, scores: Record<string, number>) {
  const holding = useRevealHold(true, revealed)
  const beforeRef = useRef(scores)
  if (!revealed) beforeRef.current = scores
  return { holding, shownScores: holding ? beforeRef.current : scores }
}

function useScoreDelta(score: number): number | null {
  const previousRef = useRef(score)
  const [delta, setDelta] = useState<number | null>(null)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    const previous = previousRef.current
    previousRef.current = score
    if (score > previous) {
      const diff = score - previous
      setDelta(diff)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setDelta(null), 1400)
    }
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [score])

  return delta
}

/** Team-Score-Chip: Farbdot + Name + Punkte, mit `+N`-Toast bei Punktzuwachs. */
/**
 * Bilderrätsel: Bild wird über 10 s scharf, alle Teams tippen parallel,
 * frühe richtige Antwort = mehr Punkte. Host löst auf und schaltet weiter.
 */
/**
 * „Wo liegt das?": Ort ansagen, Teams setzen ihre Nadel auf dem Handy (verschiebbar
 * bis zur Auflösung). Gegner-Nadeln bleiben bis dahin verborgen.
 */
/** Summ-Duell: nur die summende Person sieht den Song. */
function HumRoomView({
  state,
  live,
  playerId,
  isHost,
  canDispatch,
  send,
}: {
  state: GameState
  live: HumLive
  playerId: string | null
  isHost: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (live.phase !== 'humming') return
    const id = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(id)
  }, [live.phase])
  if (!state.round) return <LoadingCard label="Lade Spiel …" />
  const teams = state.round.teams
  const myPlayer = playerId ? state.round.players.find((p) => p.id === playerId) : null
  const isMaster = !myPlayer
  const song = live.song
  if (live.phase === 'empty' || !song) {
    return (
      <Card className="space-y-3 p-6 text-center">
        <div className="text-white/80">Keine Songs im Katalog.</div>
        <Button data-host-control variant="primary" onClick={() => send({ type: 'FINISH_MODE' })} disabled={!canDispatch || !isHost} className="w-full">
          Modus überspringen
        </Button>
      </Card>
    )
  }
  const activeTeam = teams.find((t) => t.id === live.activeTeamId) ?? null
  const hummer = state.round.players.find((p) => p.id === live.hummerId) ?? null
  const iHum = !!myPlayer && myPlayer.id === live.hummerId
  const myTeamActive = !!myPlayer && myPlayer.teamId === live.activeTeamId
  // Welle 4: Bewerten darf, wer summt, ein Host ohne Team — oder der mitspielende
  // Host, wenn der Server ihm den Titel schickt (sein Team ist nicht beteiligt).
  const hostSeesTitle = isHost && !isMaster && !iHum && song.title !== ''
  const canJudge = iHum || (isHost && isMaster) || hostSeesTitle
  const left = live.startedAt ? Math.max(0, HUM_SECONDS - Math.floor((now - live.startedAt) / 1000)) : HUM_SECONDS
  const teamName = (id: string | null) => teams.find((t) => t.id === id)?.name ?? ''
  const songCard = (
    <div>
      <div className={cn('font-display font-extrabold leading-tight text-white', isMaster ? 'text-5xl' : 'text-3xl')}>{song.title}</div>
      <div className={cn('mt-1 text-ink-muted', isMaster ? 'text-2xl' : 'text-lg')}>{song.artist}</div>
    </div>
  )

  return (
    <div className="space-y-3">
      <Card className={cn('flex flex-wrap items-center gap-3', isMaster ? 'p-5' : 'p-3')}>
        <div className="min-w-0">
          <div className="text-xs uppercase tracking-[0.32em] text-[#FF77B0]">Summ-Duell</div>
          <div className={cn('mt-1 font-mono text-white', isMaster ? 'text-2xl' : 'text-sm')}>
            Song {live.currentIndex + 1} / {live.totalTurns}
          </div>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto">
          {teams.map((team) => (
            <TeamScoreChip key={team.id} team={team} score={live.scores[team.id] ?? 0} isMaster={isMaster} />
          ))}
        </div>
      </Card>

      {live.phase === 'humming' && (
        <Card className={cn('space-y-4 text-center', isMaster ? 'p-8' : 'p-5')}>
          {iHum ? (
            <>
              <div className="text-xs uppercase tracking-[0.28em] text-amber-200">Du summst — zeig das niemandem</div>
              {songCard}
              <div className="text-sm text-ink-muted">Nur summen, keine Wörter, kein Klatschen des Rhythmus mit Text.</div>
            </>
          ) : (
            <>
              <div className="text-xs uppercase tracking-[0.28em] text-ink-muted">{activeTeam?.name} ist dran</div>
              <div className={cn('font-display font-extrabold text-white', isMaster ? 'text-5xl' : 'text-3xl')}>
                {hummer?.name ?? 'Jemand'} summt
              </div>
              <div className={cn('text-ink-muted', isMaster ? 'text-xl' : 'text-base')}>
                {myTeamActive ? 'Ratet laut, welcher Song das ist!' : isMaster ? 'Welcher Song ist das?' : 'Hört gut zu — vielleicht dürft ihr gleich stehlen.'}
              </div>
            </>
          )}
          <ShowTimer seconds={left} critical={left <= 10} stage={isMaster} label="Zeit" />
          {canJudge && (
            <div className="grid grid-cols-2 gap-2">
              <Button data-host-control size="lg" variant="primary" disabled={!canDispatch} onClick={() => send({ type: 'HUM_GUESSED' })}>
                Erraten ✓
              </Button>
              <Button data-host-control size="lg" variant="secondary" disabled={!canDispatch} onClick={() => send({ type: 'HUM_FAIL' })}>
                Nicht erraten
              </Button>
            </div>
          )}
        </Card>
      )}

      {live.phase === 'steal' && (
        <Card className={cn('space-y-3 text-center', isMaster ? 'p-8' : 'p-5')}>
          <div className="text-xs uppercase tracking-[0.28em] text-amber-200">Steal!</div>
          <div className={cn('font-display font-extrabold text-white', isMaster ? 'text-4xl' : 'text-2xl')}>
            Die anderen Teams dürfen einmal raten
          </div>
          {iHum && <div className="text-sm text-ink-muted">Du bewertest: Wer hat den Song erraten?</div>}
          {hostSeesTitle && (
            <div role="note" data-testid="host-judge-solution" className="rounded-xl border border-amber-300/40 bg-amber-300/10 px-3 py-2 text-sm text-amber-100">
              Du bewertest den Steal – dein Team stiehlt nicht mit. Lösung (nur für dich):{' '}
              <strong className="text-white">{song.title} – {song.artist}</strong>
            </div>
          )}
          {canJudge && (
            <div className="grid gap-2">
              {teams
                .filter((t) => t.id !== live.activeTeamId)
                .map((t) => (
                  <Button data-host-control key={t.id} size="lg" variant="primary" disabled={!canDispatch} onClick={() => send({ type: 'HUM_STEAL', teamId: t.id })}>
                    {t.name} hat’s erraten (+{HUM_STEAL_POINTS})
                  </Button>
                ))}
              <Button data-host-control size="lg" variant="secondary" disabled={!canDispatch} onClick={() => send({ type: 'HUM_STEAL', teamId: null })}>
                Niemand
              </Button>
            </div>
          )}
        </Card>
      )}

      {live.phase === 'revealed' && (
        <Card className={cn('space-y-3 text-center', isMaster ? 'p-8' : 'p-5')}>
          <div className="text-xs uppercase tracking-[0.28em] text-ink-muted">Auflösung</div>
          {songCard}
          <div className={cn('font-mono text-amber-200', isMaster ? 'text-xl' : 'text-base')}>{song.year}</div>
          <div className={cn('font-semibold', isMaster ? 'text-2xl' : 'text-lg', live.outcome?.kind === 'none' ? 'text-ink-muted' : 'text-correct')}>
            {live.outcome?.kind === 'team'
              ? `${teamName(live.outcome.teamId)} +${HUM_TEAM_POINTS}`
              : live.outcome?.kind === 'steal'
                ? `Gestohlen! ${teamName(live.outcome.teamId)} +${HUM_STEAL_POINTS}`
                : 'Keine Punkte'}
          </div>
          <div className={cn('text-ink-muted', isMaster ? 'text-lg' : 'text-sm')}>{song.fact}</div>
        </Card>
      )}

      {(isHost || isMaster) && live.phase === 'revealed' && (
        <Button data-host-control size="lg" variant="primary" className={cn('w-full', isMaster && 'h-16 text-lg')} disabled={!canDispatch} onClick={() => send({ type: 'HUM_NEXT' })}>
          {live.currentIndex + 1 >= live.totalTurns ? 'Modus beenden' : 'Nächster Song'}
        </Button>
      )}
    </div>
  )
}

/** „Welches Jahr?": Song wird allen gezeigt, jedes Team stellt ein Jahr ein. */
function YearRoomView({
  state,
  live,
  playerId,
  isHost,
  canDispatch,
  send,
}: {
  state: GameState
  live: YearLive
  playerId: string | null
  isHost: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  const myPlayer = playerId ? state.round?.players.find((p) => p.id === playerId) : null
  const myTeamId = myPlayer?.teamId ?? null
  const serverGuess = myTeamId ? live.guesses[myTeamId] : null
  const [draft, setDraft] = useState<number>(serverGuess ?? 1995)
  useEffect(() => {
    if (serverGuess !== null && serverGuess !== undefined) setDraft(serverGuess)
  }, [serverGuess, live.currentIndex])
  if (!state.round) return <LoadingCard label="Lade Spiel …" />
  const teams = state.round.teams
  const isMaster = !myPlayer
  const song = live.song
  if (live.phase === 'empty' || !song) {
    return (
      <Card className="space-y-3 p-6 text-center">
        <div className="text-white/80">Keine Songs im Katalog.</div>
        <Button data-host-control variant="primary" onClick={() => send({ type: 'FINISH_MODE' })} disabled={!canDispatch || !isHost} className="w-full">
          Modus überspringen
        </Button>
      </Card>
    )
  }
  const revealed = live.phase === 'revealed'
  const placed = Object.values(live.guesses).filter((g) => g !== null).length
  const canGuess = canDispatch && !revealed && !!myTeamId
  const commit = (y: number) => {
    const year = Math.min(YEAR_MAX, Math.max(YEAR_MIN, Math.round(y)))
    setDraft(year)
    if (myTeamId) send({ type: 'YEAR_SET_GUESS', teamId: myTeamId, year })
  }
  const step = (d: number) => commit(draft + d)
  const stepBtn = 'h-12 rounded-xl border-2 border-white/15 bg-white/[0.04] font-display text-lg font-bold text-white hover:bg-white/10 disabled:opacity-40'

  return (
    <div className="space-y-3">
      <Card className={cn('flex flex-wrap items-center gap-3', isMaster ? 'p-5' : 'p-3')}>
        <div className="min-w-0">
          <div className="text-xs uppercase tracking-[0.32em] text-[#FF77B0]">Welches Jahr?</div>
          <div className={cn('mt-1 font-mono text-white', isMaster ? 'text-2xl' : 'text-sm')}>
            Song {live.currentIndex + 1} / {live.totalRounds}
          </div>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto">
          {teams.map((team) => (
            <TeamScoreChip key={team.id} team={team} score={live.scores[team.id] ?? 0} isMaster={isMaster} />
          ))}
        </div>
      </Card>

      <Card className={cn('text-center', isMaster ? 'p-8' : 'p-5')}>
        <div className="text-xs uppercase tracking-[0.28em] text-ink-muted">Wann kam der Song raus?</div>
        <div className={cn('mt-2 font-display font-extrabold leading-tight text-white', isMaster ? 'text-5xl' : 'text-3xl')}>{song.title}</div>
        <div className={cn('mt-1 text-ink-muted', isMaster ? 'text-2xl' : 'text-lg')}>{song.artist}</div>
        {revealed && (
          <>
            <div className={cn('mt-3 font-display font-extrabold text-amber-200', isMaster ? 'text-6xl' : 'text-5xl')}>{song.year}</div>
            <div className={cn('mt-2 text-ink-muted', isMaster ? 'text-lg' : 'text-sm')}>{song.fact}</div>
          </>
        )}
      </Card>

      {myTeamId && !revealed && (
        <Card className="space-y-3 p-4">
          <div className="text-center font-display text-5xl font-extrabold tabular-nums text-white" aria-live="polite">
            {draft}
          </div>
          <input
            type="range"
            min={YEAR_MIN}
            max={YEAR_MAX - 5}
            value={draft}
            disabled={!canGuess}
            aria-label="Jahr wählen"
            onChange={(e) => setDraft(Number(e.target.value))}
            onPointerUp={(e) => commit(Number((e.target as HTMLInputElement).value))}
            onKeyUp={(e) => commit(Number((e.target as HTMLInputElement).value))}
            className="w-full accent-[#FF77B0]"
          />
          <div className="grid grid-cols-4 gap-2">
            {[-10, -1, 1, 10].map((d) => (
              <button key={d} type="button" className={stepBtn} disabled={!canGuess} onClick={() => step(d)}>
                {d > 0 ? `+${d}` : d}
              </button>
            ))}
          </div>
          <div className="text-center text-sm text-ink-muted">
            {serverGuess !== null && serverGuess !== undefined ? `Euer Tipp: ${serverGuess} — ändern geht bis zur Auflösung` : 'Jahr einstellen — wird sofort gespeichert'}
          </div>
        </Card>
      )}

      {revealed && (
        <Card className={cn('space-y-2', isMaster ? 'p-5' : 'p-3')}>
          {teams.map((t) => {
            const r = live.lastResult[t.id]
            const hex = getTeamColorHex(t.color)
            return (
              <div key={t.id} className={cn('flex items-center gap-2', isMaster ? 'text-lg' : 'text-sm')}>
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: hex, boxShadow: `0 0 8px ${hex}` }} />
                <span className="flex-1 text-white/85">{t.name}</span>
                <span className="font-mono text-white/70">
                  {live.guesses[t.id] ?? '—'}
                  {r ? ` (${r.diff === 0 ? 'exakt' : `±${r.diff}`})` : ''}
                </span>
                {r?.closest && <span className="rounded-full bg-amber-300/15 px-2 text-xs font-semibold text-amber-200">am nächsten</span>}
                <span className="w-14 text-right font-display font-extrabold text-correct">+{r?.points ?? 0}</span>
              </div>
            )
          })}
        </Card>
      )}

      {!revealed && <ShowStatus stage={isMaster}>{`${placed} / ${teams.length} Teams haben getippt`}</ShowStatus>}

      {(isHost || isMaster) && (
        <Button data-host-control size="lg" variant="primary" className={cn('w-full', isMaster && 'h-16 text-lg')} disabled={!canDispatch} onClick={() => send({ type: revealed ? 'YEAR_NEXT' : 'YEAR_REVEAL' })}>
          {!revealed ? revealLabel(teams.length - placed) : live.currentIndex + 1 >= live.totalRounds ? 'Modus beenden' : 'Nächster Song'}
        </Button>
      )}
    </div>
  )
}

const GEO_TITLE: Record<GeoLive['variant'], string> = {
  place: 'Wo liegt das?',
  hints: 'Heißer Draht',
  shape: 'Länder-Umriss',
  history: 'Zeitreise',
}

/** Weltkarte: Variante der aktuellen Runde als Kurzlabel. */
const WORLD_MAP_LABEL: Record<GeoLive['variant'], string> = {
  place: 'Ort',
  hints: 'Hinweise',
  shape: 'Umriss',
  history: 'Ereignis',
}

function GeoRoomView({
  state,
  live,
  playerId,
  isHost,
  canDispatch,
  send,
}: {
  state: GameState
  live: GeoLive
  playerId: string | null
  isHost: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  if (!state.round) return <LoadingCard label="Lade Spiel …" />
  const teams = state.round.teams
  const myPlayer = playerId ? state.round.players.find((p) => p.id === playerId) : null
  const isMaster = !myPlayer
  const myTeamId = myPlayer?.teamId ?? null
  const place = live.place
  if (live.phase === 'empty' || !place) {
    return (
      <Card className="space-y-3 p-6 text-center">
        <div className="text-white/80">Keine Orte im Katalog.</div>
        <Button data-host-control variant="primary" onClick={() => send({ type: 'FINISH_MODE' })} disabled={!canDispatch || !isHost} className="w-full">
          Modus überspringen
        </Button>
      </Card>
    )
  }
  const revealed = live.phase === 'revealed'
  const placed = Object.values(live.pins).filter((p) => p !== null).length
  const myPin = myTeamId ? live.pins[myTeamId] : null
  const canPick = canDispatch && !revealed && !!myTeamId

  const pins: MapPin[] = teams.flatMap((t) => {
    const pin = live.pins[t.id]
    if (!pin) return []
    if (!revealed && t.id !== myTeamId) return []
    return [{ id: t.id, lat: pin.lat, lon: pin.lon, color: getTeamColorHex(t.color), mine: t.id === myTeamId }]
  })
  const distances = revealed
    ? Object.fromEntries(
        teams.flatMap((t) => {
          const r = live.lastResult[t.id]
          return r ? [[t.id, formatKm(r.km)]] : []
        }),
      )
    : undefined

  return (
    <div className="space-y-3">
      <Card className={cn('flex flex-wrap items-center gap-3', isMaster ? 'p-5' : 'p-3')}>
        <div className="min-w-0">
          <div className="text-xs uppercase tracking-[0.32em] text-correct" data-testid="geo-title">
            {live.variants ? `Weltkarte · ${WORLD_MAP_LABEL[live.variant]}` : GEO_TITLE[live.variant]}
          </div>
          <div className={cn('mt-1 font-mono text-white', isMaster ? 'text-2xl' : 'text-sm')}>
            {live.variants ? 'Frage' : 'Ort'} {live.currentIndex + 1} / {live.totalRounds}
          </div>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto">
          {teams.map((team) => (
            <TeamScoreChip key={team.id} team={team} score={live.scores[team.id] ?? 0} isMaster={isMaster} />
          ))}
        </div>
      </Card>

      <GeoPrompt live={live} isMaster={isMaster} myTeamId={myTeamId} />

      <WorldMap
        pins={pins}
        target={revealed ? { lat: place.lat, lon: place.lon, name: place.name } : null}
        distances={distances}
        onPick={canPick ? (p) => myTeamId && send({ type: 'GEO_SET_PIN', teamId: myTeamId, lat: p.lat, lon: p.lon }) : undefined}
        aspect={isMaster ? 2 : 4 / 3}
        resetKey={`${state.currentModeIndex}:${live.currentIndex}`}
      />

      {revealed && (
        <Card className={cn('space-y-2', isMaster ? 'p-5' : 'p-3')}>
          {teams.map((t) => {
            const r = live.lastResult[t.id]
            const hex = getTeamColorHex(t.color)
            return (
              <div key={t.id} className={cn('flex items-center gap-2', isMaster ? 'text-lg' : 'text-sm')}>
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: hex, boxShadow: `0 0 8px ${hex}` }} />
                <span className="flex-1 text-white/85">{t.name}</span>
                <span className="font-mono text-white/70">{r ? formatKm(r.km) : 'keine Nadel'}</span>
                {r?.closest && <span className="rounded-full bg-amber-300/15 px-2 text-xs font-semibold text-amber-200">am nächsten</span>}
                <span className="w-14 text-right font-display font-extrabold text-correct">+{r?.points ?? 0}</span>
              </div>
            )
          })}
          <div className={cn('border-t border-white/10 pt-2 text-ink-muted', isMaster ? 'text-base' : 'text-sm')}>{place.fact}</div>
        </Card>
      )}

      <ShowStatus stage={isMaster} tone={myPin && !revealed ? 'active' : 'neutral'}>
        {revealed
          ? 'Auflösung'
          : myTeamId
            ? myPin
              ? `Nadel gesetzt — du kannst sie noch verschieben · ${placed} / ${teams.length} Teams`
              : 'Tippe auf die Karte, um eure Nadel zu setzen (zoomen mit zwei Fingern)'
            : `${placed} / ${teams.length} Teams haben ihre Nadel gesetzt`}
      </ShowStatus>

      {(isHost || isMaster) && live.variant === 'hints' && !revealed && live.revealedHints < (place.hints?.length ?? 0) && (
        <Button data-host-control
          size="lg"
          variant="secondary"
          className={cn('w-full', isMaster && 'h-16 text-lg')}
          disabled={!canDispatch}
          onClick={() => send({ type: 'GEO_HINT' })}
        >
          Nächster Hinweis ({live.revealedHints + 1} / {place.hints?.length ?? 0})
        </Button>
      )}

      {(isHost || isMaster) && (
        <Button data-host-control
          size="lg"
          variant="primary"
          className={cn('w-full', isMaster && 'h-16 text-lg')}
          disabled={!canDispatch}
          onClick={() => send({ type: revealed ? 'GEO_NEXT' : 'GEO_REVEAL' })}
        >
          {!revealed ? revealLabel(teams.length - placed) : live.currentIndex + 1 >= live.totalRounds ? 'Modus beenden' : live.variants ? 'Nächste Frage' : 'Nächster Ort'}
        </Button>
      )}
    </div>
  )
}

/** Fester Zoom-Ausschnitt pro Frage (abseits der Bildmitte, damit das Motiv nicht sofort erkennbar ist). */
function pictureFocus(id: string): string {
  let h = 0
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  const x = 25 + (h % 51)
  const y = 25 + ((h >>> 8) % 51)
  return `${x}% ${y}%`
}

function PictureRoomView({
  state,
  live,
  playerId,
  isHost,
  canDispatch,
  send,
}: {
  state: GameState
  live: PictureLive
  playerId: string | null
  isHost: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  const { holding, shownScores } = useHeldReveal(live.phase === 'revealed', live.scores)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (live.phase !== 'answering') return
    const id = window.setInterval(() => setNow(Date.now()), 200)
    return () => window.clearInterval(id)
  }, [live.phase, live.startedAt])
  if (!state.round) return <LoadingCard label="Lade Spiel …" />
  const myPlayer = playerId ? state.round.players.find((p) => p.id === playerId) : null
  const isMaster = !myPlayer
  const myTeamId = myPlayer?.teamId ?? null
  const q = live.activeQuestion
  if (live.phase === 'empty' || !q) {
    return (
      <Card className="space-y-3 p-6 text-center">
        <div className="text-white/80">Keine Bilder im Katalog.</div>
        <Button data-host-control variant="primary" onClick={() => send({ type: 'FINISH_MODE' })} disabled={!canDispatch || !isHost} className="w-full">
          Modus überspringen
        </Button>
      </Card>
    )
  }
  const elapsed = live.startedAt ? Math.max(0, now - live.startedAt) : 0
  const progress = live.phase === 'revealed' ? 1 : Math.min(1, elapsed / 10_000)
  // Schwerer: Start stark herangezoomt auf einen Ausschnitt und unscharf; die Auflösung
  // kommt verzögert (ease-in), damit frühes Raten wirklich Mut braucht.
  const reveal = Math.pow(progress, 1.6)
  const blurPx = Math.round(30 * (1 - reveal))
  const zoom = 1 + 2.4 * (1 - reveal)
  const focus = pictureFocus(q.id)
  const pointsNow = Math.round((300 - 200 * progress) / 10) * 10
  const myAnswer = myTeamId ? live.teamAnswers[myTeamId] : null
  const answered = Object.values(live.teamAnswers).filter((a) => a !== null).length
  const picks: Record<number, string[]> = {}
  if (live.phase === 'revealed') {
    for (const [teamId, a] of Object.entries(live.teamAnswers)) {
      if (a !== null) picks[a] = [...(picks[a] ?? []), teamId]
    }
  }

  return (
    <div className="space-y-3">
      <Card className={cn('flex flex-wrap items-center gap-3', isMaster ? 'p-5' : 'p-3')}>
        <div className="min-w-0">
          <div className="text-xs uppercase tracking-[0.32em] text-brand-cyan-soft">Bilderrätsel</div>
          <div className={cn('mt-1 font-mono text-white', isMaster ? 'text-2xl' : 'text-sm')}>
            Bild {live.currentIndex + 1} / {live.totalQuestions}
          </div>
        </div>
        <div className="ml-auto text-right">
          <div className="text-xs text-ink-muted">{live.phase === 'answering' ? 'jetzt richtig =' : 'Auflösung'}</div>
          <div className={cn('font-display font-extrabold text-amber-200', isMaster ? 'text-4xl' : 'text-2xl')}>
            {live.phase === 'answering' ? `${pointsNow} P` : '✓'}
          </div>
        </div>
        <div className="flex w-full flex-wrap gap-2">
          {state.round.teams.map((team) => (
            <TeamScoreChip key={team.id} team={team} score={shownScores[team.id] ?? 0} isMaster={isMaster} />
          ))}
        </div>
      </Card>

      <div className="overflow-hidden rounded-card border-2 border-brand-cyan/40 bg-navy-900 shadow-[0_0_32px_-8px_rgba(63,208,255,0.6)]">
        <img
          src={q.image}
          alt={live.phase === 'revealed' && !holding ? q.options[q.correctIndex] : 'Unscharfes Rätselbild'}
          className="aspect-[3/2] w-full object-cover transition-[filter,transform] duration-200"
          style={{ filter: `blur(${blurPx}px)`, transform: `scale(${zoom})`, transformOrigin: focus }}
        />
      </div>

      <QuestionCard
        text={q.question}
        isMaster={isMaster}
        revealedTone={live.phase === 'revealed' && !holding ? 'neutral' : null}
        explanation={q.explanation}
        questionId={q.id}
      />

      <OptionsGrid
        options={live.shuffledOptions}
        correctIdx={live.phase === 'revealed' ? live.correctRenderedIndex : null}
        selectedIdxByTeam={picks}
        teams={state.round.teams}
        onSelect={(idx) => myTeamId && send({ type: 'PICTURE_SET_ANSWER', teamId: myTeamId, renderedIndex: idx })}
        canClick={canDispatch && live.phase === 'answering' && !!myTeamId && myAnswer === null}
        isMaster={isMaster}
        highlightMyPick={myAnswer ?? undefined}
        suspense
      />

      <ShowStatus stage={isMaster} tone={myAnswer !== null && live.phase === 'answering' ? 'active' : 'neutral'}>
        {live.phase === 'revealed' && holding
          ? 'Und die richtige Antwort ist …'
          : live.phase === 'revealed'
          ? state.round.teams
              .map((t) => `${t.name}: ${live.lastPoints[t.id] ? `+${live.lastPoints[t.id]}` : '0'}`)
              .join(' · ')
          : myAnswer !== null
            ? `Eingeloggt — ${answered} / ${state.round.teams.length} Teams`
            : `${answered} / ${state.round.teams.length} Teams eingeloggt — je früher, desto mehr Punkte`}
      </ShowStatus>

      {(isHost || isMaster) && (
        <Button data-host-control
          size="lg"
          variant="primary"
          className={cn('w-full', isMaster && 'h-16 text-lg')}
          disabled={!canDispatch}
          onClick={() => send({ type: live.phase === 'answering' ? 'PICTURE_REVEAL' : 'PICTURE_NEXT' })}
        >
          {live.phase === 'answering'
            ? revealLabel(state.round.teams.length - answered)
            : live.currentIndex + 1 >= live.totalQuestions
              ? 'Modus beenden'
              : 'Nächstes Bild'}
        </Button>
      )}
    </div>
  )
}

function TeamScoreChip({
  team,
  score,
  isMaster,
}: {
  team: { id: string; color: import('@quizapp/shared').TeamColor; name: string }
  score: number
  isMaster: boolean
}) {
  const delta = useScoreDelta(score)
  const hex = getTeamColorHex(team.color)
  return (
    <div
      className={cn(
        'relative flex items-center gap-2 rounded-full border-2 bg-navy-900/80',
        isMaster ? 'px-4 py-2' : 'px-3 py-1',
      )}
      style={{ borderColor: `${hex}99`, boxShadow: `0 0 18px -8px ${hex}` }}
    >
      <span
        className={cn('rounded-full', isMaster ? 'h-3 w-3' : 'h-2.5 w-2.5')}
        style={{ background: hex, boxShadow: `0 0 8px ${hex}` }}
      />
      <span className={cn('font-medium text-white/85', isMaster ? 'text-base' : 'text-sm')}>{team.name}</span>
      <span
        className={cn(
          'font-display font-extrabold text-white tabular-nums',
          isMaster ? 'text-2xl' : 'text-base',
        )}
      >
        {score}
      </span>
      {delta !== null && delta > 0 && (
        <span
          key={delta}
          className={cn(
            'pointer-events-none absolute left-1/2 -top-3 rounded-full bg-correct/25 font-mono font-bold text-correct animate-score-pop',
            isMaster ? 'px-2.5 py-0.5 text-base' : 'px-1.5 py-[1px] text-xs',
          )}
          aria-hidden
        >
          +{delta}
        </span>
      )}
    </div>
  )
}

/** Team-Antworten-Übersicht (String-basiert). */
function TeamAnswersPanel({
  teams,
  teamAnswers,
  isMaster,
}: {
  teams: Array<{ id: string; color: import('@quizapp/shared').TeamColor; name: string }>
  teamAnswers: Record<string, string | null>
  isMaster: boolean
}) {
  return (
    <Card className={cn('space-y-2', isMaster ? 'p-5' : 'p-3')}>
      <div className="flex items-center justify-between">
        <div className="uppercase tracking-[0.32em] text-ink-muted text-xs">Team-Antworten</div>
        <div className={cn('font-display font-extrabold text-white', isMaster ? 'text-2xl' : 'text-sm')}>
          {Object.values(teamAnswers).filter((a) => a !== null).length} / {teams.length} eingeloggt
        </div>
      </div>
      <div className={cn('grid gap-1.5', isMaster ? 'sm:grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-2')}>
        {teams.map((team) => {
          const ans = teamAnswers[team.id]
          return (
            <div
              key={team.id}
              className={cn(
                'flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03]',
                isMaster ? 'px-3 py-3 text-base' : 'px-2 py-1.5 text-sm',
              )}
            >
              <span className={cn('rounded-full', isMaster ? 'h-3 w-3' : 'h-2 w-2')} style={{ background: getTeamColorHex(team.color) }} />
              <span className="flex-1 text-white/85">{team.name}</span>
              <span className={cn('font-mono font-bold', isMaster ? 'text-lg' : 'text-xs', ans ? 'text-white' : 'text-white/60')}>
                {ans ?? '…'}
              </span>
            </div>
          )
        })}
      </div>
    </Card>
  )
}

function PlayingPhaseView({
  state,
  canDispatch,
  send,
}: {
  state: GameState
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  const currentModeId = state.round?.gameModes[state.currentModeIndex]
  const modeName = currentModeId ? MODES_BY_ID[currentModeId]?.name : null

  return (
    <div className="space-y-3">
      <Card className="p-4">
        <div className="text-xs uppercase tracking-[0.22em] text-ink-muted">
          Modus läuft
        </div>
        <div className="mt-1 flex items-center gap-2">
          <ListOrdered className="h-4 w-4 text-brand-purple-soft" />
          <span className="text-lg font-semibold text-white">
            {modeName ?? '—'}
          </span>
        </div>
        <div className="mt-1 font-mono text-xs text-ink-muted">
          kind: {state.live?.kind ?? '—'}
        </div>
      </Card>

      <Card className="space-y-2 p-4">
        <div className="text-xs uppercase tracking-[0.22em] text-ink-muted">
          Live-State
        </div>
        <details className="rounded bg-black/40 p-2 text-xs text-white/80">
          <summary className="cursor-pointer">JSON</summary>
          <pre className="mt-2 overflow-x-auto">
            {JSON.stringify(state.live, null, 2)}
          </pre>
        </details>
      </Card>

      <Button data-host-control
        size="lg"
        variant="secondary"
        onClick={() => send({ type: 'FINISH_MODE' })}
        disabled={!canDispatch}
        className="w-full"
      >
        Modus beenden
      </Button>

      <p className="text-center text-xs text-ink-muted">
        Die vollen Spiel-UIs kommen im nächsten Release. Bis dahin:
        Master-Screen zum Anzeigen, Player-Handys zum Dispatchen.
      </p>
    </div>
  )
}

/**
 * Aufschlüsselung pro Modus: welche Platzierungspunkte jedes Team bekommen hat
 * (Finale ×2, Stechen +1). Eine Zeile pro Modus, eine Spalte pro Team.
 */
function ResultBreakdown({ state }: { state: GameState }) {
  const round = state.round!
  const finale = finaleModeIndex(round.gameModes)
  return (
    <div className="space-y-1.5 border-t border-white/10 pt-3 text-xs text-ink-muted" data-testid="result-breakdown">
      <div className="flex items-center gap-2 text-xs uppercase tracking-[0.18em]">
        <span className="flex-1">Modus · Platzierungspunkte</span>
        {round.teams.map((t) => (
          <span key={t.id} className="w-12 text-right" title={t.name}>
            <span className="inline-block h-2 w-2 rounded-full" style={{ background: getTeamColorHex(t.color) }} aria-hidden />
            <span className="sr-only">{t.name}</span>
          </span>
        ))}
      </div>
      {state.results.map((r, i) => {
        const mode = MODES_BY_ID[r.gameModeId]
        const awards = awardedMatchPoints(r, i, round.gameModes)
        const unscored = !r.tiebreak && !mode?.scoresMatchPoint
        return (
          <div key={i} className="flex items-center gap-2">
            <span className="flex-1 truncate">
              {r.tiebreak ? 'Stechen: ' : `${i + 1}. `}
              {mode?.name ?? r.gameModeId}
              {!r.tiebreak && i === finale && <span className="ml-1.5 font-semibold text-amber-200">Finale ×2</span>}
              {unscored && <span className="ml-1.5 text-white/70">ohne Wertung</span>}
            </span>
            {round.teams.map((t) => {
              const pts = awards[t.id] ?? 0
              return (
                <span key={t.id} className={cn('w-12 text-right font-mono', pts > 0 ? 'font-bold text-white' : 'text-white/60')}>
                  {unscored ? '–' : `+${pts}`}
                </span>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}

function ScoreboardPhaseView({
  state,
  isHost,
  stage = false,
  canDispatch,
  send,
}: {
  state: GameState
  isHost: boolean
  /** TV-Bühne: Sieger füllt den Bildschirm, Endstand groß, Host-Knöpfe nur für den Host. */
  stage?: boolean
  canDispatch: boolean
  send: (a: GameAction) => void
}) {
  // "Nochmal" und "Modi neu wählen" sind Show-Entscheidungen — nur der Host
  // darf das für alle triggern.
  const winner = state.round ? findMatchWinner(state.round.teams, state.matchPoints) : null
  const ranked = state.round
    ? [...state.round.teams].sort((a, b) => (state.matchPoints[b.id] ?? 0) - (state.matchPoints[a.id] ?? 0))
    : []
  return (
    <div className="space-y-3">
      <Card className={cn('p-6', stage && 'flex min-h-[78vh] items-center justify-center')} data-testid="winner-card">
        <WinnerHero winner={winner} players={state.round?.players ?? []} stage={stage} />
      </Card>
      <Card className="space-y-3 p-4">
        <div className="text-xs uppercase tracking-[0.22em] text-ink-muted">
          Endstand · Match-Punkte
        </div>
        <div className="space-y-2">
          {ranked.map((team) => (
            <div
              key={team.id}
              className="flex items-center gap-3 rounded-lg bg-white/[0.03] px-3 py-2"
            >
              {winner?.id === team.id && (
                <Crown aria-hidden className="h-4 w-4 text-amber-300" fill="currentColor" />
              )}
              <span
                className="h-3 w-3 rounded-full"
                style={{ background: getTeamColorHex(team.color) }}
              />
              <span className="flex-1 text-sm font-semibold text-white">
                {team.name}
              </span>
              <span className="font-mono text-lg font-bold text-white">
                {state.matchPoints[team.id] ?? 0}
              </span>
            </div>
          ))}
        </div>
        {state.round && state.results.length > 0 && (
          <ResultBreakdown state={state} />
        )}
      </Card>

      {isHost ? (
        <div className="space-y-2" data-host-control>
          <div className="flex gap-2">
            <Button data-host-control
              variant="primary"
              leading={<RefreshCw className="h-4 w-4" />}
              onClick={() => send({ type: 'RESTART_MATCH' })}
              disabled={!canDispatch}
              className="flex-1"
            >
              Nochmal — gleiche Modi
            </Button>
            <Button data-host-control
              variant="secondary"
              onClick={() => send({ type: 'BACK_TO_SETUP' })}
              disabled={!canDispatch}
              className="flex-1"
            >
              Modi neu wählen
            </Button>
          </div>
          <Link to="/" className="block">
            <Button variant="ghost" className="w-full">
              Zur Startseite
            </Button>
          </Link>
        </div>
      ) : (
        <Card className="p-3 text-center text-xs text-ink-muted">
          Der Host entscheidet, ob es weitergeht.
        </Card>
      )}
    </div>
  )
}
