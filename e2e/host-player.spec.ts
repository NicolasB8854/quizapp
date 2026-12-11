/**
 * Host spielt mit (Welle 4): TV als Bühne, Host-Handy (gekoppelt, „Ich spiele mit")
 * in Team 2, Ben in Team 1. Das Host-Handy bekommt vor der Auflösung keine Lösung —
 * weder im Bild noch im WebSocket-Payload —, steuert die Show aber weiter.
 *  - automatisch gewertet: Blitzrunde
 *  - mündlich bewertet: Summ-Duell (Ben summt und bewertet, auch den Steal)
 */
import { devices, expect, test, type Browser, type Page } from '@playwright/test'

const SHOTS = 'e2e/artifacts/w4-shots'

async function newPage(browser: Browser, phone: boolean) {
  const ctx = await browser.newContext(
    phone
      ? { ...devices['Pixel 7'], baseURL: test.info().project.use.baseURL }
      : { viewport: { width: 1440, height: 900 }, baseURL: test.info().project.use.baseURL },
  )
  return ctx.newPage()
}

/** Sammelt alle STATE/JOINED-Payloads, die ein Gerät empfängt. */
function recordFrames(page: Page): string[] {
  const frames: string[] = []
  page.on('websocket', (ws) => ws.on('framereceived', (f) => frames.push(String(f.payload))))
  return frames
}

function lastLive(frames: string[]): any {
  for (let i = frames.length - 1; i >= 0; i--) {
    const msg = JSON.parse(frames[i])
    if ((msg.type === 'STATE' || msg.type === 'JOINED') && msg.state?.live) return msg.state.live
  }
  return null
}

async function onlyMode(host: Page, modeName: string) {
  const tiles = host.getByRole('button', { name: / ~\d+ min$/ })
  const target = tiles.filter({ hasText: modeName }).first()
  if ((await target.getAttribute('aria-pressed')) !== 'true') await target.click()
  await expect(target).toHaveAttribute('aria-pressed', 'true')
  for (let guard = 0; guard < 20; guard++) {
    const others = tiles.and(host.locator('[aria-pressed="true"]')).filter({ hasNotText: modeName })
    if ((await others.count()) === 0) break
    await others.first().click()
    await host.waitForTimeout(200)
  }
}

async function stageNight(browser: Browser, code: string, mode: string) {
  const stage = await newPage(browser, false)
  const stageFrames = recordFrames(stage)
  await stage.goto(`/room/${code}?name=B%C3%BChne&role=host&stageOnly=1`)
  const ben = await newPage(browser, true)
  const benFrames = recordFrames(ben)
  await ben.goto(`/room/${code}?name=Ben&role=player`)
  await expect(stage.getByText('1 Spieler:in im Raum').first()).toBeVisible()
  await ben.getByRole('button', { name: 'Beitreten' }).nth(0).click()

  await stage.getByRole('button', { name: /Host-Handy koppeln/ }).click()
  const link = await stage.locator('[data-remote-link]').getAttribute('data-remote-link')
  await stage.getByRole('button', { name: 'Schließen' }).click()
  const host = await newPage(browser, true)
  const hostFrames = recordFrames(host)
  await host.goto(link!)
  await expect(host.getByTestId('host-remote')).toBeVisible()

  // „Ich spiele mit": Name eintragen, Schalter an, dann einem Team beitreten.
  const toggle = host.getByRole('switch', { name: 'Ich spiele mit' })
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await host.getByPlaceholder('Name').fill('Nico')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await expect(host.getByTestId('host-plays-card')).toContainText('Lösungen siehst du erst bei der Auflösung')
  await expect(stage.getByText('2 Spieler:innen im Raum').first()).toBeVisible()
  await host.getByRole('button', { name: 'Beitreten' }).nth(1).click()
  await host.screenshot({ path: `${SHOTS}/after-01-lobby-ich-spiele-mit.png`, fullPage: true })

  await onlyMode(host, mode)
  await host.getByRole('button', { name: 'Spiel starten' }).click()
  await host.waitForTimeout(3500) // Countdown-Splash
  return { stage, ben, host, stageFrames, benFrames, hostFrames }
}

test('Host spielt mit: automatisch gewertete Frage (Blitzrunde) ohne Lösung vorab', async ({ browser }) => {
  const { stage, host, ben, stageFrames, hostFrames } = await stageNight(browser, 'E2EH', 'Blitzrunde')
  await expect(host.getByText(/Behauptung 1 \/ /).first()).toBeVisible()
  await expect(host.getByTestId('host-player-hint')).toHaveText(/Du spielst mit – Lösungen siehst du erst bei der Auflösung/)
  // Payload: die Bühne hat die Lösung, das mitspielende Host-Handy nicht.
  await expect.poll(() => lastLive(stageFrames)?.activeQuestion?.correctAnswer).not.toBeUndefined()
  expect(lastLive(hostFrames).activeQuestion).not.toHaveProperty('correctAnswer')
  await expect(host.getByText(/Auflösung: (Stimmt|Falsch)/)).toHaveCount(0)
  await host.screenshot({ path: `${SHOTS}/after-02-blitz-host-spielt-mit.png`, fullPage: true })

  // Ben tippt, der Host tippt für sein Team und löst auf (Show-Steuerung bleibt).
  await ben.getByRole('button', { name: /^Stimmt/ }).click()
  await host.getByRole('button', { name: /^Falsch/ }).click()
  await host.getByRole('button', { name: /^Auflösen/ }).first().click()
  await expect(host.getByText(/Auflösung: (Stimmt|Falsch)/)).toBeVisible()
  expect(typeof lastLive(hostFrames).activeQuestion.correctAnswer).toBe('boolean')
  await expect(stage.getByText(/Auflösung: (Stimmt|Falsch)/)).toBeVisible()
})

test('Host spielt mit: Summ-Duell — kein Titel vorab, Ben summt und bewertet auch den Steal', async ({ browser }) => {
  const { stage, host, ben, benFrames, hostFrames } = await stageNight(browser, 'E2EJ', 'Summ-Duell')
  // Team 1 (nur Ben) summt zuerst.
  await expect(ben.getByText('Du summst — zeig das niemandem')).toBeVisible()
  await expect.poll(() => lastLive(benFrames)?.song?.title ?? '').not.toBe('')
  const title: string = lastLive(benFrames).song.title
  await expect(host.getByText('Ben summt')).toBeVisible()
  await expect(host.getByTestId('host-player-hint')).toBeVisible()
  // Weder im Bild noch im Payload — auch die Bühne zeigt ihn nicht.
  await expect(host.getByText(title, { exact: true })).toHaveCount(0)
  expect(hostFrames.some((f) => f.includes(JSON.stringify(title)))).toBe(false)
  await expect(stage.getByText(title, { exact: true })).toHaveCount(0)
  // Der mitspielende Host bewertet nicht.
  await expect(host.getByRole('button', { name: 'Erraten ✓' })).toHaveCount(0)
  await host.screenshot({ path: `${SHOTS}/after-03-summ-duell-host-spielt-mit.png`, fullPage: true })

  await ben.getByRole('button', { name: 'Nicht erraten' }).click()
  await expect(host.getByText('Die anderen Teams dürfen einmal raten')).toBeVisible()
  // Steal durch das Team des Hosts: Host sieht weiter nichts, Ben bewertet.
  await expect(host.getByRole('button', { name: /hat’s erraten/ })).toHaveCount(0)
  expect(hostFrames.some((f) => f.includes(JSON.stringify(title)))).toBe(false)
  await host.screenshot({ path: `${SHOTS}/after-04-summ-duell-steal-host.png`, fullPage: true })
  await ben.getByRole('button', { name: /hat’s erraten/ }).first().click()

  // Auflösung: jetzt sehen alle den Titel.
  await expect(host.getByText(title, { exact: true }).first()).toBeVisible()
  await expect(host.getByText(/Gestohlen! .* \+100/)).toBeVisible()
  await host.screenshot({ path: `${SHOTS}/after-05-summ-duell-aufloesung.png`, fullPage: true })
})
