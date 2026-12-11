/**
 * Barrierefreiheit (axe-core, WCAG 2 A/AA) auf den wichtigsten Screens:
 * Startseite, Lobby am Handy, eine Frage (Blitzrunde) und der Endstand.
 * Geprüft werden „serious"/„critical"-Verstöße; Kontrast über Foto-
 * Hintergründen kann axe nicht berechnen (landet in `incomplete`, nicht hier).
 */
import AxeBuilder from '@axe-core/playwright'
import { devices, expect, test, type Browser, type Page } from '@playwright/test'

async function phone(browser: Browser, name: string, code: string, role: 'host' | 'player') {
  const ctx = await browser.newContext({ ...devices['Pixel 7'], baseURL: test.info().project.use.baseURL })
  const page = await ctx.newPage()
  await page.goto(`/room/${code}?name=${name}&role=${role}`)
  return page
}

async function expectNoSeriousViolations(page: Page, label: string) {
  // Einblend-Animationen erst auslaufen lassen, sonst misst axe Zwischen-Deckkraft.
  await page
    .waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity), null, { timeout: 5000 })
    .catch(() => undefined)
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
  const report = serious.map(
    (v) => `${v.id}: ${v.help} — ${v.nodes.slice(0, 3).map((n) => `${n.target.join(' ')} (${n.any[0]?.message ?? n.failureSummary ?? ''})`).join(' | ')}`,
  )
  expect(report, `${label}: axe-Verstöße`).toEqual([])
}

test('Startseite ohne schwere axe-Verstöße', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Quizo – Startseite' })).toBeVisible()
  await expectNoSeriousViolations(page, 'Startseite')
})

test('Lobby (Handy), Frage und Endstand ohne schwere axe-Verstöße', async ({ browser }) => {
  const code = 'E2EX'
  const host = await phone(browser, 'Host', code, 'host')
  await expect(host.getByRole('button', { name: 'Spiel starten' })).toBeVisible()
  const ana = await phone(browser, 'Ana', code, 'player')
  await expect(host.getByText('2 Spieler:innen im Raum')).toBeVisible()
  // Team-Wahl steht am Handy ganz oben, die Interessen sind eingeklappt.
  await expect(ana.getByRole('heading', { name: 'Wähl dein Team' })).toBeVisible()
  await expect(ana.getByRole('button', { name: 'Wählen' })).toHaveAttribute('aria-expanded', 'false')
  await expectNoSeriousViolations(ana, 'Lobby Handy')

  await host.getByRole('button', { name: 'Beitreten' }).nth(0).click()
  await ana.getByRole('button', { name: 'Beitreten' }).nth(0).click()
  const tiles = host.getByRole('button', { name: / ~\d+ min$/ })
  const flash = tiles.filter({ hasText: 'Blitzrunde' }).first()
  if ((await flash.getAttribute('aria-pressed')) !== 'true') await flash.click()
  for (let guard = 0; guard < 20; guard++) {
    const others = tiles.and(host.locator('[aria-pressed="true"]')).filter({ hasNotText: 'Blitzrunde' })
    if ((await others.count()) === 0) break
    await others.first().click()
    await host.waitForTimeout(150)
  }
  await host.getByRole('button', { name: 'Spiel starten' }).click()
  await host.waitForTimeout(3500)

  await expect(ana.getByRole('button', { name: /^Stimmt/ })).toBeVisible()
  await expectNoSeriousViolations(ana, 'Frage (Blitzrunde)')

  // Bis zum Endstand durchklicken.
  for (let step = 0; step < 40; step++) {
    if (await ana.getByText('Endstand').first().isVisible().catch(() => false)) break
    const btn = host.getByRole('button', { name: /^(Auflösen|Nächste Behauptung|Blitzrunde beenden|Modus beenden)/ }).first()
    if (await btn.isVisible().catch(() => false)) await btn.click().catch(() => undefined)
    await host.waitForTimeout(600)
  }
  await expect(ana.getByText('Endstand').first()).toBeVisible({ timeout: 20_000 })
  await expect(ana.getByText('Der Host entscheidet, ob es weitergeht.')).toBeVisible()
  await expectNoSeriousViolations(ana, 'Endstand')
})
