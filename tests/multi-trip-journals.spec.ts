import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'

const upcomingKey = 'un-soir-la-bas-upcoming-v1'
const journalsKey = 'un-soir-la-bas-journals-v1'
const legacyKey = 'philippines-trip'
const trips = [
  { id: 'trip-tokyo', destination: 'Tokyo', departure: '2027-04-12' },
  { id: 'trip-lisbon', destination: 'Lisbonne', departure: '2027-05-03' },
]
const story = 'Le vent frais du matin et le premier café partagé. Ce sont nos souvenirs, sans date ni lieu ajoutés au récit.'

async function seed(page: import('@playwright/test').Page) {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.evaluate(({ upcomingKey, trips }) => localStorage.setItem(upcomingKey, JSON.stringify(trips)), { upcomingKey, trips })
  await page.reload()
}

async function openTripJournal(page: import('@playwright/test').Page, destination: string) {
  const tripNavigation = page.getByRole('navigation', { name: 'Navigation du voyage' })
  if (await tripNavigation.isVisible().catch(() => false)) await page.getByRole('button', { name: 'Mes voyages' }).click()
  const trip = page.getByTestId('upcoming-trip').filter({ hasText: destination })
  if (!await trip.locator('details.trip-actions-menu').evaluate(element => (element as HTMLDetailsElement).open)) await trip.locator('details.trip-actions-menu > summary').click()
  await trip.getByRole('button', { name: /Ouvrir le carnet|Carnet/ }).click()
}

async function createChapter(page: import('@playwright/test').Page, title: string, withPhoto = false) {
  const destination = title.includes('Tokyo') ? 'Tokyo' : 'Lisbonne'
  await openTripJournal(page, destination)
  await page.getByRole('button', { name: new RegExp(`Écrire un chapitre pour ${destination}`) }).click()
  await page.reload()
  await expect(page.locator('[data-testid="creator"]:visible')).toHaveCount(1)
  const workshop = page.getByRole('button', { name: 'Ouvrir l’atelier complet' })
  if (await workshop.isVisible().catch(() => false)) await workshop.click()
  await page.getByLabel('Le titre de votre journée').fill(title)
  await page.getByLabel('Souvenirs de la journée').fill('Le vent et le café du matin.')
  await page.getByLabel('Votre récit, à votre façon').fill(story)
  if (withPhoto) await page.locator('[aria-label="Importer des photos"]:visible').first().setInputFiles('public/assets/el-nido-bay.jpg')
  await page.getByRole('button', { name: 'Prévisualiser', exact: true }).click()
  await page.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(page.getByTestId('custom-chapter').getByRole('heading', { name: title })).toBeVisible()
}

test('Partager globalement choisit un chapitre sauvegardé parmi plusieurs voyages, conserve sa source et exporte ses mots', async ({ page }, testInfo) => {
  await seed(page)
  await createChapter(page, 'Un matin à Tokyo', true)
  const tokyoData = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).journals.find((item: { destination: string }) => item.destination === 'Tokyo').chapters[0], journalsKey)
  await page.getByRole('navigation', { name: 'Navigation du voyage' }).getByRole('link', { name: 'Carnet', exact: true }).click()
  await createChapter(page, 'Un soir à Lisbonne')
  const lisbonData = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).journals.find((item: { destination: string }) => item.destination === 'Lisbonne').chapters[0], journalsKey)

  await page.getByRole('button', { name: 'Partager', exact: true }).click()
  await expect(page.getByRole('heading', { name: /Quel chapitre partager/ })).toBeVisible()
  const chooser = page.getByTestId('share-chapter-picker')
  await expect(chooser.getByRole('button', { name: /Un matin à Tokyo/ })).toBeVisible()
  await expect(chooser.getByRole('button', { name: /Un soir à Lisbonne/ })).toBeVisible()
  await expect(chooser.getByRole('button', { name: /Démo · Philippines · Jour 03/ })).toBeVisible()
  await chooser.getByRole('button', { name: /Un matin à Tokyo/ }).click()
  await expect(page).toHaveURL(new RegExp(`#share-trip/${encodeURIComponent('trip-tokyo')}/${encodeURIComponent(tokyoData.id)}$`))
  await page.reload()
  const studio = page.getByTestId('share-studio')
  await expect(studio.getByLabel('Titre retouchable')).toHaveValue('Un matin à Tokyo')
  await expect(studio.getByTestId('story-preview').first().locator('img')).toHaveAttribute('src', /^blob:/)
  expect(tokyoData.media[0].src).toMatch(/^idb:media:/)
  await expect(studio.getByTestId('story-preview').first().locator('img')).toHaveAttribute('src', /^blob:/)
  await expect(page.getByLabel('Texte à partager')).toHaveValue(story)
  await page.evaluate(() => {
    const calls = { texts: [] as string[], images: [] as string[] }
    Object.assign(window, { selectedExportCalls: calls })
    const fillText = CanvasRenderingContext2D.prototype.fillText
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) { calls.texts.push(text); fillText.call(this, text, x, y, maxWidth) }
    const drawImage = CanvasRenderingContext2D.prototype.drawImage
    CanvasRenderingContext2D.prototype.drawImage = function (image: CanvasImageSource, ...coordinates: number[]) {
      if (image instanceof HTMLImageElement) calls.images.push(image.src)
      return Reflect.apply(drawImage, this, [image, ...coordinates])
    }
  })
  await page.getByRole('checkbox', { name: /J’ai relu cet aperçu/ }).check()
  const pending = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Télécharger la Story' }).click()
  const download = await pending
  const pngPath = testInfo.outputPath('selected-tokyo.png')
  await download.saveAs(pngPath)
  const png = await readFile(pngPath)
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  expect(png.readUInt32BE(16)).toBe(1080)
  expect(png.readUInt32BE(20)).toBe(1920)
  const decoded = await page.evaluate(dataUrl => new Promise<number[]>((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve([image.naturalWidth, image.naturalHeight])
    image.onerror = () => reject(new Error('Export PNG impossible à décoder'))
    image.src = dataUrl
  }), `data:image/png;base64,${png.toString('base64')}`)
  expect(decoded).toEqual([1080, 1920])
  const exportCalls = await page.evaluate(() => (window as unknown as { selectedExportCalls: { texts: string[]; images: string[] } }).selectedExportCalls)
  expect(exportCalls.texts.join(' ')).toContain('Un matin à Tokyo')
  expect(exportCalls.texts.join(' ')).toContain('Le vent frais du matin')
  expect(exportCalls.images).toHaveLength(1)
  expect(exportCalls.images[0]).toMatch(/^blob:/)
  const route = page.url()
  await page.getByRole('link', { name: 'Retour à cette journée' }).click()
  await expect(page).toHaveURL(/#journey\/trip-tokyo\//)
  await page.goBack()
  await expect(page).toHaveURL(route)
  await page.getByRole('button', { name: 'Partager', exact: true }).click()
  await expect(chooser.getByRole('button', { name: /Un soir à Lisbonne/ })).toBeVisible()
  await chooser.getByRole('button', { name: /Un soir à Lisbonne/ }).click()
  await expect(page).toHaveURL(new RegExp(`#share-trip/trip-lisbon/${encodeURIComponent(lisbonData.id)}$`))
  await expect(page.getByLabel('Titre retouchable')).toHaveValue('Un soir à Lisbonne')
  await expect(page.getByTestId('share-studio').getByRole('checkbox', { name: /Photo/ })).toHaveCount(0)
  await expect(page.getByLabel('Texte à partager')).toHaveValue(story)
  await page.getByRole('button', { name: 'Partager', exact: true }).click()
  await chooser.getByRole('button', { name: /Démo · Philippines · Jour 03/ }).click()
  await expect(page.getByTestId('share-studio').getByText('El Nido · Palawan', { exact: true })).toBeVisible()
})

test('deux voyages ont des carnets indépendants : écriture, reload, édition et partage', async ({ page }) => {
  await seed(page)
  await createChapter(page, 'Un matin à Tokyo', true)
  const tokyoRoute = page.url()
  await page.getByRole('navigation', { name: 'Navigation du voyage' }).getByRole('link', { name: 'Carnet', exact: true }).click()
  await createChapter(page, 'Un soir à Lisbonne')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Un soir à Lisbonne' })).toBeVisible()
  await page.getByRole('button', { name: 'Mes voyages' }).click()
  const tokyo = page.getByTestId('upcoming-trip').filter({ hasText: 'Tokyo' })
  if (!await tokyo.locator('details.trip-actions-menu').evaluate(element => (element as HTMLDetailsElement).open)) await tokyo.locator('details.trip-actions-menu > summary').click()
  await tokyo.getByRole('button', { name: /Ouvrir le carnet|Carnet/ }).click()
  await expect(page.getByTestId('trip-journal').locator('h1')).toContainText('Tokyo')
  await expect(page.getByTestId('journal-chapter-card')).toContainText('Un matin à Tokyo')
  await expect(page.getByTestId('journal-chapter-card')).not.toContainText('Lisbonne')
  await page.getByRole('button', { name: 'Lire', exact: true }).click()
  await expect(page).toHaveURL(tokyoRoute)
  await page.getByRole('button', { name: 'Modifier cette journée' }).click()
  await page.getByLabel('Le titre de votre journée').fill('Tokyo, un matin clair')
  await page.getByRole('button', { name: 'Prévisualiser', exact: true }).click()
  await page.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(page.getByTestId('custom-chapter').getByRole('heading', { name: 'Tokyo, un matin clair' })).toBeVisible()
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).journals.map((item: { destination: string; chapters: { title: string }[] }) => [item.destination, item.chapters.map(chapter => chapter.title)]), journalsKey)).toEqual([
    ['Lisbonne', ['Un soir à Lisbonne']], ['Tokyo', ['Tokyo, un matin clair']],
  ])
  await page.getByRole('button', { name: 'Préparer le partage' }).click()
  await expect(page.getByLabel('Titre retouchable')).toHaveValue('Tokyo, un matin clair')
  await expect(page.getByTestId('share-studio').getByTestId('story-preview').first().locator('img')).toHaveAttribute('src', /^blob:/)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
})

test('une suppression dans un autre onglet ne ferme pas l’éditeur et ne ressuscite pas le chapitre', async ({ page, context }) => {
  await seed(page)
  await createChapter(page, 'Un matin à Tokyo')
  await page.getByRole('button', { name: 'Modifier cette journée' }).click()
  const title = page.getByLabel('Le titre de votre journée')
  await title.fill('Une correction locale non publiée')
  const other = await context.newPage()
  await other.goto('/')
  await other.evaluate(async ({ journalsKey, upcomingKey }) => {
    await navigator.locks.request('un-soir-la-bas-media-durability-v1', () => {
      const state = JSON.parse(localStorage.getItem(journalsKey)!)
      state.journals.find((journal: { tripId: string }) => journal.tripId === 'trip-tokyo').chapters = []
      localStorage.setItem(journalsKey, JSON.stringify(state))
      const upcoming = JSON.parse(localStorage.getItem(upcomingKey)!)
      upcoming.find((trip: { id: string }) => trip.id === 'trip-tokyo').destination = 'Tokyo — modifié ailleurs'
      localStorage.setItem(upcomingKey, JSON.stringify(upcoming))
    })
  }, { journalsKey, upcomingKey })
  await expect(page.getByRole('navigation', { name: 'Navigation du voyage' })).toContainText('Tokyo — modifié ailleurs')
  await expect(title).toHaveValue('Une correction locale non publiée')
  await page.getByRole('button', { name: 'Prévisualiser', exact: true }).click()
  await page.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(page.getByRole('alert')).toContainText('a changé ou a été supprimée')
  await expect(title).toHaveValue('Une correction locale non publiée')
  expect(await other.evaluate(key => JSON.parse(localStorage.getItem(key)!).journals.find((journal: { tripId: string }) => journal.tripId === 'trip-tokyo').chapters, journalsKey)).toEqual([])
  await other.close()
  await page.reload()
  await expect(page.getByText('Cette page est introuvable', { exact: true })).toBeVisible()
  await expect(page.getByTestId('creator')).toHaveCount(0)
})

test('migration Philippines non destructive puis archive ZIP restaure les carnets multi-voyage', async ({ page, browser }, testInfo) => {
  await seed(page)
  const legacyRaw = JSON.stringify({ version: 1, drafts: [{ id: 'old-chapter', title: 'Une page historique', memories: 'Le lagon et le vent.', tone: 'Contemplatif', story, media: [], coverId: '', status: 'draft' }] })
  await page.evaluate(({ legacyKey, legacyRaw }) => localStorage.setItem(legacyKey, legacyRaw), { legacyKey, legacyRaw })
  await page.reload()
  await expect(page.getByText('Philippines', { exact: true }).first()).toBeVisible()
  expect(await page.evaluate(key => localStorage.getItem(key), legacyKey)).toBe(legacyRaw)
  await createChapter(page, 'Un matin à Tokyo', true)
  const personalPhoto = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).journals.find((item: { destination: string }) => item.destination === 'Tokyo').chapters[0].media[0].src, journalsKey)
  await page.getByRole('navigation', { name: 'Navigation du voyage' }).getByRole('link', { name: 'Carnet', exact: true }).click()
  await page.getByRole('button', { name: 'Mes voyages' }).click()
  await page.getByRole('button', { name: 'Outils et sauvegarde du carnet' }).click()
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Sauvegarder dans Drive' }).click()
  const download = await downloadPromise
  const archivePath = testInfo.outputPath('multi-trip.zip')
  await download.saveAs(archivePath)
  const archive = unzipSync(await readFile(archivePath))
  const manifest = JSON.parse(new TextDecoder().decode(archive['manifest.json']))
  const personal = JSON.parse(new TextDecoder().decode(archive[manifest.personalJournals.path]))
  expect(personal.journals.map((item: { destination: string }) => item.destination)).toEqual(['Philippines', 'Tokyo'])
  const freshContext = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const fresh = await freshContext.newPage()
  await fresh.goto('/')
  await fresh.getByRole('button', { name: 'Outils et sauvegarde du carnet' }).click()
  await fresh.getByLabel('Choisir une sauvegarde ZIP').setInputFiles(archivePath)
  await expect(fresh.getByRole('heading', { name: 'Restaurer ce carnet ?' })).toBeVisible()
  await expect(fresh.getByRole('heading', { name: 'Restaurer ce carnet ?' }).locator('..')).toContainText('2 carnets')
  expect(await fresh.evaluate(key => localStorage.getItem(key), journalsKey)).toBeNull()
  const safetyPending = fresh.waitForEvent('download')
  await fresh.getByRole('button', { name: /télécharger la copie de sécurité/i }).click()
  const safetyDownload = await safetyPending
  await safetyDownload.saveAs(testInfo.outputPath('multi-trip-safety.zip'))
  await fresh.getByRole('checkbox', { name: /je confirme que la copie de sécurité est téléchargée et vérifiée/i }).check()
  await fresh.getByRole('button', { name: 'Restaurer ce carnet' }).click()
  await expect(fresh.getByRole('status')).toContainText('restaurées sur cet appareil')
  const restored = await fresh.evaluate(key => JSON.parse(localStorage.getItem(key)!), journalsKey)
  expect(restored.journals.map((item: { destination: string }) => item.destination)).toEqual(['Philippines', 'Tokyo'])
  const restoredPhoto = restored.journals.find((item: { destination: string }) => item.destination === 'Tokyo').chapters[0].media[0]
  expect(personalPhoto).toMatch(/^idb:media:/)
  expect(restoredPhoto.src).toMatch(/^idb:media:/)
  expect(restoredPhoto.storageRef).toBe(restoredPhoto.src.slice('idb:media:'.length))
  await freshContext.close()
})

test('une photo historique est déplacée vers IndexedDB sans conserver son data URL dans le carnet', async ({ page }) => {
  await seed(page)
  const legacyRaw = JSON.stringify({ version: 1, journals: [{ tripId: 'trip-tokyo', destination: 'Tokyo', departure: '2027-04-12', chapters: [{ id: 'photo-history', title: 'La lumière', memories: 'Un matin.', tone: 'Contemplatif', story, media: [{ id: 'historical-photo', name: 'lagon.jpg', src: 'data:image/jpeg;base64,/9j/2Q==' }], coverId: 'historical-photo', status: 'draft' }] }] })
  await page.evaluate(({ key, legacyRaw }) => localStorage.setItem(key, legacyRaw), { key: journalsKey, legacyRaw })
  await page.reload()
  await openTripJournal(page, 'Tokyo')
  await expect(page.getByTestId('journal-chapter-card').locator('img')).toHaveAttribute('src', /^blob:/)
  const persisted = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).journals[0].chapters[0].media[0], journalsKey)
  expect(persisted.src).toMatch(/^idb:media:/)
  expect(persisted.src).not.toContain('base64')
  expect(await page.evaluate(key => localStorage.getItem('un-soir-la-bas-media-legacy-v1:' + key), journalsKey)).toBe(legacyRaw)
})

test('IndexedDB indisponible garde les octets historiques et signale que la migration ne peut pas être validée', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true }))
  await seed(page)
  const legacyRaw = JSON.stringify({ version: 1, journals: [{ tripId: 'trip-tokyo', destination: 'Tokyo', departure: '2027-04-12', chapters: [{ id: 'photo-history', title: 'La lumière', memories: 'Un matin.', tone: 'Contemplatif', story, media: [{ id: 'historical-photo', name: 'lagon.jpg', src: 'data:image/jpeg;base64,/9j/2Q==' }], coverId: 'historical-photo', status: 'draft' }] }] })
  await page.evaluate(({ key, legacyRaw }) => localStorage.setItem(key, legacyRaw), { key: journalsKey, legacyRaw })
  await page.reload()
  await expect(page.getByRole('alert')).toContainText('IndexedDB est indisponible')
  expect(await page.evaluate(key => localStorage.getItem(key), journalsKey)).toBe(legacyRaw)
  await openTripJournal(page, 'Tokyo')
  await expect(page.getByTestId('journal-chapter-card').locator('img')).toHaveAttribute('src', /^data:image/)
})

test('un stockage de carnets corrompu est conservé et empêche un faux succès', async ({ page }) => {
  await seed(page)
  const raw = '{broken journal bytes'
  await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), { key: journalsKey, raw })
  await openTripJournal(page, 'Tokyo')
  await page.getByRole('button', { name: /Écrire un chapitre pour Tokyo/ }).click()
  await page.getByRole('button', { name: 'Ouvrir l’atelier complet' }).click()
  await page.getByLabel('Le titre de votre journée').fill('Une page à conserver')
  await page.getByLabel('Souvenirs de la journée').fill('Le premier café.')
  await page.getByLabel('Votre récit, à votre façon').fill(story)
  await page.getByRole('button', { name: 'Prévisualiser', exact: true }).click()
  await page.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(page.getByTestId('creator').getByRole('alert')).toContainText('ne peuvent pas être lus')
  expect(await page.evaluate(key => localStorage.getItem(key), journalsKey)).toBe(raw)
  await expect(page).toHaveURL(/trip-create\/trip-tokyo$/)
})

test('un quota plein au moment de sauvegarder un chapitre affiche une erreur et garde les données', async ({ page }) => {
  await seed(page)
  await openTripJournal(page, 'Tokyo')
  await page.getByRole('button', { name: /Écrire un chapitre pour Tokyo/ }).click()
  await page.getByRole('button', { name: 'Ouvrir l’atelier complet' }).click()
  await page.getByLabel('Le titre de votre journée').fill('Une page temporaire')
  await page.getByLabel('Souvenirs de la journée').fill('Le premier café.')
  await page.getByLabel('Votre récit, à votre façon').fill(story)
  await page.evaluate(key => {
    const originalSet = Storage.prototype.setItem
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException('quota', 'QuotaExceededError')
      originalSet.call(this, name, value)
    }
  }, journalsKey)
  await page.getByRole('button', { name: 'Prévisualiser', exact: true }).click()
  await page.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(page.getByRole('alert')).toContainText('stockage est plein')
  expect(await page.evaluate(key => localStorage.getItem(key), journalsKey)).toBeNull()
  await expect(page).toHaveURL(/trip-create\/trip-tokyo$/)
})

