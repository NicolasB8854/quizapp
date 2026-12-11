/**
 * TV als Bühne + Host-Fernbedienung (Welle 3):
 *  - Bühne ohne Website-Navigation, großer QR, Tastatur-Hinweis
 *  - im Spiel keine Host-Knöpfe im Publikumsbild; Leertaste löst auf / schaltet weiter
 *  - Host-Handy koppelt über den Link vom TV und steuert die Show
 *  - ein gefälschter Kopplungs-Link bekommt keine Rechte
 */
import { devices, expect, test, type Browser } from '@playwright/test'

async function newPage(browser: Browser, phone: boolean) {
  const ctx = await browser.newContext(
    phone
      ? { ...devices['Pixel 7'], baseURL: test.info().project.use.baseURL }
      : { viewport: { width: 1440, height: 900 }, baseURL: test.info().project.use.baseURL },
  )
  return ctx.newPage()
}

test('Bühne: keine Navigation, Host-Knöpfe verborgen, Leertaste und Fernbedienung steuern', async ({ browser }) => {
  const code = 'E2EW'
  const stage = await newPage(browser, false)
  await stage.goto(`/room/${code}?name=B%C3%BChne&role=host&stageOnly=1`)
  await expect(stage.getByRole('button', { name: 'Vollbild' })).toBeVisible()
  await expect(stage.getByRole('navigation')).toHaveCount(0)
  await expect(stage.getByTestId('stage-key-hint')).toBeVisible()
  const qr = stage.locator('svg').filter({ has: stage.locator('path') }).first()
  await expect(qr).toBeVisible()

  const ana = await newPage(browser, true)
  await ana.goto(`/room/${code}?name=Ana&role=player`)
  const ben = await newPage(browser, true)
  await ben.goto(`/room/${code}?name=Ben&role=player`)
  await expect(stage.getByText('2 Spieler:innen im Raum').first()).toBeVisible()
  await ana.getByRole('button', { name: 'Beitreten' }).nth(0).click()
  await ben.getByRole('button', { name: 'Beitreten' }).nth(1).click()

  // Host-Handy koppeln: Link vom TV, Schlüssel nur im Fragment.
  await stage.getByRole('button', { name: /Host-Handy koppeln/ }).click()
  const link = await stage.locator('[data-remote-link]').getAttribute('data-remote-link')
  expect(link).toMatch(/\/room\/E2EW#remote=[A-Za-z0-9_-]{16,}$/)
  await stage.getByRole('button', { name: 'Schließen' }).click()
  const remote = await newPage(browser, true)
  await remote.goto(link!)
  await expect(remote.getByTestId('host-remote')).toBeVisible()
  await expect.poll(() => remote.evaluate(() => window.location.hash)).toBe('')

  // Modus über die Fernbedienung wählen und starten.
  const tiles = remote.getByRole('button', { name: / ~\d+ min$/ })
  const flash = tiles.filter({ hasText: 'Blitzrunde' }).first()
  if ((await flash.getAttribute('aria-pressed')) !== 'true') await flash.click()
  for (let guard = 0; guard < 20; guard++) {
    const others = tiles.and(remote.locator('[aria-pressed="true"]')).filter({ hasNotText: 'Blitzrunde' })
    if ((await others.count()) === 0) break
    await others.first().click()
    await remote.waitForTimeout(150)
  }
  // Die Fernbedienung ist kein Spieler.
  await expect(stage.getByText('2 Spieler:innen im Raum').first()).toBeVisible()
  await remote.getByRole('button', { name: 'Spiel starten' }).click()
  await stage.waitForTimeout(3500)

  // Im Spiel: Host-Knöpfe am TV verborgen, solange niemand die Maus bewegt.
  await expect(stage.getByText(/Behauptung 1 \/ /)).toBeVisible()
  await stage.waitForTimeout(4500)
  await expect(stage.getByRole('button', { name: /^Auflösen/ })).toHaveCount(0)
  await expect(stage.getByRole('button', { name: 'Verlassen' })).toBeHidden()

  // Leertaste am TV löst auf …
  await stage.keyboard.press('Space')
  await expect(ana.getByRole('button', { name: /^Auflösen/ })).toHaveCount(0)
  await expect(remote.getByRole('button', { name: /Nächste Behauptung/ }).first()).toBeVisible()
  // … und die Fernbedienung schaltet weiter.
  await remote.getByRole('button', { name: /Nächste Behauptung/ }).first().click()
  await expect(stage.getByText(/Behauptung 2 \/ /)).toBeVisible()

  // Gefälschter Link: abgelehnt, keine Steuerung.
  const evil = await newPage(browser, true)
  await evil.goto(`/room/${code}#remote=AAAAAAAAAAAAAAAAAAAAAAAA`)
  await expect(evil.getByText(/Kopplungs-Link ungültig/)).toBeVisible()
  await expect(evil.getByRole('button', { name: /Nächste Behauptung|Auflösen/ })).toHaveCount(0)
})
