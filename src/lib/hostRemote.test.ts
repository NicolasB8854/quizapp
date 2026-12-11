import { afterEach, describe, expect, it } from 'vitest'
import { parseRemoteFragment, remoteLink, takeRemoteKey } from './hostRemote'

const KEY = 'AbC123_-xyzXYZ987654321'

describe('hostRemote', () => {
  afterEach(() => {
    sessionStorage.clear()
    window.history.replaceState(null, '', '/')
  })

  it('liest den Schlüssel nur aus einem gültigen Fragment', () => {
    expect(parseRemoteFragment(`#remote=${KEY}`)).toBe(KEY)
    expect(parseRemoteFragment('#remote=kurz')).toBeNull()
    expect(parseRemoteFragment('#remote=<script>alert(1)</script>xxxxxxxx')).toBeNull()
    expect(parseRemoteFragment('')).toBeNull()
  })

  it('baut den Link mit dem Schlüssel im Fragment, nicht in der Query', () => {
    const url = remoteLink('https://quiz.example', 'ABCD', KEY)
    expect(url).toBe(`https://quiz.example/room/ABCD#remote=${KEY}`)
    expect(new URL(url).search).toBe('')
  })

  it('übernimmt den Schlüssel, entfernt das Fragment und merkt ihn für Reloads', () => {
    window.history.replaceState(null, '', `/room/ABCD#remote=${KEY}`)
    expect(takeRemoteKey('ABCD')).toBe(KEY)
    expect(window.location.hash).toBe('')
    expect(takeRemoteKey('ABCD')).toBe(KEY)
    expect(takeRemoteKey('WXYZ')).toBeNull()
  })
})
