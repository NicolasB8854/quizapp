/**
 * WebSocket-Message-Schema für die quizapp-Multiplayer-API.
 *
 * Alle Nachrichten sind JSON und diskriminieren über das `type`-Feld. Client
 * und Server nutzen dieselben Typen; die Client-Seite sendet `ClientMessage`,
 * die Server-Seite sendet `ServerMessage`.
 *
 * Warum ein Envelope statt direkt `GameAction`? Weil wir zusätzlich zu den
 * State-verändernden Actions auch Session-Meta-Messages brauchen (Join, Leave,
 * Ping). Der Reducer-Payload steckt gekapselt in `{ type: 'DISPATCH', action }`.
 */

import type { GameAction, GameState } from '../state/reducer'

// ---------- Client → Server -------------------------------------------------

/**
 * Verbindet den Client mit einem Room. Wenn `playerId` bereits gesetzt ist,
 * versucht der Server, den Player im aktuellen Room-State zu erkennen und
 * seinen Verbindungsstatus zu aktualisieren. Ohne `playerId` legt der Server
 * ein frisches Profil an und schickt die neue ID im `JOINED`-Response zurück.
 */
export interface JoinRoomMessage {
  type: 'JOIN_ROOM'
  roomCode: string
  playerName: string
  playerId?: string
  /**
   * Rolle im Room:
   *   `host`   = Show-Runner: darf Setup ändern, Weiter/Auflösen/Restart
   *              drücken. Spielt per Default mit (siehe `stageOnly`).
   *   `player` = normaler Teilnehmer, sendet nur Player-Actions.
   *
   * Es gibt maximal einen Host pro Room. Wer den Room erstellt, wird Host;
   * versucht später jemand als `host` zu joinen und ist bereits ein Host
   * mit anderer `playerId` da, wird der Neue automatisch als `player`
   * registriert. Reconnects derselben `playerId` behalten Host-Status.
   */
  role: 'player' | 'host'
  /**
   * Wenn `true` und Rolle `host`: das Gerät ist reine Bühne (TV/Beamer)
   * und wird NICHT als Spieler ins Team-Roster eingetragen. Zeigt Frage/
   * Options im Big-Screen-Presenter-Layout. Default `false` — der Host
   * spielt mit auf seinem Handy.
   *
   * Bei Rolle `player` ignoriert.
   */
  stageOnly?: boolean
  /**
   * Zufällige, auf dem Host-Gerät gespeicherte Gruppen-ID. Der Server merkt
   * sich darunter die gestellten Fragen, damit sie sich über Abende nicht
   * wiederholen. Nur beim Host relevant, sonst ignoriert.
   */
  groupId?: string
  /**
   * Host-Fernbedienung (Welle 3): geheimer Kopplungs-Schlüssel, den nur das
   * Host-Gerät im `JOINED` bekommt. Ein Handy mit passendem Schlüssel joint als
   * zweites Host-Gerät ohne Team (Steuerung, keine Bühne). Falscher Schlüssel =
   * `FORBIDDEN`, kein stiller Beitritt als Spieler.
   */
  remoteKey?: string
}

/**
 * Wendet eine Reducer-Action gegen den aktuellen Room-State an.
 * Der Server validiert, dass die Verbindung tatsächlich in einem Room sitzt
 * und die Rolle die Action erlaubt (Master darf keine State-Actions senden).
 */
export interface DispatchMessage {
  type: 'DISPATCH'
  action: GameAction
}

/**
 * Explizites Leave. Alternativ (und häufiger) triggert `$disconnect` das
 * automatisch, wenn der Client die Verbindung schließt.
 */
export interface LeaveRoomMessage {
  type: 'LEAVE_ROOM'
}

/**
 * Keepalive-Ping, damit Router / Proxies die WS-Verbindung nicht drop'en.
 * Server antwortet mit `PONG`. Kein State-Effekt.
 */
export interface PingMessage {
  type: 'PING'
}

/** Erlaubte Emoji-Reaktionen (Allowlist — der Server leitet nur diese weiter). */
export const REACTION_EMOJIS = ['😂', '🔥', '😱', '👏', '🤯', '😤'] as const
export type ReactionEmoji = (typeof REACTION_EMOJIS)[number]

export function isReactionEmoji(value: unknown): value is ReactionEmoji {
  return typeof value === 'string' && (REACTION_EMOJIS as readonly string[]).includes(value)
}

/**
 * Emoji-Reaktion eines Spielers. Kein State-Effekt: der Server broadcastet sie
 * nur als `REACTION` an den Room (flüchtig, nichts wird gespeichert).
 */
export interface ReactMessage {
  type: 'REACT'
  emoji: ReactionEmoji
}

export type ClientMessage =
  | JoinRoomMessage
  | DispatchMessage
  | LeaveRoomMessage
  | PingMessage
  | ReactMessage

// ---------- Server → Client -------------------------------------------------

/**
 * Bestätigt einen erfolgreichen Room-Join. Enthält den vollen State-Snapshot
 * und die vom Server bestätigte `playerId` (falls neu generiert).
 */
export interface JoinedMessage {
  type: 'JOINED'
  roomCode: string
  playerId: string
  /**
   * Vom Server bestätigte effektive Rolle. Kann von der angefragten Rolle
   * abweichen: wer als `host` joint, während bereits ein anderer Host im
   * Room ist, wird als `player` bestätigt.
   */
  role: 'player' | 'host'
  /** Vom Server bestätigter effektiver Bühnen-Modus. */
  stageOnly: boolean
  /** `true` = diese Verbindung ist eine gekoppelte Host-Fernbedienung. */
  remote?: boolean
  /**
   * Kopplungs-Schlüssel für die Host-Fernbedienung. Geht ausschließlich an das
   * Host-Gerät (nie in den State, nie an Spieler oder Fernbedienungen).
   */
  hostRemoteKey?: string
  state: GameState
}

/**
 * Vollständiger State-Broadcast nach einer erfolgreichen Reducer-Action.
 * Wir senden bewusst den kompletten State (kein Delta) — für Party-Größe
 * ist der Overhead irrelevant und der Client bleibt garantiert konsistent.
 */
export interface StateMessage {
  type: 'STATE'
  state: GameState
}

/**
 * Fehler-Response. Wird an den auslösenden Client geschickt, nicht broadcastet.
 */
export interface ErrorMessage {
  type: 'ERROR'
  code:
    | 'INVALID_MESSAGE'
    | 'ROOM_NOT_FOUND'
    | 'NOT_IN_ROOM'
    | 'ROLE_NOT_ALLOWED'
    | 'REDUCER_REJECTED'
    | 'FORBIDDEN'
    | 'INTERNAL_ERROR'
  message: string
}

/** Antwort auf `PING`. */
export interface PongMessage {
  type: 'PONG'
}

/** Flüchtige Emoji-Reaktion, an alle Verbindungen im Room. */
export interface ReactionMessage {
  type: 'REACTION'
  playerId: string | null
  playerName: string
  emoji: ReactionEmoji
}

export type ServerMessage =
  | JoinedMessage
  | StateMessage
  | ErrorMessage
  | PongMessage
  | ReactionMessage

// ---------- Helper ---------------------------------------------------------

/**
 * Parst einen eingehenden Message-String und stellt sicher, dass er ein
 * gültiger `ClientMessage` ist. Gibt `null` zurück bei kaputtem JSON oder
 * unbekanntem `type`.
 */
export function parseClientMessage(raw: string): ClientMessage | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const msg = parsed as { type?: unknown }
    switch (msg.type) {
      case 'JOIN_ROOM': {
        const key = (parsed as { remoteKey?: unknown }).remoteKey
        if (key !== undefined && (typeof key !== 'string' || key.length > 128)) return null
        return parsed as ClientMessage
      }
      case 'DISPATCH':
      case 'LEAVE_ROOM':
      case 'PING':
        return parsed as ClientMessage
      case 'REACT':
        return isReactionEmoji((parsed as { emoji?: unknown }).emoji) ? (parsed as ClientMessage) : null
      default:
        return null
    }
  } catch {
    return null
  }
}
