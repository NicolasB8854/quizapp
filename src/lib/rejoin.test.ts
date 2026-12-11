import { describe, it, expect } from 'vitest'
import { leaveRoomUrl, readRejoin, rejoinRoomUrl } from './rejoin'

describe('rejoin', () => {
  it('Spieler: Verlassen führt auf /room mit Code, zurück geht es als Spieler', () => {
    const url = leaveRoomUrl({ code: 'ABCD', role: 'player', stageOnly: false })
    expect(url).toBe('/room?code=ABCD&left=1')
    const info = readRejoin(url.slice(url.indexOf('?')))
    expect(info).toEqual({ code: 'ABCD', role: 'player', stageOnly: false })
    expect(rejoinRoomUrl(info!, 'Ana')).toBe('/room/ABCD?name=Ana&role=player')
  })

  it('Bühne kommt als Bühne zurück', () => {
    const url = leaveRoomUrl({ code: 'TV12', role: 'host', stageOnly: true })
    const info = readRejoin(url.slice(url.indexOf('?')))!
    expect(info).toEqual({ code: 'TV12', role: 'host', stageOnly: true })
    expect(rejoinRoomUrl(info, 'Bühne')).toBe('/room/TV12?name=B%C3%BChne&role=host&stageOnly=1')
  })

  it('ohne left=1 oder mit zu kurzem Code kein Rejoin', () => {
    expect(readRejoin('?code=ABCD')).toBeNull()
    expect(readRejoin('?code=A&left=1')).toBeNull()
  })
})
