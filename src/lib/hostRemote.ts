/**
 * Host-Fernbedienung: Das Host-Gerät (meist der TV) bekommt vom Server einen
 * geheimen Kopplungs-Schlüssel. Der Kopplungs-Link trägt ihn im URL-Fragment
 * (`#remote=…`) — Fragmente gehen nie an einen Server und landen damit in
 * keinem Access-Log. Beim Öffnen wandert der Schlüssel in den sessionStorage
 * dieses Tabs, und das Fragment wird sofort aus der Adresszeile entfernt.
 */

const KEY_PREFIX = 'quizapp:remoteKey:'
const PLAYER_PREFIX = 'quizapp:remotePlayer:'

/** Liest `remote=…` aus einem Fragment wie `#remote=abc`. */
export function parseRemoteFragment(hash: string): string | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  const value = new URLSearchParams(raw).get('remote')
  if (!value) return null
  const key = value.trim()
  return /^[A-Za-z0-9_-]{16,128}$/.test(key) ? key : null
}

/** Kopplungs-Link für das Host-Handy. */
export function remoteLink(origin: string, roomCode: string, key: string): string {
  return `${origin}/room/${encodeURIComponent(roomCode)}#remote=${encodeURIComponent(key)}`
}

function store(): Storage | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

/**
 * Schlüssel für diesen Raum: aus dem Fragment (dann sofort entfernen) oder
 * aus dem sessionStorage dieses Tabs (Reload/Reconnect).
 */
export function takeRemoteKey(roomCode: string): string | null {
  if (typeof window === 'undefined' || !roomCode) return null
  const fromHash = parseRemoteFragment(window.location.hash)
  const s = store()
  if (fromHash) {
    s?.setItem(KEY_PREFIX + roomCode, fromHash)
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
    return fromHash
  }
  return s?.getItem(KEY_PREFIX + roomCode) ?? null
}

/** Eigene playerId der Fernbedienung (getrennt von der Spieler-Identität). */
export function readRemotePlayerId(roomCode: string): string | null {
  return store()?.getItem(PLAYER_PREFIX + roomCode) ?? null
}

export function saveRemotePlayerId(roomCode: string, playerId: string): void {
  store()?.setItem(PLAYER_PREFIX + roomCode, playerId)
}

export function forgetRemote(roomCode: string): void {
  const s = store()
  s?.removeItem(KEY_PREFIX + roomCode)
  s?.removeItem(PLAYER_PREFIX + roomCode)
}
