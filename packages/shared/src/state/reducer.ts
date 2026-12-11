/**
/**
 * Pure Reducer und State-Modell des Quizabends — plattform-neutral.
 *
 * Diese Datei lebt in `@quizapp/shared` und wird sowohl vom React-Frontend
 * (via `useReducer` im Provider) als auch von der AWS-Lambda-Funktion
 * genutzt (server-authoritativer Reducer für Multi-Device-Sessions).
 *
 * Der Reducer selbst ist eine Pure Function. Externe Zustände wie die
 * Cross-Session-Historie gelöster Fragen werden per `ReducerDeps`
 * injiziert (`getAskedQuestionIds`), damit der Reducer keine Side-Effects
 * gegen `localStorage` oder DynamoDB direkt ausführt.
 *
 * Verwendung:
 *   const reducer = createReducer({ getAskedQuestionIds: () => new Set(...) })
 *   const nextState = reducer(state, action)
 */

import type {
  Avatar,
  Difficulty,
  GameModeId,
  GameResult,
  MultipleChoiceQuestion,
  Player,
  PlayerInterest,
  PlayerProfile,
  RoundConfig,
  Team,
  TeamColor,
  Topic,
  TrueFalseQuestion,
  WarmupRiddleQuestion,
} from '../types'
import { MODES, MODES_BY_ID, canonicalModeId, normalizeModeIds } from '../data/modes'
import { TOPICS, sortTopicsAlphabetically } from '../data/topics'
import {
  getMultipleChoiceByTopic,
  getPictureQuestions,
  clampDifficulty,
  pickByTargetDifficulty,
  pickQuestion,
  pickTrueFalse,
  pickWarmupRiddle,
} from '../lib/questions'
import {
  aggregatePlayerInterests,
  computeInterestProfile,
} from '../lib/interestProfile'
import { generateRoomCode } from '../lib/roomCode'
import { shuffleWithMapping } from '../lib/shuffle'
import { getDefaultAvatar } from '../data/avatars'
import { sanitizeAvatar } from '../data/avatarLook'
import { geoPool, type GeoTarget, type GeoVariant } from '../data/places'
import { SONGS, YEAR_MAX, YEAR_MIN, yearPoints, type Song } from '../data/songs'
import { GEO_CLOSEST_BONUS, clampLatLon, distanceKm, geoPoints, isValidLatLon, type LatLon } from '../lib/geo'
import {
  MAX_TEAMS,
  MIN_TEAMS,
  getNextTeamId,
  makeDefaultTeam,
} from '../data/teams'

/**
 * Extern injizierte Abhängigkeiten, damit der Reducer pure bleibt.
 *
 * Frontend baut die deps mit einem `localStorage`-Wrapper, Lambda mit einem
 * DynamoDB-Read. Der Reducer kennt beide Welten nicht.
 */
export interface ReducerDeps {
  /**
   * Liefert alle über bisherige Sessions gestellten Frage-IDs.
   * Wird bei jeder Auswahl aufgerufen — die Historie ist Cross-Round-persistent
   * und wächst zwischen den Aufrufen. Der Reducer selbst schreibt nicht in
   * die Historie; das übernimmt der Aufrufer via `state.live.usedQuestionIds`.
   */
  getAskedQuestionIds: () => Set<string>
}

// ---------- Sub-Types ---------------------------------------------------------

export type Phase = 'setup' | 'lobby' | 'playing' | 'scoreboard'

/** Alle Live-States sind diskriminierte Unions. Genau ein Modus je Zeit-Slot ist aktiv. */
export interface CategoryDuelLive {
  kind: 'category-duel'
  /** Höchster Punktwert einer Frage (Stufe 5). Der echte Wert steht in `activePoints`. */
  pointsPerQuestion: number
  /**
   * Vorausgewählte Themen für die aktuelle Runde (typisch 12 aus 50).
   * Wird beim `initCategoryDuel` per Team-Interessen-gewichteter Wahl
   * bestimmt, damit jede Runde unterschiedliche Kacheln zeigt und
   * gleichzeitig auf die Interessen der Spieler eingeht.
   */
  battleTopics: Topic[]
  usedTopics: Topic[]
  currentTeamIndex: number
  /**
   * pick-topic: Team am Zug wählt (`pendingTopic`) und bestätigt.
   * answering: Team am Zug antwortet.
   * steal: Antwort war falsch — die anderen Teams dürfen stehlen (halbe Punkte).
   */
  phase: 'pick-topic' | 'answering' | 'steal' | 'revealed'
  /** Gewähltes, noch nicht bestätigtes Thema. Jede:r im Team darf umwählen. */
  pendingTopic?: Topic | null
  /** Start der Themenwahl (ms); nach `pickSeconds` wird die Wahl automatisch bestätigt. */
  pickStartedAt?: number | null
  pickSeconds?: number
  /** Punktwert der aktuellen Frage (nach Schwierigkeit gestaffelt). */
  activePoints?: number
  stealTeamId?: string | null
  stealRenderedIndex?: number | null
  stealOutcome?: 'correct' | 'wrong' | null
  activeTopic: Topic | null
  activeQuestion: MultipleChoiceQuestion | null
  /** Optionen in Render-Reihenfolge (nach Shuffle). */
  shuffledOptions: string[]
  /** Index in `shuffledOptions`, der der richtigen Option entspricht. */
  correctRenderedIndex: number
  /** Vom Team ausgewählter Rendered-Index; `null` wenn noch nichts angetippt. */
  selectedRenderedIndex: number | null
  scores: Record<string, number>
  usedQuestionIds: string[]
}

/**
 * Blitzrunde: 10 Wahr/Falsch-Behauptungen. Beide Teams antworten unabhängig, dann
 * Auflösung. Punkte pro Team-Treffer — kein Turn-Based-Muster wie im Themen-Battle.
 */
export interface FlashLive {
  kind: 'flash'
  totalStatements: number
  pointsPerCorrect: number
  currentIndex: number
  activeQuestion: TrueFalseQuestion | null
  phase: 'answering' | 'revealed'
  /** Aktuelle Runden-Antworten pro Team. `null` = noch nicht gewählt. */
  teamAnswers: Record<string, boolean | null>
  /** Start der aktuellen Behauptung (ms) — Basis für den Tempo-Bonus. */
  startedAt?: number | null
  /** teamId → ms nach Start, zu denen zuletzt getippt wurde. */
  answeredAfterMs?: Record<string, number | null>
  /** Punkte pro Team in der letzten Auflösung (inkl. Tempo-Bonus). */
  lastPoints?: Record<string, number>
  scores: Record<string, number>
  usedQuestionIds: string[]
}

/**
 * „Heimspiel" (Player Spotlight): jeder Spieler mit Interessen bekommt reihum eine
 * Multiple-Choice-Frage aus einem seiner Topics. Optionen sind zunächst verdeckt — der
 * Spieler antwortet frei. Der Master markiert richtig oder falsch. Bei falsch kommt das
 * Gegenteam mit sichtbarem Multiple-Choice zum Zug (halbe Punkte).
 */
export interface SpotlightLive {
  kind: 'player-spotlight'
  /** playerIds in Spielreihenfolge; nur Spieler mit mindestens einem Interesse. */
  playerOrder: string[]
  currentIndex: number
  activePlayerId: string | null
  activeTopic: Topic | null
  activeQuestion: MultipleChoiceQuestion | null
  shuffledOptions: string[]
  correctRenderedIndex: number
  phase: 'primary' | 'steal' | 'revealed' | 'empty'
  /** Vom Gegenteam gewählter Rendered-Index in der Steal-Phase; null, wenn Steal nicht ausgelöst. */
  stealRenderedIndex: number | null
  /**
   * Vom aktiven Spieler auf dem eigenen Gerät getippte Option (Multi-Device).
   * null bei mündlicher Antwort, die per SPOTLIGHT_MARK_PRIMARY bewertet wurde.
   */
  primaryRenderedIndex?: number | null
  primaryOutcome: 'correct' | 'wrong' | null
  stealOutcome: 'correct' | 'wrong' | null
  scores: Record<string, number>
  usedQuestionIds: string[]
  pointsPerCorrect: number
}

/**
 * Klick! (Warm-Up „Genial daneben"): fünf Rätsel-Fragen mit stufenweisen Hinweisen.
 * Alle beraten gemeinsam, keine Team-Wertung. Fokus liegt auf dem Aha-Moment und der
 * lockeren Einstimmung — kein Match-Punkt (mode.scoresMatchPoint === false).
 */
export interface AroundCornerLive {
  kind: 'around-corner'
  totalRiddles: number
  currentIndex: number
  activeQuestion: WarmupRiddleQuestion | null
  /** Wie viele der `hints` bereits aufgedeckt sind (0 bis hints.length). */
  revealedHints: number
  phase: 'guessing' | 'revealed' | 'empty'
  /** Für Konsistenz mit LiveGame — bleibt in diesem Modus dauerhaft bei 0. */
  scores: Record<string, number>
  usedQuestionIds: string[]
}

/**
 * Sprinter: 90-Sekunden-Sprint pro Team über Multiple-Choice-Fragen aus dem gesamten
 * Pool. Richtig = Punkte, „Weiter"-Skip jederzeit erlaubt. Zwischen den Teams pausiert
 * der Modus mit einem Score-Übersichts-Screen. Timer läuft im UI; der Reducer bekommt
 * nur SPRINTER_TIME_UP wenn die Zeit abgelaufen ist.
 */
export interface SprinterLive {
  kind: 'sprinter'
  teamOrder: string[]
  currentTeamIndex: number
  activeTeamId: string | null
  activeQuestion: MultipleChoiceQuestion | null
  shuffledOptions: string[]
  correctRenderedIndex: number
  /**
   * answering: Sprint-Team antwortet gegen die Uhr.
   * rebound-buzz: Sprint-Team lag falsch — die anderen Teams dürfen buzzern (Uhr pausiert).
   * rebound-answer: gebuzztes Team antwortet; richtig = Punkte, falsch = Minuspunkte.
   */
  phase: 'answering' | 'rebound-buzz' | 'rebound-answer' | 'between-teams'
  /** Team, das beim Rebound gebuzzt hat. */
  reboundTeamId?: string | null
  /** Vom Sprint-Team falsch gewählte Option (für Rebound ausgegraut). */
  wrongRenderedIndex?: number | null
  /** Start der Rebound-Pause; beim Weiterlaufen wird sprintStartedAt um die Pause verschoben. */
  reboundStartedAt?: number | null
  /** Zeitstempel des Sprint-Starts. UI berechnet remaining. */
  sprintStartedAt: number | null
  sprintDurationSeconds: number
  /** Index der Frage im laufenden Sprint — jedes Team bekommt dieselbe Stufen-Folge. */
  sprintQuestionIndex?: number
  pointsPerCorrect: number
  scores: Record<string, number>
  usedQuestionIds: string[]
}

/**
 * Alles oder Nichts (Punkte-Leiter): fünf MC-Fragen, die Punkte wandern in einen
 * Topf pro Team. Nach jeder richtigen Antwort entscheidet das Team: sichern
 * (Topf wird zu Modus-Punkten, Team steigt aus) oder weiterspielen. Falsch = der
 * ungesicherte Topf ist weg. Wer nicht entscheidet, sichert. Nach der letzten
 * Stufe wird automatisch gesichert. `scores` enthält nur gesicherte Punkte.
 */
export interface PointsLadderLive {
  kind: 'points-ladder'
  totalQuestions: number
  /** Punkte pro Stufe, z. B. [200, 500, 1000, 2500, 5000]. */
  ladder: number[]
  currentIndex: number
  activeQuestion: MultipleChoiceQuestion | null
  shuffledOptions: string[]
  correctRenderedIndex: number
  /** Verdeckte Team-Antworten für die aktuelle Frage. */
  teamAnswers: Record<string, number | null>
  phase: 'answering' | 'revealed' | 'empty'
  /** Ungesicherter Topf pro Team. Fehlt bei States vor Welle 2. */
  pot?: Record<string, number>
  /** playing = noch dabei, banked = gesichert und ausgestiegen, out = verzockt. */
  status?: Record<string, LadderTeamStatus>
  /** Entscheidung nach einer richtigen Antwort (nur in phase 'revealed'). */
  decisions?: Record<string, 'bank' | 'risk' | null>
  scores: Record<string, number>
  usedQuestionIds: string[]
}

export type LadderTeamStatus = 'playing' | 'banked' | 'out'

/**
 * Punktejagd (Kategorienbrett): 5×4-Grid aus Topic-Spalten × Wert-Zeilen. Teams wählen
 * reihum eine Zelle, wer zuerst buzzert, antwortet. Falsch kostet den Zellwert
 * (Jeopardy-Regel). Danach dürfen alle anderen Teams buzzern (`steal-buzz`); der
 * Erstbuzzer stiehlt — richtig +Wert, falsch −Wert.
 */
export interface CategoryBoardLive {
  kind: 'category-board'
  boardTopics: Topic[]
  cellValues: number[]
  playedCells: Array<{ topic: Topic; valueIndex: number }>
  phase: 'pick-cell' | 'awaiting-buzz' | 'primary-answer' | 'steal-buzz' | 'steal-answer' | 'revealed'
  /** Team, das den Steal gebuzzt hat. Fehlt bei States vor Welle 2 (dann: nächstes Team). */
  stealTeamId?: string | null
  activeCell: { topic: Topic; valueIndex: number } | null
  activeQuestion: MultipleChoiceQuestion | null
  shuffledOptions: string[]
  correctRenderedIndex: number
  /** Team, das für die Primary-Antwort dran ist. */
  buzzingTeamId: string | null
  primaryOutcome: 'correct' | 'wrong' | null
  stealOutcome: 'correct' | 'wrong' | null
  scores: Record<string, number>
  usedQuestionIds: string[]
  /** Welches Team das nächste Zell-Wahlrecht hat (alterniert nach Answer). */
  cellPickerTeamId: string | null
}

/**
 * Duell 1:1: pro Duell schickt jedes Team einen Vertreter, direkte Buzzer-Runde
 * zu einer MC-Frage quer durch alle Topics. Fehler → Steal für den anderen
 * Vertreter. Fünf Duelle pro Modus.
 */
export interface DuelLive {
  kind: 'duel-1v1'
  totalDuels: number
  currentIndex: number
  /**
   * Aktuell duellierendes Team-Paar. Bei 2 Teams immer beide. Bei 3+ Teams
   * rotieren wir zwischen (i, i+1) → so kommt jedes Team der Reihe nach dran.
   * Die nicht-antretenden Teams sitzen dieses Duell aus und bekommen keine Punkte.
   */
  duelingTeamIds: [string, string]
  /**
   * Pro Duell: gewählter Vertreter je Team, `null` solange nicht gewählt.
   * Bei 3+ Teams sind nur die zwei duellierenden Team-IDs relevant — die anderen
   * bleiben auf `null` und werden im UI ausgegraut.
   */
  duelPlayers: Record<string, string | null>
  phase: 'setup-duel' | 'awaiting-buzz' | 'primary-answer' | 'steal-answer' | 'revealed'
  activeQuestion: MultipleChoiceQuestion | null
  shuffledOptions: string[]
  correctRenderedIndex: number
  buzzingTeamId: string | null
  primaryOutcome: 'correct' | 'wrong' | null
  stealOutcome: 'correct' | 'wrong' | null
  pointsPerCorrect: number
  /** Team-Reihenfolge für die Paarungen (Rückstand zuerst). Fehlt = round.teams. */
  duelTeamOrder?: string[]
  scores: Record<string, number>
  usedQuestionIds: string[]
}

/**
 * Elimination: Teams antworten reihum, ihre Spieler wechseln sich ab. Jedes Team
 * hat `ELIM_TEAM_LIVES` Leben (unabhängig von der Teamgröße) — jeder Fehler kostet
 * eins. Modus endet, wenn nur noch ein Team Leben hat (Bonus) oder nach
 * `ELIM_MAX_TURNS_PER_TEAM` Runden; dann zählen übrige Leben je 100 Punkte.
 */
export interface EliminationLive {
  kind: 'elimination'
  playerOrder: string[]
  eliminatedIds: string[]
  currentPlayerIndex: number
  activePlayerId: string | null
  activeQuestion: MultipleChoiceQuestion | null
  shuffledOptions: string[]
  correctRenderedIndex: number
  phase: 'answering' | 'revealed' | 'finished' | 'empty'
  lastOutcome: 'correct' | 'wrong' | null
  winnerTeamId: string | null
  /** Leben pro Team. Fehlt bei States vor Welle 2 (wird beim nächsten Zug abgeleitet). */
  teamLives?: Record<string, number>
  /** Team-Reihenfolge der Züge (Rückstand zuerst). */
  teamOrder?: string[]
  /** Gespielte Züge pro Team — bestimmt, welcher Spieler als Nächstes antwortet. */
  teamTurns?: Record<string, number>
  scores: Record<string, number>
  usedQuestionIds: string[]
  pointsPerCorrect: number
  survivorBonus: number
}

/**
 * Fachrunde: pro Spieler ein Fach (Topic), Solo-Antwort mit Timer,
 * bei Fehler/Timeout Steal für das Gegenteam (halbe Punkte).
 * Konzept-Kern: „Setup-Screen für Fachgebiete kein Hardcoding auf Personen".
 */
export interface ExpertsLive {
  kind: 'experts'
  playerOrder: string[]
  currentIndex: number
  activePlayerId: string | null
  activeQuestion: MultipleChoiceQuestion | null
  shuffledOptions: string[]
  correctRenderedIndex: number
  /**
   * question-shown: Frage sichtbar, Optionen noch verdeckt, Timer läuft nicht.
   * primary: Optionen sichtbar, 20-s-Timer läuft, aktiver Spieler tippt.
   */
  phase: 'setup-experts' | 'question-shown' | 'primary' | 'steal-answer' | 'revealed' | 'empty'
  /** Stufe der aktuellen Frage (0-basiert): Schwierigkeit = currentStep + 1. */
  currentStep: number
  /** Fragen pro Spieler (nur States vor Welle 2; neu gilt `questionsPerTeam`). */
  questionsPerPlayer: number
  /** Team-Reihenfolge der Züge. Gesetzt = gleich viele Fragen pro Team. */
  teamOrder?: string[]
  /** Fragen pro Team (aufsteigend schwer); Spieler eines Teams wechseln sich ab. */
  questionsPerTeam?: number
  /** Heimspiel-Option: Fächer kommen aus den Spielerprofilen. */
  homeGame?: boolean
  /** Team, das beim Steal zuerst geantwortet hat. */
  stealTeamId?: string | null
  /** Punktwert je Stufe, z. B. [100, 200, 300, 400, 500]. */
  pointValues: number[]
  /** Vom aktiven Spieler getippte Option; null bei Timeout/mündlicher Bewertung. */
  primaryRenderedIndex: number | null
  /** Fach pro Spieler; `null` solange nicht gewählt. Persistiert im Setup. */
  expertise: Record<string, Topic | null>
  /** Timer-Anker für die Solo-Phase (ms since epoch). UI zeigt den Countdown. */
  soloStartedAt: number | null
  soloDurationSeconds: number
  primaryOutcome: 'correct' | 'wrong' | 'timeout' | null
  stealOutcome: 'correct' | 'wrong' | null
  scores: Record<string, number>
  usedQuestionIds: string[]
  pointsPerCorrect: number
}

/**
 * Bilderrätsel: ein Bild wird über ~10 s scharf, alle Teams tippen parallel.
 * Frühe richtige Antwort = mehr Punkte (300 → 100). Host löst auf und schaltet weiter.
 */
export interface PictureLive {
  kind: 'blindguess'
  totalQuestions: number
  currentIndex: number
  activeQuestion: MultipleChoiceQuestion | null
  shuffledOptions: string[]
  correctRenderedIndex: number
  /** teamId → gewählte Option (null = noch nicht getippt). */
  teamAnswers: Record<string, number | null>
  /** teamId → ms nach Bildstart, wann getippt wurde. */
  answeredAfterMs: Record<string, number | null>
  /** Zeitpunkt, ab dem das Bild scharf wird (ms since epoch). */
  startedAt: number | null
  phase: 'answering' | 'revealed' | 'empty'
  scores: Record<string, number>
  usedQuestionIds: string[]
  /** Punkte, die jedes Team in dieser Runde bekommen hat (für die Auflösung). */
  lastPoints: Record<string, number>
}

/**
 * „Wo liegt das?": Ort wird genannt, jedes Team setzt eine Nadel (bis zur Auflösung
 * verschiebbar). Punkte nach Entfernung, das nächste Team bekommt einen Bonus.
 */
export interface GeoLive {
  kind: 'geoguess'
  /** place = Ortsname, hints = Heißer Draht, shape = Länder-Umriss, history = Zeitreise. */
  variant: GeoVariant
  /** Weltkarte: Variante pro Runde (Mix). Fehlt = alle Runden in `variant`. */
  variants?: GeoVariant[]
  totalRounds: number
  currentIndex: number
  place: GeoTarget | null
  /** Heißer Draht: aufgedeckte Hinweise (1..hints.length). */
  revealedHints: number
  /** Heißer Draht: bei wie vielen Hinweisen das Team zuletzt gesetzt hat. */
  pinHints: Record<string, number | null>
  /** teamId → gesetzte Nadel (null = noch keine). */
  pins: Record<string, LatLon | null>
  phase: 'answering' | 'revealed' | 'empty'
  scores: Record<string, number>
  usedQuestionIds: string[]
  /** Auswertung der letzten Auflösung: Entfernung + Punkte (inkl. Bonus). */
  lastResult: Record<string, { km: number; points: number; closest: boolean } | null>
}

/**
 * Summ-Duell: Eine Person des aktiven Teams sieht den Songtitel und summt. Das eigene
 * Team rät (+HUM_TEAM_POINTS), sonst darf ein Gegnerteam einmal stehlen (+HUM_STEAL_POINTS).
 */
export interface HumLive {
  kind: 'hum-duel'
  totalTurns: number
  currentIndex: number
  /** Team-Reihenfolge der Züge (Länge = totalTurns). */
  turnTeams: string[]
  activeTeamId: string | null
  /** Wer summt (Spieler des aktiven Teams, reihum). */
  hummerId: string | null
  song: Song | null
  phase: 'humming' | 'steal' | 'revealed' | 'empty'
  startedAt: number | null
  /** Wer gepunktet hat: eigenes Team, Steal-Team oder niemand. */
  outcome: { kind: 'team' | 'steal' | 'none'; teamId: string | null } | null
  scores: Record<string, number>
  usedQuestionIds: string[]
}

/** „Welches Jahr?": Song genannt, jedes Team schätzt das Erscheinungsjahr. */
export interface YearLive {
  kind: 'song-year'
  totalRounds: number
  currentIndex: number
  song: Song | null
  guesses: Record<string, number | null>
  phase: 'answering' | 'revealed' | 'empty'
  scores: Record<string, number>
  usedQuestionIds: string[]
  lastResult: Record<string, { diff: number; points: number; closest: boolean } | null>
}

export type LiveGame =
  | HumLive
  | YearLive
  | GeoLive
  | PictureLive
  | CategoryDuelLive
  | FlashLive
  | SpotlightLive
  | AroundCornerLive
  | SprinterLive
  | PointsLadderLive
  | CategoryBoardLive
  | DuelLive
  | EliminationLive
  | ExpertsLive

// ---------- Draft (Setup-Phase) ----------------------------------------------

export interface DraftTeam {
  id: string
  name: string
  color: TeamColor
}

export interface Draft {
  /** 2 bis 4 Teams (siehe MIN_TEAMS / MAX_TEAMS in `@/data/teams`). */
  teams: DraftTeam[]
  selectedModes: GameModeId[]
}

// ---------- State-Shape -------------------------------------------------------

/**
 * Sub-Phasen innerhalb von `phase: 'lobby'` (Session S).
 *
 * Der Lobby-Flow ist jetzt sequenziell:
 *  1. `roster`  — Spieler erfassen (Name/Avatar/Interessen), noch ohne Team.
 *  2. `assign`  — Spieler auf Teams verteilen (Shuffle oder Drag-and-Drop).
 *  3. `ready`   — Team-Ready-Karten + Start-CTA (das alte Lobby-UI).
 *
 * Außerhalb von `phase: 'lobby'` ist der Wert bedeutungslos, wir setzen ihn
 * beim Übergang. Der Master kann per LOBBY_BACK zurückspringen.
 */
export type LobbyStep = 'roster' | 'assign' | 'ready'

export interface GameState {
  phase: Phase
  draft: Draft
  round: RoundConfig | null
  results: GameResult[]
  matchPoints: Record<string, number>
  currentModeIndex: number
  live: LiveGame | null
  lobbyStep: LobbyStep
  /**
   * Stechen: Nach dem letzten Modus Gleichstand an der Spitze → ein zufälliger
   * Modus in Kurzform. Nur `teamIds` (die Gleichstands-Teams) können ihn gewinnen.
   * Fehlt bei älteren States (= kein Stechen).
   */
  tiebreak?: TiebreakState | null
}

export interface TiebreakState {
  modeId: GameModeId
  teamIds: string[]
  /** 1 = erstes Stechen; bei erneutem Gleichstand wird weitergestochen. */
  round: number
}

// ---------- Actions -----------------------------------------------------------

export type GameAction =
  | { type: 'SET_TEAM_NAME'; teamId: string; name: string }
  | { type: 'ADD_TEAM' }
  | { type: 'REMOVE_TEAM'; teamId: string }
  | { type: 'TOGGLE_MODE'; modeId: GameModeId }
  | { type: 'SET_MODE_SELECTION'; modeIds: GameModeId[] }
  | { type: 'GO_TO_LOBBY' }
  | { type: 'START_PLAYING' }
  | { type: 'CD_PICK_TOPIC'; topic: Topic }
  /** Themen-Battle: gewähltes Thema bestätigen (Team am Zug, Host oder Timer). */
  | { type: 'CD_CONFIRM_TOPIC' }
  /** Themen-Battle: anderes Team stiehlt nach falscher Antwort (erste Antwort zählt). */
  | { type: 'CD_STEAL_ANSWER'; teamId: string; renderedIndex: number }
  | { type: 'CD_STEAL_PASS' }
  | { type: 'CD_SELECT_ANSWER'; renderedIndex: number }
  | { type: 'CD_NEXT_TURN' }
  | { type: 'FLASH_SET_ANSWER'; teamId: string; answer: boolean }
  | { type: 'FLASH_REVEAL' }
  | { type: 'FLASH_NEXT' }
  | { type: 'SPOTLIGHT_MARK_PRIMARY'; outcome: 'correct' | 'wrong' }
  /** Multi-Device: aktiver Spieler tippt eine Option, Auswertung automatisch. */
  | { type: 'SPOTLIGHT_PRIMARY_ANSWER'; renderedIndex: number }
  | { type: 'SPOTLIGHT_STEAL_ANSWER'; renderedIndex: number }
  | { type: 'SPOTLIGHT_NEXT' }
  | { type: 'AC_REVEAL_HINT' }
  | { type: 'AC_REVEAL_SOLUTION' }
  | { type: 'AC_NEXT' }
  | { type: 'SPRINTER_ANSWER'; renderedIndex: number }
  | { type: 'SPRINTER_SKIP' }
  | { type: 'SPRINTER_TIME_UP' }
  | { type: 'SPRINTER_START_NEXT_TEAM' }
  /** Rebound: anderes Team buzzert nach falscher Sprint-Antwort. */
  | { type: 'SPRINTER_REBOUND_BUZZ'; teamId: string }
  /** Rebound-Antwort des gebuzzten Teams. */
  | { type: 'SPRINTER_REBOUND_ANSWER'; renderedIndex: number }
  /** Rebound: niemand buzzert — Sprint geht weiter. */
  | { type: 'SPRINTER_REBOUND_PASS' }
  | { type: 'LADDER_SET_ANSWER'; teamId: string; renderedIndex: number }
  | { type: 'PICTURE_SET_ANSWER'; teamId: string; renderedIndex: number }
  | { type: 'PICTURE_REVEAL' }
  | { type: 'PICTURE_NEXT' }
  | { type: 'GEO_SET_PIN'; teamId: string; lat: number; lon: number }
  | { type: 'GEO_REVEAL' }
  | { type: 'GEO_NEXT' }
  | { type: 'GEO_HINT' }
  | { type: 'HUM_GUESSED' }
  | { type: 'HUM_FAIL' }
  | { type: 'HUM_STEAL'; teamId: string | null }
  | { type: 'HUM_NEXT' }
  | { type: 'YEAR_SET_GUESS'; teamId: string; year: number }
  | { type: 'YEAR_REVEAL' }
  | { type: 'YEAR_NEXT' }
  | { type: 'LADDER_REVEAL' }
  /** Alles oder Nichts: nach richtiger Antwort sichern oder weiterspielen. */
  | { type: 'LADDER_DECIDE'; teamId: string; choice: 'bank' | 'risk' }
  | { type: 'LADDER_NEXT' }
  | { type: 'BOARD_PICK_CELL'; topic: Topic; valueIndex: number }
  | { type: 'BOARD_BUZZER'; teamId: string }
  | { type: 'BOARD_ANSWER'; renderedIndex: number }
  /** Punktejagd: niemand will stehlen. */
  | { type: 'BOARD_STEAL_PASS' }
  | { type: 'BOARD_NEXT' }
  | { type: 'DUEL_SET_PLAYER'; teamId: string; playerId: string }
  | { type: 'DUEL_BUZZER'; teamId: string }
  | { type: 'DUEL_ANSWER'; renderedIndex: number }
  | { type: 'DUEL_NEXT' }
  | { type: 'ELIM_ANSWER'; renderedIndex: number }
  | { type: 'ELIM_NEXT' }
  | { type: 'EXPERTS_SET_EXPERTISE'; playerId: string; topic: Topic }
  | { type: 'EXPERTS_START_ROUND' }
  | { type: 'EXPERTS_MARK_PRIMARY'; outcome: 'correct' | 'wrong' | 'timeout' }
  /** Fachrunde: „Antworten anzeigen" — deckt Optionen auf und startet den Timer. */
  | { type: 'EXPERTS_SHOW_OPTIONS' }
  /** Fachrunde: aktiver Spieler tippt eine Option, Auswertung automatisch. */
  | { type: 'EXPERTS_PRIMARY_ANSWER'; renderedIndex: number }
  /** Steal: `teamId` = stehlendes Team (erstes zählt); ohne = nächstes Team (alt). */
  | { type: 'EXPERTS_STEAL_ANSWER'; renderedIndex: number; teamId?: string }
  /** Fachrunde: Heimspiel-Option — Fächer aus den Profilen übernehmen. */
  | { type: 'EXPERTS_SET_HOME_GAME'; enabled: boolean }
  | { type: 'EXPERTS_NEXT' }
  | { type: 'ADD_PLAYER'; teamId: string | null; playerId?: string; playerName?: string }
  | { type: 'INIT_MULTIPLAYER_ROUND' }
  | { type: 'REMOVE_PLAYER'; playerId: string }
  | { type: 'SET_PLAYER_NAME'; playerId: string; name: string }
  | { type: 'SET_PLAYER_INTERESTS'; playerId: string; interests: PlayerInterest[] }
  | { type: 'SET_PLAYER_INTEREST_TAGS'; playerId: string; topic: Topic; tags: string[] }
  | { type: 'SET_PLAYER_AVATAR'; playerId: string; avatar: Avatar }
  | { type: 'ADD_PLAYER_FROM_LIBRARY'; teamId: string | null; profile: PlayerProfile }
  | { type: 'REPLACE_PLAYER_FROM_LIBRARY'; playerId: string; profile: PlayerProfile }
  // Session S — Team-Zuweisungs-Flow:
  | { type: 'LOBBY_ADVANCE' }
  | { type: 'LOBBY_BACK' }
  | { type: 'SHUFFLE_PLAYERS' }
  | { type: 'MOVE_PLAYER_TO_TEAM'; playerId: string; teamId: string | null }
  | { type: 'FINISH_MODE' }
  | { type: 'BACK_TO_SETUP' }
  /**
   * "Nochmal mit denselben Teams": Match neu starten, aber Roster + gewählte
   * Modi behalten. Setzt matchPoints/results/currentModeIndex/live zurück
   * und springt zurück in die Lobby (Step: ready). Keine Player fliegen raus.
   */
  | { type: 'RESTART_MATCH' }
  /**
   * Modi in einer bereits initialisierten Runde ändern. Nur in `phase='lobby'`
   * erlaubt — läuft ohne Round-Reset, Player + Teams bleiben. `bestOf` wird
   * automatisch auf `max(1, modes.length)` gesetzt.
   *
   * Anwendungsfälle: der Host hat die Runde spontan gestartet und will jetzt
   * doch mehr/andere Modi. Ohne diese Action müsste er `BACK_TO_SETUP` machen,
   * was aber alle Player rauswerfen würde.
   */
  | { type: 'SET_ROUND_MODES'; modes: GameModeId[] }
  | { type: 'RESET_ALL' }

// ---------- Initial State -----------------------------------------------------

const DEFAULT_DRAFT: Draft = {
  teams: [makeDefaultTeam(0), makeDefaultTeam(1)],
  selectedModes: ['category-duel'],
}

export const INITIAL_STATE: GameState = {
  phase: 'setup',
  draft: DEFAULT_DRAFT,
  round: null,
  results: [],
  matchPoints: {},
  currentModeIndex: 0,
  live: null,
  lobbyStep: 'roster',
}

// ---------- Helper: Player-Handling ------------------------------------------

/** Grenzen pro Team, siehe konzept-v2.md „2–4 Personen pro Team". */
const MIN_PLAYERS_PER_TEAM = 1
const MAX_PLAYERS_PER_TEAM = 4
const DEFAULT_PLAYERS_PER_TEAM = 2

function newPlayerId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return `player-${crypto.randomUUID()}`
  }
  return `player-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * Erzeugt Default-Player im Pool (teamId = null). Ab Session S werden Spieler
 * erst im Roster-Schritt erfasst und im Assign-Schritt auf Teams verteilt —
 * beim GO_TO_LOBBY existiert also noch keine Team-Zuordnung.
 *
 * Wir starten mit `teams.length * DEFAULT_PLAYERS_PER_TEAM` Slots. Das ist die
 * gleiche Gesamtzahl wie im alten Flow (bei 2 Teams: 4 Slots), nur eben ohne
 * feste Zuweisung. Der Master kann Slots im Roster-Schritt hinzufügen oder
 * entfernen.
 */
function makeDefaultPlayers(teams: Team[]): Player[] {
  const totalSlots = teams.length * DEFAULT_PLAYERS_PER_TEAM
  const players: Player[] = []
  for (let i = 0; i < totalSlots; i++) {
    players.push({
      id: newPlayerId(),
      name: '',
      teamId: null,
      interests: [],
      avatar: getDefaultAvatar(i),
    })
  }
  return players
}

function countPlayersInTeam(players: readonly Player[], teamId: string | null): number {
  let n = 0
  for (const p of players) if (p.teamId === teamId) n += 1
  return n
}

// ---------- Reducer -----------------------------------------------------------

/** Themen-Battle: Sekunden, bis eine gewählte Kachel automatisch bestätigt wird. */
export const CD_PICK_SECONDS = 20
/** Themen-Battle: Punkte nach Schwierigkeit — schwere Lieblingsthemen lohnen sich. */
export const CD_POINTS_BY_DIFFICULTY: readonly number[] = [300, 350, 400, 450, 500]

export function categoryDuelPoints(difficulty: Difficulty | undefined): number {
  return CD_POINTS_BY_DIFFICULTY[(difficulty ?? 3) - 1] ?? 400
}

function initCategoryDuel(teams: Team[], players: readonly Player[], startTeamIndex = 0): CategoryDuelLive {
  const profile = computeInterestProfile(players)
  return {
    kind: 'category-duel',
    pointsPerQuestion: CD_POINTS_BY_DIFFICULTY[CD_POINTS_BY_DIFFICULTY.length - 1],
    battleTopics: pickBattleTopics(profile),
    usedTopics: [],
    currentTeamIndex: startTeamIndex,
    phase: 'pick-topic',
    pendingTopic: null,
    pickStartedAt: Date.now(),
    pickSeconds: CD_PICK_SECONDS,
    activeTopic: null,
    activeQuestion: null,
    shuffledOptions: [],
    correctRenderedIndex: 0,
    selectedRenderedIndex: null,
    scores: Object.fromEntries(teams.map((t) => [t.id, 0])),
    usedQuestionIds: [],
  }
}

function initFlash(teams: Team[], players: readonly Player[], deps: ReducerDeps): FlashLive | null {
  // Erste Behauptung direkt ziehen — Blitzrunde ist linear, keine Vorauswahl.
  const excluded = new Set<string>()
  for (const id of deps.getAskedQuestionIds()) excluded.add(id)
  const first = pickTrueFalse(excluded, computeInterestProfile(players))
  if (!first) return null

  return {
    kind: 'flash',
    totalStatements: 10,
    pointsPerCorrect: 100,
    currentIndex: 0,
    activeQuestion: first,
    phase: 'answering',
    teamAnswers: Object.fromEntries(teams.map((t) => [t.id, null])),
    startedAt: Date.now(),
    answeredAfterMs: Object.fromEntries(teams.map((t) => [t.id, null])),
    lastPoints: {},
    scores: Object.fromEntries(teams.map((t) => [t.id, 0])),
    usedQuestionIds: [],
  }
}

/** Blitzrunde: maximaler Tempo-Bonus (sofort), linear bis 0 nach `FLASH_BONUS_MS`. */
export const FLASH_SPEED_BONUS = 50
export const FLASH_BONUS_MS = 10_000

export function flashSpeedBonus(answeredAfterMs: number | null | undefined): number {
  if (answeredAfterMs === null || answeredAfterMs === undefined) return 0
  const t = Math.min(1, Math.max(0, answeredAfterMs / FLASH_BONUS_MS))
  return Math.round((FLASH_SPEED_BONUS * (1 - t)) / 10) * 10
}

/**
 * Ordnung der Skill-Level für Aggregation und Präferenz-Sortierung.
 * Session X: numerisch — Höherer Wert = höheres Skill. `Math.max` reicht.
 */

/**
 * Wählt das Topic für die Spotlight-Frage: höchstes Skill-Level, bei Gleichstand die
 * erste Nennung. Gibt `null` zurück, wenn der Spieler keine Interessen hat.
 */
function pickTopicForPlayer(player: Player): Topic | null {
  if (player.interests.length === 0) return null
  let best = player.interests[0]
  for (let i = 1; i < player.interests.length; i++) {
    const candidate = player.interests[i]
    if (candidate.level > best.level) {
      best = candidate
    }
  }
  return best.topic
}

/** Level, das ein konkreter Spieler zu einem Topic angegeben hat. */
function getPlayerLevelForTopic(
  player: Player,
  topic: Topic,
): PlayerInterest['level'] | undefined {
  return player.interests.find((i) => i.topic === topic)?.level
}

/**
 * Sub-Interessen-Tags eines Spielers für ein Topic (Session AB).
 * Wird an `pickQuestion` weitergegeben, damit Fragen mit matchenden Tags
 * bevorzugt gezogen werden. Leeres Array = kein Match-Signal.
 */
function getPlayerTagsForTopic(player: Player, topic: Topic): readonly string[] {
  return player.interests.find((i) => i.topic === topic)?.tags ?? []
}

/**
 * Fachrunde: Punkte, Timer, halbe Punkte beim Steal.
 */
export const EXPERTS_POINT_VALUES = [100, 200, 300, 400, 500] as const
export const EXPERTS_QUESTIONS_PER_PLAYER = EXPERTS_POINT_VALUES.length
const EXPERTS_TIMER_SECONDS = 20

/**
 * Fachrunde-Zugfolge: Runde für Runde durch alle Fach-Spieler, pro Runde eine
 * Stufe schwerer. Zug i → Spieler playerOrder[i % n], Stufe floor(i / n).
 * So steigt die Schwierigkeit für alle gleichzeitig (100 → 500).
 */
export function expertsTurn(index: number, playerCount: number): { playerIndex: number; step: number } {
  const n = Math.max(1, playerCount)
  return { playerIndex: index % n, step: Math.floor(index / n) }
}

/** Fragen pro Team in der Fachrunde — unabhängig von der Teamgröße. */
export const EXPERTS_QUESTIONS_PER_TEAM = EXPERTS_POINT_VALUES.length

/**
 * Fachrunde-Zugfolge pro Team (Welle 2): Zug i → Team teamOrder[i % T], dessen
 * k-ter Zug (k = floor(i / T)) hat Stufe k. Im Team wechseln sich die Spieler ab
 * (k % Mitglieder). So bekommt jedes Team gleich viele Fragen derselben Stufen.
 */
export function expertsTeamTurn(index: number, teamCount: number): { teamIndex: number; step: number } {
  const n = Math.max(1, teamCount)
  return { teamIndex: index % n, step: Math.floor(index / n) }
}

/** Spieler + Stufe für Zug `i` (neue Team-Logik oder alte Spieler-Logik). */
function expertsSlot(
  live: ExpertsLive,
  i: number,
  players: readonly Player[],
): { playerId: string | null; step: number } {
  if (live.teamOrder && live.teamOrder.length > 0) {
    const { teamIndex, step } = expertsTeamTurn(i, live.teamOrder.length)
    const teamId = live.teamOrder[teamIndex]
    const members = live.playerOrder.filter(
      (id) => live.expertise[id] && players.find((p) => p.id === id)?.teamId === teamId,
    )
    if (members.length === 0) return { playerId: null, step }
    return { playerId: members[step % members.length], step }
  }
  const { playerIndex, step } = expertsTurn(i, live.playerOrder.length)
  return { playerId: live.playerOrder[playerIndex] ?? null, step }
}

function expertsTotalTurns(live: ExpertsLive): number {
  if (live.teamOrder && live.teamOrder.length > 0) {
    return live.teamOrder.length * (live.questionsPerTeam ?? EXPERTS_QUESTIONS_PER_TEAM)
  }
  return live.playerOrder.length * live.questionsPerPlayer
}

/**
 * Lädt den Zug `index` (oder den nächsten spielbaren danach). Gibt null zurück,
 * wenn alle Züge gespielt sind.
 */
function loadExpertsTurn(
  live: ExpertsLive,
  index: number,
  usedQuestionIds: readonly string[],
  deps: ReducerDeps,
  players: readonly Player[],
): ExpertsLive | null {
  const total = expertsTotalTurns(live)
  const excluded = new Set(usedQuestionIds)
  for (const id of deps.getAskedQuestionIds()) excluded.add(id)
  for (let i = index; i < total; i++) {
    const { playerId, step } = expertsSlot(live, i, players)
    if (!playerId) continue
    const topic = live.expertise[playerId]
    if (!topic) continue
    const question = pickByTargetDifficulty(excluded, clampDifficulty(step + 1), topic)
    if (!question) continue
    const shuffle = shuffleWithMapping(question.options, `experts:${playerId}:${question.id}`)
    return {
      ...live,
      usedQuestionIds: [...usedQuestionIds],
      currentIndex: i,
      currentStep: step,
      pointsPerCorrect: live.pointValues[step] ?? live.pointValues[live.pointValues.length - 1],
      activePlayerId: playerId,
      activeQuestion: question,
      shuffledOptions: shuffle.shuffled,
      correctRenderedIndex: shuffle.renderedIndexOf(question.correctIndex),
      phase: 'question-shown',
      soloStartedAt: null,
      primaryOutcome: null,
      stealOutcome: null,
      stealTeamId: null,
      primaryRenderedIndex: null,
    }
  }
  return null
}

/** Heimspiel: Fach = stärkstes Interesse aus dem Profil (Spieler ohne Interessen behalten ihre Wahl). */
function homeGameExpertise(
  expertise: Record<string, Topic | null>,
  players: readonly Player[],
): Record<string, Topic | null> {
  const next = { ...expertise }
  for (const id of Object.keys(next)) {
    const player = players.find((p) => p.id === id)
    const topic = player ? pickTopicForPlayer(player) : null
    if (topic && getMultipleChoiceByTopic(topic).length > 0) next[id] = topic
  }
  return next
}

function initExperts(teams: Team[], players: readonly Player[], opts: { homeGame?: boolean } = {}): ExpertsLive {
  const playerOrder = buildEliminationOrder(teams, players)
  const base: ExpertsLive = {
    kind: 'experts',
    playerOrder,
    currentIndex: 0,
    activePlayerId: null,
    activeQuestion: null,
    shuffledOptions: [],
    correctRenderedIndex: 0,
    phase: playerOrder.length === 0 ? 'empty' : 'setup-experts',
    expertise: {},
    soloStartedAt: null,
    soloDurationSeconds: EXPERTS_TIMER_SECONDS,
    primaryOutcome: null,
    stealOutcome: null,
    stealTeamId: null,
    scores: Object.fromEntries(teams.map((t) => [t.id, 0])),
    usedQuestionIds: [],
    pointsPerCorrect: EXPERTS_POINT_VALUES[0],
    currentStep: 0,
    questionsPerPlayer: EXPERTS_QUESTIONS_PER_PLAYER,
    questionsPerTeam: EXPERTS_QUESTIONS_PER_TEAM,
    teamOrder: teams.map((t) => t.id),
    homeGame: !!opts.homeGame,
    pointValues: [...EXPERTS_POINT_VALUES],
    primaryRenderedIndex: null,
  }
  if (playerOrder.length === 0) return base
  // Setup-Phase: alle Spieler bekommen expertise:null als Startwert (Heimspiel: aus dem Profil).
  const empty: Record<string, Topic | null> = Object.fromEntries(playerOrder.map((id) => [id, null]))
  return { ...base, expertise: opts.homeGame ? homeGameExpertise(empty, players) : empty }
}

/**
 * Elimination: Punkte pro Richtig und Bonus für letzten Stehenden.
 */
const ELIM_POINTS = 100
const ELIM_SURVIVOR_BONUS = 500

/**
 * Team-alternierende Reihenfolge über alle Spieler — analog Spotlight, aber
 * ohne Interessen-Filter. Team A p0, Team B p0, Team A p1, Team B p1, ...
 */
function buildEliminationOrder(
  teams: readonly Team[],
  players: readonly Player[],
): string[] {
  const perTeam = teams.map((team) =>
    players.filter((p) => p.teamId === team.id),
  )
  const maxLen = Math.max(0, ...perTeam.map((list) => list.length))
  const order: string[] = []
  for (let i = 0; i < maxLen; i++) {
    for (const list of perTeam) {
      if (i < list.length) order.push(list[i].id)
    }
  }
  return order
}

/**
 * Elimination-Kurve: jede volle Runde durch die Startaufstellung hebt die
 * Schwierigkeit um eine Stufe (Runde 1 → 1, Runde 2 → 2, … ab Runde 5 → 5).
 * So bekommt innerhalb einer Runde jeder Spieler dieselbe Stufe.
 */
export function eliminationDifficulty(askedCount: number, playerCount: number): Difficulty {
  return clampDifficulty(1 + Math.floor(askedCount / Math.max(1, playerCount)))
}

/** Leben pro Team — gleich für alle Teamgrößen. */
export const ELIM_TEAM_LIVES = 3
/** Spätestens nach so vielen Zügen pro Team endet die Elimination. */
export const ELIM_MAX_TURNS_PER_TEAM = 8
/** Punkte pro übrigem Leben am Ende. */
export const ELIM_LIFE_POINTS = 100

function teamOfPlayer(players: readonly Player[], playerId: string): string | null {
  return players.find((p) => p.id === playerId)?.teamId ?? null
}

/** Spieler, der für `teamId` beim `turn`-ten Zug antwortet (Rotation im Team). */
function elimPlayerFor(
  playerOrder: readonly string[],
  players: readonly Player[],
  teamId: string,
  turn: number,
): string | null {
  const members = playerOrder.filter((id) => teamOfPlayer(players, id) === teamId)
  return members.length > 0 ? members[turn % members.length] : null
}

function emptyElimination(teams: readonly Team[], playerOrder: string[], activePlayerId: string | null): EliminationLive {
  return {
    kind: 'elimination',
    playerOrder,
    eliminatedIds: [],
    currentPlayerIndex: 0,
    activePlayerId,
    activeQuestion: null,
    shuffledOptions: [],
    correctRenderedIndex: 0,
    phase: 'empty',
    lastOutcome: null,
    winnerTeamId: null,
    scores: Object.fromEntries(teams.map((t) => [t.id, 0])),
    usedQuestionIds: [],
    pointsPerCorrect: ELIM_POINTS,
    survivorBonus: ELIM_SURVIVOR_BONUS,
  }
}

function initElimination(teams: Team[], players: readonly Player[], deps: ReducerDeps): EliminationLive {
  const playerOrder = buildEliminationOrder(teams, players)
  const teamOrder = teams.map((t) => t.id).filter((id) => players.some((p) => p.teamId === id))
  if (playerOrder.length === 0 || teamOrder.length === 0) return emptyElimination(teams, [], null)

  const firstPlayerId = elimPlayerFor(playerOrder, players, teamOrder[0], 0)!
  const excluded = new Set<string>()
  for (const id of deps.getAskedQuestionIds()) excluded.add(id)
  const question = pickByTargetDifficulty(excluded, eliminationDifficulty(0, teamOrder.length))
  if (!question) return emptyElimination(teams, playerOrder, firstPlayerId)

  const shuffle = shuffleWithMapping(
    question.options,
    `elim:0:${firstPlayerId}:${question.id}`,
  )
  return {
    ...emptyElimination(teams, playerOrder, firstPlayerId),
    currentPlayerIndex: playerOrder.indexOf(firstPlayerId),
    activeQuestion: question,
    shuffledOptions: shuffle.shuffled,
    correctRenderedIndex: shuffle.renderedIndexOf(question.correctIndex),
    phase: 'answering',
    teamLives: Object.fromEntries(teamOrder.map((id) => [id, ELIM_TEAM_LIVES])),
    teamOrder,
    teamTurns: Object.fromEntries(teamOrder.map((id) => [id, 0])),
  }
}

/**
 * Duell 1:1: Anzahl Duelle und Punktwert pro richtige Antwort.
 */
export const DUEL_TOTAL = 6
/** Schwierigkeit pro Duell: steigt von leicht bis Experte. */
export const DUEL_CURVE: readonly Difficulty[] = [1, 2, 3, 3, 4, 5]
const DUEL_POINTS = 300

/**
 * Duell-Paarungen so, dass jedes Team gleich oft antritt (6 Duelle):
 *   2 Teams: immer A–B (je 6)
 *   3 Teams: A–B, B–C, C–A, zweimal (je 4)
 *   4 Teams: jede Paarung genau einmal (je 3)
 */
export function duelPairIndices(teamCount: number): Array<[number, number]> {
  if (teamCount <= 2) return [[0, 1]]
  if (teamCount === 3) return [[0, 1], [1, 2], [2, 0]]
  return [[0, 1], [2, 3], [0, 2], [1, 3], [0, 3], [1, 2]]
}

function pickDuelingPair(teams: readonly Team[], duelIndex: number): [string, string] {
  const n = teams.length
  if (n < 2) {
    // Defensive: sollte nie passieren (MIN_TEAMS = 2), aber TS will beide Slots.
    const only = teams[0]?.id ?? 'team-a'
    return [only, only]
  }
  const pairs = duelPairIndices(n)
  const [a, b] = pairs[duelIndex % pairs.length]
  return [teams[a].id, teams[b].id]
}

function initDuel(teams: Team[]): DuelLive {
  const scores = Object.fromEntries(teams.map((t) => [t.id, 0]))
  return {
    kind: 'duel-1v1',
    totalDuels: DUEL_TOTAL,
    currentIndex: 0,
    duelingTeamIds: pickDuelingPair(teams, 0),
    duelTeamOrder: teams.map((t) => t.id),
    duelPlayers: Object.fromEntries(teams.map((t) => [t.id, null])),
    phase: 'setup-duel',
    activeQuestion: null,
    shuffledOptions: [],
    correctRenderedIndex: 0,
    buzzingTeamId: null,
    primaryOutcome: null,
    stealOutcome: null,
    pointsPerCorrect: DUEL_POINTS,
    scores,
    usedQuestionIds: [],
  }
}

/**
 * Punktejagd: 5×4-Board. Nach Session P ist der Katalog groß genug, um alle vier
 * Difficulty-Stufen mit Wiederholung zu vermeiden.
 */
const BOARD_COLUMNS = 5
const BOARD_VALUES = [100, 200, 300, 400] as const
/** Level je Board-Reihe: jede Reihe eine Stufe schwerer (100 = 2 … 400 = 5). */
export const BOARD_LEVELS: PlayerInterest['level'][] = [2, 3, 4, 5]

/**
 * Wählt `count` Topics für einen Modus, gewichtet nach Team-Interessen.
 *
 * Reihenfolge:
 *  1. Alle `shared`-Interessen (mind. 2 Spieler interessiert) — höchste Priorität.
 *  2. Alle `individual`-Interessen — sekundär.
 *  3. Auffüll aus dem Rest der 50 Topics in einer stabilen Zufalls-Reihenfolge
 *     (deterministisch für einen gegebenen Aufrufer — `Math.random` gibt eine
 *     akzeptable Streuung für Party-Kontext).
 *
 * So bekommt jede Runde einen Mix aus für die Gruppe passenden und
 * überraschenden Kategorien. Bei sehr großen `count`-Werten (nahe 50)
 * werden praktisch alle Topics gezogen.
 */
export function pickTopicsWeighted(
  profile: ReturnType<typeof computeInterestProfile>,
  count: number,
): Topic[] {
  const chosen: Topic[] = []
  const seen = new Set<Topic>()

  // Nur Topics einbeziehen, die tatsächlich Fragen im Katalog haben. Sonst
  // hätten wir „tote" Kacheln, deren Klick den Reducer stillschweigend
  // ignoriert. Bevorzugt spielbare Interessen; nicht-spielbare Interessen
  // fallen einfach durchs Raster (später ergänzen wir Fragen).
  const isPlayable = (t: Topic): boolean =>
    getMultipleChoiceByTopic(t).length > 0

  const push = (t: Topic) => {
    if (chosen.length >= count) return
    if (seen.has(t)) return
    if (!isPlayable(t)) return
    seen.add(t)
    chosen.push(t)
  }

  // 1) Shared-Interessen zuerst, dann individual.
  for (const t of profile.shared) push(t)
  for (const t of profile.individual) push(t)

  // 2) Rest zufällig aus allen Topics ergänzen (nur spielbare).
  if (chosen.length < count) {
    const rest = TOPICS_LIST.filter((t) => !seen.has(t))
    // Fisher-Yates auf einer Kopie — vermeidet Reihenfolgen-Bias.
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[rest[i], rest[j]] = [rest[j], rest[i]]
    }
    for (const t of rest) push(t)
  }

  return chosen
}

// Cache aller Topic-IDs für pickTopicsWeighted (statt bei jedem Aufruf über
// TOPICS zu iterieren).
const TOPICS_LIST: Topic[] = TOPICS.map((t) => t.id)

/** Wählt die 5 Topics für das Board. */
function pickBoardTopics(profile: ReturnType<typeof computeInterestProfile>): Topic[] {
  return sortTopicsAlphabetically(pickTopicsWeighted(profile, BOARD_COLUMNS))
}

/** Wählt die 12 Topics für das Themen-Battle-Grid. */
const BATTLE_TOPIC_COUNT = 12
function pickBattleTopics(profile: ReturnType<typeof computeInterestProfile>): Topic[] {
  return sortTopicsAlphabetically(pickTopicsWeighted(profile, BATTLE_TOPIC_COUNT))
}

function initCategoryBoard(teams: Team[], players: readonly Player[], firstPickerId?: string): CategoryBoardLive {
  const scores = Object.fromEntries(teams.map((t) => [t.id, 0]))
  const profile = computeInterestProfile(players)
  const boardTopics = pickBoardTopics(profile)
  return {
    kind: 'category-board',
    boardTopics,
    cellValues: [...BOARD_VALUES],
    playedCells: [],
    phase: 'pick-cell',
    activeCell: null,
    activeQuestion: null,
    shuffledOptions: [],
    correctRenderedIndex: 0,
    buzzingTeamId: null,
    primaryOutcome: null,
    stealOutcome: null,
    scores,
    usedQuestionIds: [],
    cellPickerTeamId: firstPickerId ?? teams[0]?.id ?? null,
    stealTeamId: null,
  }
}

/**
 * Punkte-Leiter: Wert pro Stufe, der in den Topf wandert. Ausbalanciert: Die letzte
 * Stufe (800) ist weniger wert als die vier davor zusammen (1.100) — die Entscheidung
 * „sichern oder weiter" zählt, nicht nur die letzte Frage.
 */
export const LADDER_VALUES = [100, 200, 300, 500, 800] as const

/**
 * Difficulty-Präferenz pro Ladder-Stufe. Frühe Fragen leicht, spätere schwer.
 * Nutzt DIFFICULTY_WEIGHTS aus Session H über `pickAnyMultipleChoice(_, level)`.
 */
/** Feste Schwierigkeit pro Ladder-Stufe: 1 → 5, wie beim Millionär. */
/**
 * Modi fürs Stechen: nur fein (stufenlos) gewertete Modi, damit es selten erneut
 * unentschieden ausgeht. Wert = Anzahl Runden in der Kurzform.
 */
export const TIEBREAK_MODES: Partial<Record<GameModeId, number>> = {
  'world-map': 3,
  blindguess: 3,
  'song-year': 3,
}
/** Nach so vielen Stechen ohne Entscheidung bleibt es beim Remis. */
export const TIEBREAK_MAX_ROUNDS = 3

/** Teams mit den meisten Match-Punkten, wenn es mehr als eins sind. */
export function tiedLeaders(teamIds: readonly string[], matchPoints: Record<string, number>): string[] {
  if (teamIds.length < 2) return []
  const top = Math.max(...teamIds.map((id) => matchPoints[id] ?? 0))
  // 0:0 (nur Modi ohne Wertung oder übersprungen) ist kein Grund für ein Stechen.
  if (top <= 0) return []
  const leaders = teamIds.filter((id) => (matchPoints[id] ?? 0) === top)
  return leaders.length > 1 ? leaders : []
}

/** Kurzform eines Modus: den Rundenzähler auf `rounds` kappen. */
function shortenLive(live: LiveGame, rounds: number): LiveGame {
  const l = live as unknown as Record<string, unknown>
  for (const key of ['totalStatements', 'totalQuestions', 'totalRounds']) {
    if (typeof l[key] === 'number') return { ...live, [key]: Math.min(l[key] as number, rounds) } as LiveGame
  }
  return live
}

/**
 * Startet ein Stechen (zufälliger fein gewerteter Modus mit Inhalt) oder liefert
 * null, wenn keiner spielbar ist. Es spielen nur die Gleichstands-Teams, die
 * anderen schauen zu.
 */
function startTiebreak(
  state: GameState,
  teamIds: string[],
  round: number,
  deps: ReducerDeps,
  random: () => number = Math.random,
): GameState | null {
  if (!state.round) return null
  const tiedTeams = state.round.teams.filter((t) => teamIds.includes(t.id))
  if (tiedTeams.length < 2) return null
  const candidates = (Object.keys(TIEBREAK_MODES) as GameModeId[]).filter((id) => MODES_BY_ID[id])
  // Zufällige Reihenfolge, der erste Modus mit Inhalt gewinnt.
  const order = candidates
    .map((id) => ({ id, r: random() }))
    .sort((a, b) => a.r - b.r)
    .map((x) => x.id)
  for (const modeId of order) {
    const live = initLiveFor(modeId, tiedTeams, state.round.players, deps, { tiebreak: true })
    if (!live || (live as { phase?: string }).phase === 'empty') continue
    return {
      ...state,
      phase: 'playing',
      live: shortenLive(live, TIEBREAK_MODES[modeId] ?? 3),
      currentModeIndex: state.round.gameModes.length + round - 1,
      tiebreak: { modeId, teamIds, round },
    }
  }
  return null
}

/** Ab so vielen gewerteten Modi gilt der letzte gewertete als Finale (×2). */
export const FINALE_MIN_MODES = 3

/**
 * Index des Finales in `gameModes`: der letzte Modus mit Wertung, sofern es
 * mindestens `FINALE_MIN_MODES` gewertete Modi gibt. Sonst -1. (Klick! am Ende
 * schluckt so nicht mehr das Finale.)
 */
export function finaleModeIndex(gameModes: readonly GameModeId[]): number {
  const scoring = gameModes
    .map((id, i) => (MODES_BY_ID[id]?.scoresMatchPoint ? i : -1))
    .filter((i) => i >= 0)
  return scoring.length >= FINALE_MIN_MODES ? scoring[scoring.length - 1] : -1
}

/** Faktor auf die Platzierungspunkte: im Finale ×2, sonst ×1. */
export function matchPointMultiplier(modeIndex: number, gameModes: readonly GameModeId[]): number {
  return modeIndex === finaleModeIndex(gameModes) ? 2 : 1
}

/**
 * Platzierungspunkte statt „Sieger kriegt alles": bei n Teams bekommt Platz 1
 * n−1 Punkte, der Letzte 0 (4 Teams 3/2/1/0, 3 Teams 2/1/0, 2 Teams 1/0).
 * Gleichstand teilt sich die höhere Platzierung.
 */
export function placementPoints(scores: Record<string, number>, teamIds: readonly string[]): Record<string, number> {
  const n = teamIds.length
  return Object.fromEntries(
    teamIds.map((id) => {
      const mine = scores[id] ?? 0
      const better = teamIds.filter((other) => (scores[other] ?? 0) > mine).length
      return [id, Math.max(0, n - 1 - better)]
    }),
  )
}

/** Teams nach Match-Punkten aufsteigend (Rückstand zuerst), bei Gleichstand Original-Reihenfolge. */
export function trailingFirst(teams: readonly Team[], matchPoints: Record<string, number>): Team[] {
  return teams
    .map((t, i) => ({ t, i }))
    .sort((a, b) => (matchPoints[a.t.id] ?? 0) - (matchPoints[b.t.id] ?? 0) || a.i - b.i)
    .map((x) => x.t)
}

/**
 * Match-Punkte, die ein Ergebnis vergeben hat. Ergebnisse vor Welle 2 haben kein
 * `matchPointsAwarded` — dann galt „Sieger +1" (Finale +2).
 */
export function awardedMatchPoints(
  result: GameResult,
  index: number,
  gameModes: readonly GameModeId[],
): Record<string, number> {
  if (result.matchPointsAwarded) return result.matchPointsAwarded
  if (!result.winnerTeamId) return {}
  if (result.tiebreak) return { [result.winnerTeamId]: 1 }
  if (!MODES_BY_ID[result.gameModeId]?.scoresMatchPoint) return {}
  const legacyFinale = gameModes.length >= FINALE_MIN_MODES && index === gameModes.length - 1
  return { [result.winnerTeamId]: legacyFinale ? 2 : 1 }
}

export const LADDER_DIFFICULTIES: readonly Difficulty[] = [1, 2, 3, 4, 5]

function pickLadderQuestion(
  usedIds: Set<string>,
  index: number,
): MultipleChoiceQuestion | null {
  return pickByTargetDifficulty(usedIds, LADDER_DIFFICULTIES[index] ?? 3)
}

export const PICTURE_CURVE: readonly Difficulty[] = [1, 2, 2, 3, 4, 5]
export const PICTURE_SHARPEN_MS = 10_000

/** Punkte für eine richtige Bild-Antwort: 300 sofort, linear bis 100 nach 10 s. */
export function picturePoints(answeredAfterMs: number): number {
  const t = Math.min(1, Math.max(0, answeredAfterMs / PICTURE_SHARPEN_MS))
  return Math.round((300 - 200 * t) / 10) * 10
}

function pickPictureQuestion(usedIds: ReadonlySet<string>, step: number): MultipleChoiceQuestion | null {
  const pool = getPictureQuestions()
  if (pool.length === 0) return null
  const fresh = pool.filter((q) => !usedIds.has(q.id))
  const candidates = fresh.length > 0 ? fresh : pool
  const target = PICTURE_CURVE[step] ?? 3
  for (let dist = 0; dist <= 4; dist++) {
    for (const d of dist === 0 ? [target] : [target - dist, target + dist]) {
      const bucket = candidates.filter((q) => q.difficulty === d)
      if (bucket.length > 0) return bucket[Math.floor(Math.random() * bucket.length)]
    }
  }
  return candidates[Math.floor(Math.random() * candidates.length)]
}

function loadPictureRound(base: PictureLive, teams: readonly Team[], index: number, used: Set<string>): PictureLive | null {
  const q = pickPictureQuestion(used, index)
  if (!q) return null
  const shuffle = shuffleWithMapping(q.options, `picture:${index}:${q.id}`)
  return {
    ...base,
    currentIndex: index,
    activeQuestion: q,
    shuffledOptions: shuffle.shuffled,
    correctRenderedIndex: shuffle.renderedIndexOf(q.correctIndex),
    teamAnswers: Object.fromEntries(teams.map((t) => [t.id, null])),
    answeredAfterMs: Object.fromEntries(teams.map((t) => [t.id, null])),
    lastPoints: {},
    startedAt: Date.now(),
    phase: 'answering',
  }
}

function initPicture(teams: Team[], deps: ReducerDeps): PictureLive {
  const base: PictureLive = {
    kind: 'blindguess',
    totalQuestions: PICTURE_CURVE.length,
    currentIndex: 0,
    activeQuestion: null,
    shuffledOptions: [],
    correctRenderedIndex: 0,
    teamAnswers: Object.fromEntries(teams.map((t) => [t.id, null])),
    answeredAfterMs: Object.fromEntries(teams.map((t) => [t.id, null])),
    startedAt: null,
    phase: 'empty',
    scores: Object.fromEntries(teams.map((t) => [t.id, 0])),
    usedQuestionIds: [],
    lastPoints: {},
  }
  return loadPictureRound(base, teams, 0, new Set(deps.getAskedQuestionIds())) ?? base
}

export const GEO_CURVE: readonly Difficulty[] = [1, 1, 2, 2, 3, 3, 4, 5]
/** Heißer Draht dauert pro Ort länger → 6 Orte. */
export const GEO_HINTS_CURVE: readonly Difficulty[] = [2, 2, 3, 3, 4, 5]
/** Faktor auf die Entfernungspunkte, je nachdem bei wie vielen Hinweisen gesetzt wurde. */
export const GEO_HINT_FACTORS: readonly number[] = [2, 1.5, 1.25, 1]

export function geoCurve(variant: GeoVariant): readonly Difficulty[] {
  return variant === 'hints' ? GEO_HINTS_CURVE : GEO_CURVE
}

function pickPlace(variant: GeoVariant, used: ReadonlySet<string>, step: number): GeoTarget | null {
  const all = geoPool(variant)
  if (all.length === 0) return null
  const fresh = all.filter((p) => !used.has(p.id))
  const pool = fresh.length > 0 ? fresh : all
  const target = geoCurve(variant)[step] ?? 3
  for (let dist = 0; dist <= 4; dist++) {
    for (const d of dist === 0 ? [target] : [target - dist, target + dist]) {
      const bucket = pool.filter((p) => p.difficulty === d)
      if (bucket.length > 0) return bucket[Math.floor(Math.random() * bucket.length)]
    }
  }
  return pool[0]
}

/** Weltkarte: 8 Runden gemischt — 3 Orte, 3 Ereignisse, 2 Umrisse. */
export const WORLD_MAP_VARIANTS: readonly GeoVariant[] = ['place', 'history', 'shape', 'place', 'history', 'place', 'shape', 'history']

function loadGeoRound(base: GeoLive, teams: readonly Team[], index: number, used: Set<string>): GeoLive | null {
  const variant = base.variants?.[index] ?? base.variant
  const place = pickPlace(variant, used, index)
  if (!place) return null
  return {
    ...base,
    variant,
    currentIndex: index,
    place,
    revealedHints: 1,
    pinHints: Object.fromEntries(teams.map((t) => [t.id, null])),
    pins: Object.fromEntries(teams.map((t) => [t.id, null])),
    lastResult: Object.fromEntries(teams.map((t) => [t.id, null])),
    phase: 'answering',
  }
}

function initGeo(teams: Team[], deps: ReducerDeps, variant: GeoVariant = 'place', variants?: readonly GeoVariant[]): GeoLive {
  const base: GeoLive = {
    kind: 'geoguess',
    variant: variants?.[0] ?? variant,
    ...(variants ? { variants: [...variants] } : {}),
    totalRounds: variants ? variants.length : geoCurve(variant).length,
    currentIndex: 0,
    place: null,
    revealedHints: 1,
    pinHints: Object.fromEntries(teams.map((t) => [t.id, null])),
    pins: Object.fromEntries(teams.map((t) => [t.id, null])),
    phase: 'empty',
    scores: Object.fromEntries(teams.map((t) => [t.id, 0])),
    usedQuestionIds: [],
    lastResult: Object.fromEntries(teams.map((t) => [t.id, null])),
  }
  return loadGeoRound(base, teams, 0, new Set(deps.getAskedQuestionIds())) ?? base
}

/** Wertet die Nadeln aus: Punkte nach Entfernung, Bonus fürs nächste Team (bei Gleichstand alle). */
export function scoreGeo(
  place: LatLon,
  pins: Record<string, LatLon | null>,
  opts: { radiusKm?: number; factor?: Record<string, number> } = {},
): GeoLive['lastResult'] {
  // Länder-Umriss: wer im (angenäherten) Land landet, hat Entfernung 0.
  const inner = (opts.radiusKm ?? 0) * 0.8
  const kms: Record<string, number> = {}
  for (const [teamId, pin] of Object.entries(pins)) if (pin) kms[teamId] = Math.max(0, distanceKm(pin, place) - inner)
  const best = Object.values(kms).length ? Math.min(...Object.values(kms)) : Infinity
  const result: GeoLive['lastResult'] = {}
  for (const teamId of Object.keys(pins)) {
    const km = kms[teamId]
    if (km === undefined) {
      result[teamId] = null
      continue
    }
    const closest = Object.keys(kms).length > 1 && Math.abs(km - best) < 0.5
    const base = Math.round((geoPoints(km) * (opts.factor?.[teamId] ?? 1)) / 10) * 10
    result[teamId] = { km, closest, points: base + (closest ? GEO_CLOSEST_BONUS : 0) }
  }
  return result
}

export const HUM_TEAM_POINTS = 200
export const HUM_STEAL_POINTS = 100
export const HUM_SECONDS = 45
export const YEAR_CURVE: readonly (1 | 2 | 3)[] = [1, 1, 1, 2, 2, 2, 3, 3]
export const YEAR_CLOSEST_BONUS = 100

function pickSong(used: ReadonlySet<string>, maxDifficulty: number, target?: number): Song | null {
  const all = SONGS.filter((s) => s.difficulty <= maxDifficulty)
  if (all.length === 0) return null
  const fresh = all.filter((s) => !used.has(s.id))
  const pool = fresh.length > 0 ? fresh : all
  const bucket = target ? pool.filter((s) => s.difficulty === target) : pool
  const from = bucket.length > 0 ? bucket : pool
  return from[Math.floor(Math.random() * from.length)]
}

function loadHumTurn(base: HumLive, teams: readonly Team[], players: readonly Player[], index: number, used: Set<string>): HumLive | null {
  const teamId = base.turnTeams[index]
  if (!teamId) return null
  const song = pickSong(used, 2)
  if (!song) return null
  // Pro Team reihum summen lassen: der n-te Zug dieses Teams → n-tes Teammitglied.
  const members = players.filter((p) => p.teamId === teamId)
  const nth = base.turnTeams.slice(0, index).filter((t) => t === teamId).length
  const hummer = members.length > 0 ? members[nth % members.length].id : null
  void teams
  return { ...base, currentIndex: index, activeTeamId: teamId, hummerId: hummer, song, phase: 'humming', startedAt: Date.now(), outcome: null }
}

function initHum(teams: Team[], players: readonly Player[], deps: ReducerDeps): HumLive {
  const rounds = teams.length <= 2 ? 3 : 2
  const turnTeams = Array.from({ length: Math.min(8, teams.length * rounds) }, (_, i) => teams[i % teams.length].id)
  const base: HumLive = {
    kind: 'hum-duel',
    totalTurns: turnTeams.length,
    currentIndex: 0,
    turnTeams,
    activeTeamId: null,
    hummerId: null,
    song: null,
    phase: 'empty',
    startedAt: null,
    outcome: null,
    scores: Object.fromEntries(teams.map((t) => [t.id, 0])),
    usedQuestionIds: [],
  }
  return loadHumTurn(base, teams, players, 0, new Set(deps.getAskedQuestionIds())) ?? base
}

function loadYearRound(base: YearLive, teams: readonly Team[], index: number, used: Set<string>): YearLive | null {
  const song = pickSong(used, 3, YEAR_CURVE[index])
  if (!song) return null
  return {
    ...base,
    currentIndex: index,
    song,
    guesses: Object.fromEntries(teams.map((t) => [t.id, null])),
    lastResult: Object.fromEntries(teams.map((t) => [t.id, null])),
    phase: 'answering',
  }
}

function initYear(teams: Team[], deps: ReducerDeps): YearLive {
  const base: YearLive = {
    kind: 'song-year',
    totalRounds: YEAR_CURVE.length,
    currentIndex: 0,
    song: null,
    guesses: Object.fromEntries(teams.map((t) => [t.id, null])),
    phase: 'empty',
    scores: Object.fromEntries(teams.map((t) => [t.id, 0])),
    usedQuestionIds: [],
    lastResult: Object.fromEntries(teams.map((t) => [t.id, null])),
  }
  return loadYearRound(base, teams, 0, new Set(deps.getAskedQuestionIds())) ?? base
}

/** Wertet Jahres-Tipps aus: Punkte nach Abstand, Bonus fürs nächste Team (Gleichstand: alle). */
export function scoreYears(year: number, guesses: Record<string, number | null>): YearLive['lastResult'] {
  const diffs: Record<string, number> = {}
  for (const [t, g] of Object.entries(guesses)) if (g !== null) diffs[t] = Math.abs(g - year)
  const best = Object.values(diffs).length ? Math.min(...Object.values(diffs)) : Infinity
  const out: YearLive['lastResult'] = {}
  for (const t of Object.keys(guesses)) {
    const diff = diffs[t]
    if (diff === undefined) {
      out[t] = null
      continue
    }
    const closest = Object.keys(diffs).length > 1 && diff === best && diff <= 10
    out[t] = { diff, closest, points: yearPoints(diff) + (closest ? YEAR_CLOSEST_BONUS : 0) }
  }
  return out
}

function initPointsLadder(teams: Team[], deps: ReducerDeps): PointsLadderLive {
  const scores = Object.fromEntries(teams.map((t) => [t.id, 0]))
  const excluded = new Set<string>()
  for (const id of deps.getAskedQuestionIds()) excluded.add(id)
  const first = pickLadderQuestion(excluded, 0)

  if (!first) {
    return {
      kind: 'points-ladder',
      totalQuestions: LADDER_VALUES.length,
      ladder: [...LADDER_VALUES],
      currentIndex: 0,
      activeQuestion: null,
      shuffledOptions: [],
      correctRenderedIndex: 0,
      teamAnswers: Object.fromEntries(teams.map((t) => [t.id, null])),
      phase: 'empty',
      pot: Object.fromEntries(teams.map((t) => [t.id, 0])),
      status: Object.fromEntries(teams.map((t) => [t.id, 'playing' as const])),
      decisions: Object.fromEntries(teams.map((t) => [t.id, null])),
      scores,
      usedQuestionIds: [],
    }
  }

  const shuffle = shuffleWithMapping(
    first.options,
    `ladder:0:${first.id}`,
  )
  return {
    kind: 'points-ladder',
    totalQuestions: LADDER_VALUES.length,
    ladder: [...LADDER_VALUES],
    currentIndex: 0,
    activeQuestion: first,
    shuffledOptions: shuffle.shuffled,
    correctRenderedIndex: shuffle.renderedIndexOf(first.correctIndex),
    teamAnswers: Object.fromEntries(teams.map((t) => [t.id, null])),
    phase: 'answering',
    pot: Object.fromEntries(teams.map((t) => [t.id, 0])),
    status: Object.fromEntries(teams.map((t) => [t.id, 'playing' as const])),
    decisions: Object.fromEntries(teams.map((t) => [t.id, null])),
    scores,
    usedQuestionIds: [],
  }
}

/** Ladder-Status für States vor Welle 2 (alle spielen noch, Topf leer). */
function ladderState(live: PointsLadderLive): {
  pot: Record<string, number>
  status: Record<string, LadderTeamStatus>
  decisions: Record<string, 'bank' | 'risk' | null>
} {
  const ids = Object.keys(live.teamAnswers)
  return {
    pot: live.pot ?? Object.fromEntries(ids.map((id) => [id, 0])),
    status: live.status ?? Object.fromEntries(ids.map((id) => [id, 'playing' as const])),
    decisions: live.decisions ?? Object.fromEntries(ids.map((id) => [id, null])),
  }
}

/** Beendet die Rebound-Pause: Sprint-Uhr um die Pausendauer nach hinten schieben. */
function resumeSprint(live: SprinterLive): SprinterLive {
  const paused = live.reboundStartedAt ? Date.now() - live.reboundStartedAt : 0
  return {
    ...live,
    phase: 'answering',
    sprintStartedAt: live.sprintStartedAt !== null ? live.sprintStartedAt + paused : null,
    reboundTeamId: null,
    wrongRenderedIndex: null,
    reboundStartedAt: null,
  }
}

/**
 * Sprinter: feste Stufen-Folge für jeden Sprint. Jedes Team bekommt dieselbe
 * Mischung (nicht dieselben Fragen, die hätten die anderen schon gehört).
 */
export const SPRINT_CURVE: readonly Difficulty[] = [2, 2, 3, 2, 3, 3, 2, 4, 3, 2, 3, 4]

export function sprintDifficulty(questionIndex: number): Difficulty {
  return SPRINT_CURVE[questionIndex % SPRINT_CURVE.length]
}

function initSprinter(teams: Team[], deps: ReducerDeps): SprinterLive {
  const scores = Object.fromEntries(teams.map((t) => [t.id, 0]))
  const excluded = new Set<string>()
  for (const id of deps.getAskedQuestionIds()) excluded.add(id)
  const firstTeam = teams[0]
  const first = pickByTargetDifficulty(excluded, sprintDifficulty(0))

  if (!first) {
    // Kein MC-Content im Katalog — zwischen-Teams-Phase, wird beim ersten
    // START_NEXT_TEAM in FINISH_MODE laufen.
    return {
      kind: 'sprinter',
      teamOrder: teams.map((t) => t.id),
      currentTeamIndex: 0,
      activeTeamId: null,
      activeQuestion: null,
      shuffledOptions: [],
      correctRenderedIndex: 0,
      phase: 'between-teams',
      sprintStartedAt: null,
      sprintDurationSeconds: 90,
      sprintQuestionIndex: 0,
      pointsPerCorrect: 100,
      scores,
      usedQuestionIds: [],
    }
  }

  const shuffle = shuffleWithMapping(
    first.options,
    `sprinter:${firstTeam.id}:0:${first.id}`,
  )
  return {
    kind: 'sprinter',
    teamOrder: teams.map((t) => t.id),
    currentTeamIndex: 0,
    activeTeamId: firstTeam.id,
    activeQuestion: first,
    shuffledOptions: shuffle.shuffled,
    correctRenderedIndex: shuffle.renderedIndexOf(first.correctIndex),
    phase: 'answering',
    sprintStartedAt: Date.now(),
    sprintDurationSeconds: 90,
    sprintQuestionIndex: 0,
    pointsPerCorrect: 100,
    scores,
    usedQuestionIds: [],
  }
}

function initAroundCorner(teams: Team[], deps: ReducerDeps): AroundCornerLive {
  const scores = Object.fromEntries(teams.map((t) => [t.id, 0]))
  const excluded = new Set<string>()
  for (const id of deps.getAskedQuestionIds()) excluded.add(id)
  const first = pickWarmupRiddle(excluded)

  if (!first) {
    // Kein Rätsel im Katalog verfügbar — Modus signalisiert Empty und wird beim
    // ersten NEXT übersprungen.
    return {
      kind: 'around-corner',
      totalRiddles: 5,
      currentIndex: 0,
      activeQuestion: null,
      revealedHints: 0,
      phase: 'empty',
      scores,
      usedQuestionIds: [],
    }
  }

  return {
    kind: 'around-corner',
    totalRiddles: 5,
    currentIndex: 0,
    activeQuestion: first,
    revealedHints: 0,
    phase: 'guessing',
    scores,
    usedQuestionIds: [],
  }
}

export interface InitLiveOptions {
  /** Team-Reihenfolge für Züge/Wahlrecht (Rückstand zuerst). Default: `teams`. */
  order?: readonly Team[]
  /** Stechen: Weltkarte nur mit Ortsnamen (am feinsten gewertet). */
  tiebreak?: boolean
}

function initLiveFor(
  modeId: GameModeId,
  teams: Team[],
  players: readonly Player[],
  deps: ReducerDeps,
  opts: InitLiveOptions = {},
): LiveGame | null {
  const ordered = opts.order && opts.order.length === teams.length ? [...opts.order] : teams
  switch (modeId) {
    case 'category-duel':
      return initCategoryDuel(teams, players, Math.max(0, teams.findIndex((t) => t.id === ordered[0]?.id)))
    case 'flash':
      return initFlash(teams, players, deps)
    case 'player-spotlight':
      // Alte ID: Heimspiel ist jetzt eine Option der Fachrunde.
      return initExperts(ordered, players, { homeGame: true })
    case 'around-corner':
      return initAroundCorner(teams, deps)
    case 'sprinter':
      return initSprinter(ordered, deps)
    case 'points-ladder':
      return initPointsLadder(teams, deps)
    case 'blindguess':
      return initPicture(teams, deps)
    case 'world-map':
      return initGeo(teams, deps, 'place', opts.tiebreak ? ['place', 'place', 'place'] : WORLD_MAP_VARIANTS)
    case 'geoguess':
      return initGeo(teams, deps)
    case 'geo-hints':
      return initGeo(teams, deps, 'hints')
    case 'geo-shape':
      return initGeo(teams, deps, 'shape')
    case 'geo-history':
      return initGeo(teams, deps, 'history')
    case 'hum-duel':
      return initHum(ordered, players, deps)
    case 'song-year':
      return initYear(teams, deps)
    case 'category-board':
      return initCategoryBoard(teams, players, ordered[0]?.id)
    case 'duel-1v1':
      return initDuel(ordered)
    case 'elimination':
      return initElimination(ordered, players, deps)
    case 'experts':
      return initExperts(ordered, players)
    default:
      // Geplante Modi lassen sich im Setup nicht auswählen. Falls doch:
      // null → Reducer springt in FINISH_MODE.
      return null
  }
}

/**
 * Factory-Funktion: bindet die Reducer-Deps (z. B. `getAskedQuestionIds`)
 * und liefert einen React-kompatiblen Reducer zurück. Frontend baut die
 * Deps mit `localStorage`-Wrapper, Lambda mit DynamoDB.
 */
export function createReducer(deps: ReducerDeps) {
  /** Nächste Sprint-Frage fürs aktive Team ziehen (oder Sprint beenden, wenn der Pool leer ist). */
  function advanceSprinter(
    state: GameState,
    live: SprinterLive,
    scores: Record<string, number>,
    reducer: (s: GameState, a: GameAction) => GameState,
  ): GameState {
    if (!live.activeQuestion) return state
    const usedQuestionIds = [...live.usedQuestionIds, live.activeQuestion.id]
    const excluded = new Set(usedQuestionIds)
    for (const id of deps.getAskedQuestionIds()) excluded.add(id)
    const sprintQuestionIndex = (live.sprintQuestionIndex ?? 0) + 1
    const nextQuestion = pickByTargetDifficulty(excluded, sprintDifficulty(sprintQuestionIndex))
    const base: SprinterLive = {
      ...live,
      sprintQuestionIndex,
      phase: 'answering',
      scores,
      usedQuestionIds,
      reboundTeamId: null,
      wrongRenderedIndex: null,
      reboundStartedAt: null,
    }
    if (!nextQuestion) {
      // Pool leer — Sprint für dieses Team beenden.
      return reducer({ ...state, live: base }, { type: 'SPRINTER_TIME_UP' })
    }
    const shuffle = shuffleWithMapping(
      nextQuestion.options,
      `sprinter:${live.activeTeamId}:${usedQuestionIds.length}:${nextQuestion.id}`,
    )
    return {
      ...state,
      live: {
        ...base,
        activeQuestion: nextQuestion,
        shuffledOptions: shuffle.shuffled,
        correctRenderedIndex: shuffle.renderedIndexOf(nextQuestion.correctIndex),
      },
    }
  }

  return function reducer(state: GameState, action: GameAction): GameState {
    switch (action.type) {
    case 'SET_TEAM_NAME': {
      const teams = state.draft.teams.map((t) =>
        t.id === action.teamId ? { ...t, name: action.name } : t,
      )
      return { ...state, draft: { ...state.draft, teams } }
    }

    case 'ADD_TEAM': {
      // Nur in Setup-Phase; darüber hinaus sind Teams bereits in `round.teams`
      // eingefroren und Player den Teams zugeordnet.
      if (state.phase !== 'setup') return state
      if (state.draft.teams.length >= MAX_TEAMS) return state
      // Nächsten freien Slot aus TEAM_COLOR_ORDER wählen — deterministisch nach
      // Anzahl, weil `makeDefaultTeam(i)` genau die i-te Farbe liefert.
      const nextIndex = state.draft.teams.length
      const teams = [...state.draft.teams, makeDefaultTeam(nextIndex)]
      return { ...state, draft: { ...state.draft, teams } }
    }

    case 'REMOVE_TEAM': {
      if (state.phase !== 'setup') return state
      if (state.draft.teams.length <= MIN_TEAMS) return state
      const teams = state.draft.teams.filter((t) => t.id !== action.teamId)
      if (teams.length === state.draft.teams.length) return state
      return { ...state, draft: { ...state.draft, teams } }
    }

    case 'TOGGLE_MODE': {
      const mode = MODES_BY_ID[action.modeId]
      // Nur ready-Modi sind auswählbar. Planned-Modi lehnt der Reducer ab, damit die UI
      // sie zwar zeigen, aber nicht selektieren kann. Alte IDs zählen als Nachfolger.
      if (!mode || mode.status !== 'ready') return state
      const modeId = canonicalModeId(action.modeId)
      const current = normalizeModeIds(state.draft.selectedModes)
      const has = current.includes(modeId)
      const selectedModes = has ? current.filter((m) => m !== modeId) : [...current, modeId]
      return { ...state, draft: { ...state.draft, selectedModes } }
    }

    case 'SET_MODE_SELECTION': {
      // Ersetzt die komplette Auswahl. Wird vom Free-Flow genutzt, um Single-Select
      // umzusetzen (SetupPage schickt genau eine Mode-ID).
      const validated = normalizeModeIds(action.modeIds.filter((id) => MODES_BY_ID[id]?.status === 'ready'))
      return { ...state, draft: { ...state.draft, selectedModes: validated } }
    }

    case 'GO_TO_LOBBY': {
      if (state.draft.selectedModes.length === 0) return state
      if (state.draft.teams.length < MIN_TEAMS) return state
      const teams: Team[] = state.draft.teams.map((t, i) => ({
        id: t.id,
        // Leere Namen bekommen den Default-Namen für ihren Slot-Index (Nova/Pulsar/Solaris/Nebula).
        name: t.name.trim() || makeDefaultTeam(i).name,
        color: t.color,
      }))
      // Session S: Default-Player landen im Pool (teamId = null). Der Assign-Schritt
      // verteilt sie später via Shuffle oder Drag-and-Drop.
      const players = makeDefaultPlayers(teams)
      const round: RoundConfig = {
        id: `round-${Date.now()}`,
        name: `Game Night vom ${new Date().toLocaleDateString('de-DE')}`,
        createdAt: new Date().toISOString(),
        roomCode: generateRoomCode(4),
        teams,
        bestOf: Math.max(1, state.draft.selectedModes.length),
        gameModes: normalizeModeIds(state.draft.selectedModes),
        players,
        interests: aggregatePlayerInterests(players),
      }
      return {
        ...state,
        phase: 'lobby',
        lobbyStep: 'roster',
        round,
        results: [],
        matchPoints: Object.fromEntries(teams.map((t) => [t.id, 0])),
        currentModeIndex: 0,
        live: null,
      }
    }

    case 'START_PLAYING': {
      if (!state.round) return state
      // Session S: Player müssen alle einem Team zugeordnet sein. Sonst schweigt der
      // Reducer — das UI ist dafür verantwortlich, den Start-CTA zu sperren.
      const anyUnassigned = state.round.players.some((p) => p.teamId === null)
      if (anyUnassigned) return state
      const firstModeId = state.round.gameModes[0]
      const live = initLiveFor(firstModeId, state.round.teams, state.round.players, deps)
      return { ...state, phase: 'playing', currentModeIndex: 0, live }
    }

    case 'LOBBY_ADVANCE': {
      if (state.phase !== 'lobby' || !state.round) return state
      if (state.lobbyStep === 'roster') {
        // Weiter in den Assign-Schritt.
        return { ...state, lobbyStep: 'assign' }
      }
      if (state.lobbyStep === 'assign') {
        // Nur weiter, wenn alle Player einem Team zugeordnet sind.
        const allAssigned = state.round.players.every((p) => p.teamId !== null)
        if (!allAssigned) return state
        return { ...state, lobbyStep: 'ready' }
      }
      return state
    }

    case 'LOBBY_BACK': {
      if (state.phase !== 'lobby') return state
      if (state.lobbyStep === 'assign')  return { ...state, lobbyStep: 'roster' }
      if (state.lobbyStep === 'ready')   return { ...state, lobbyStep: 'assign' }
      return state
    }

    case 'SHUFFLE_PLAYERS': {
      if (!state.round || state.phase !== 'lobby') return state
      // Alle Player werden gemischt und der Reihe nach auf Teams verteilt
      // (Round-Robin). Damit sind Team-Größen möglichst gleich (±1 Spieler).
      const players = [...state.round.players]
      // Fisher-Yates-Shuffle. Math.random ist in Tests fixiert → deterministisch.
      for (let i = players.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[players[i], players[j]] = [players[j], players[i]]
      }
      const teams = state.round.teams
      if (teams.length === 0) return state
      const shuffledPlayers = players.map((p, idx) => ({
        ...p,
        teamId: teams[idx % teams.length].id,
      }))
      return {
        ...state,
        round: {
          ...state.round,
          players: shuffledPlayers,
          interests: aggregatePlayerInterests(shuffledPlayers),
        },
      }
    }

    case 'MOVE_PLAYER_TO_TEAM': {
      if (!state.round || state.phase !== 'lobby') return state
      const target = state.round.players.find((p) => p.id === action.playerId)
      if (!target) return state
      // Kein No-op-Aufruf (spart eine State-Kopie beim Drag zurück aufs eigene Team).
      if (target.teamId === action.teamId) return state
      // Ziel-Team validieren (null = Pool ist immer erlaubt).
      if (
        action.teamId !== null &&
        !state.round.teams.some((t) => t.id === action.teamId)
      ) {
        return state
      }
      // Ziel-Team hat Kapazitäts-Limit — Pool nicht.
      if (
        action.teamId !== null &&
        countPlayersInTeam(state.round.players, action.teamId) >= MAX_PLAYERS_PER_TEAM
      ) {
        return state
      }
      const players = state.round.players.map((p) =>
        p.id === action.playerId ? { ...p, teamId: action.teamId } : p,
      )
      return {
        ...state,
        round: {
          ...state.round,
          players,
          interests: aggregatePlayerInterests(players),
        },
      }
    }

    case 'ADD_PLAYER': {
      if (!state.round || state.phase !== 'lobby') return state
      // Team-Slots haben ein Cap; der Pool (teamId=null) hat effektiv ein Cap
      // von MAX_TEAMS × MAX_PLAYERS_PER_TEAM (16), das reicht immer.
      if (
        action.teamId !== null &&
        countPlayersInTeam(state.round.players, action.teamId) >= MAX_PLAYERS_PER_TEAM
      ) {
        return state
      }
      // Idempotent: wenn bereits ein Player mit dieser ID existiert (typisch
      // beim Reconnect eines Multi-Device-Handys), keinen zweiten anlegen.
      if (action.playerId && state.round.players.some((p) => p.id === action.playerId)) {
        return state
      }
      const newPlayer: Player = {
        id: action.playerId ?? newPlayerId(),
        name: action.playerName ?? '',
        teamId: action.teamId,
        interests: [],
        avatar: getDefaultAvatar(state.round.players.length),
      }
      const players = [...state.round.players, newPlayer]
      return {
        ...state,
        round: {
          ...state.round,
          players,
          interests: aggregatePlayerInterests(players),
        },
      }
    }

    case 'INIT_MULTIPLAYER_ROUND': {
      // Multi-Device-Einstieg: Server ruft das beim ersten Player-Join auf,
      // wenn der Room noch in `setup` steht und keine Runde existiert.
      // Unterschied zu GO_TO_LOBBY: legt eine LEERE Spielerliste an, damit
      // die Player-Handys sich selbst per ADD_PLAYER hinzufügen. Offline-
      // Setups mit vorgefüllten Slot-Playern nutzen weiter GO_TO_LOBBY.
      if (state.phase !== 'setup') return state
      if (state.draft.selectedModes.length === 0) return state
      if (state.draft.teams.length < MIN_TEAMS) return state
      const teams: Team[] = state.draft.teams.map((t, i) => ({
        id: t.id,
        name: t.name.trim() || makeDefaultTeam(i).name,
        color: t.color,
      }))
      const round: RoundConfig = {
        id: `round-${Date.now()}`,
        name: `Game Night vom ${new Date().toLocaleDateString('de-DE')}`,
        createdAt: new Date().toISOString(),
        roomCode: generateRoomCode(4),
        teams,
        bestOf: Math.max(1, state.draft.selectedModes.length),
        gameModes: normalizeModeIds(state.draft.selectedModes),
        players: [],
        interests: [],
      }
      return {
        ...state,
        phase: 'lobby',
        lobbyStep: 'roster',
        round,
        results: [],
        matchPoints: Object.fromEntries(teams.map((t) => [t.id, 0])),
        currentModeIndex: 0,
        live: null,
      }
    }

    case 'REMOVE_PLAYER': {
      if (!state.round || state.phase !== 'lobby') return state
      const target = state.round.players.find((p) => p.id === action.playerId)
      if (!target) return state
      // Pool-Player können immer entfernt werden. Team-Player nur, wenn das Team
      // danach noch MIN_PLAYERS_PER_TEAM erfüllt (nur relevant im Ready-Schritt).
      if (
        target.teamId !== null &&
        countPlayersInTeam(state.round.players, target.teamId) <= MIN_PLAYERS_PER_TEAM
      ) {
        return state
      }
      const players = state.round.players.filter((p) => p.id !== action.playerId)
      return {
        ...state,
        round: {
          ...state.round,
          players,
          interests: aggregatePlayerInterests(players),
        },
      }
    }

    case 'SET_PLAYER_NAME': {
      if (!state.round || state.phase !== 'lobby') return state
      const players = state.round.players.map((p) =>
        p.id === action.playerId ? { ...p, name: action.name } : p,
      )
      // Namen fließen nicht in interests → keine Aggregat-Neurechnung nötig.
      return { ...state, round: { ...state.round, players } }
    }

    case 'SET_PLAYER_INTERESTS': {
      if (!state.round || state.phase !== 'lobby') return state
      // Dedupliziert pro Topic — bei mehreren Einträgen zum selben Topic zählt der letzte.
      const byTopic = new Map<Topic, PlayerInterest>()
      for (const entry of action.interests) byTopic.set(entry.topic, entry)
      const interests = Array.from(byTopic.values())
      const players = state.round.players.map((p) =>
        p.id === action.playerId ? { ...p, interests } : p,
      )
      return {
        ...state,
        round: {
          ...state.round,
          players,
          interests: aggregatePlayerInterests(players),
        },
      }
    }

    case 'SET_PLAYER_INTEREST_TAGS': {
      if (!state.round || state.phase !== 'lobby') return state
      // Trim + Dedup + leere Strings raus. Groß-/Kleinschreibung beibehalten
      // wie eingetippt (Anzeige-Freundlich), aber Duplikate case-insensitive filtern.
      const seenLower = new Set<string>()
      const cleanTags: string[] = []
      for (const raw of action.tags) {
        const t = raw.trim()
        if (!t) continue
        const key = t.toLowerCase()
        if (seenLower.has(key)) continue
        seenLower.add(key)
        cleanTags.push(t)
      }
      const players = state.round.players.map((p) => {
        if (p.id !== action.playerId) return p
        // Nur ändern, wenn der Player das Topic auch aktiviert hat.
        // Sonst wäre ein „Sub-Interest ohne Grob-Interest" möglich, was
        // die Aggregation stört.
        const has = p.interests.some((i) => i.topic === action.topic)
        if (!has) return p
        const interests = p.interests.map((i) =>
          i.topic === action.topic ? { ...i, tags: cleanTags } : i,
        )
        return { ...p, interests }
      })
      return {
        ...state,
        round: { ...state.round, players },
      }
    }

    case 'SET_PLAYER_AVATAR': {
      if (!state.round || state.phase !== 'lobby') return state
      const players = state.round.players.map((p) =>
        p.id === action.playerId ? { ...p, avatar: sanitizeAvatar(action.avatar, p.avatar.colorHex) } : p,
      )
      return { ...state, round: { ...state.round, players } }
    }

    case 'ADD_PLAYER_FROM_LIBRARY': {
      if (!state.round || state.phase !== 'lobby') return state
      // Team-Cap gilt nur bei tatsächlicher Team-Zuordnung; Pool-Adds sind frei.
      if (
        action.teamId !== null &&
        countPlayersInTeam(state.round.players, action.teamId) >= MAX_PLAYERS_PER_TEAM
      ) {
        return state
      }
      // Verhindern, dass das gleiche Profil doppelt zur Runde hinzugefügt wird.
      if (state.round.players.some((p) => p.id === action.profile.id)) return state
      const newPlayer: Player = {
        id: action.profile.id,
        name: action.profile.name,
        teamId: action.teamId,
        interests: action.profile.interests,
        avatar: action.profile.avatar,
      }
      const players = [...state.round.players, newPlayer]
      return {
        ...state,
        round: {
          ...state.round,
          players,
          interests: aggregatePlayerInterests(players),
        },
      }
    }

    case 'REPLACE_PLAYER_FROM_LIBRARY': {
      if (!state.round || state.phase !== 'lobby') return state
      const target = state.round.players.find((p) => p.id === action.playerId)
      if (!target) return state
      // Wenn das Profil bereits in einem anderen Slot dieser Runde steht: ablehnen.
      if (
        state.round.players.some((p) => p.id === action.profile.id && p.id !== target.id)
      ) {
        return state
      }
      const players = state.round.players.map((p) =>
        p.id === action.playerId
          ? {
              ...p,
              id: action.profile.id,
              name: action.profile.name,
              interests: action.profile.interests,
              avatar: action.profile.avatar,
            }
          : p,
      )
      return {
        ...state,
        round: {
          ...state.round,
          players,
          interests: aggregatePlayerInterests(players),
        },
      }
    }

    case 'CD_PICK_TOPIC': {
      if (!state.round || !state.live || state.live.kind !== 'category-duel') return state
      if (state.live.phase !== 'pick-topic') return state
      if (state.live.usedTopics.includes(action.topic)) return state
      // Session AC: Topic muss zu den 12 vorgewählten `battleTopics` gehören.
      if (!state.live.battleTopics.includes(action.topic)) return state
      // Welle 2: erst wählen (jede:r im Team darf umwählen), dann bestätigen.
      return { ...state, live: { ...state.live, pendingTopic: action.topic } }
    }

    case 'CD_CONFIRM_TOPIC': {
      if (!state.round || !state.live || state.live.kind !== 'category-duel') return state
      const live = state.live
      if (live.phase !== 'pick-topic' || !live.pendingTopic) return state
      const topic = live.pendingTopic
      if (live.usedTopics.includes(topic) || !live.battleTopics.includes(topic)) return state

      // Kombinierter Ausschluss: bereits in dieser Runde gespielt + Historie aus
      // vorherigen Runden. `pickQuestion` fällt automatisch auf den vollen Pool zurück.
      const excluded = new Set(live.usedQuestionIds)
      for (const id of deps.getAskedQuestionIds()) excluded.add(id)
      // Welle 2: Schwierigkeit nach dem Level des *wählenden* Teams (nicht dem
      // Gruppen-Maximum). Wer das eigene Lieblingsthema nimmt, bekommt eine
      // schwerere Frage — die aber auch mehr Punkte bringt.
      const teamId = state.round.teams[live.currentTeamIndex]?.id
      const teamPlayers = state.round.players.filter((p) => p.teamId === teamId)
      const teamProfile = computeInterestProfile(teamPlayers)
      const preferredLevel = teamProfile.levelPerTopic.get(topic)
      const cdProfile = computeInterestProfile(state.round.players)
      const cdTopicTags = cdProfile.tagsPerTopic?.get(topic)
      const cdPreferredTags = cdTopicTags ? Array.from(cdTopicTags) : undefined
      const question = pickQuestion(topic, excluded, preferredLevel, cdPreferredTags)
      if (!question) return state

      // Seed = Round-ID + Question-ID: reproduzierbar, aber neu pro Runde.
      const shuffle = shuffleWithMapping(question.options, `${state.round.id}:${question.id}`)
      return {
        ...state,
        live: {
          ...live,
          phase: 'answering',
          activeTopic: topic,
          pendingTopic: null,
          pickStartedAt: null,
          activePoints: categoryDuelPoints(question.difficulty),
          activeQuestion: question,
          shuffledOptions: shuffle.shuffled,
          correctRenderedIndex: shuffle.renderedIndexOf(question.correctIndex),
          selectedRenderedIndex: null,
          stealTeamId: null,
          stealRenderedIndex: null,
          stealOutcome: null,
        },
      }
    }

    case 'CD_SELECT_ANSWER': {
      if (!state.live || state.live.kind !== 'category-duel') return state
      if (state.live.phase !== 'answering') return state
      const teamId = state.round?.teams[state.live.currentTeamIndex].id
      if (!teamId) return state
      const points = state.live.activePoints ?? state.live.pointsPerQuestion

      const wasCorrect = action.renderedIndex === state.live.correctRenderedIndex
      const scores = wasCorrect
        ? { ...state.live.scores, [teamId]: (state.live.scores[teamId] ?? 0) + points }
        : state.live.scores
      // Falsch → die anderen Teams dürfen stehlen.
      const othersExist = Object.keys(state.live.scores).some((id) => id !== teamId)
      return {
        ...state,
        live: {
          ...state.live,
          phase: wasCorrect || !othersExist ? 'revealed' : 'steal',
          selectedRenderedIndex: action.renderedIndex,
          scores,
        },
      }
    }

    case 'CD_STEAL_ANSWER': {
      if (!state.round || !state.live || state.live.kind !== 'category-duel') return state
      const live = state.live
      if (live.phase !== 'steal') return state
      const turnTeamId = state.round.teams[live.currentTeamIndex]?.id
      if (action.teamId === turnTeamId || !(action.teamId in live.scores)) return state
      if (action.renderedIndex === live.selectedRenderedIndex) return state
      const wasCorrect = action.renderedIndex === live.correctRenderedIndex
      const stealPoints = Math.floor((live.activePoints ?? live.pointsPerQuestion) / 2)
      const scores = wasCorrect
        ? { ...live.scores, [action.teamId]: (live.scores[action.teamId] ?? 0) + stealPoints }
        : live.scores
      return {
        ...state,
        live: {
          ...live,
          phase: 'revealed',
          stealTeamId: action.teamId,
          stealRenderedIndex: action.renderedIndex,
          stealOutcome: wasCorrect ? 'correct' : 'wrong',
          scores,
        },
      }
    }

    case 'CD_STEAL_PASS': {
      if (!state.live || state.live.kind !== 'category-duel') return state
      if (state.live.phase !== 'steal') return state
      return { ...state, live: { ...state.live, phase: 'revealed', stealOutcome: null } }
    }

    case 'FLASH_SET_ANSWER': {
      if (!state.live || state.live.kind !== 'flash') return state
      if (state.live.phase !== 'answering') return state
      if (!(action.teamId in state.live.teamAnswers)) return state
      // Tempo-Bonus misst den letzten Tipp: Umentscheiden kostet Bonus.
      const after = state.live.startedAt ? Math.max(0, Date.now() - state.live.startedAt) : null
      return {
        ...state,
        live: {
          ...state.live,
          teamAnswers: {
            ...state.live.teamAnswers,
            [action.teamId]: action.answer,
          },
          answeredAfterMs: { ...(state.live.answeredAfterMs ?? {}), [action.teamId]: after },
        },
      }
    }

    case 'FLASH_REVEAL': {
      if (!state.live || state.live.kind !== 'flash') return state
      if (state.live.phase !== 'answering') return state
      if (!state.live.activeQuestion) return state
      // Der Host darf jederzeit auflösen — wer noch nicht getippt hat, zählt als
      // „keine Antwort" (0 Punkte). Sonst blockiert ein abgelenktes Team den Modus.

      const correct = state.live.activeQuestion.correctAnswer
      const nextScores = { ...state.live.scores }
      const lastPoints: Record<string, number> = {}
      for (const [teamId, answer] of Object.entries(state.live.teamAnswers)) {
        if (answer === correct) {
          const pts = state.live.pointsPerCorrect + flashSpeedBonus(state.live.answeredAfterMs?.[teamId])
          nextScores[teamId] = (nextScores[teamId] ?? 0) + pts
          lastPoints[teamId] = pts
        }
      }
      return {
        ...state,
        live: { ...state.live, phase: 'revealed', scores: nextScores, lastPoints },
      }
    }

    case 'FLASH_NEXT': {
      if (!state.round || !state.live || state.live.kind !== 'flash') return state
      if (state.live.phase !== 'revealed') return state

      const usedQuestionIds = state.live.activeQuestion
        ? [...state.live.usedQuestionIds, state.live.activeQuestion.id]
        : state.live.usedQuestionIds
      const nextIndex = state.live.currentIndex + 1
      const isModeDone = nextIndex >= state.live.totalStatements

      const advancedLive: FlashLive = {
        ...state.live,
        usedQuestionIds,
        currentIndex: nextIndex,
        activeQuestion: null,
        phase: 'answering',
        teamAnswers: Object.fromEntries(
          Object.keys(state.live.teamAnswers).map((id) => [id, null]),
        ),
        answeredAfterMs: Object.fromEntries(Object.keys(state.live.teamAnswers).map((id) => [id, null])),
        lastPoints: {},
        startedAt: Date.now(),
      }

      if (isModeDone) {
        return reducer({ ...state, live: advancedLive }, { type: 'FINISH_MODE' })
      }

      // Nächste Behauptung ziehen (Duplicate-Check: Runde + Historie).
      const excluded = new Set(usedQuestionIds)
      for (const id of deps.getAskedQuestionIds()) excluded.add(id)
      const nextQuestion = pickTrueFalse(
        excluded,
        computeInterestProfile(state.round.players),
      )
      if (!nextQuestion) {
        // Pool leer — Modus vorzeitig beenden.
        return reducer({ ...state, live: advancedLive }, { type: 'FINISH_MODE' })
      }

      return {
        ...state,
        live: { ...advancedLive, activeQuestion: nextQuestion },
      }
    }

    case 'SPOTLIGHT_MARK_PRIMARY': {
      if (!state.round || !state.live || state.live.kind !== 'player-spotlight') return state
      const live = state.live
      if (live.phase !== 'primary') return state
      const player = state.round.players.find((p) => p.id === live.activePlayerId)
      if (!player || player.teamId === null) return state
      const primaryTeamId = player.teamId

      if (action.outcome === 'correct') {
        const scores = {
          ...live.scores,
          [primaryTeamId]: live.scores[primaryTeamId] + live.pointsPerCorrect,
        }
        return {
          ...state,
          live: {
            ...live,
            phase: 'revealed',
            primaryOutcome: 'correct',
            scores,
          },
        }
      }

      // Fehler → Steal-Phase für das Gegenteam. Punktevergabe erst in STEAL_ANSWER.
      return {
        ...state,
        live: {
          ...live,
          phase: 'steal',
          primaryOutcome: 'wrong',
        },
      }
    }

    case 'SPOTLIGHT_PRIMARY_ANSWER': {
      if (!state.live || state.live.kind !== 'player-spotlight') return state
      if (state.live.phase !== 'primary') return state
      const outcome = action.renderedIndex === state.live.correctRenderedIndex ? 'correct' : 'wrong'
      const marked = reducer(state, { type: 'SPOTLIGHT_MARK_PRIMARY', outcome })
      if (!marked.live || marked.live.kind !== 'player-spotlight') return marked
      return { ...marked, live: { ...marked.live, primaryRenderedIndex: action.renderedIndex } }
    }

    case 'SPOTLIGHT_STEAL_ANSWER': {
      if (!state.round || !state.live || state.live.kind !== 'player-spotlight') return state
      const live = state.live
      if (live.phase !== 'steal') return state
      const player = state.round.players.find((p) => p.id === live.activePlayerId)
      if (!player || player.teamId === null) return state
      // Bei 2 Teams: automatisch das eine Gegenteam. Bei 3+ Teams: deterministisch
      // das nächste Team in der Rotation (fair über die Runden).
      const opponentId = getNextTeamId(state.round.teams, player.teamId)
      const opponent = opponentId ? state.round.teams.find((t) => t.id === opponentId) : null
      if (!opponent) return state

      const wasCorrect = action.renderedIndex === live.correctRenderedIndex
      const stealPoints = Math.floor(live.pointsPerCorrect / 2)
      const scores = wasCorrect
        ? {
            ...live.scores,
            [opponent.id]: live.scores[opponent.id] + stealPoints,
          }
        : live.scores

      return {
        ...state,
        live: {
          ...live,
          phase: 'revealed',
          stealRenderedIndex: action.renderedIndex,
          stealOutcome: wasCorrect ? 'correct' : 'wrong',
          scores,
        },
      }
    }

    case 'SPOTLIGHT_NEXT': {
      if (!state.round || !state.live || state.live.kind !== 'player-spotlight') return state
      // Empty-Fall: sofort in FINISH_MODE springen.
      if (state.live.phase === 'empty') {
        return reducer(state, { type: 'FINISH_MODE' })
      }
      if (state.live.phase !== 'revealed') return state

      const usedQuestionIds = state.live.activeQuestion
        ? [...state.live.usedQuestionIds, state.live.activeQuestion.id]
        : state.live.usedQuestionIds
      const nextIndex = state.live.currentIndex + 1
      const isModeDone = nextIndex >= state.live.playerOrder.length

      const advancedBase: SpotlightLive = {
        ...state.live,
        usedQuestionIds,
        currentIndex: nextIndex,
        activePlayerId: null,
        activeTopic: null,
        activeQuestion: null,
        shuffledOptions: [],
        correctRenderedIndex: 0,
        phase: 'primary',
        stealRenderedIndex: null,
        primaryRenderedIndex: null,
        primaryOutcome: null,
        stealOutcome: null,
      }

      if (isModeDone) {
        return reducer({ ...state, live: advancedBase }, { type: 'FINISH_MODE' })
      }

      const nextPlayerId = state.live.playerOrder[nextIndex]
      const nextPlayer = state.round.players.find((p) => p.id === nextPlayerId)
      // Wenn der nächste Spieler zwischenzeitlich keine Interessen mehr hat, überspringen.
      // Sollte in phase='lobby' nicht mehr auftreten, aber wir sichern uns ab.
      if (!nextPlayer) {
        return reducer({ ...state, live: advancedBase }, { type: 'SPOTLIGHT_NEXT' })
      }
      const topic = pickTopicForPlayer(nextPlayer)
      if (!topic) {
        return reducer({ ...state, live: advancedBase }, { type: 'SPOTLIGHT_NEXT' })
      }

      const excluded = new Set(usedQuestionIds)
      for (const id of deps.getAskedQuestionIds()) excluded.add(id)
      const nextLevel = getPlayerLevelForTopic(nextPlayer, topic)
      const nextTags = getPlayerTagsForTopic(nextPlayer, topic)
      const nextQuestion = pickQuestion(topic, excluded, nextLevel, nextTags)
      if (!nextQuestion) {
        return reducer({ ...state, live: advancedBase }, { type: 'SPOTLIGHT_NEXT' })
      }

      const shuffle = shuffleWithMapping(
        nextQuestion.options,
        `spotlight:${nextPlayerId}:${nextQuestion.id}`,
      )
      return {
        ...state,
        live: {
          ...advancedBase,
          activePlayerId: nextPlayerId,
          activeTopic: topic,
          activeQuestion: nextQuestion,
          shuffledOptions: shuffle.shuffled,
          correctRenderedIndex: shuffle.renderedIndexOf(nextQuestion.correctIndex),
        },
      }
    }

    case 'AC_REVEAL_HINT': {
      if (!state.live || state.live.kind !== 'around-corner') return state
      if (state.live.phase !== 'guessing' || !state.live.activeQuestion) return state
      const maxHints = state.live.activeQuestion.hints.length
      if (state.live.revealedHints >= maxHints) return state
      return {
        ...state,
        live: { ...state.live, revealedHints: state.live.revealedHints + 1 },
      }
    }

    case 'AC_REVEAL_SOLUTION': {
      if (!state.live || state.live.kind !== 'around-corner') return state
      if (state.live.phase !== 'guessing') return state
      return { ...state, live: { ...state.live, phase: 'revealed' } }
    }

    case 'AC_NEXT': {
      if (!state.round || !state.live || state.live.kind !== 'around-corner') return state
      // Empty-Fall: direkt zu FINISH_MODE.
      if (state.live.phase === 'empty') {
        return reducer(state, { type: 'FINISH_MODE' })
      }
      if (state.live.phase !== 'revealed') return state

      const usedQuestionIds = state.live.activeQuestion
        ? [...state.live.usedQuestionIds, state.live.activeQuestion.id]
        : state.live.usedQuestionIds
      const nextIndex = state.live.currentIndex + 1
      const isModeDone = nextIndex >= state.live.totalRiddles

      const advancedBase: AroundCornerLive = {
        ...state.live,
        usedQuestionIds,
        currentIndex: nextIndex,
        activeQuestion: null,
        revealedHints: 0,
        phase: 'guessing',
      }

      if (isModeDone) {
        return reducer({ ...state, live: advancedBase }, { type: 'FINISH_MODE' })
      }

      const excluded = new Set(usedQuestionIds)
      for (const id of deps.getAskedQuestionIds()) excluded.add(id)
      const nextQuestion = pickWarmupRiddle(excluded)
      if (!nextQuestion) {
        // Pool leer — vorzeitig beenden.
        return reducer({ ...state, live: advancedBase }, { type: 'FINISH_MODE' })
      }

      return {
        ...state,
        live: { ...advancedBase, activeQuestion: nextQuestion },
      }
    }

    case 'EXPERTS_SET_EXPERTISE': {
      if (!state.round || !state.live || state.live.kind !== 'experts') return state
      const live = state.live
      if (live.phase !== 'setup-experts') return state
      if (!(action.playerId in live.expertise)) return state
      return {
        ...state,
        live: {
          ...live,
          expertise: { ...live.expertise, [action.playerId]: action.topic },
        },
      }
    }

    case 'EXPERTS_SET_HOME_GAME': {
      if (!state.round || !state.live || state.live.kind !== 'experts') return state
      const live = state.live
      if (live.phase !== 'setup-experts') return state
      return {
        ...state,
        live: {
          ...live,
          homeGame: action.enabled,
          expertise: action.enabled ? homeGameExpertise(live.expertise, state.round.players) : live.expertise,
        },
      }
    }

    case 'EXPERTS_START_ROUND': {
      if (!state.round || !state.live || state.live.kind !== 'experts') return state
      const live = state.live
      if (live.phase !== 'setup-experts') return state
      const players = state.round.players

      const activeOrder = live.playerOrder.filter((id) => live.expertise[id] !== null)
      // Nur Teams mit mindestens einem Fach-Spieler bekommen Züge.
      const teamOrder = live.teamOrder?.filter((teamId) =>
        activeOrder.some((id) => players.find((p) => p.id === id)?.teamId === teamId),
      )
      const loaded =
        activeOrder.length > 0
          ? loadExpertsTurn({ ...live, playerOrder: activeOrder, teamOrder }, 0, live.usedQuestionIds, deps, players)
          : null
      if (!loaded) {
        // Kein Spieler mit Fach oder kein Content → Modus überspringen.
        return reducer(
          { ...state, live: { ...live, phase: 'empty', playerOrder: activeOrder } },
          { type: 'FINISH_MODE' },
        )
      }
      return { ...state, live: loaded }
    }

    case 'EXPERTS_SHOW_OPTIONS': {
      if (!state.live || state.live.kind !== 'experts') return state
      if (state.live.phase !== 'question-shown') return state
      return { ...state, live: { ...state.live, phase: 'primary', soloStartedAt: Date.now() } }
    }

    case 'EXPERTS_PRIMARY_ANSWER': {
      if (!state.live || state.live.kind !== 'experts') return state
      if (state.live.phase !== 'primary') return state
      const outcome = action.renderedIndex === state.live.correctRenderedIndex ? 'correct' : 'wrong'
      const marked = reducer(state, { type: 'EXPERTS_MARK_PRIMARY', outcome })
      if (!marked.live || marked.live.kind !== 'experts') return marked
      return { ...marked, live: { ...marked.live, primaryRenderedIndex: action.renderedIndex } }
    }

    case 'EXPERTS_MARK_PRIMARY': {
      if (!state.round || !state.live || state.live.kind !== 'experts') return state
      const live = state.live
      if (live.phase !== 'primary' || !live.activePlayerId) return state
      const player = state.round.players.find((p) => p.id === live.activePlayerId)
      if (!player || player.teamId === null) return state
      const primaryTeamId = player.teamId

      if (action.outcome === 'correct') {
        const scores = {
          ...live.scores,
          [primaryTeamId]: (live.scores[primaryTeamId] ?? 0) + live.pointsPerCorrect,
        }
        return {
          ...state,
          live: {
            ...live,
            phase: 'revealed',
            primaryOutcome: 'correct',
            soloStartedAt: null,
            scores,
          },
        }
      }
      // wrong oder timeout → Steal.
      return {
        ...state,
        live: {
          ...live,
          phase: 'steal-answer',
          primaryOutcome: action.outcome,
          soloStartedAt: null,
        },
      }
    }

    case 'EXPERTS_STEAL_ANSWER': {
      if (!state.round || !state.live || state.live.kind !== 'experts') return state
      const live = state.live
      if (live.phase !== 'steal-answer' || !live.activePlayerId) return state
      const player = state.round.players.find((p) => p.id === live.activePlayerId)
      if (!player || player.teamId === null) return state
      // Steal: offen für alle anderen Teams (wer zuerst antwortet). Ohne teamId
      // (ältere Clients) geht er an das nächste Team in der Reihenfolge.
      const opponentId =
        action.teamId !== undefined
          ? action.teamId !== player.teamId && action.teamId in live.scores
            ? action.teamId
            : null
          : getNextTeamId(state.round.teams, player.teamId)
      const opponent = opponentId ? state.round.teams.find((t) => t.id === opponentId) : null
      if (!opponent) return state
      const wasCorrect = action.renderedIndex === live.correctRenderedIndex
      const stealPoints = Math.floor(live.pointsPerCorrect / 2)
      const scores = wasCorrect
        ? {
            ...live.scores,
            [opponent.id]: (live.scores[opponent.id] ?? 0) + stealPoints,
          }
        : live.scores
      return {
        ...state,
        live: {
          ...live,
          phase: 'revealed',
          stealTeamId: opponent.id,
          stealOutcome: wasCorrect ? 'correct' : 'wrong',
          scores,
        },
      }
    }

    case 'EXPERTS_NEXT': {
      if (!state.round || !state.live || state.live.kind !== 'experts') return state
      const live = state.live
      if (live.phase === 'empty') return reducer(state, { type: 'FINISH_MODE' })
      if (live.phase !== 'revealed') return state

      const usedQuestionIds = live.activeQuestion
        ? [...live.usedQuestionIds, live.activeQuestion.id]
        : live.usedQuestionIds
      const loaded = loadExpertsTurn(live, live.currentIndex + 1, usedQuestionIds, deps, state.round.players)
      if (!loaded) {
        return reducer(
          {
            ...state,
            live: {
              ...live,
              usedQuestionIds,
              activePlayerId: null,
              activeQuestion: null,
              shuffledOptions: [],
              soloStartedAt: null,
            },
          },
          { type: 'FINISH_MODE' },
        )
      }
      return { ...state, live: loaded }
    }

    case 'ELIM_ANSWER': {
      if (!state.round || !state.live || state.live.kind !== 'elimination') return state
      const live = state.live
      if (live.phase !== 'answering' || !live.activePlayerId || !live.activeQuestion) return state
      const activePlayer = state.round.players.find((p) => p.id === live.activePlayerId)
      if (!activePlayer || activePlayer.teamId === null) return state
      const activeTeamId = activePlayer.teamId
      const wasCorrect = action.renderedIndex === live.correctRenderedIndex
      const nextScores = wasCorrect
        ? {
            ...live.scores,
            [activeTeamId]: (live.scores[activeTeamId] ?? 0) + live.pointsPerCorrect,
          }
        : live.scores
      return {
        ...state,
        live: {
          ...live,
          phase: 'revealed',
          lastOutcome: wasCorrect ? 'correct' : 'wrong',
          scores: nextScores,
        },
      }
    }

    case 'ELIM_NEXT': {
      if (!state.round || !state.live || state.live.kind !== 'elimination') return state
      const live = state.live
      // Empty-Fall: direkt in FINISH_MODE.
      if (live.phase === 'empty') return reducer(state, { type: 'FINISH_MODE' })
      // Finished-Fall: schließt den Modus.
      if (live.phase === 'finished') return reducer(state, { type: 'FINISH_MODE' })
      if (live.phase !== 'revealed') return state
      if (!live.activePlayerId || !live.activeQuestion) return state

      const players = state.round.players
      const usedQuestionIds = [...live.usedQuestionIds, live.activeQuestion.id]
      const activeTeamId = teamOfPlayer(players, live.activePlayerId)
      if (!activeTeamId) return state

      // States vor Welle 2 haben keine Team-Leben: aus den noch stehenden Spielern ableiten.
      const teamOrder =
        live.teamOrder ?? state.round.teams.map((t) => t.id).filter((id) => live.playerOrder.some((pid) => teamOfPlayer(players, pid) === id))
      const teamLives: Record<string, number> = live.teamLives
        ? { ...live.teamLives }
        : Object.fromEntries(
            teamOrder.map((id) => [
              id,
              live.playerOrder.filter((pid) => teamOfPlayer(players, pid) === id && !live.eliminatedIds.includes(pid)).length,
            ]),
          )
      const teamTurns: Record<string, number> = { ...(live.teamTurns ?? {}) }
      teamTurns[activeTeamId] = (teamTurns[activeTeamId] ?? 0) + 1
      if (live.lastOutcome === 'wrong') teamLives[activeTeamId] = Math.max(0, (teamLives[activeTeamId] ?? 1) - 1)

      const alive = teamOrder.filter((id) => (teamLives[id] ?? 0) > 0)
      const eliminatedIds = live.playerOrder.filter((pid) => {
        const t = teamOfPlayer(players, pid)
        return !t || (teamLives[t] ?? 0) <= 0
      })
      const capReached = alive.every((id) => (teamTurns[id] ?? 0) >= ELIM_MAX_TURNS_PER_TEAM)
      const base: EliminationLive = { ...live, usedQuestionIds, eliminatedIds, teamLives, teamOrder, teamTurns }

      const finish = (): GameState => {
        const winnerTeamId = alive.length === 1 ? alive[0] : null
        const scores = { ...live.scores }
        for (const id of teamOrder) scores[id] = (scores[id] ?? 0) + (teamLives[id] ?? 0) * ELIM_LIFE_POINTS
        if (winnerTeamId) scores[winnerTeamId] = (scores[winnerTeamId] ?? 0) + live.survivorBonus
        return {
          ...state,
          live: {
            ...base,
            phase: 'finished',
            winnerTeamId,
            scores,
            activeQuestion: null,
            shuffledOptions: [],
            correctRenderedIndex: 0,
            lastOutcome: null,
          },
        }
      }
      if (alive.length <= 1 || capReached) return finish()

      // Nächstes Team mit Leben in der Team-Reihenfolge, dort der nächste Spieler.
      const from = teamOrder.indexOf(activeTeamId)
      let nextTeamId = alive[0]
      for (let k = 1; k <= teamOrder.length; k++) {
        const cand = teamOrder[(from + k) % teamOrder.length]
        if ((teamLives[cand] ?? 0) > 0) {
          nextTeamId = cand
          break
        }
      }
      const nextPlayerId = elimPlayerFor(live.playerOrder, players, nextTeamId, teamTurns[nextTeamId] ?? 0)
      if (!nextPlayerId) return finish()

      const excluded = new Set(usedQuestionIds)
      for (const id of deps.getAskedQuestionIds()) excluded.add(id)
      const nextQuestion = pickByTargetDifficulty(
        excluded,
        eliminationDifficulty(usedQuestionIds.length, teamOrder.length),
      )
      if (!nextQuestion) return finish()

      const nextIndex = live.playerOrder.indexOf(nextPlayerId)
      const shuffle = shuffleWithMapping(
        nextQuestion.options,
        `elim:${nextIndex}:${nextPlayerId}:${nextQuestion.id}`,
      )
      return {
        ...state,
        live: {
          ...base,
          currentPlayerIndex: nextIndex,
          activePlayerId: nextPlayerId,
          activeQuestion: nextQuestion,
          shuffledOptions: shuffle.shuffled,
          correctRenderedIndex: shuffle.renderedIndexOf(nextQuestion.correctIndex),
          phase: 'answering',
          lastOutcome: null,
        },
      }
    }

    case 'DUEL_SET_PLAYER': {
      if (!state.round || !state.live || state.live.kind !== 'duel-1v1') return state
      const live = state.live
      if (live.phase !== 'setup-duel') return state
      if (!(action.teamId in live.duelPlayers)) return state
      // Nur die duellierenden Teams dürfen ihren Vertreter setzen. Bei 2 Teams
      // sind das immer beide; bei 3+ Teams sitzen die anderen aus.
      if (!live.duelingTeamIds.includes(action.teamId)) return state
      // Prüfen, ob der Spieler zum richtigen Team gehört.
      const player = state.round.players.find((p) => p.id === action.playerId)
      if (!player || player.teamId !== action.teamId) return state

      const nextDuelPlayers = { ...live.duelPlayers, [action.teamId]: action.playerId }
      // allSelected zählt NUR die duellierenden Teams (nicht die aussitzenden).
      const allSelected = live.duelingTeamIds.every((id) => nextDuelPlayers[id] !== null)
      if (!allSelected) {
        return { ...state, live: { ...live, duelPlayers: nextDuelPlayers } }
      }

      // Beide Vertreter stehen — Frage laden und in awaiting-buzz übergehen.
      const excluded = new Set(live.usedQuestionIds)
      for (const id of deps.getAskedQuestionIds()) excluded.add(id)
      const question = pickByTargetDifficulty(excluded, DUEL_CURVE[live.currentIndex] ?? 3)
      if (!question) {
        // Keine MC-Frage verfügbar — Duell überspringen (direkt in FINISH_MODE).
        return reducer(
          { ...state, live: { ...live, duelPlayers: nextDuelPlayers } },
          { type: 'FINISH_MODE' },
        )
      }

      const shuffle = shuffleWithMapping(
        question.options,
        `duel:${live.currentIndex}:${question.id}`,
      )
      return {
        ...state,
        live: {
          ...live,
          duelPlayers: nextDuelPlayers,
          phase: 'awaiting-buzz',
          activeQuestion: question,
          shuffledOptions: shuffle.shuffled,
          correctRenderedIndex: shuffle.renderedIndexOf(question.correctIndex),
        },
      }
    }

    case 'DUEL_BUZZER': {
      if (!state.round || !state.live || state.live.kind !== 'duel-1v1') return state
      const live = state.live
      if (live.phase !== 'awaiting-buzz') return state
      if (!(action.teamId in live.duelPlayers)) return state
      // Nur duellierende Teams dürfen buzzern (bei 3+ Teams).
      if (!live.duelingTeamIds.includes(action.teamId)) return state
      return {
        ...state,
        live: { ...live, phase: 'primary-answer', buzzingTeamId: action.teamId },
      }
    }

    case 'DUEL_ANSWER': {
      if (!state.round || !state.live || state.live.kind !== 'duel-1v1') return state
      const live = state.live
      if (!live.activeQuestion) return state
      const value = live.pointsPerCorrect
      const wasCorrect = action.renderedIndex === live.correctRenderedIndex

      if (live.phase === 'primary-answer') {
        if (!live.buzzingTeamId) return state
        if (wasCorrect) {
          const scores = {
            ...live.scores,
            [live.buzzingTeamId]: (live.scores[live.buzzingTeamId] ?? 0) + value,
          }
          return {
            ...state,
            live: { ...live, phase: 'revealed', primaryOutcome: 'correct', scores },
          }
        }
        return {
          ...state,
          live: { ...live, phase: 'steal-answer', primaryOutcome: 'wrong' },
        }
      }

      if (live.phase === 'steal-answer') {
        // Duell: Steal geht an das zweite duellierende Team (bei 2 Teams: das andere,
        // bei 3+ Teams: das nicht-buzzende der beiden aktuellen Duell-Teams).
        if (!live.buzzingTeamId) return state
        const opponentId = live.duelingTeamIds.find((id) => id !== live.buzzingTeamId)
        const opponent = opponentId ? state.round.teams.find((t) => t.id === opponentId) : null
        if (!opponent) return state
        if (wasCorrect) {
          // Steal = halbe Punkte, damit Speed-Raten sich nicht lohnt.
          const scores = {
            ...live.scores,
            [opponent.id]: (live.scores[opponent.id] ?? 0) + Math.floor(value / 2),
          }
          return {
            ...state,
            live: { ...live, phase: 'revealed', stealOutcome: 'correct', scores },
          }
        }
        return {
          ...state,
          live: { ...live, phase: 'revealed', stealOutcome: 'wrong' },
        }
      }

      return state
    }

    case 'DUEL_NEXT': {
      if (!state.round || !state.live || state.live.kind !== 'duel-1v1') return state
      const live = state.live
      if (live.phase !== 'revealed') return state

      const usedQuestionIds = live.activeQuestion
        ? [...live.usedQuestionIds, live.activeQuestion.id]
        : live.usedQuestionIds
      const nextIndex = live.currentIndex + 1
      const isModeDone = nextIndex >= live.totalDuels

      const advancedBase: DuelLive = {
        ...live,
        usedQuestionIds,
        currentIndex: nextIndex,
        // Nächstes Duell-Paar via Round-Robin-Rotation (bei 2 Teams immer die gleichen zwei).
        duelingTeamIds: pickDuelingPair(
          live.duelTeamOrder
            ? live.duelTeamOrder.map((id) => state.round!.teams.find((t) => t.id === id)).filter((t): t is Team => !!t)
            : state.round.teams,
          nextIndex,
        ),
        // Vertreter für das nächste Duell wieder frei wählbar.
        duelPlayers: Object.fromEntries(
          state.round.teams.map((t) => [t.id, null]),
        ),
        phase: 'setup-duel',
        activeQuestion: null,
        shuffledOptions: [],
        correctRenderedIndex: 0,
        buzzingTeamId: null,
        primaryOutcome: null,
        stealOutcome: null,
      }

      if (isModeDone) {
        return reducer({ ...state, live: advancedBase }, { type: 'FINISH_MODE' })
      }

      return { ...state, live: advancedBase }
    }

    case 'BOARD_PICK_CELL': {
      if (!state.round || !state.live || state.live.kind !== 'category-board') return state
      const live = state.live
      if (live.phase !== 'pick-cell') return state
      if (!live.boardTopics.includes(action.topic)) return state
      if (action.valueIndex < 0 || action.valueIndex >= live.cellValues.length) return state
      const alreadyPlayed = live.playedCells.some(
        (c) => c.topic === action.topic && c.valueIndex === action.valueIndex,
      )
      if (alreadyPlayed) return state

      const excluded = new Set(live.usedQuestionIds)
      for (const id of deps.getAskedQuestionIds()) excluded.add(id)
      const preferredLevel = BOARD_LEVELS[action.valueIndex] ?? 3
      // Session AB: Board-Fragen greifen auf die aggregierten Sub-Interessen
      // aller Spieler für dieses Topic zurück (Team-Modus, kein Solo-Kontext).
      const boardProfile = computeInterestProfile(state.round.players)
      const boardTopicTags = boardProfile.tagsPerTopic?.get(action.topic)
      const boardPreferredTags = boardTopicTags ? Array.from(boardTopicTags) : undefined
      const question = pickQuestion(action.topic, excluded, preferredLevel, boardPreferredTags)
      if (!question) return state

      const shuffle = shuffleWithMapping(
        question.options,
        `board:${action.topic}:${action.valueIndex}:${question.id}`,
      )
      return {
        ...state,
        live: {
          ...live,
          phase: 'awaiting-buzz',
          activeCell: { topic: action.topic, valueIndex: action.valueIndex },
          activeQuestion: question,
          shuffledOptions: shuffle.shuffled,
          correctRenderedIndex: shuffle.renderedIndexOf(question.correctIndex),
          buzzingTeamId: null,
          primaryOutcome: null,
          stealOutcome: null,
        },
      }
    }

    case 'BOARD_BUZZER': {
      if (!state.round || !state.live || state.live.kind !== 'category-board') return state
      const live = state.live
      if (!state.round.teams.some((t) => t.id === action.teamId)) return state
      if (live.phase === 'steal-buzz') {
        // Steal: jedes andere Team darf buzzern, der Erste antwortet.
        if (action.teamId === live.buzzingTeamId) return state
        return { ...state, live: { ...live, phase: 'steal-answer', stealTeamId: action.teamId } }
      }
      if (live.phase !== 'awaiting-buzz') return state
      return {
        ...state,
        live: {
          ...live,
          phase: 'primary-answer',
          buzzingTeamId: action.teamId,
        },
      }
    }

    case 'BOARD_ANSWER': {
      if (!state.round || !state.live || state.live.kind !== 'category-board') return state
      const live = state.live
      if (!live.activeCell || !live.activeQuestion) return state
      const value = live.cellValues[live.activeCell.valueIndex] ?? 0
      const wasCorrect = action.renderedIndex === live.correctRenderedIndex

      if (live.phase === 'primary-answer') {
        if (!live.buzzingTeamId) return state
        const delta = wasCorrect ? value : -value // Jeopardy: falsch kostet den Zellwert
        const scores = {
          ...live.scores,
          [live.buzzingTeamId]: (live.scores[live.buzzingTeamId] ?? 0) + delta,
        }
        if (wasCorrect) {
          return { ...state, live: { ...live, phase: 'revealed', primaryOutcome: 'correct', scores } }
        }
        const othersExist = state.round.teams.some((t) => t.id !== live.buzzingTeamId)
        return {
          ...state,
          live: {
            ...live,
            phase: othersExist ? 'steal-buzz' : 'revealed',
            primaryOutcome: 'wrong',
            stealTeamId: null,
            scores,
          },
        }
      }

      if (live.phase === 'steal-answer') {
        if (!live.buzzingTeamId) return state
        // Ältere States ohne Steal-Buzz: Steal geht an das nächste Team.
        const stealerId = live.stealTeamId ?? getNextTeamId(state.round.teams, live.buzzingTeamId)
        if (!stealerId) return state
        const scores = {
          ...live.scores,
          [stealerId]: (live.scores[stealerId] ?? 0) + (wasCorrect ? value : -value),
        }
        return {
          ...state,
          live: {
            ...live,
            phase: 'revealed',
            stealTeamId: stealerId,
            stealOutcome: wasCorrect ? 'correct' : 'wrong',
            scores,
          },
        }
      }

      return state
    }

    case 'BOARD_STEAL_PASS': {
      if (!state.live || state.live.kind !== 'category-board') return state
      if (state.live.phase !== 'steal-buzz') return state
      return { ...state, live: { ...state.live, phase: 'revealed', stealOutcome: null } }
    }

    case 'BOARD_NEXT': {
      if (!state.round || !state.live || state.live.kind !== 'category-board') return state
      const live = state.live
      if (live.phase !== 'revealed' || !live.activeCell) return state

      const playedCells = [...live.playedCells, live.activeCell]
      const usedQuestionIds = live.activeQuestion
        ? [...live.usedQuestionIds, live.activeQuestion.id]
        : live.usedQuestionIds
      const totalCells = live.boardTopics.length * live.cellValues.length
      const isBoardDone = playedCells.length >= totalCells

      // Zell-Wahlrecht rotiert durch alle Teams. Bei 2 Teams = Alternation,
      // bei 3+ Teams läuft der Picker reihum.
      const nextPickerId = live.cellPickerTeamId
        ? getNextTeamId(state.round.teams, live.cellPickerTeamId) ?? live.cellPickerTeamId
        : (state.round.teams[0]?.id ?? null)

      const advancedBase: CategoryBoardLive = {
        ...live,
        playedCells,
        usedQuestionIds,
        phase: 'pick-cell',
        activeCell: null,
        activeQuestion: null,
        shuffledOptions: [],
        correctRenderedIndex: 0,
        buzzingTeamId: null,
        stealTeamId: null,
        primaryOutcome: null,
        stealOutcome: null,
        cellPickerTeamId: nextPickerId,
      }

      if (isBoardDone) {
        return reducer({ ...state, live: advancedBase }, { type: 'FINISH_MODE' })
      }

      return { ...state, live: advancedBase }
    }

    case 'LADDER_SET_ANSWER': {
      if (!state.live || state.live.kind !== 'points-ladder') return state
      if (state.live.phase !== 'answering') return state
      if (!(action.teamId in state.live.teamAnswers)) return state
      // Gesicherte oder verzockte Teams spielen nicht mehr mit.
      if (state.live.status && state.live.status[action.teamId] !== 'playing') return state
      return {
        ...state,
        live: {
          ...state.live,
          teamAnswers: {
            ...state.live.teamAnswers,
            [action.teamId]: action.renderedIndex,
          },
        },
      }
    }

    case 'PICTURE_SET_ANSWER': {
      if (!state.live || state.live.kind !== 'blindguess') return state
      const live = state.live
      if (live.phase !== 'answering' || !(action.teamId in live.teamAnswers)) return state
      if (live.teamAnswers[action.teamId] !== null) return state // erste Antwort zählt
      const after = live.startedAt ? Math.max(0, Date.now() - live.startedAt) : PICTURE_SHARPEN_MS
      return {
        ...state,
        live: {
          ...live,
          teamAnswers: { ...live.teamAnswers, [action.teamId]: action.renderedIndex },
          answeredAfterMs: { ...live.answeredAfterMs, [action.teamId]: after },
        },
      }
    }

    case 'PICTURE_REVEAL': {
      if (!state.live || state.live.kind !== 'blindguess') return state
      const live = state.live
      if (live.phase !== 'answering') return state
      const scores = { ...live.scores }
      const lastPoints: Record<string, number> = {}
      for (const [teamId, answer] of Object.entries(live.teamAnswers)) {
        if (answer !== null && answer === live.correctRenderedIndex) {
          const pts = picturePoints(live.answeredAfterMs[teamId] ?? PICTURE_SHARPEN_MS)
          scores[teamId] = (scores[teamId] ?? 0) + pts
          lastPoints[teamId] = pts
        }
      }
      return { ...state, live: { ...live, phase: 'revealed', scores, lastPoints } }
    }

    case 'PICTURE_NEXT': {
      if (!state.round || !state.live || state.live.kind !== 'blindguess') return state
      const live = state.live
      if (live.phase === 'empty') return reducer(state, { type: 'FINISH_MODE' })
      if (live.phase !== 'revealed') return state
      const usedQuestionIds = live.activeQuestion ? [...live.usedQuestionIds, live.activeQuestion.id] : live.usedQuestionIds
      const nextIndex = live.currentIndex + 1
      const base: PictureLive = { ...live, usedQuestionIds }
      if (nextIndex >= live.totalQuestions) return reducer({ ...state, live: base }, { type: 'FINISH_MODE' })
      const used = new Set(usedQuestionIds)
      for (const id of deps.getAskedQuestionIds()) used.add(id)
      const next = loadPictureRound(base, state.round.teams, nextIndex, used)
      if (!next) return reducer({ ...state, live: base }, { type: 'FINISH_MODE' })
      return { ...state, live: next }
    }

    case 'GEO_SET_PIN': {
      if (!state.live || state.live.kind !== 'geoguess') return state
      const live = state.live
      if (live.phase !== 'answering' || !(action.teamId in live.pins)) return state
      const pin = { lat: action.lat, lon: action.lon }
      if (!isValidLatLon(pin)) return state
      return {
        ...state,
        live: {
          ...live,
          pins: { ...live.pins, [action.teamId]: clampLatLon(pin) },
          pinHints: { ...live.pinHints, [action.teamId]: live.revealedHints },
        },
      }
    }

    case 'GEO_HINT': {
      if (!state.live || state.live.kind !== 'geoguess') return state
      const live = state.live
      const max = live.place?.hints?.length ?? 0
      if (live.phase !== 'answering' || live.revealedHints >= max) return state
      return { ...state, live: { ...live, revealedHints: live.revealedHints + 1 } }
    }

    case 'GEO_REVEAL': {
      if (!state.live || state.live.kind !== 'geoguess') return state
      const live = state.live
      if (live.phase !== 'answering' || !live.place) return state
      const factor =
        live.variant === 'hints'
          ? Object.fromEntries(
              Object.entries(live.pinHints).map(([t, h]) => [t, GEO_HINT_FACTORS[(h ?? GEO_HINT_FACTORS.length) - 1] ?? 1]),
            )
          : undefined
      const lastResult = scoreGeo(live.place, live.pins, { radiusKm: live.place.radiusKm, factor })
      const scores = { ...live.scores }
      for (const [teamId, r] of Object.entries(lastResult)) if (r) scores[teamId] = (scores[teamId] ?? 0) + r.points
      return { ...state, live: { ...live, phase: 'revealed', scores, lastResult } }
    }

    case 'GEO_NEXT': {
      if (!state.round || !state.live || state.live.kind !== 'geoguess') return state
      const live = state.live
      if (live.phase === 'empty') return reducer(state, { type: 'FINISH_MODE' })
      if (live.phase !== 'revealed') return state
      const usedQuestionIds = live.place ? [...live.usedQuestionIds, live.place.id] : live.usedQuestionIds
      const base: GeoLive = { ...live, usedQuestionIds }
      const nextIndex = live.currentIndex + 1
      if (nextIndex >= live.totalRounds) return reducer({ ...state, live: base }, { type: 'FINISH_MODE' })
      const used = new Set(usedQuestionIds)
      for (const id of deps.getAskedQuestionIds()) used.add(id)
      const next = loadGeoRound(base, state.round.teams, nextIndex, used)
      if (!next) return reducer({ ...state, live: base }, { type: 'FINISH_MODE' })
      return { ...state, live: next }
    }

    case 'HUM_GUESSED': {
      if (!state.live || state.live.kind !== 'hum-duel') return state
      const live = state.live
      if (live.phase !== 'humming' || !live.activeTeamId) return state
      const scores = { ...live.scores, [live.activeTeamId]: (live.scores[live.activeTeamId] ?? 0) + HUM_TEAM_POINTS }
      return { ...state, live: { ...live, phase: 'revealed', scores, outcome: { kind: 'team', teamId: live.activeTeamId } } }
    }

    case 'HUM_FAIL': {
      if (!state.live || state.live.kind !== 'hum-duel') return state
      const live = state.live
      if (live.phase !== 'humming') return state
      const others = Object.keys(live.scores).filter((t) => t !== live.activeTeamId)
      if (others.length === 0) return { ...state, live: { ...live, phase: 'revealed', outcome: { kind: 'none', teamId: null } } }
      return { ...state, live: { ...live, phase: 'steal' } }
    }

    case 'HUM_STEAL': {
      if (!state.live || state.live.kind !== 'hum-duel') return state
      const live = state.live
      if (live.phase !== 'steal') return state
      if (action.teamId === null || action.teamId === live.activeTeamId || !(action.teamId in live.scores)) {
        return { ...state, live: { ...live, phase: 'revealed', outcome: { kind: 'none', teamId: null } } }
      }
      const scores = { ...live.scores, [action.teamId]: (live.scores[action.teamId] ?? 0) + HUM_STEAL_POINTS }
      return { ...state, live: { ...live, phase: 'revealed', scores, outcome: { kind: 'steal', teamId: action.teamId } } }
    }

    case 'HUM_NEXT': {
      if (!state.round || !state.live || state.live.kind !== 'hum-duel') return state
      const live = state.live
      if (live.phase === 'empty') return reducer(state, { type: 'FINISH_MODE' })
      if (live.phase !== 'revealed') return state
      const usedQuestionIds = live.song ? [...live.usedQuestionIds, live.song.id] : live.usedQuestionIds
      const base: HumLive = { ...live, usedQuestionIds }
      const nextIndex = live.currentIndex + 1
      if (nextIndex >= live.totalTurns) return reducer({ ...state, live: base }, { type: 'FINISH_MODE' })
      const used = new Set(usedQuestionIds)
      for (const id of deps.getAskedQuestionIds()) used.add(id)
      const next = loadHumTurn(base, state.round.teams, state.round.players, nextIndex, used)
      if (!next) return reducer({ ...state, live: base }, { type: 'FINISH_MODE' })
      return { ...state, live: next }
    }

    case 'YEAR_SET_GUESS': {
      if (!state.live || state.live.kind !== 'song-year') return state
      const live = state.live
      if (live.phase !== 'answering' || !(action.teamId in live.guesses)) return state
      const y = action.year
      if (!Number.isInteger(y) || y < YEAR_MIN || y > YEAR_MAX) return state
      return { ...state, live: { ...live, guesses: { ...live.guesses, [action.teamId]: y } } }
    }

    case 'YEAR_REVEAL': {
      if (!state.live || state.live.kind !== 'song-year') return state
      const live = state.live
      if (live.phase !== 'answering' || !live.song) return state
      const lastResult = scoreYears(live.song.year, live.guesses)
      const scores = { ...live.scores }
      for (const [t, r] of Object.entries(lastResult)) if (r) scores[t] = (scores[t] ?? 0) + r.points
      return { ...state, live: { ...live, phase: 'revealed', scores, lastResult } }
    }

    case 'YEAR_NEXT': {
      if (!state.round || !state.live || state.live.kind !== 'song-year') return state
      const live = state.live
      if (live.phase === 'empty') return reducer(state, { type: 'FINISH_MODE' })
      if (live.phase !== 'revealed') return state
      const usedQuestionIds = live.song ? [...live.usedQuestionIds, live.song.id] : live.usedQuestionIds
      const base: YearLive = { ...live, usedQuestionIds }
      const nextIndex = live.currentIndex + 1
      if (nextIndex >= live.totalRounds) return reducer({ ...state, live: base }, { type: 'FINISH_MODE' })
      const used = new Set(usedQuestionIds)
      for (const id of deps.getAskedQuestionIds()) used.add(id)
      const next = loadYearRound(base, state.round.teams, nextIndex, used)
      if (!next) return reducer({ ...state, live: base }, { type: 'FINISH_MODE' })
      return { ...state, live: next }
    }

    case 'LADDER_REVEAL': {
      if (!state.live || state.live.kind !== 'points-ladder') return state
      const live = state.live
      if (live.phase !== 'answering' || !live.activeQuestion) return state
      // Der Host darf jederzeit auflösen — wer noch nicht getippt hat, zählt als falsch.
      const value = live.ladder[live.currentIndex] ?? 0
      const isLast = live.currentIndex + 1 >= live.totalQuestions
      const { pot: oldPot, status: oldStatus } = ladderState(live)
      const pot = { ...oldPot }
      const status = { ...oldStatus }
      const scores = { ...live.scores }
      const decisions: Record<string, 'bank' | 'risk' | null> = {}
      for (const teamId of Object.keys(live.teamAnswers)) {
        decisions[teamId] = null
        if (status[teamId] !== 'playing') continue
        if (live.teamAnswers[teamId] === live.correctRenderedIndex) {
          pot[teamId] = (pot[teamId] ?? 0) + value
          if (isLast) {
            // Letzte Stufe: automatisch sichern.
            scores[teamId] = (scores[teamId] ?? 0) + pot[teamId]
            pot[teamId] = 0
            status[teamId] = 'banked'
          }
        } else {
          pot[teamId] = 0
          status[teamId] = 'out'
        }
      }
      return { ...state, live: { ...live, phase: 'revealed', scores, pot, status, decisions } }
    }

    case 'LADDER_DECIDE': {
      if (!state.live || state.live.kind !== 'points-ladder') return state
      const live = state.live
      if (live.phase !== 'revealed') return state
      const { status, decisions, pot } = ladderState(live)
      if (status[action.teamId] !== 'playing' || !(pot[action.teamId] > 0)) return state
      return { ...state, live: { ...live, decisions: { ...decisions, [action.teamId]: action.choice } } }
    }

    case 'LADDER_NEXT': {
      if (!state.round || !state.live || state.live.kind !== 'points-ladder') return state
      // Empty-Fall: direkt in FINISH_MODE.
      if (state.live.phase === 'empty') {
        return reducer(state, { type: 'FINISH_MODE' })
      }
      if (state.live.phase !== 'revealed') return state
      const live = state.live

      // Entscheidungen anwenden: „sichern" (oder keine Entscheidung) → Topf in die Punkte.
      const { pot: oldPot, status: oldStatus, decisions } = ladderState(live)
      const pot = { ...oldPot }
      const status = { ...oldStatus }
      const scores = { ...live.scores }
      for (const teamId of Object.keys(status)) {
        if (status[teamId] !== 'playing') continue
        if ((pot[teamId] ?? 0) > 0 && decisions[teamId] !== 'risk') {
          scores[teamId] = (scores[teamId] ?? 0) + pot[teamId]
          pot[teamId] = 0
          status[teamId] = 'banked'
        }
      }

      const usedQuestionIds = live.activeQuestion
        ? [...live.usedQuestionIds, live.activeQuestion.id]
        : live.usedQuestionIds
      const nextIndex = live.currentIndex + 1
      const nobodyPlaying = !Object.values(status).some((st) => st === 'playing')
      const isModeDone = nextIndex >= live.totalQuestions || nobodyPlaying

      const advancedBase: PointsLadderLive = {
        ...live,
        usedQuestionIds,
        currentIndex: nextIndex,
        activeQuestion: null,
        shuffledOptions: [],
        correctRenderedIndex: 0,
        teamAnswers: Object.fromEntries(Object.keys(live.teamAnswers).map((id) => [id, null])),
        phase: 'answering',
        scores,
        pot,
        status,
        decisions: Object.fromEntries(Object.keys(status).map((id) => [id, null])),
      }

      if (isModeDone) {
        return reducer({ ...state, live: advancedBase }, { type: 'FINISH_MODE' })
      }

      const excluded = new Set(usedQuestionIds)
      for (const id of deps.getAskedQuestionIds()) excluded.add(id)
      const nextQuestion = pickLadderQuestion(excluded, nextIndex)
      if (!nextQuestion) {
        return reducer({ ...state, live: advancedBase }, { type: 'FINISH_MODE' })
      }

      const shuffle = shuffleWithMapping(
        nextQuestion.options,
        `ladder:${nextIndex}:${nextQuestion.id}`,
      )
      return {
        ...state,
        live: {
          ...advancedBase,
          activeQuestion: nextQuestion,
          shuffledOptions: shuffle.shuffled,
          correctRenderedIndex: shuffle.renderedIndexOf(nextQuestion.correctIndex),
        },
      }
    }

    case 'SPRINTER_ANSWER':
    case 'SPRINTER_SKIP': {
      if (!state.live || state.live.kind !== 'sprinter') return state
      const live = state.live
      if (live.phase !== 'answering' || !live.activeQuestion) return state

      const wasCorrect =
        action.type === 'SPRINTER_ANSWER' &&
        action.renderedIndex === live.correctRenderedIndex
      const teamId = live.activeTeamId
      if (action.type === 'SPRINTER_ANSWER' && !wasCorrect && live.teamOrder.length > 1) {
        // Falsch → Rebound: die anderen Teams dürfen buzzern, Sprint-Uhr pausiert.
        return {
          ...state,
          live: {
            ...live,
            phase: 'rebound-buzz',
            reboundTeamId: null,
            wrongRenderedIndex: action.renderedIndex,
            reboundStartedAt: Date.now(),
          },
        }
      }
      const nextScores = wasCorrect && teamId
        ? { ...live.scores, [teamId]: (live.scores[teamId] ?? 0) + live.pointsPerCorrect }
        : live.scores
      return advanceSprinter(state, live, nextScores, reducer)
    }

    case 'SPRINTER_REBOUND_BUZZ': {
      if (!state.live || state.live.kind !== 'sprinter') return state
      const live = state.live
      if (live.phase !== 'rebound-buzz') return state
      if (action.teamId === live.activeTeamId || !live.teamOrder.includes(action.teamId)) return state
      return { ...state, live: { ...live, phase: 'rebound-answer', reboundTeamId: action.teamId } }
    }

    case 'SPRINTER_REBOUND_ANSWER': {
      if (!state.live || state.live.kind !== 'sprinter') return state
      const live = state.live
      if (live.phase !== 'rebound-answer' || !live.reboundTeamId) return state
      if (action.renderedIndex === live.wrongRenderedIndex) return state
      const delta =
        action.renderedIndex === live.correctRenderedIndex ? live.pointsPerCorrect : -live.pointsPerCorrect
      const scores = {
        ...live.scores,
        [live.reboundTeamId]: (live.scores[live.reboundTeamId] ?? 0) + delta,
      }
      return advanceSprinter(state, resumeSprint(live), scores, reducer)
    }

    case 'SPRINTER_REBOUND_PASS': {
      if (!state.live || state.live.kind !== 'sprinter') return state
      const live = state.live
      if (live.phase !== 'rebound-buzz') return state
      return advanceSprinter(state, resumeSprint(live), live.scores, reducer)
    }

    case 'SPRINTER_TIME_UP': {
      if (!state.round || !state.live || state.live.kind !== 'sprinter') return state
      const live = state.live
      if (live.phase !== 'answering') return state

      const isLastTeam = live.currentTeamIndex >= live.teamOrder.length - 1
      const stopped: SprinterLive = {
        ...live,
        phase: 'between-teams',
        sprintStartedAt: null,
        activeQuestion: null,
        shuffledOptions: [],
        correctRenderedIndex: 0,
      }

      if (isLastTeam) {
        return reducer({ ...state, live: stopped }, { type: 'FINISH_MODE' })
      }

      return { ...state, live: stopped }
    }

    case 'SPRINTER_START_NEXT_TEAM': {
      if (!state.round || !state.live || state.live.kind !== 'sprinter') return state
      const live = state.live
      if (live.phase !== 'between-teams') return state
      const nextIndex = live.currentTeamIndex + 1
      if (nextIndex >= live.teamOrder.length) return state

      const nextTeamId = live.teamOrder[nextIndex]
      const excluded = new Set(live.usedQuestionIds)
      for (const id of deps.getAskedQuestionIds()) excluded.add(id)
      const nextQuestion = pickByTargetDifficulty(excluded, sprintDifficulty(0))

      if (!nextQuestion) {
        // Katalog ist leergefahren — direkt in FINISH_MODE.
        return reducer(
          {
            ...state,
            live: {
              ...live,
              currentTeamIndex: nextIndex,
              activeTeamId: nextTeamId,
            },
          },
          { type: 'FINISH_MODE' },
        )
      }

      const shuffle = shuffleWithMapping(
        nextQuestion.options,
        `sprinter:${nextTeamId}:0:${nextQuestion.id}`,
      )
      return {
        ...state,
        live: {
          ...live,
          currentTeamIndex: nextIndex,
          activeTeamId: nextTeamId,
          phase: 'answering',
          sprintStartedAt: Date.now(),
          sprintQuestionIndex: 0,
          activeQuestion: nextQuestion,
          shuffledOptions: shuffle.shuffled,
          correctRenderedIndex: shuffle.renderedIndexOf(nextQuestion.correctIndex),
        },
      }
    }

    case 'CD_NEXT_TURN': {
      if (!state.round || !state.live || state.live.kind !== 'category-duel') return state
      if (state.live.phase !== 'revealed') return state

      const activeTopic = state.live.activeTopic
      const usedTopics = activeTopic ? [...state.live.usedTopics, activeTopic] : state.live.usedTopics
      const usedQuestionIds = state.live.activeQuestion
        ? [...state.live.usedQuestionIds, state.live.activeQuestion.id]
        : state.live.usedQuestionIds

      // Alle Kacheln durch → Modus zu Ende, weiter im FINISH_MODE-Handler.
      const isModeDone = usedTopics.length >= state.live.battleTopics.length

      const teamCount = state.round.teams.length
      const nextLive: CategoryDuelLive = {
        ...state.live,
        usedTopics,
        usedQuestionIds,
        // Rotation über alle Teams — bei 2 gleich Alternation, bei 3-4 zirkulär.
        currentTeamIndex: teamCount > 0 ? (state.live.currentTeamIndex + 1) % teamCount : 0,
        phase: 'pick-topic',
        pendingTopic: null,
        pickStartedAt: Date.now(),
        activeTopic: null,
        activeQuestion: null,
        shuffledOptions: [],
        correctRenderedIndex: 0,
        selectedRenderedIndex: null,
        stealTeamId: null,
        stealRenderedIndex: null,
        stealOutcome: null,
      }

      if (!isModeDone) return { ...state, live: nextLive }

      return reducer(
        { ...state, live: nextLive },
        { type: 'FINISH_MODE' },
      )
    }

    case 'FINISH_MODE': {
      if (!state.round || !state.live) return state
      if (state.tiebreak) {
        // Stechen: nur die Gleichstands-Teams zählen, Sieger bekommt +1.
        const tb = state.tiebreak
        const sc = state.live.scores
        const top = Math.max(...tb.teamIds.map((id) => sc[id] ?? 0))
        const best = tb.teamIds.filter((id) => (sc[id] ?? 0) === top)
        const winner = best.length === 1 ? best[0] : undefined
        const matchPoints = { ...state.matchPoints }
        if (winner) matchPoints[winner] = (matchPoints[winner] ?? 0) + 1
        const results: GameResult[] = [
          ...state.results,
          {
            gameModeId: tb.modeId,
            scores: sc,
            winnerTeamId: winner,
            questionsUsed: state.live.usedQuestionIds,
            tiebreak: true,
            matchPointsAwarded: winner ? { [winner]: 1 } : {},
          },
        ]
        const done: GameState = { ...state, phase: 'scoreboard', results, matchPoints, live: null, tiebreak: null }
        if (winner || tb.round >= TIEBREAK_MAX_ROUNDS) return done
        return startTiebreak(done, best, tb.round + 1, deps) ?? done
      }
      const modeId = state.round.gameModes[state.currentModeIndex]
      // Alle Live-Varianten haben `scores` und `usedQuestionIds` in der gleichen Form.
      const scores = state.live.scores
      const questionsUsed = state.live.usedQuestionIds

      // Modus-Sieger (für Anzeige/Statistik): das Team mit dem strikten Maximum.
      const teamIds = state.round.teams.map((t) => t.id)
      const maxScore = Math.max(...teamIds.map((id) => scores[id] ?? 0))
      const top = teamIds.filter((id) => (scores[id] ?? 0) === maxScore)
      const winnerTeamId = top.length === 1 ? top[0] : undefined

      // Welle 2: Platzierungspunkte statt „Sieger kriegt alles", Finale ×2.
      const mode = MODES_BY_ID[modeId]
      const multiplier = matchPointMultiplier(state.currentModeIndex, state.round.gameModes)
      // Hat kein Team gepunktet (Modus übersprungen/leer), gibt es keine Match-Punkte.
      const anyScored = teamIds.some((id) => (scores[id] ?? 0) !== 0)
      const matchPointsAwarded: Record<string, number> = mode?.scoresMatchPoint && anyScored
        ? Object.fromEntries(
            Object.entries(placementPoints(scores, teamIds)).map(([id, pts]) => [id, pts * multiplier]),
          )
        : {}
      const nextMatchPoints = { ...state.matchPoints }
      for (const [id, pts] of Object.entries(matchPointsAwarded)) {
        nextMatchPoints[id] = (nextMatchPoints[id] ?? 0) + pts
      }

      const result: GameResult = {
        gameModeId: modeId,
        scores,
        winnerTeamId,
        questionsUsed,
        matchPointsAwarded,
      }
      const results = [...state.results, result]
      const nextIndex = state.currentModeIndex + 1
      const isMatchDone = nextIndex >= state.round.gameModes.length

      if (isMatchDone) {
        const done: GameState = {
          ...state,
          phase: 'scoreboard',
          results,
          matchPoints: nextMatchPoints,
          live: null,
          tiebreak: null,
        }
        const tied = tiedLeaders(state.round.teams.map((t) => t.id), nextMatchPoints)
        if (tied.length > 0) return startTiebreak(done, tied, 1, deps) ?? done
        return done
      }

      const nextModeId = state.round.gameModes[nextIndex]
      // Wer zurückliegt, wählt bzw. startet im nächsten Modus zuerst.
      const nextLive = initLiveFor(nextModeId, state.round.teams, state.round.players, deps, {
        order: trailingFirst(state.round.teams, nextMatchPoints),
      })
      return {
        ...state,
        results,
        matchPoints: nextMatchPoints,
        currentModeIndex: nextIndex,
        live: nextLive,
      }
    }

    case 'BACK_TO_SETUP':
      return { ...INITIAL_STATE, draft: state.draft }

    case 'SET_ROUND_MODES': {
      // In-place Modi-Wechsel während der Lobby-Phase. Nur die Ready-
      // Modi aus dem Katalog werden akzeptiert; Duplikate raus,
      // Reihenfolge bleibt in der übergebenen Sequenz.
      if (!state.round || state.phase !== 'lobby') return state
      const readyModeIds = new Set(
        MODES.filter((m) => m.status === 'ready').map((m) => m.id),
      )
      const seen = new Set<GameModeId>()
      const validated: GameModeId[] = []
      for (const id of normalizeModeIds(action.modes)) {
        if (!readyModeIds.has(id) || seen.has(id)) continue
        seen.add(id)
        validated.push(id)
      }
      if (validated.length === 0) return state
      // Optional auch den Draft mit anpassen — konsistent für spätere
      // Zurück-zum-Setup-Aktionen.
      return {
        ...state,
        draft: { ...state.draft, selectedModes: [...validated] },
        round: {
          ...state.round,
          gameModes: [...validated],
          bestOf: Math.max(1, validated.length),
        },
      }
    }

    case 'RESTART_MATCH': {
      // "Nochmal mit denselben Teams": Match neu, aber Runden-Kontext bleibt.
      // Nur Match-Scores, Results, Modus-Fortschritt und Live-State werden
      // zurückgesetzt. Die geladene Runde (Teams, Player, gewählte Modi,
      // Interessen) bleibt intakt — kein Player muss neu joinen.
      if (!state.round) return state
      return {
        ...state,
        phase: 'lobby',
        lobbyStep: 'ready',
        currentModeIndex: 0,
        matchPoints: Object.fromEntries(
          state.round.teams.map((t) => [t.id, 0]),
        ),
        results: [],
        live: null,
        tiebreak: null,
      }
    }

    case 'RESET_ALL':
      return INITIAL_STATE

    default:
      return state
  }
}

}
