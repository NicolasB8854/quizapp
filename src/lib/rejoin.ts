/**
 * Verlassen & Wieder-Beitreten: Wer einen Raum verlässt, landet auf der
 * Rejoin-Seite mit vorbefülltem Code (nicht auf „Raum eröffnen"). Rolle und
 * Bühnen-Modus reisen mit, damit ein TV wieder als Bühne zurückkommt.
 */

export interface RejoinInfo {
  code: string
  role: 'player' | 'host'
  stageOnly: boolean
}

/** Ziel-URL nach dem Verlassen eines Raums. */
export function leaveRoomUrl(info: RejoinInfo): string {
  const params = new URLSearchParams({ code: info.code, left: '1' })
  if (info.role === 'host') params.set('role', 'host')
  if (info.stageOnly) params.set('stageOnly', '1')
  return `/room?${params.toString()}`
}

/** Liest die Rejoin-Angaben aus `/room?…`; `null`, wenn niemand gerade gegangen ist. */
export function readRejoin(search: string): RejoinInfo | null {
  const params = new URLSearchParams(search)
  const code = (params.get('code') ?? '').trim().toUpperCase()
  if (params.get('left') !== '1' || code.length < 3) return null
  return {
    code,
    role: params.get('role') === 'host' ? 'host' : 'player',
    stageOnly: params.get('stageOnly') === '1',
  }
}

/** Raum-URL für den Wiedereinstieg. */
export function rejoinRoomUrl(info: RejoinInfo, name: string): string {
  const params = new URLSearchParams({ name, role: info.role })
  if (info.stageOnly) params.set('stageOnly', '1')
  return `/room/${info.code}?${params.toString()}`
}
