/**
 * Show-Effekte mit drei Handys: Auflösung mit Spannungs-Pause, Emoji-Reaktionen
 * über Geräte hinweg und der animierte Zwischenstand zwischen zwei Modi.
 */
import { devices, expect, test, type Browser, type Page } from '@playwright/test'

const ART = 'e2e/artifacts'

async function phone(browser: Browser, name: string, code: string, role: 'host' | 'player') {
  const ctx = await browser.newContext({ ...devices['Pixel 7'], baseURL: test.info().project.use.baseURL })
  const page = await ctx.newPage()
  await page.goto(`/room/${code}?name=${name}&role=${role}`)
  return page
}

async function expectNoOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow, `${label}: horizontaler Überlauf`).toBeLessThanOrEqual(1)
}

const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Genau die genannten Modi auswählen (Reihenfolge = Klickreihenfolge). */
async function onlyModes(host: Page, modeNames: string[]) {
  const tiles = host.getByRole('button', { name: / ~\d+ min$/ })
  // Erst die gewünschten an, dann alle anderen aus (mindestens ein Modus bleibt immer gewählt).
  for (const name of modeNames) {
    const target = host.getByRole('button', { name: new RegExp(`${escapeRe(name)} ~\\d+ min$`) }).first()
    if ((await target.getAttribute('aria-pressed')) !== 'true') await target.click()
    await expect(target).toHaveAttribute('aria-pressed', 'true')
  }
  let others = tiles.and(host.locator('[aria-pressed="true"]'))
  for (const name of modeNames) others = others.filter({ hasNotText: name })
  for (let guard = 0; guard < 20 && (await others.count()) > 0; guard++) {
    await others.first().click()
    await host.waitForTimeout(150)
  }
  await expect(host.getByText(`Modi (${modeNames.length})`)).toBeVisible()
}

async function night(browser: Browser, code: string, modes: string[]) {
  const host = await phone(browser, 'Host', code, 'host')
  await expect(host.getByRole('button', { name: 'Spiel starten' })).toBeVisible()
  const ana = await phone(browser, 'Ana', code, 'player')
  const ben = await phone(browser, 'Ben', code, 'player')
  await expect(host.getByText('3 Spieler:innen im Raum')).toBeVisible()
  await host.getByRole('button', { name: 'Beitreten' }).nth(1).click()
  await ana.getByRole('button', { name: 'Beitreten' }).nth(0).click()
  await ben.getByRole('button', { name: 'Beitreten' }).nth(1).click()
  await onlyModes(host, modes)
  await host.getByRole('button', { name: 'Spiel starten' }).click()
  await host.waitForTimeout(3500) // Countdown-Splash
  return { host, ana, ben }
}

test('Auflösung: erst Team-Tipps mit Spannung, dann Lösung; Emoji fliegt auf alle Geräte', async ({ browser }) => {
  // „Alles oder Nichts": alle Teams tippen parallel (im E2E-Katalog gibt es keine Bildfragen).
  const { host, ana, ben } = await night(browser, 'E2ES', ['Alles oder Nichts'])
  const options = (p: Page) => p.locator('button[data-status]')
  await options(ana).first().click()
  await options(ben).nth(1).click()
  await expect(host.getByText(/Antwort [A-D]|eingeloggt/).first()).toBeVisible()
  await host.getByRole('button', { name: /^Auflösen/ }).first().click()

  // Spannungs-Pause: Team-Tipps (Namens-Pills) sichtbar, Lösung noch nicht.
  await expect(ben.locator('button[data-status] [title]').first()).toBeVisible()
  await expect(ben.locator('button[data-status="correct"]')).toHaveCount(0)
  await ben.screenshot({ path: `${ART}/08-aufloesung-spannung.png`, fullPage: true })
  await expect(ben.locator('button[data-status="correct"]')).toHaveCount(1, { timeout: 4000 })
  await expectNoOverflow(ben, 'Auflösung')

  // Reaktion von Ana erscheint bei Host und Ben mit Namen.
  await ana.getByRole('button', { name: 'Reaktion senden' }).click()
  await ana.getByRole('button', { name: 'Reaktion 🔥' }).click()
  for (const p of [host, ben]) await expect(p.locator('.animate-reaction-float', { hasText: 'Ana' })).toBeVisible()
  await expectNoOverflow(ana, 'Reaktionsleiste')
  await ana.screenshot({ path: `${ART}/09-reaktion.png`, fullPage: true })
  // Flüchtig: nach ~2.6 s wieder weg.
  await expect(host.locator('.animate-reaction-float')).toHaveCount(0, { timeout: 5000 })
})

test('Zwischenstand nach dem ersten Modus, Finale-Hinweis bei 3 Modi', async ({ browser }) => {
  const { host, ana } = await night(browser, 'E2EZ', ['Welches Jahr?', 'Bilderrätsel', 'Summ-Duell'])
  // Finale-Hinweis ist von Anfang an auf jedem Gerät sichtbar.
  await expect(ana.getByText('Platz 1 = 1 Punkt · Finale (Modus 3) ×2')).toBeVisible()
  // „Welches Jahr?" zügig durchklicken: nur Ana tippt, Host löst auf.
  for (let i = 0; i < 12; i++) {
    const next = host.getByRole('button', { name: /Nächster Song|Modus beenden/ })
    if (await host.getByText('Zwischenstand').isVisible()) break
    if (await host.getByRole('button', { name: 'Auflösen' }).isVisible()) {
      await ana.getByRole('button', { name: '+1', exact: true }).click().catch(() => {})
      await host.getByRole('button', { name: 'Auflösen' }).click()
    }
    await next.click()
    await host.waitForTimeout(250)
  }
  await expect(host.getByText('Zwischenstand')).toBeVisible()
  await expect(host.getByText(/holt Platz 1!|teilen sich Platz 1|Gleichstand —|keine Punkte vergeben/)).toBeVisible()
  await host.screenshot({ path: `${ART}/10-zwischenstand.png`, fullPage: true })
  // Danach das Intro des nächsten Modus.
  await expect(host.getByText('Modus 2 / 3').first()).toBeVisible({ timeout: 5000 })
})

test('Blitzrunde: fremde Tipps erst nach der Auflösung, Auflösen trotz fehlendem Team', async ({ browser }) => {
  const { host, ana, ben } = await night(browser, 'E2EF', ['Blitzrunde'])
  // Ana (Team 1) tippt „Falsch"; Ben (Team 2) darf das vor der Auflösung nicht sehen.
  await ana.getByRole('button', { name: /^Falsch/ }).click()
  await expect(ben.getByTestId('flash-team-locked')).toHaveText('✓ eingeloggt')
  await expect(host.getByTestId('flash-team-locked')).toHaveText('✓ eingeloggt')
  await ben.screenshot({ path: `${ART}/11-blitz-eingeloggt.png`, fullPage: true })
  // Team 2 hat noch nicht getippt — Auflösen geht trotzdem und sagt, wer fehlt.
  const reveal = host.getByRole('button', { name: 'Auflösen (1 Team fehlt)' }).first()
  await expect(reveal).toBeVisible()
  await reveal.click()
  await expect(ben.getByText(/Auflösung: (Stimmt|Falsch)/)).toBeVisible()
  await expect(ben.getByTestId('flash-team-locked')).toHaveCount(0)
  await expect(ben.getByText('keine Antwort')).toBeVisible()
})

test('Verlassen im laufenden Spiel: Rückfrage, danach Wieder-beitreten mit Code', async ({ browser }) => {
  const { ben } = await night(browser, 'E2EV', ['Blitzrunde'])
  await ben.getByRole('button', { name: 'Verlassen' }).click()
  const dialog = ben.getByRole('dialog', { name: 'Spiel wirklich verlassen?' })
  await expect(dialog).toBeVisible()
  await ben.screenshot({ path: `${ART}/12-verlassen-rueckfrage.png`, fullPage: true })
  await dialog.getByRole('button', { name: 'Weiterspielen' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(ben).toHaveURL(/\/room\/E2EV/)

  await ben.getByRole('button', { name: 'Verlassen' }).click()
  await ben.getByRole('dialog').getByRole('button', { name: 'Verlassen' }).click()
  await expect(ben).toHaveURL(/\/room\?code=E2EV&left=1/)
  await expect(ben.getByTestId('rejoin-code')).toHaveText('E2EV')
  await expect(ben.getByText('Raum eröffnen')).toHaveCount(0)
  await ben.screenshot({ path: `${ART}/13-rejoin.png`, fullPage: true })
  await ben.getByRole('button', { name: 'Wieder beitreten' }).click()
  await expect(ben).toHaveURL(/\/room\/E2EV\?name=Ben&role=player/)
  await expect(ben.getByRole('button', { name: /^Stimmt/ })).toBeVisible()
})

test('Platzierungspunkte: Endstand zeigt die Punkte pro Modus und Team', async ({ browser }) => {
  const { host, ana } = await night(browser, 'E2EP', ['Blitzrunde'])
  // Nur Ana (Team 1) tippt „Stimmt" (≈ 54 % wahr, 10 Behauptungen) → Team 1 Platz 1 (+1), Team 2 +0.
  for (let i = 0; i < 12; i++) {
    if (await host.getByText('Endstand · Match-Punkte').isVisible()) break
    await ana.getByRole('button', { name: /^Stimmt/ }).click().catch(() => {})
    await host.getByRole('button', { name: /^Auflösen/ }).first().click()
    await host.getByRole('button', { name: /Nächste Behauptung|Blitzrunde beenden/ }).first().click()
    await host.waitForTimeout(250)
  }
  const breakdown = host.getByTestId('result-breakdown')
  await expect(breakdown).toBeVisible()
  await expect(breakdown).toContainText('Blitzrunde')
  await expect(breakdown).toContainText('+1')
  await expect(breakdown).toContainText('+0')
  await host.screenshot({ path: `${ART}/14-endstand-platzierung.png`, fullPage: true })
})

test('Themen-Battle: wählen, umwählen, bestätigen; andere Teams dürfen stehlen', async ({ browser }) => {
  const { host, ana, ben } = await night(browser, 'E2ET', ['Themen-Battle'])
  // Team 1 (Ana) ist am Zug; Ben (Team 2) kann nicht wählen.
  const tiles = (p: Page) => p.locator('button[aria-pressed]').filter({ has: p.locator('span[aria-hidden]') })
  await expect(tiles(ben).first()).toBeDisabled()
  await tiles(ana).nth(0).click()
  await expect(tiles(ana).nth(0)).toHaveAttribute('aria-pressed', 'true')
  await tiles(ana).nth(1).click()
  await expect(tiles(ana).nth(1)).toHaveAttribute('aria-pressed', 'true')
  await expect(host.getByText(/Gewählt:/)).toBeVisible()
  await ana.getByRole('button', { name: /bestätigen$/ }).click()
  // Frage ist da; Ana antwortet (irgendeine Option).
  const options = (p: Page) => p.locator('button[data-status]')
  await expect(options(ana).first()).toBeEnabled()
  await options(ana).first().click()
  // Entweder richtig (aufgelöst) oder Steal für Team 2.
  await expect(host.getByText(/Richtig! \+\d+ Punkte|Steal!/)).toBeVisible()
  if (await host.getByText('Steal!').isVisible()) {
    await expect(options(ben).nth(1)).toBeEnabled()
    await options(ben).nth(1).click()
    await expect(host.getByText(/Steal geglückt|Steal von|Leider falsch/)).toBeVisible()
  }
})

test('Fertiger Abend: Preset im Director übernimmt die Modi', async ({ browser }) => {
  const host = await phone(browser, 'Host', 'E2EK', 'host')
  await expect(host.getByRole('button', { name: 'Spiel starten' })).toBeVisible()
  const preset = host.getByRole('radio', { name: /Kurz & knackig/ })
  await preset.click()
  await expect(preset).toHaveAttribute('aria-checked', 'true')
  await expect(host.getByText('Modi (5)')).toBeVisible()
  for (const name of ['Bilderrätsel', 'Themen-Battle', 'Welches Jahr?', 'Heißer Draht', 'Alles oder Nichts']) {
    await expect(host.getByRole('button', { name: new RegExp(`${escapeRe(name)} ~\\d+ min$`) }).first()).toHaveAttribute('aria-pressed', 'true')
  }
})
