import { expect, test } from '@playwright/test'

const fixture = JSON.stringify([{ id: 'fixture-trip', destination: 'Kyoto synthétique', departure: '2099-04-12', plan: { ideas: [], stops: [{ id: 'stop-1', place: 'Temple fictif', date: '2099-04-12', notes: 'Note de test' }], notes: 'Note synthétique' } }])
test.beforeEach(async ({ page }) => {
  await page.addInitScript(value => { if (!sessionStorage.getItem('seed')) { localStorage.setItem('un-soir-la-bas-upcoming-v1', value); sessionStorage.setItem('seed','1') } }, fixture)
})

test('une URL de création liée ne monte pas l’éditeur ni son brouillon', async ({ page }) => {
  await page.goto('/#trip-create/fixture-trip/planned/stop-1/Temple%20fictif')
  await expect(page.getByRole('alert').filter({ hasText: /consultation/i })).toBeVisible()
  await expect(page.getByTestId('creator')).toHaveCount(0)
  expect(await page.evaluate(() => Object.fromEntries(Object.entries(localStorage)))).toEqual({ 'un-soir-la-bas-upcoming-v1': fixture })
  expect(await page.evaluate(async () => (await indexedDB.databases()).map(db => db.name))).toEqual([])
})

test('Aujourd’hui lit les étapes sans monter le formulaire de souvenir couplé', async ({ page }) => {
  await page.goto('/#today/fixture-trip')
  await page.getByLabel('Journée affichée').fill('2099-04-12')
  await expect(page.getByRole('heading', { name: 'Temple fictif' })).toBeVisible()
  await expect(page.getByText('Note de test')).toBeVisible()
  await expect(page.locator('.quick-memory')).toHaveCount(0)
  await expect(page.getByText('Ajouter un souvenir')).toHaveCount(0)
  expect(await page.evaluate(() => Object.fromEntries(Object.entries(localStorage)))).toEqual({ 'un-soir-la-bas-upcoming-v1': fixture })
})
