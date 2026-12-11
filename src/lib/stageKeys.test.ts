import { describe, expect, it } from 'vitest'
import { stageKeyCommand } from './stageKeys'

describe('stageKeyCommand', () => {
  it('Leertaste, Enter und Pfeile lösen die Host-Hauptaktion aus', () => {
    for (const key of [' ', 'Enter', 'ArrowRight', 'ArrowDown', 'PageDown']) {
      expect(stageKeyCommand({ key, targetTag: 'BODY' })).toBe('primary')
    }
  })
  it('F = Vollbild, H = Steuerung', () => {
    expect(stageKeyCommand({ key: 'f' })).toBe('fullscreen')
    expect(stageKeyCommand({ key: 'F' })).toBe('fullscreen')
    expect(stageKeyCommand({ key: 'h' })).toBe('controls')
  })
  it('ignoriert Tippen in Feldern und Tastenkürzel mit Modifier', () => {
    expect(stageKeyCommand({ key: ' ', targetTag: 'INPUT' })).toBeNull()
    expect(stageKeyCommand({ key: 'f', targetTag: 'TEXTAREA' })).toBeNull()
    expect(stageKeyCommand({ key: 'f', targetEditable: true })).toBeNull()
    expect(stageKeyCommand({ key: 'f', metaKey: true })).toBeNull()
  })
  it('Leertaste auf einem fokussierten Knopf löst nicht doppelt aus', () => {
    expect(stageKeyCommand({ key: ' ', targetTag: 'BUTTON' })).toBeNull()
    expect(stageKeyCommand({ key: 'Enter', targetTag: 'BUTTON' })).toBeNull()
    expect(stageKeyCommand({ key: 'ArrowRight', targetTag: 'BUTTON' })).toBe('primary')
  })
  it('andere Tasten tun nichts', () => {
    expect(stageKeyCommand({ key: 'a' })).toBeNull()
    expect(stageKeyCommand({ key: 'Escape' })).toBeNull()
  })
})
