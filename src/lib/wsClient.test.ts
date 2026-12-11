import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WSClient } from './wsClient'

/** Minimaler WebSocket-Stub: jede Instanz wird gemerkt und kann geschlossen werden. */
class FakeSocket extends EventTarget {
  static OPEN = 1
  static instances: FakeSocket[] = []
  readyState = 0
  constructor(public url: string) {
    super()
    FakeSocket.instances.push(this)
  }
  send() {}
  close() {
    this.readyState = 3
  }
  fail() {
    this.readyState = 3
    this.dispatchEvent(new Event('close'))
  }
}

describe('WSClient Reconnect', () => {
  beforeEach(() => {
    FakeSocket.instances = []
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSocket)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('erster Neuversuch nach 250 ms, Backoff gedeckelt bei 4 s', () => {
    const c = new WSClient('ws://test')
    c.connect()
    expect(FakeSocket.instances).toHaveLength(1)
    FakeSocket.instances[0].fail()
    vi.advanceTimersByTime(249)
    expect(FakeSocket.instances).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(FakeSocket.instances).toHaveLength(2)
    // 0,5 s → 1 s → 2 s → 4 s → 4 s (Deckel)
    for (const delay of [500, 1000, 2000, 4000, 4000]) {
      FakeSocket.instances.at(-1)!.fail()
      const before = FakeSocket.instances.length
      vi.advanceTimersByTime(delay - 1)
      expect(FakeSocket.instances).toHaveLength(before)
      vi.advanceTimersByTime(1)
      expect(FakeSocket.instances).toHaveLength(before + 1)
    }
    c.close()
  })

  it('reconnectNow verbindet sofort, ohne auf den Backoff zu warten', () => {
    const c = new WSClient('ws://test')
    c.connect()
    FakeSocket.instances[0].fail()
    expect(FakeSocket.instances).toHaveLength(1)
    c.reconnectNow()
    expect(FakeSocket.instances).toHaveLength(2)
    c.close()
  })
})
