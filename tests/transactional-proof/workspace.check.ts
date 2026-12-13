/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { unzipSync, zipSync } from 'fflate'
import { stages } from '../../src/family-data'
import { emptyTransfer } from '../../src/family-logistics'
import type { FamilyState } from '../../src/family-store'
import type { TransferDocument } from '../../src/transactional-transfer'

const fixtures = process.env.LEGACY_TRANSFER_FIXTURES
if (!fixtures) throw new Error('Set LEGACY_TRANSFER_FIXTURES to the pinned synthetic exports')
const archive = readFileSync(join(fixtures, 'old-export.zip'))
const family = join(fixtures, 'old-family.json')

async function stage(page: Page, zip = archive, familyFile: string | { name: string; mimeType: string; buffer: Buffer } = family) {
  await page.getByLabel('Archive des voyages et carnets (ZIP)').setInputFiles({ name: 'old-export.zip', mimeType: 'application/zip', buffer: zip })
  await page.getByLabel('Sauvegarde de la préparation familiale (JSON)').setInputFiles(familyFile)
  await page.getByRole('button', { name: 'Vérifier les deux fichiers' }).click()
}

async function todayDocument(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('unsoirlabas-workspace-v3')
      open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error)
    })
    try {
      return await new Promise<{ revision: string; trips: TransferDocument['trips']; journals: TransferDocument['journals'] }>((resolve, reject) => {
        const tx = db.transaction('documents')
        const store = tx.objectStore('documents'), read = store.get('plan'), revision = store.get('revision')
        tx.oncomplete = () => resolve({ revision: revision.result, trips: read.result.trips, journals: read.result.journals })
        tx.onabort = () => reject(tx.error)
      })
    } finally { db.close() }
  })
}

test('souvenir du jour transactionnel : deux ajouts, photo et brouillon restent dans la bonne copie', async ({ page, context }, testInfo) => {
  await context.route('https://tile.openstreetmap.org/**', route => route.abort())
  const date = '2027-04-14'
  const files = unzipSync(archive)
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'))
  manifest.upcoming.trips[0].plan.stops = [{ id: 'today-stop', place: 'Halte de test', date, time: '09:00', point: { lat: 10.30, lon: 123.88 } }]
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest))
  const photoBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jhXkAAAAASUVORK5CYII=', 'base64')
  await page.setViewportSize({ width: 390, height: 844 })
  await holdFamilyWrites(page)
  await page.goto('/#plan/alpha')
  await stage(page, Buffer.from(zipSync(files)))
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  const todayLink = page.getByRole('navigation', { name: 'Navigation du voyage' }).getByRole('link', { name: 'Aujourd’hui' })
  await expect(todayLink).toBeVisible()
  await todayLink.click()
  const enterDay = async (tab: Page) => { await tab.getByLabel('Journée affichée').fill(date); await expect(tab.getByRole('heading', { name: 'Halte de test' })).toBeVisible() }
  await enterDay(page)
  const rival = await context.newPage()
  await rival.goto('/#today/alpha')
  await enterDay(rival)
  const text = (tab: Page) => tab.getByLabel('Quelques mots')
  const save = (tab: Page) => tab.getByRole('button', { name: 'Garder ce souvenir' })
  await text(page).fill('Premier souvenir synthétique.')
  await page.getByLabel('Ajouter une photo').setInputFiles({ name: 'souvenir-synthetique.png', mimeType: 'image/png', buffer: photoBytes })
  const preparedImage = page.locator('.quick-photos img')
  await expect(preparedImage).toHaveCount(1)
  const preparedBytes = await preparedImage.evaluate(async node => {
    const image = node as HTMLImageElement
    await image.decode()
    return Array.from(new Uint8Array(await (await fetch(image.currentSrc)).arrayBuffer()))
  })
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: testInfo.outputPath('today-transactional-390.png'), fullPage: true })
  await text(rival).fill('Second souvenir synthétique.')
  const arm = (mode: string) => page.evaluate(value => (window as unknown as { holdNextFamilyWrite: (mode: string) => void }).holdNextFamilyWrite(value), mode)
  await arm('hold')
  await save(page).click()
  await expect(page.locator('body')).toHaveAttribute('data-family-write-held', 'true')
  try {
    await save(rival).click()
    await expect(save(rival)).toBeDisabled()
    await expect(save(page)).toBeDisabled()
    await expect(page.getByText('Souvenir enregistré.', { exact: false })).toHaveCount(0)
    await expect(rival.getByText('Souvenir enregistré.', { exact: false })).toHaveCount(0)
  } finally { await page.evaluate(() => (window as unknown as { releaseFamilyWrite: () => void }).releaseFamilyWrite()) }
  await expect(page.getByText('Souvenir enregistré.', { exact: false })).toBeVisible()
  await expect(rival.getByText('Souvenir enregistré.', { exact: false })).toBeVisible()
  const fresh = await context.newPage()
  await fresh.goto('/#trip/alpha')
  const chapter = fresh.getByRole('link', { name: 'Halte de test · 2027-04-14', exact: true })
  await expect(chapter).toHaveCount(1)
  await chapter.click()
  const chapterUrl = fresh.url()
  await expect(fresh.getByText(/Premier souvenir synthétique/).first()).toBeVisible()
  await expect(fresh.getByText(/Second souvenir synthétique/).first()).toBeVisible()
  const savedImage = fresh.getByRole('img', { name: 'souvenir-synthetique.png' }).first()
  await expect(savedImage).toBeVisible()
  expect(await savedImage.evaluate(async node => {
    const image = node as HTMLImageElement
    await image.decode()
    return Array.from(new Uint8Array(await (await fetch(image.currentSrc)).arrayBuffer()))
  })).toEqual(preparedBytes)
  await expect.poll(async () => (await todayDocument(fresh)).trips.find(trip => trip.id === 'alpha')?.plan?.stops[0].chapterId)
    .toBe(decodeURIComponent(new URL(chapterUrl).hash.split('/').at(-1)!))

  await page.reload()
  await enterDay(page)
  await expect(text(page)).toHaveValue('')
  await text(page).fill('Brouillon après abandon de la transaction.')
  await arm('abort')
  await save(page).click()
  await expect(page.locator('.quick-memory').getByRole('alert')).toContainText('enregistré')
  await expect(text(page)).toHaveValue('Brouillon après abandon de la transaction.')
  await page.reload()
  await enterDay(page)
  await expect(text(page)).toHaveValue('Brouillon après abandon de la transaction.')
  await rival.goto('/#plan/alpha/map')
  await routeStop(rival, /Halte de test/).click()
  const map = routeMap(rival)
  const arriving = map.getByLabel('Chapitre à l’arrivée')
  const priorLink = decodeURIComponent(new URL(chapterUrl).hash.split('/').at(-1)!)
  await expect(arriving).toHaveValue(priorLink)
  await arriving.selectOption('')
  await map.getByRole('button', { name: 'Enregistrer cette escale' }).click()
  await expect(map.getByText('Étape mise à jour.', { exact: true })).toBeVisible()
  await page.reload()
  await enterDay(page)
  await expect(text(page)).toHaveValue('Brouillon après abandon de la transaction.')
  await save(page).click()
  await expect(page.locator('.quick-memory').getByRole('alert')).toContainText('liaison du chapitre a changé')
  await expect(text(page)).toHaveValue('Brouillon après abandon de la transaction.')
  await expect(page.getByText('Souvenir enregistré.', { exact: false })).toHaveCount(0)
  await expect(arriving).toHaveValue('')
  await page.reload()
  await enterDay(page)
  await expect(text(page)).toHaveValue('Brouillon après abandon de la transaction.')
  await expect(page.getByLabel('Associer le souvenir à')).toHaveValue('changed:')
  await rival.goto('/#plan/alpha')
  const daily = rival.getByRole('region', { name: 'Votre programme, jour après jour.' })
  await daily.getByRole('button', { name: 'Modifier cette étape : Halte de test' }).click()
  await daily.getByLabel('Jour de Halte de test').fill('2027-04-15')
  await daily.getByRole('button', { name: 'Enregistrer cette étape' }).click()
  await expect(daily.getByRole('status')).toHaveText('Étape enregistrée.')
  await expect(page.getByLabel('Associer le souvenir à')).toHaveValue('removed:')
  await save(page).click()
  await expect(page.locator('.quick-memory').getByRole('alert')).toContainText('étape a changé')
  await expect(text(page)).toHaveValue('Brouillon après abandon de la transaction.')
  await fresh.goto(chapterUrl)
  await expect(fresh.getByText(/Premier souvenir synthétique/).first()).toBeVisible()
  await expect(fresh.getByText(/Brouillon après abandon/)).toHaveCount(0)
  expect(await fresh.evaluate(() => Object.keys(localStorage))).toEqual([])
})

for (const variant of ['remplacement', 'nouveau lien sans rapport', 'chapitre disparu', 'chapitre disparu et lien retiré'] as const) {
  test(`souvenir du jour transactionnel : refuse ${variant} sans perdre le brouillon`, async ({ page, context }) => {
    await context.route('https://tile.openstreetmap.org/**', route => route.abort())
    const date = '2027-04-14'
    const otherDate = '2027-04-15'
    const original = 'alpha'
    const unlinked = variant === 'nouveau lien sans rapport'
    const missing = variant.startsWith('chapitre disparu')
    const removed = variant === 'chapitre disparu et lien retiré'
    const files = unzipSync(archive)
    const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'))
    manifest.upcoming.trips[0].plan.stops = [
      { id: 'today-target', place: 'Escale cible synthétique', date, point: { lat: 10.30, lon: 123.88 }, ...(unlinked ? {} : { chapterId: original }) },
      { id: 'today-neighbor', place: 'Escale voisine synthétique', date: otherDate, point: { lat: 10.32, lon: 123.90 } },
    ]
    files['manifest.json'] = Buffer.from(JSON.stringify(manifest))
    await page.goto('/#plan/alpha')
    await stage(page, Buffer.from(zipSync(files)))
    await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
    await expect(page.getByRole('navigation', { name: 'Navigation du voyage' })).toBeVisible()

    const rival = await context.newPage()
    const words = (tab: Page) => tab.getByLabel('Quelques mots')
    const save = (tab: Page) => tab.getByRole('button', { name: 'Garder ce souvenir' })
    const success = (tab: Page) => tab.locator('.quick-memory').getByRole('status').filter({ hasText: 'Souvenir enregistré.' })
    const openDay = async (tab: Page, day: string, stop: string) => {
      await tab.goto('/#today/alpha')
      await tab.getByLabel('Journée affichée').fill(day)
      await expect(tab.getByRole('heading', { name: stop, exact: true })).toBeVisible()
      await expect(words(tab)).toBeVisible()
    }
    if (variant === 'remplacement') {
      await openDay(rival, otherDate, 'Escale voisine synthétique')
      await words(rival).fill('Texte témoin du deuxième chapitre.')
      await save(rival).click()
      await expect(success(rival)).toBeVisible()
    }
    const getStops = (doc: Awaited<ReturnType<typeof todayDocument>>) => doc.trips.find(trip => trip.id === 'alpha')!.plan!.stops
    const getChapters = (doc: Awaited<ReturnType<typeof todayDocument>>) => doc.journals.journals.find(journal => journal.tripId === 'alpha')!.chapters
    const opening = await todayDocument(page)
    expect(getStops(opening)[0].chapterId).toBe(unlinked ? undefined : original)
    expect(getChapters(opening).map(chapter => chapter.id)).toContain(original)
    const replacement = getStops(opening)[1].chapterId
    if (variant === 'remplacement') {
      expect(replacement).toBeTruthy()
      expect(replacement).not.toBe(original)
    }

    await openDay(page, date, 'Escale cible synthétique')
    const draft = 'Brouillon de souvenir à ne pas déplacer.'
    await words(page).fill(draft)
    const newLink = removed ? '' : replacement ?? original
    if (!missing || removed) {
      await rival.goto('/#plan/alpha/map')
      await routeStop(rival, /Escale cible synthétique/).click()
      const map = routeMap(rival)
      const select = map.getByLabel('Chapitre à l’arrivée')
      await expect(select).toHaveValue(unlinked ? '' : original)
      await select.selectOption(newLink)
      await map.getByRole('button', { name: 'Enregistrer cette escale' }).click()
      await expect(map.getByText('Étape mise à jour.', { exact: true })).toBeVisible()
    }
    if (missing) {
      await rival.goto('/#trip/alpha')
      await expect(rival.getByRole('link', { name: 'Souvenir alpha', exact: true })).toBeVisible()
      await moveConcurrentChapter(rival, original)
    }

    const before = await todayDocument(rival)
    expect(before.revision).not.toBe(opening.revision)
    expect(getStops(before)[0].chapterId).toBe(newLink || undefined)
    if (missing) {
      expect(getChapters(before)).toEqual([])
      expect(before.journals.journals.find(journal => journal.tripId === 'carnet-rival-synthetique')?.chapters).toEqual(getChapters(opening))
    } else {
      expect(before.journals).toEqual(opening.journals)
    }

    await page.reload()
    await page.getByLabel('Journée affichée').fill(date)
    await expect(words(page)).toHaveValue(draft)
    await save(page).click()
    await expect(page.locator('.quick-memory').getByRole('alert')).toContainText(missing && !removed ? 'Le chapitre lié a disparu' : 'La liaison du chapitre a changé')
    await expect(success(page)).toHaveCount(0)
    await expect(words(page)).toHaveValue(draft)

    const fresh = await context.newPage()
    await fresh.goto('/#trip/alpha')
    await expect(fresh.getByRole('navigation', { name: 'Navigation du voyage' })).toBeVisible()
    expect(await todayDocument(fresh)).toEqual(before)
    await page.reload()
    await page.getByLabel('Journée affichée').fill(date)
    await expect(words(page)).toHaveValue(draft)
    await expect(success(page)).toHaveCount(0)
    if (variant === 'remplacement') {
      await page.getByLabel('Associer le souvenir à').selectOption('stop:today-target')
      await save(page).click()
      await expect(success(page)).toBeVisible()
      const confirmed = await todayDocument(fresh)
      expect(getStops(confirmed)).toEqual(getStops(before))
      expect(getChapters(confirmed).find(chapter => chapter.id === original)).toEqual(getChapters(before).find(chapter => chapter.id === original))
      expect(getChapters(confirmed).find(chapter => chapter.id === replacement)?.story).toContain(draft)
    }
  })
}

test('listes du programme transactionnel : brouillon après abort, réorganisation et lien vers le carnet', async ({ page, context }) => {
  await context.route('https://tile.openstreetmap.org/**', route => route.abort())
  await holdFamilyWrites(page)
  const files = unzipSync(archive)
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'))
  const plan = manifest.upcoming.trips[0].plan
  plan.ideas = [{ id: 'seed-idea', text: 'Envie synthétique initiale' }]
  plan.stops = [
    { id: 'step-a', place: 'Étape synthétique A', point: { lat: 10.3, lon: 123.8 } },
    { id: 'step-b', place: 'Étape synthétique B', point: { lat: 10.4, lon: 123.9 }, transport: 'train' },
  ]
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest))
  await page.goto('/#plan/alpha')
  await stage(page, Buffer.from(zipSync(files)))
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  const idea = page.getByLabel('Nouvelle envie')
  await expect(idea).toBeVisible({ timeout: 4000 })
  await idea.fill('Envie synthétique à conserver')
  const write = (mode: string) => page.evaluate(arg => (window as unknown as { holdNextFamilyWrite: (mode: string) => void }).holdNextFamilyWrite(arg), mode)
  const add = page.getByRole('button', { name: 'Ajouter une envie' })
  await write('abort')
  await add.click()
  await expect(page.locator('.planner > [role=alert]')).toContainText('n’a pas été enregistrée')
  await expect(idea).toHaveValue('Envie synthétique à conserver')
  await write('hold')
  await add.click()
  try {
    await expect(page.locator('body')).toHaveAttribute('data-family-write-held', 'true')
    await expect(add).toBeDisabled()
    await expect(idea).toHaveValue('Envie synthétique à conserver')
  } finally { await page.evaluate(() => (window as unknown as { releaseFamilyWrite: () => void }).releaseFamilyWrite()) }
  await expect(idea).toHaveValue('')
  await page.getByRole('button', { name: 'Retirer l’envie Envie synthétique initiale' }).click()
  await expect(page.getByText('Envie synthétique initiale', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Monter Étape synthétique B' }).click()
  const list = (tab: Page) => tab.locator('.planner-panel[aria-labelledby="stops-title"]')
  await expect(list(page).locator('ol > li > span > strong')).toHaveText(['Étape synthétique B', 'Étape synthétique A'])

  const rival = await context.newPage()
  await rival.goto('/#plan/alpha/map')
  await list(page).getByRole('button', { name: 'Modifier le détail de Étape synthétique B' }).click()
  const editor = list(page).getByRole('form', { name: /Détail de / })
  await editor.getByLabel('Nom de l’étape').fill('Brouillon de détail')
  const chapter = editor.getByLabel('Souvenirs à Étape synthétique B')
  const chapterId = await chapter.locator('option:not([value=""])').first().getAttribute('value')
  const chapterTitle = await chapter.locator('option:not([value=""])').first().textContent()
  expect(chapterId).toBeTruthy()
  await chapter.selectOption(chapterId!)
  const map = rival.getByRole('region', { name: 'Construire le parcours sur la carte' })
  await map.locator('.route-stop-strip').getByRole('button', { name: /Étape synthétique B/ }).click()
  await map.getByLabel('Nom du lieu').fill('Étape renommée sur la carte')
  await map.getByRole('button', { name: 'Enregistrer cette escale' }).click()
  await expect(map.getByText('Étape mise à jour.')).toBeVisible()
  await expect(list(page).getByText('Étape renommée sur la carte', { exact: true })).toBeVisible()
  await editor.getByRole('button', { name: 'Enregistrer le détail' }).click()
  await expect(editor.getByRole('alert')).toContainText('Cette étape a changé dans un autre onglet')
  await expect(editor.getByLabel('Nom de l’étape')).toHaveValue('Brouillon de détail')
  await editor.getByRole('button', { name: 'Annuler la modification' }).click()
  await list(page).getByRole('button', { name: 'Modifier le détail de Étape renommée sur la carte' }).click()
  await editor.getByLabel('Souvenirs à Étape renommée sur la carte').selectOption(chapterId!)
  await editor.getByRole('button', { name: 'Enregistrer le détail' }).click()
  await expect(editor).toHaveCount(0)

  const fresh = await context.newPage()
  await fresh.goto('/#plan/alpha/map')
  await expect(fresh.getByText('Envie synthétique à conserver', { exact: true })).toBeVisible()
  await expect(list(fresh).locator('ol > li > span > strong')).toHaveText(['Étape renommée sur la carte', 'Étape synthétique A'])
  await fresh.locator('.route-stop-strip').getByRole('button', { name: /Étape renommée sur la carte/ }).click()
  const linked = fresh.getByRole('link', { name: 'Lire les souvenirs de cette escale' })
  const photo = fresh.locator('.route-memory-photos img').first()
  expect(await photo.evaluate(async image => { const img = image as HTMLImageElement; await img.decode(); return img.naturalWidth })).toBeGreaterThan(0)
  await linked.click()
  await expect(fresh).toHaveURL(/#journey\/alpha\//)
  await expect(fresh.getByRole('heading', { level: 1, name: chapterTitle ?? '' })).toBeVisible()
})

function archiveForMap() {
  const files = unzipSync(archive)
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'))
  manifest.upcoming.trips[0].plan.stops = [
    { id: 'map-a', place: 'Départ synthétique', point: { lat: 10.3, lon: 123.8 }, chapterId: 'ancien-lien-sans-chapitre' },
    { id: 'map-b', place: 'Voisine synthétique', point: { lat: 10.4, lon: 123.9 }, transport: 'train' },
  ]
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest))
  return Buffer.from(zipSync(files))
}

const routeMap = (page: Page) => page.getByRole('region', { name: 'Construire le parcours sur la carte' })
const routeStop = (page: Page, name: RegExp) => routeMap(page).locator('.route-stop-strip').getByRole('button', { name })
const holdMapWrite = (page: Page, mode: 'hold' | 'abort') => page.evaluate(arg => {
  delete document.body.dataset.familyWriteHeld
  ;(window as unknown as { holdNextFamilyWrite: (mode: string) => void }).holdNextFamilyWrite(arg)
}, mode)
const releaseMapWrite = (page: Page) => page.evaluate(() => (window as unknown as { releaseFamilyWrite: () => void }).releaseFamilyWrite())

test('carte transactionnelle : formulaire et repères bloqués avant commit, brouillon après abort', async ({ page, context }) => {
  await context.route('https://tile.openstreetmap.org/**', route => route.abort())
  await holdFamilyWrites(page)
  await page.goto('/#plan/alpha/map')
  await stage(page, archiveForMap())
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  const map = routeMap(page)
  await routeStop(page, /Départ synthétique/).click()
  const name = map.getByLabel('Nom du lieu')
  const save = map.getByRole('button', { name: 'Enregistrer cette escale' })
  await name.fill('Départ à conserver')
  await holdMapWrite(page, 'hold')
  await save.click()
  try {
    await expect(page.locator('body')).toHaveAttribute('data-family-write-held', 'true')
    await expect(map.getByRole('button', { name: 'Enregistrement…' })).toBeDisabled({ timeout: 1600 })
    await expect(name).not.toBeEditable()
    await expect(map.getByRole('button', { name: 'Retirer cette escale' })).toBeDisabled()
    await expect(map.getByRole('button', { name: 'Nouvelle escale' })).toBeDisabled()
    await expect(map.getByLabel('Journée sur la carte')).toBeDisabled()
    await expect(routeStop(page, /Voisine synthétique/)).toBeDisabled()
    await map.locator('.route-map').click({ position: { x: 40, y: 100 } })
    await expect(map.locator('.route-position')).toHaveText('10.3000, 123.8000')
    await expect(map.getByText('Étape mise à jour.')).toHaveCount(0)
  } finally { await releaseMapWrite(page) }
  await expect(map.getByText('Étape mise à jour.')).toBeVisible()
  await routeStop(page, /Départ à conserver/).click()
  await name.fill('Brouillon carte après échec')
  await holdMapWrite(page, 'abort')
  await save.click()
  await expect(map.getByRole('alert')).toContainText('n’a pas été enregistrée')
  await expect(name).toHaveValue('Brouillon carte après échec')
  await expect(name).toBeEditable()
  const fresh = await context.newPage()
  await fresh.goto('/#plan/alpha/map')
  await expect(routeStop(fresh, /Départ à conserver/)).toBeVisible()
  await expect(routeStop(fresh, /Brouillon carte après échec/)).toHaveCount(0)
})

test('carte transactionnelle : annulation exacte préserve un ancien lien orphelin sans écraser un parcours concurrent', async ({ page, context }) => {
  await context.route('https://tile.openstreetmap.org/**', route => route.abort())
  await page.goto('/#plan/alpha/map')
  await stage(page, archiveForMap())
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  const map = routeMap(page)
  const remove = map.getByRole('button', { name: 'Retirer cette escale' })
  const undo = map.getByRole('button', { name: 'Annuler le retrait' })
  await routeStop(page, /Départ synthétique/).click()
  await remove.click()
  await expect(undo).toBeVisible()
  await expect(routeStop(page, /Départ synthétique/)).toHaveCount(0)
  await undo.click()
  await expect(map.getByText('Étape rétablie.')).toBeVisible({ timeout: 2500 })
  const rival = await context.newPage()
  await holdFamilyWrites(rival)
  await rival.goto('/#plan/alpha/map')
  await routeStop(rival, /Départ synthétique/).click()
  await expect(routeMap(rival).getByLabel('Chapitre à l’arrivée')).toHaveValue('ancien-lien-sans-chapitre')
  await expect(routeMap(rival).locator('.route-position')).toHaveText('10.3000, 123.8000')
  await routeStop(page, /Départ synthétique/).click()
  await remove.click()
  await expect(undo).toBeVisible()
  await expect(routeStop(rival, /Départ synthétique/)).toHaveCount(0)
  await routeStop(rival, /Voisine synthétique/).click()
  await routeMap(rival).getByLabel('Nom du lieu').fill('Voisine modifiée entre-temps')
  await holdMapWrite(rival, 'hold')
  await routeMap(rival).getByRole('button', { name: 'Enregistrer cette escale' }).click()
  try {
    await expect(rival.locator('body')).toHaveAttribute('data-family-write-held', 'true')
    await undo.click()
    await expect(undo).toBeDisabled()
  } finally { await releaseMapWrite(rival) }
  await expect(map.getByRole('alert')).toContainText('Annulation indisponible')
  const fresh = await context.newPage()
  await fresh.goto('/#plan/alpha/map')
  await expect(routeStop(fresh, /Voisine modifiée entre-temps/)).toBeVisible()
  await expect(routeStop(fresh, /Départ synthétique/)).toHaveCount(0)
})

test('carte transactionnelle : un retrait ne supprime pas une étape changée depuis son ouverture', async ({ page, context }) => {
  await context.route('https://tile.openstreetmap.org/**', route => route.abort())
  await page.goto('/#plan/alpha/map')
  await stage(page, archiveForMap())
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await routeStop(page, /Départ synthétique/).click()
  const rival = await context.newPage()
  await rival.goto('/#plan/alpha/map')
  await routeStop(rival, /Départ synthétique/).click()
  await routeMap(rival).getByLabel('Nom du lieu').fill('Départ modifié par le second onglet')
  await routeMap(rival).getByRole('button', { name: 'Enregistrer cette escale' }).click()
  await expect(routeMap(rival).getByText('Étape mise à jour.')).toBeVisible()
  await expect(routeStop(page, /Départ modifié par le second onglet/)).toBeVisible()
  await expect(routeMap(page).getByLabel('Nom du lieu')).toHaveValue('Départ synthétique')
  await routeMap(page).getByRole('button', { name: 'Retirer cette escale' }).click()
  await expect(routeMap(page).getByRole('alert')).toContainText('a changé', { timeout: 2500 })
  await expect(routeMap(page).getByLabel('Nom du lieu')).toHaveValue('Départ synthétique')
  const fresh = await context.newPage()
  await fresh.goto('/#plan/alpha/map')
  await expect(routeStop(fresh, /Départ modifié par le second onglet/)).toBeVisible()
})

async function moveConcurrentChapter(rival: Page, chapterId: string) {
  // Model a committed removal from the journal against the real browser DB,
  // without notifying this editor. No chapter-delete control exists in v3.
  await rival.evaluate(async id => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('unsoirlabas-workspace-v3')
      open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error)
    })
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('documents', 'readwrite')
        const store = tx.objectStore('documents'), read = store.get('plan')
        read.onsuccess = () => {
          const doc = read.result
          const journal = doc.journals.journals.find((j: { tripId: string }) => j.tripId === 'alpha')
          if (journal.chapters.length !== 1 || journal.chapters[0].id !== id) { tx.abort(); return }
          // Move it to a valid unrelated carnet so all original media remain referenced.
          doc.journals.journals.push({ ...journal, tripId: 'carnet-rival-synthetique' })
          journal.chapters = []
          store.put(doc, 'plan')
          store.put('map-test-concurrent-chapter-removal', 'revision')
        }
        tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('Synthetic transaction aborted'))
      })
    } finally { db.close() }
  }, chapterId)
}

test('carte transactionnelle : ne crée pas de nouveau lien vers un chapitre disparu après ouverture', async ({ page, context }) => {
  await context.route('https://tile.openstreetmap.org/**', route => route.abort())
  await page.goto('/#plan/alpha/map')
  await stage(page, archiveForMap())
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await routeStop(page, /Voisine synthétique/).click()
  const map = routeMap(page)
  const select = map.getByLabel('Chapitre à l’arrivée')
  const candidate = select.locator('option:not([value=""])').first()
  await expect(candidate).toHaveCount(1)
  const chapterId = (await candidate.getAttribute('value'))!
  await select.selectOption(chapterId)
  await map.getByLabel('Nom du lieu').fill('Brouillon avec lien devenu indisponible')
  const rival = await context.newPage()
  await rival.goto('/#plan/alpha/map')
  await expect(routeStop(rival, /Voisine synthétique/)).toBeVisible()
  await moveConcurrentChapter(rival, chapterId)
  await expect(select).toHaveValue(chapterId)
  await map.getByRole('button', { name: 'Enregistrer cette escale' }).click()
  await expect(map.getByRole('alert')).toContainText('Aucun lien n’a été enregistré')
  await expect(map.getByLabel('Nom du lieu')).toHaveValue('Brouillon avec lien devenu indisponible')
  const fresh = await context.newPage()
  await fresh.goto('/#plan/alpha/map')
  await routeStop(fresh, /Voisine synthétique/).click()
  await expect(routeMap(fresh).getByLabel('Chapitre à l’arrivée')).toHaveValue('')
  await expect(routeMap(fresh).getByRole('link', { name: /Lire les souvenirs/ })).toHaveCount(0)
})

test('carte transactionnelle : annulation refusée quand le chapitre lié, valide au retrait, a disparu depuis', async ({ page, context }) => {
  await context.route('https://tile.openstreetmap.org/**', route => route.abort())
  await page.goto('/#plan/alpha/map')
  await stage(page, archiveForMap())
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await routeStop(page, /Voisine synthétique/).click()
  const map = routeMap(page)
  const select = map.getByLabel('Chapitre à l’arrivée')
  const candidate = select.locator('option:not([value=""])').first()
  await expect(candidate).toHaveCount(1)
  const chapterId = (await candidate.getAttribute('value'))!
  await select.selectOption(chapterId)
  await map.getByRole('button', { name: 'Enregistrer cette escale' }).click()
  await expect(map.getByText('Étape mise à jour.')).toBeVisible()
  await routeStop(page, /Voisine synthétique/).click()
  await expect(map.getByRole('link', { name: /Lire les souvenirs/ })).toBeVisible()
  await map.getByRole('button', { name: 'Retirer cette escale' }).click()
  const undo = map.getByRole('button', { name: 'Annuler le retrait' })
  await expect(undo).toBeVisible()
  const rival = await context.newPage()
  await rival.goto('/#plan/alpha/map')
  await expect(routeStop(rival, /Départ synthétique/)).toBeVisible()
  await expect(routeStop(rival, /Voisine synthétique/)).toHaveCount(0)
  await moveConcurrentChapter(rival, chapterId)
  await undo.click()
  await expect(map.getByRole('alert')).toContainText('Le chapitre lié a disparu depuis ce retrait. Annulation indisponible.')
  const fresh = await context.newPage()
  await fresh.goto('/#plan/alpha/map')
  await expect(routeStop(fresh, /Départ synthétique/)).toBeVisible()
  await expect(routeStop(fresh, /Voisine synthétique/)).toHaveCount(0)
})

test('proposition sourcée transactionnelle : édition bloquée avant commit et conversion unique', async ({ page, context }) => {
  await context.route('https://tile.openstreetmap.org/**', route => route.abort())
  await holdFamilyWrites(page)
  await page.goto('/#plan/alpha')
  await stage(page)
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  const title = page.getByLabel('Nom de la proposition')
  const add = page.getByRole('button', { name: 'Ajouter à mes propositions' })
  await title.fill('Proposition concurrente de test')
  await page.getByLabel('Lieu de la proposition').fill('Musée synthétique')
  await page.getByLabel('URL de la source').fill('https://example.org/collection')
  await page.getByLabel('Vérifiée le').fill('2027-01-02')
  await page.evaluate(() => (window as unknown as { holdNextFamilyWrite: (mode: string) => void }).holdNextFamilyWrite('hold'))
  await add.click()
  try {
    await expect(page.locator('body')).toHaveAttribute('data-family-write-held', 'true')
    await expect(add).toBeDisabled({ timeout: 1500 })
    await expect(title).toBeDisabled()
    await expect(title).toHaveValue('Proposition concurrente de test')
    await expect(page.getByRole('heading', { name: 'Proposition concurrente de test' })).toHaveCount(0)
  } finally { await page.evaluate(() => (window as unknown as { releaseFamilyWrite: () => void }).releaseFamilyWrite()) }
  const rival = await context.newPage()
  await rival.goto('/#plan/alpha')
  const convert = (tab: Page) => tab.getByRole('button', { name: 'Ajouter au parcours : Proposition concurrente de test' })
  await expect(convert(rival)).toBeVisible()
  await expect(title).toHaveValue('')
  await page.evaluate(() => {
    delete document.body.dataset.familyWriteHeld
    ;(window as unknown as { holdNextFamilyWrite: (mode: string) => void }).holdNextFamilyWrite('hold')
  })
  await convert(page).click()
  try {
    await expect(page.locator('body')).toHaveAttribute('data-family-write-held', 'true')
    await convert(rival).click()
    await expect(convert(rival)).toBeDisabled()
  } finally { await page.evaluate(() => (window as unknown as { releaseFamilyWrite: () => void }).releaseFamilyWrite()) }
  await expect(rival.locator('.planner > [role=alert]')).toContainText('a changé ou a été retiré')
  const fresh = await context.newPage()
  await fresh.goto('/#plan/alpha')
  await expect(fresh.locator('.planner-panel[aria-labelledby="stops-title"] li strong').filter({ hasText: 'Musée synthétique' })).toHaveCount(1)
  await expect(convert(fresh)).toHaveCount(0)
})

test('une proposition datée est refusée après changement concurrent des bornes du voyage', async ({ page, context }) => {
  await context.route('https://tile.openstreetmap.org/**', route => route.abort())
  await page.goto('/#plan/alpha')
  await stage(page)
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  const name = page.getByLabel('Nom de la proposition')
  await name.fill('Proposition après départ concurrent')
  await page.getByLabel('Lieu de la proposition').fill('Lieu synthétique')
  await page.getByLabel('URL de la source').fill('https://example.org/dated')
  await page.getByLabel('Vérifiée le').fill('2027-01-02')
  await page.getByLabel('Date prévue (facultative)').fill('2027-04-14')
  const rival = await context.newPage()
  await holdFamilyWrites(rival)
  await rival.goto('/#carnet')
  await rival.getByRole('button', { name: 'Modifier alpha', exact: true }).click()
  const dialog = rival.getByRole('dialog')
  await dialog.getByLabel('Date de départ').fill('2027-04-16')
  await dialog.getByLabel('Date de fin (facultative)').fill('')
  await rival.evaluate(() => (window as unknown as { holdNextFamilyWrite: (mode: string) => void }).holdNextFamilyWrite('hold'))
  await dialog.getByRole('button', { name: 'Enregistrer les modifications' }).click()
  try {
    await expect(rival.locator('body')).toHaveAttribute('data-family-write-held', 'true')
    const add = page.getByRole('button', { name: 'Ajouter à mes propositions' })
    await add.click()
    await expect(add).toBeDisabled({ timeout: 2000 })
  } finally { await rival.evaluate(() => (window as unknown as { releaseFamilyWrite: () => void }).releaseFamilyWrite()) }
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.planner > [role=alert]')).toContainText('La date de la proposition doit être comprise entre le départ et la fin du voyage', { timeout: 3500 })
  await expect(name).toHaveValue('Proposition après départ concurrent')
  const fresh = await context.newPage()
  await fresh.goto('/#plan/alpha')
  await expect(fresh.getByRole('heading', { name: 'Le programme de votre voyage' })).toBeVisible()
  await expect(fresh.getByRole('heading', { name: 'Proposition après départ concurrent' })).toHaveCount(0)
})

test('programme quotidien transactionnel : photo décodée, modification concurrente préservée et conflit refusé', async ({ page, context }) => {
  await context.route('https://tile.openstreetmap.org/**', route => route.abort())
  await holdFamilyWrites(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const files = unzipSync(archive)
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'))
  manifest.upcoming.trips[0].plan.stops = [{ id: 'daily-1', place: 'Étape synthétique', date: '2027-04-14', time: '09:00', address: 'Adresse initiale', notes: 'Note initiale', chapterId: 'alpha' }]
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest))
  await page.goto('/#plan/alpha')
  await stage(page, Buffer.from(zipSync(files)))
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  const daily = (tab: Page) => tab.getByRole('region', { name: 'Votre programme, jour après jour.' })
  const open = (tab: Page) => daily(tab).getByRole('button', { name: 'Modifier cette étape : Étape synthétique' }).click()
  const save = (tab: Page) => daily(tab).getByRole('button', { name: 'Enregistrer cette étape' }).click()
  await expect(daily(page).getByRole('button', { name: 'Jour 3 · 14/04' })).toBeVisible({ timeout: 4000 })
  const photo = daily(page).getByRole('img', { name: 'Étape synthétique' })
  const photoResult = await photo.evaluate(async image => {
    const img = image as HTMLImageElement
    await img.decode()
    const digest = await crypto.subtle.digest('SHA-256', await (await fetch(img.currentSrc)).arrayBuffer())
    return { src: img.currentSrc, width: img.naturalWidth, hash: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('') }
  })
  expect(photoResult.src).toMatch(/^blob:/)
  expect(photoResult.width).toBeGreaterThan(0)
  expect(photoResult.hash).toBe(manifest.journal.drafts[0].media[0].sha256)

  const rival = await context.newPage()
  await rival.goto('/#plan/alpha')
  await open(page)
  await open(rival)
  await daily(page).getByLabel('Heure prévue à Étape synthétique').fill('10:30')
  await daily(rival).getByText('Informations pratiques', { exact: true }).click()
  await daily(rival).getByLabel('Adresse de Étape synthétique').fill('Adresse concurrente')
  await daily(rival).getByLabel('Jour de Étape synthétique').fill('2027-04-15')
  await save(rival)
  await expect(daily(page).getByText('Adresse concurrente', { exact: true })).toBeVisible()
  await expect(daily(page).getByRole('button', { name: 'Jour 4 · 15/04' })).toBeVisible()
  await page.evaluate(() => (window as unknown as { holdNextFamilyWrite: (mode: string) => void }).holdNextFamilyWrite('hold'))
  await save(page)
  try {
    await expect(page.locator('body')).toHaveAttribute('data-family-write-held', 'true')
    await expect(daily(page).getByRole('button', { name: 'Enregistrement…' })).toBeDisabled()
    await expect(daily(page).getByRole('status')).toHaveCount(0)
  } finally { await page.evaluate(() => (window as unknown as { releaseFamilyWrite: () => void }).releaseFamilyWrite()) }
  await expect(daily(page).getByRole('status')).toHaveText('Étape enregistrée.')
  await expect(daily(page).getByRole('region', { name: '2027-04-15' })).toContainText('10:30')

  await open(page)
  await daily(page).getByLabel('Heure prévue à Étape synthétique').fill('11:45')
  await open(rival)
  await expect(daily(rival).getByLabel('Heure prévue à Étape synthétique')).toHaveValue('10:30')
  await daily(rival).getByLabel('Heure prévue à Étape synthétique').fill('12:15')
  await daily(rival).getByLabel('Jour de Étape synthétique').fill('2027-04-16')
  await save(rival)
  await expect(daily(page).getByRole('button', { name: 'Jour 5 · 16/04' })).toBeVisible()
  await save(page)
  await expect(daily(page).getByRole('alert')).toContainText('Cette étape a changé dans un autre onglet')
  await expect(daily(page).getByLabel('Heure prévue à Étape synthétique')).toHaveValue('11:45')
  await expect(daily(page).getByRole('status')).toHaveCount(0)

  await daily(page).getByRole('button', { name: 'Annuler la modification' }).click()
  await open(page)
  await expect(daily(page).getByLabel('Heure prévue à Étape synthétique')).toHaveValue('12:15')
  await daily(page).getByLabel('Heure prévue à Étape synthétique').fill('13:20')
  await page.evaluate(() => (window as unknown as { holdNextFamilyWrite: (mode: string) => void }).holdNextFamilyWrite('abort'))
  await save(page)
  await expect(daily(page).getByRole('alert')).toContainText('n’a pas été enregistrée')
  await expect(daily(page).getByLabel('Heure prévue à Étape synthétique')).toHaveValue('13:20')
  await expect(daily(page).getByRole('status')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391)

  const fresh = await context.newPage()
  await fresh.goto('/#plan/alpha')
  await expect(daily(fresh).getByRole('region', { name: '2027-04-16' })).toContainText('12:15')
  await expect(daily(fresh).getByText('Adresse concurrente', { exact: true })).toBeVisible()
})

const centreCebu = { name: 'Cebu synthétique', latitude: 10.3157, longitude: 123.8854 }
const centrePanglao = { name: 'Panglao synthétique', latitude: 9.6, longitude: 123.85 }

async function openStayTrip(page: Page, locked: boolean, named = false) {
  const files = unzipSync(archive)
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'))
  const stay = { anchor: centreCebu, places: [{ id: 'wish-old', name: 'Musée synthétique gardé', category: 'activity', source: 'manual', latitude: 10.316, longitude: 123.885 }], days: [{ id: 'day-old', title: 'Jour 1', placeIds: ['wish-old'], locked }], daysCount: 1 }
  Object.assign(manifest.upcoming.trips.find((item: { id: string }) => item.id === 'alpha').plan, {
    stay, stayContexts: named ? [{ key: '10.31570,123.88540', stay }, { key: '9.60000,123.85000', stay: { anchor: centrePanglao, places: [], days: [], daysCount: 1 } }] : [],
    ...(named ? { selectedStayContextKey: '10.31570,123.88540' } : {}),
  })
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest))
  await page.goto('/#plan/alpha')
  await stage(page, Buffer.from(zipSync(files)))
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await expect(page.getByRole('heading', { name: /Cebu synthétique.*centre choisi/ })).toBeVisible({ timeout: 4000 })
}

async function mockStayProviders(page: Page, wait?: Promise<void>, fail = false) {
  await page.route('https://nominatim.openstreetmap.org/**', route => {
    const point = new URL(route.request().url()).searchParams.get('q')?.includes('Panglao') ? centrePanglao : centreCebu
    return route.fulfill({ json: [{ osm_type: 'node', osm_id: 100, name: point.name, display_name: point.name, lat: String(point.latitude), lon: String(point.longitude) }] })
  })
  await page.route('https://overpass-api.de/api/interpreter', async route => {
    await wait
    if (fail) return route.fulfill({ status: 504, body: 'indisponible' })
    const point = route.request().postData()?.includes(String(centrePanglao.longitude)) ? centrePanglao : centreCebu
    return route.fulfill({ json: { elements: [{ type: 'node', id: 200, lat: point.latitude, lon: point.longitude, tags: { tourism: 'attraction', name: `Repère OSM ${point.name}` } }] } })
  })
  await page.route('https://tile.openstreetmap.org/**', route => route.abort())
}

async function exploreStay(page: Page, centre: string) {
  await page.getByLabel('Ville ou étape à explorer').fill(centre)
  await page.getByRole('button', { name: 'Rechercher une destination' }).click()
  await page.getByRole('button', { name: 'Explorer autour' }).click()
}

test('séjour transactionnel : centre historique, changement et retour hors ligne avec envies et journée verrouillée', async ({ page, context }) => {
  await mockStayProviders(page)
  await openStayTrip(page, true)
  await exploreStay(page, centreCebu.name)
  await expect(page.getByText('Repère OSM Cebu synthétique', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '🔒 Journée verrouillée' })).toBeVisible()
  await page.getByLabel('Nombre de journées à préparer').selectOption('3')
  await page.getByRole('button', { name: 'Garder', exact: true }).click()
  await expect(page.locator('.stay-wishes')).toContainText('Repère OSM Cebu synthétique')
  await exploreStay(page, centrePanglao.name)
  await expect(page.getByRole('heading', { name: /Panglao synthétique.*centre choisi/ })).toBeVisible()
  await expect(page.locator('.stay-wishes')).toHaveCount(0)
  await expect(page.getByText('Repère OSM Cebu synthétique', { exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: 'Sauvegardes et hors connexion' }).click()
  await page.getByRole('button', { name: /Télécharger pour le hors connexion|Actualiser la copie hors connexion/ }).click()
  await expect(page.getByText('Application disponible hors connexion.', { exact: false })).toBeVisible({ timeout: 65_000 })
  await page.close()
  await context.setOffline(true)
  const fresh = await context.newPage()
  await fresh.goto('/#plan/alpha')
  await expect(fresh.getByRole('heading', { name: /Panglao synthétique.*centre choisi/ })).toBeVisible()
  await fresh.getByRole('button', { name: 'Ouvrir le centre enregistré Cebu synthétique' }).click()
  await expect(fresh.locator('.stay-wishes')).toContainText('Musée synthétique gardé')
  await expect(fresh.locator('.stay-wishes')).toContainText('Repère OSM Cebu synthétique')
  await expect(fresh.locator('.stay-day')).toContainText('Musée synthétique gardé')
  await expect(fresh.getByRole('button', { name: '🔒 Journée verrouillée' })).toBeVisible()
  await expect(fresh.getByLabel('Nombre de journées à préparer')).toHaveValue('1')
  await fresh.getByRole('button', { name: 'Retirer Musée synthétique gardé de mes envies' }).click()
  await expect(fresh.getByText(/Ce lieu appartient à une journée verrouillée/)).toBeVisible()
  await fresh.reload()
  await expect(fresh.getByRole('heading', { name: /Cebu synthétique.*centre choisi/ })).toBeVisible()
  await expect(fresh.getByLabel('Notes de préparation')).toHaveValue('notes alpha')
  expect(await fresh.evaluate(() => Object.keys(localStorage))).toEqual(['un-soir-la-bas-nominatim-last-request-v1'])
})

test('séjour transactionnel : une recherche différée ne remplace pas un centre ou une journée modifiés ailleurs', async ({ page, context }) => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await mockStayProviders(page, held)
  await openStayTrip(page, false, true)
  const rival = await context.newPage()
  await rival.goto('/#plan/alpha')
  await expect(rival.getByRole('heading', { name: /Cebu synthétique.*centre choisi/ })).toBeVisible()
  const requested = page.waitForRequest('https://overpass-api.de/api/interpreter')
  await exploreStay(page, centrePanglao.name)
  await requested
  try {
    await rival.getByRole('button', { name: 'Verrouiller cette journée' }).click()
    await expect(rival.getByRole('button', { name: '🔒 Journée verrouillée' })).toBeVisible()
    await rival.getByRole('button', { name: 'Ouvrir le centre enregistré Panglao synthétique' }).click()
    await expect(rival.getByRole('heading', { name: /Panglao synthétique.*centre choisi/ })).toBeVisible()
    await rival.getByRole('button', { name: 'Ouvrir le centre enregistré Cebu synthétique' }).click()
    await expect(rival.getByRole('heading', { name: /Cebu synthétique.*centre choisi/ })).toBeVisible()
  } finally { release() }
  await expect(page.getByRole('alert').filter({ hasText: 'Cette préparation a changé' })).toBeVisible()
  await expect(page.getByText('Repère OSM Panglao synthétique', { exact: true })).toHaveCount(0)
  const fresh = await context.newPage()
  await fresh.goto('/#plan/alpha')
  await expect(fresh.getByRole('heading', { name: /Cebu synthétique.*centre choisi/ })).toBeVisible()
  await expect(fresh.getByRole('button', { name: '🔒 Journée verrouillée' })).toBeVisible()
  await expect(fresh.locator('.stay-day')).toContainText('Musée synthétique gardé')
})

test('séjour transactionnel : une proposition ouverte ne défait pas un verrou concurrent déjà affiché', async ({ page, context }) => {
  await mockStayProviders(page, undefined, true)
  await openStayTrip(page, false, true)
  await exploreStay(page, centrePanglao.name)
  await expect(page.getByText(/HTTP 504.*Aucune liste affichée/)).toBeVisible()
  await expect(page.getByRole('heading', { name: /Cebu synthétique.*centre choisi/ })).toBeVisible()
  const rival = await context.newPage()
  await rival.goto('/#plan/alpha')
  await expect(rival.getByRole('button', { name: 'Verrouiller cette journée' })).toBeVisible()
  await page.getByRole('button', { name: 'Recomposer une proposition' }).click()
  await rival.getByRole('button', { name: 'Verrouiller cette journée' }).click()
  await expect(rival.getByRole('button', { name: '🔒 Journée verrouillée' })).toBeVisible()
  await expect(page.getByText(/organisation enregistrée a changé/)).toBeVisible()
  await page.getByRole('button', { name: 'Valider cette organisation' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Cette préparation a changé' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Valider cette organisation' })).toBeVisible()
  await page.getByRole('button', { name: 'Annuler', exact: true }).click()
  await expect(page.getByRole('button', { name: '🔒 Journée verrouillée' })).toBeVisible()
  await expect(page.locator('.stay-day')).toContainText('Musée synthétique gardé')
})

test('capacité portable familiale : une note au-delà du JSON garde le brouillon et la copie restaurable', async ({ page, context }) => {
  const source = JSON.parse(readFileSync(family, 'utf8')) as { data: FamilyState }
  const encode = () => Buffer.from(JSON.stringify(source, null, 2))
  // Target UTF-8 bytes, leaving room for the pair binding but not the new note.
  const target = 1_997_000
  for (let i = 0; i < 200 && encode().length < target; i++) {
    const place = { id: `custom-capacity-${i}`, stage: stages[0].id, kind: 'activity' as const,
      name: 'Halte synthétique', description: '', family: '', caution: '', source: '', verified: false, tags: [], duration: '', lat: 0, lon: 0 }
    source.data.custom.push(place)
    const remaining = Math.max(0, Math.floor((target - encode().length) / 3))
    place.description = '界'.repeat(Math.min(remaining, 2000))
    place.family = '界'.repeat(Math.min(Math.max(remaining - 2000, 0), 1000))
    place.caution = '界'.repeat(Math.min(Math.max(remaining - 3000, 0), 1000))
    if (remaining <= 4000) break
  }
  const historicalFamily = encode()
  expect(historicalFamily.length).toBeGreaterThan(1_996_500)
  expect(historicalFamily.length).toBeLessThan(1_997_200)
  await page.goto('/#philippines')
  await stage(page, archive, { name: 'old-family.json', mimeType: 'application/json', buffer: historicalFamily })
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  const note = (tab: Page) => tab.locator('#plan-2027-02-17 .fp-day-note textarea')
  await expect(note(page)).toBeVisible()
  const before = await todayDocument(page)
  const oversized = 'é'.repeat(2500)
  await note(page).fill(oversized)
  await note(page).blur()
  await expect(page.getByText('Notes non enregistrées', { exact: false })).toBeVisible()
  await expect(note(page)).toHaveValue(oversized)
  const fresh = await context.newPage()
  await fresh.goto('/#philippines')
  await expect(note(fresh)).toHaveValue('')
  expect((await todayDocument(fresh)).revision).toBe(before.revision)
  await note(page).fill('Une note courte est encore possible.')
  await note(page).blur()
  await expect(page.getByText('Notes enregistrées.', { exact: true })).toBeVisible()
  await fresh.reload()
  await expect(note(fresh)).toHaveValue('Une note courte est encore possible.')
  await fresh.goto('/#tools')
  await fresh.getByRole('button', { name: 'Préparer les deux sauvegardes' }).click()
  await expect(fresh.getByRole('button', { name: /Télécharger.*ZIP/ })).toBeEnabled()
  await expect(fresh.getByRole('button', { name: /Télécharger.*JSON/ })).toBeEnabled()
})

test('capacité ZIP du programme : refuse une note trop lourde sans perdre les photos ni la sauvegarde', async ({ page, browser, baseURL }, testInfo) => {
  const files = unzipSync(archive)
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'))
  const chapter = manifest.journal.drafts[0]
  const asset = chapter.media[0]
  const jpeg = files[asset.path]
  expect(asset.mime).toBe('image/jpeg')
  // Valid JPEG application segments enlarge a synthetic photo without changing its pixels.
  const padded = (size: number) => {
    const result = Buffer.alloc(size)
    result.set(jpeg.subarray(0, 2))
    let remaining = size - jpeg.length, offset = 2
    while (remaining > 0) {
      const segment = remaining > 65537 ? Math.min(65537, remaining - 4) : remaining
      result.set([0xff, 0xef], offset)
      result.writeUInt16BE(segment - 2, offset + 2)
      offset += segment
      remaining -= segment
    }
    result.set(jpeg.subarray(2), offset)
    return result
  }
  const limit = 25 * 1024 * 1024
  const originalMedia = manifest.media, originalBytes = manifest.bytes
  const makeZip = () => {
    manifest.media = originalMedia + chapter.media.length - 1
    manifest.bytes = chapter.media.slice(1).reduce((sum: number, photo: { bytes: number }) => sum + photo.bytes, originalBytes)
    files['manifest.json'] = Buffer.from(JSON.stringify(manifest, null, 2))
    return Buffer.from(zipSync(files, { level: 0 }))
  }
  const setPhoto = (index: number, size: number) => {
    const id = `test-padding-${index}`, path = `media/001-capacity/${id}.jpg`, bytes = padded(size)
    chapter.media[index] = { ...asset, id, path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
    files[path] = bytes
  }
  for (let i = 1; i <= 5; i++) setPhoto(i, 5 * 1024 * 1024 - 1)
  const headroom = 5000
  setPhoto(5, chapter.media[5].bytes - (makeZip().length - limit + headroom))
  const nearLimit = makeZip()
  expect(limit - nearLimit.length).toBeLessThan(headroom + 32)
  expect(limit - nearLimit.length).toBeGreaterThan(headroom - 32)
  await page.goto('/#plan/alpha')
  await stage(page, nearLimit)
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click({ timeout: 30000 })
  const note = (tab: Page) => tab.getByLabel('Notes de préparation')
  await expect(note(page)).toBeVisible()
  const revision = (tab: Page) => tab.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('unsoirlabas-workspace-v3')
      open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error)
    })
    try {
      return await new Promise<string>((resolve, reject) => {
        const read = db.transaction('documents').objectStore('documents').get('revision')
        read.onsuccess = () => resolve(read.result); read.onerror = () => reject(read.error)
      })
    } finally { db.close() }
  })
  const beforeRevision = await revision(page)
  const oversized = '界'.repeat(3000)
  await note(page).fill(oversized)
  await page.getByRole('button', { name: 'Enregistrer les notes' }).click()
  await expect(page.locator('.planner > [role=alert]')).toContainText(/sauvegarde portable/, { timeout: 5000 })
  await expect(note(page)).toHaveValue(oversized)
  expect(await revision(page)).toBe(beforeRevision)

  // A valid, smaller compressed legacy package can still expand beyond the
  // size of the destination's stored ZIP when replayed from its new authority.
  manifest.createdAt = new Date(Date.parse(manifest.createdAt) + 86_400_000).toISOString()
  manifest.upcoming.trips.find((trip: { id: string }) => trip.id === 'alpha').plan.notes = oversized
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest, null, 2))
  const compressed = Buffer.from(zipSync(files))
  expect(compressed.length).toBeLessThan(limit)
  expect(zipSync(files, { level: 0 }).length).toBeGreaterThan(limit)
  const incomingFamily = JSON.parse(readFileSync(family, 'utf8'))
  incomingFamily.exportedAt = new Date(Date.parse(incomingFamily.exportedAt) + 86_400_000).toISOString()
  await page.goto('/#tools')
  await stage(page, compressed, { name: 'new-family.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(incomingFamily)) })
  await expect(page.getByRole('alert')).toContainText(/25 Mo de la sauvegarde portable/, { timeout: 30000 })
  expect(await revision(page)).toBe(beforeRevision)
  await page.goto('/#plan/alpha')
  await expect(note(page)).not.toHaveValue(oversized)
  await note(page).fill('Petite note synthétique, encore portable.')
  await page.getByRole('button', { name: 'Enregistrer les notes' }).click()
  await expect(page.getByText('Notes enregistrées.', { exact: true })).toBeVisible()
  await page.goto('/#tools')
  await page.getByRole('button', { name: 'Préparer les deux sauvegardes' }).click()
  const paths = [testInfo.outputPath('portable.zip'), testInfo.outputPath('portable.json')]
  for (const [index, name] of [/Télécharger.*ZIP/, /Télécharger.*JSON/].entries()) {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name }).click()])
    await download.saveAs(paths[index])
  }
  const downloaded = readFileSync(paths[0])
  expect(downloaded.length).toBeLessThanOrEqual(limit)
  const output = unzipSync(downloaded)
  const restoredManifest = JSON.parse(Buffer.from(output['manifest.json']).toString('utf8'))
  expect(restoredManifest.journal.drafts[0].media.map((photo: { sha256: string }) => photo.sha256)).toEqual(chapter.media.map((photo: { sha256: string }) => photo.sha256))
  const freshContext = await browser.newContext({ baseURL })
  try {
    const fresh = await freshContext.newPage()
    await fresh.goto('/#plan/alpha')
    await stage(fresh, downloaded, paths[1])
    await fresh.getByRole('button', { name: 'Importer sur cet appareil' }).click({ timeout: 30000 })
    await expect(note(fresh)).toHaveValue('Petite note synthétique, encore portable.')
  } finally { await freshContext.close() }
})

async function proposal(page: Page, title: string) {
  await expect(page.getByRole('heading', { name: 'Des pistes, à vérifier.' })).toBeVisible()
  await page.getByLabel('Nom de la proposition').fill(title)
  await page.getByLabel('Lieu de la proposition').fill('Cebu')
  await page.getByLabel('URL de la source').fill('https://example.com/synthetique')
  await page.getByLabel('Vérifiée le').fill('2026-11-19')
}

async function assertPhotoBytes(page: Page) {
  const manifest = JSON.parse(Buffer.from(unzipSync(archive)['manifest.json']).toString('utf8'))
  const photo = page.locator('main img').first()
  await expect(photo).toBeVisible()
  const result = await photo.evaluate(async (img: HTMLImageElement) => {
    await img.decode()
    const digest = await crypto.subtle.digest('SHA-256', await (await fetch(img.currentSrc)).arrayBuffer())
    return { width: img.naturalWidth, hash: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('') }
  })
  expect(result.width).toBeGreaterThan(0)
  expect(result.hash).toBe(manifest.journal.drafts[0].media[0].sha256)
}

test('le vrai App vérifie puis importe, édite dans deux onglets et rouvre hors connexion', async ({ page, context, baseURL }) => {
  const errors: string[] = []
  context.on('weberror', error => errors.push(error.error().message))
  await page.goto('/#plan/alpha')
  await expect(page.getByRole('heading', { name: 'Importer mes voyages' })).toBeVisible()
  const incomplete = unzipSync(archive)
  delete incomplete['personal-journals.json']
  await stage(page, Buffer.from(zipSync(incomplete)))
  await expect(page.getByRole('alert')).toContainText(/archive|carnets/i)
  await expect(page.getByRole('button', { name: 'Importer sur cet appareil' })).toHaveCount(0)
  await stage(page)
  await expect(page.getByRole('status').filter({ hasText: '2 voyages' })).toBeVisible()
  const rival = await context.newPage()
  await rival.goto('/')
  await expect(rival.getByRole('heading', { name: 'Importer mes voyages' })).toBeVisible()
  await stage(rival)
  await expect(rival.getByRole('button', { name: 'Importer sur cet appareil' })).toBeEnabled()
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await expect(page.getByText('Le programme de votre voyage', { exact: true })).toBeVisible()
  await rival.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await expect(rival.getByRole('alert')).toContainText('déjà des données')

  await rival.goto(`${baseURL}/?reopen=1#plan/alpha`)
  await Promise.all([proposal(page, 'Proposition A'), proposal(rival, 'Proposition B')])
  await Promise.all([page, rival].map(tab => tab.getByRole('button', { name: 'Ajouter à mes propositions' }).click()))
  await expect(page.getByRole('heading', { name: 'Proposition A' })).toBeVisible()
  await expect(rival.getByRole('heading', { name: 'Proposition B' })).toBeVisible()
  const fresh = await context.newPage()
  await fresh.goto('/#plan/alpha')
  await expect(fresh.getByRole('heading', { name: 'Des pistes, à vérifier.' })).toBeVisible()
  await expect(fresh.getByRole('heading', { name: 'Proposition A' })).toBeVisible()
  await expect(fresh.getByRole('heading', { name: 'Proposition B' })).toBeVisible()
  await fresh.goto('/#journey/legacy-philippines-journal/principal')
  await expect(fresh.getByRole('heading', { name: 'Souvenir principal' })).toBeVisible()
  await assertPhotoBytes(fresh)
  await fresh.getByRole('link', { name: 'Sauvegardes et hors connexion' }).click()
  await fresh.getByRole('button', { name: /Télécharger pour le hors connexion|Actualiser la copie hors connexion/ }).click()
  await expect(fresh.getByText('Application disponible hors connexion.', { exact: false })).toBeVisible({ timeout: 65_000 })
  await Promise.all([page.close(), rival.close(), fresh.close()])
  await context.setOffline(true)
  const offline = await context.newPage()
  await offline.goto(`${baseURL}/#journey/legacy-philippines-journal/principal`)
  await expect(offline.getByRole('heading', { name: 'Souvenir principal' })).toBeVisible()
  await assertPhotoBytes(offline)
  expect(await offline.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toBe(`${baseURL}/offline-worker.js`)
  await offline.goto('/#plan/alpha')
  await offline.getByLabel('Notes de préparation').fill('Nouvelle note dans le carnet hors ligne')
  await offline.getByRole('button', { name: 'Enregistrer les notes' }).click()
  await expect(offline.getByText('Notes enregistrées.', { exact: true })).toBeVisible()
  await offline.close()
  const reopened = await context.newPage()
  await reopened.goto('/#plan/alpha')
  await expect(reopened.getByLabel('Notes de préparation')).toHaveValue('Nouvelle note dans le carnet hors ligne')
  expect(await reopened.evaluate(() => Object.keys(localStorage))).toEqual([])
  expect(errors).toEqual([])
})

test('le build n’ouvre aucun stockage sur une autre origine, même avec des paramètres', async ({ page }) => {
  await page.goto('http://127.0.0.1:16843/?transactional=1#tools')
  await expect(page.getByRole('alert')).toContainText('origine de destination')
  await expect(page.locator('input[type=file]')).toHaveCount(0)
  expect(await page.evaluate(async () => [Object.keys(localStorage), await indexedDB.databases()])).toEqual([[], []])
})

test('carnet historique : commit, conflit et export des deux représentations', async ({ page, context }) => {
  await holdFamilyWrites(page)
  await page.goto('/#historique')
  await stage(page)
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await page.getByRole('link', { name: 'Souvenir principal' }).click()
  await assertPhotoBytes(page)
  const rival = await context.newPage()
  await rival.goto('/#draft/principal')
  for (const tab of [page, rival]) await tab.getByRole('button', { name: 'Modifier cette journée' }).click()
  await page.getByLabel('Le titre de votre journée').fill('Souvenir repris sur cette copie')
  await rival.getByLabel('Le titre de votre journée').fill('Ancienne édition concurrente')
  for (const tab of [page, rival]) await tab.getByRole('button', { name: 'Prévisualiser' }).click()
  await page.evaluate(() => (window as unknown as { holdNextFamilyWrite: (mode: string) => void }).holdNextFamilyWrite('abort'))
  await page.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(page.getByTestId('creator').getByRole('alert')).toBeVisible()
  await expect(page.getByLabel('Le titre de votre journée')).toHaveValue('Souvenir repris sur cette copie')
  const fresh = await context.newPage()
  await fresh.goto('/#journey/legacy-philippines-journal/principal')
  await expect(fresh.getByRole('heading', { name: 'Souvenir principal' })).toBeVisible()
  await assertPhotoBytes(fresh)
  await page.evaluate(() => (window as unknown as { holdNextFamilyWrite: (mode: string) => void }).holdNextFamilyWrite('hold'))
  await page.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-family-write-held', 'true')
  await expect(page.getByRole('button', { name: 'Ajouter au voyage' })).toBeDisabled()
  await expect(page).not.toHaveURL(/#draft\/principal$/)
  await page.evaluate(() => (window as unknown as { releaseFamilyWrite: () => void }).releaseFamilyWrite())
  await expect(page.getByRole('heading', { name: 'Souvenir repris sur cette copie' })).toBeVisible()
  await assertPhotoBytes(page)
  await rival.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(rival.getByTestId('creator').getByRole('alert')).toContainText('a changé ou a été supprimée')
  await expect(rival.getByLabel('Le titre de votre journée')).toHaveValue('Ancienne édition concurrente')

  await page.getByRole('button', { name: 'Retour au carnet' }).click()
  await page.getByRole('link', { name: 'Écrire dans le carnet d’origine' }).click()
  await page.getByLabel('Le titre de votre journée').fill('Nouvelle journée historique')
  await page.getByLabel('Votre récit, à votre façon').fill('Un souvenir écrit ici, sans toucher à l’ancien navigateur.')
  await page.getByRole('button', { name: 'Prévisualiser' }).click()
  await page.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(page.getByRole('heading', { name: 'Nouvelle journée historique' })).toBeVisible()
  await fresh.reload()
  await expect(fresh.getByRole('heading', { name: 'Souvenir repris sur cette copie' })).toBeVisible()
  await assertPhotoBytes(fresh)
  await fresh.getByRole('link', { name: 'Sauvegardes et hors connexion' }).click()
  await fresh.getByRole('button', { name: 'Préparer les deux sauvegardes' }).click()
  const download = fresh.waitForEvent('download')
  await fresh.getByRole('button', { name: 'Télécharger les voyages et carnets (ZIP)' }).click()
  const files = unzipSync(readFileSync((await (await download).path())!))
  const decode = (name: string) => JSON.parse(Buffer.from(files[name]).toString('utf8'))
  const historical = decode('manifest.json').journal.drafts
  const journals = decode('personal-journals.json').journals
  const mirror = journals.find((item: { tripId: string }) => item.tripId === 'legacy-philippines-journal').chapters
  for (const records of [historical, mirror]) {
    expect(records.find((item: { id: string }) => item.id === 'principal').title).toBe('Souvenir repris sur cette copie')
    expect(records.some((item: { title: string }) => item.title === 'Nouvelle journée historique')).toBe(true)
    expect(records.some((item: { title: string }) => item.title === 'Ancienne édition concurrente')).toBe(false)
  }
  expect(journals.find((item: { tripId: string }) => item.tripId === 'alpha').chapters).toHaveLength(1)
  expect(await fresh.evaluate(() => Object.keys(localStorage))).toEqual([])
})

test('carnet historique : un miroir divergent reste intact après refus', async ({ page, context }) => {
  const files = unzipSync(archive)
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'))
  const journals = JSON.parse(Buffer.from(files['personal-journals.json']).toString('utf8'))
  const mirror = journals.journals.find((item: { tripId: string }) => item.tripId === 'legacy-philippines-journal').chapters
  mirror.find((item: { id: string }) => item.id === 'principal').title = 'Autre version historique conservée'
  const updated = Buffer.from(JSON.stringify(journals))
  manifest.personalJournals.bytes = updated.length
  manifest.personalJournals.sha256 = createHash('sha256').update(updated).digest('hex')
  files['personal-journals.json'] = updated
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest))
  await page.goto('/#draft/principal')
  await stage(page, Buffer.from(zipSync(files)))
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await page.getByRole('button', { name: 'Modifier cette journée' }).click()
  await page.getByLabel('Le titre de votre journée').fill('Ne doit écraser aucun original')
  await page.getByRole('button', { name: 'Prévisualiser' }).click()
  await page.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(page.getByTestId('creator').getByRole('alert')).toContainText('Les deux versions de cette journée d’origine diffèrent')
  await expect(page.getByLabel('Le titre de votre journée')).toHaveValue('Ne doit écraser aucun original')
  const readback = await context.newPage()
  await readback.goto('/#journey/legacy-philippines-journal/principal')
  await expect(readback.getByRole('heading', { name: 'Autre version historique conservée' })).toBeVisible()
  await expect(readback.getByRole('button', { name: 'Modifier cette journée' })).toHaveCount(0)
  await assertPhotoBytes(readback)
  await readback.goto('/#draft/principal')
  await expect(readback.getByRole('heading', { name: 'Souvenir principal' })).toBeVisible()
  await assertPhotoBytes(readback)
})

// Pin the archive boundary rather than counting unique blobs in IDB. Every
// synthetic reference is a distinct valid ZIP entry with the same known image.
function oneSidedArchive(capacity: 'photos' | 'chapters' | 'journals') {
  const files = unzipSync(archive)
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'))
  const personal = JSON.parse(Buffer.from(files['personal-journals.json']).toString('utf8'))
  const record = manifest.journal.drafts[0]
  const asset = record.media[0]
  const bytes = files[asset.path]
  const mirror = personal.journals.find((journal: { tripId: string }) => journal.tripId === 'legacy-philippines-journal')
  const previous = mirror.chapters[0].media[0]
  if (capacity === 'journals') {
    delete files[previous.path]
    personal.journals = personal.journals.filter((journal: { tripId: string }) => journal !== mirror)
    while (personal.journals.length < 12) personal.journals.push({ tripId: `voisin-${personal.journals.length}`, destination: 'Carnet voisin', departure: '', chapters: [] })
  } else {
    mirror.chapters[0] = { ...mirror.chapters[0], id: 'miroir-seul', title: 'Souvenir côté miroir' }
    if (capacity === 'chapters') while (mirror.chapters.length < 40) mirror.chapters.push({ ...record, id: `voisin-${mirror.chapters.length}`, media: [], coverId: '' })
  }
  if (capacity === 'photos') {
    function chapter(number: number, count: number) {
      const id = number === 0 ? record.id : `photo-voisin-${number}`
      const media = Array.from({ length: count }, (_, index) => {
        const path = `media/synthetic-${number}/${index}.${asset.path.split('.').at(-1)}`
        files[path] = bytes
        return { ...asset, id: `photo-${index}`, path }
      })
      return { ...record, id, title: number === 0 ? record.title : `Voisin des photos ${number}`, media, coverId: media[0].id }
    }
    delete files[asset.path]
    const personalRefs = personal.journals.flatMap((journal: { chapters: typeof manifest.journal.drafts }) => journal.chapters.flatMap((draft: typeof record) => draft.media)).length
    const records = [chapter(0, 11)]
    for (let left = 120 - personalRefs - 11; left > 0; left -= 12) records.push(chapter(records.length, Math.min(12, left)))
    manifest.journal.drafts = records
  }
  const allAssets = [
    ...manifest.journal.drafts.flatMap((draft: typeof record) => draft.media),
    ...personal.journals.flatMap((journal: { chapters: typeof manifest.journal.drafts }) => journal.chapters.flatMap((draft: typeof record) => draft.media)),
  ]
  manifest.records = manifest.journal.drafts.length
  manifest.media = allAssets.length
  manifest.bytes = allAssets.reduce((sum: number, entry: typeof asset) => sum + entry.bytes, 0)
  const payload = Buffer.from(JSON.stringify(personal))
  manifest.personalJournals.bytes = payload.length
  manifest.personalJournals.sha256 = createHash('sha256').update(payload).digest('hex')
  files['personal-journals.json'] = payload
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest))
  return Buffer.from(zipSync(files))
}

async function acceptChapter(page: Page) {
  await page.getByRole('button', { name: 'Prévisualiser' }).click()
  await page.getByRole('button', { name: 'Ajouter au voyage' }).click()
}

test('limite portable : une édition unilatérale ne duplique pas les photos et le refus reste restaurable', async ({ page, browser, baseURL }) => {
  await page.goto('/#draft/principal')
  await stage(page, oneSidedArchive('photos'))
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await expect(page.getByRole('heading', { name: 'Souvenir principal' })).toBeVisible()
  await page.getByRole('button', { name: 'Modifier cette journée' }).click()
  await page.getByLabel('Le titre de votre journée').fill('Titre modifié sans dupliquer les images')
  await acceptChapter(page)
  await expect(page).toHaveURL(/#draft\/principal$/)
  await page.getByRole('link', { name: 'Sauvegardes et hors connexion' }).click()
  await page.getByRole('button', { name: 'Préparer les deux sauvegardes' }).click()
  await expect(page.getByRole('button', { name: 'Télécharger les voyages et carnets (ZIP)' })).toBeVisible({ timeout: 3000 })
  await page.goto('/?fresh=portrait#draft/principal')
  await expect(page.getByRole('heading', { name: 'Titre modifié sans dupliquer les images' })).toBeVisible()
  await assertPhotoBytes(page)
  await page.getByRole('button', { name: 'Modifier cette journée' }).click()
  const editorUrl = page.url()
  const original = unzipSync(archive)
  const originalAsset = JSON.parse(Buffer.from(original['manifest.json']).toString('utf8')).journal.drafts[0].media[0]
  await page.getByLabel('Importer des photos').setInputFiles({ name: `photo-en-trop.${originalAsset.path.split('.').at(-1)}`, mimeType: originalAsset.mime, buffer: Buffer.from(original[originalAsset.path]) })
  await expect(page.getByTestId('media-item')).toHaveCount(12)
  await acceptChapter(page)
  await expect(page.getByTestId('creator').getByRole('alert')).toContainText(/sauvegarde portable/i, { timeout: 3000 })
  await expect(page).toHaveURL(editorUrl)
  await page.reload()
  await page.getByRole('button', { name: 'Reprendre le chapitre' }).click()
  await expect(page.getByTestId('media-item')).toHaveCount(12)

  await page.getByRole('link', { name: 'Sauvegardes et hors connexion' }).click()
  await page.getByRole('button', { name: 'Préparer les deux sauvegardes' }).click()
  // Lot 10 commits the text edit but creates a second representation: this
  // negative test must demonstrate that the real backup is still available.
  const downloads = []
  for (const label of ['Télécharger les voyages et carnets (ZIP)', 'Télécharger la préparation familiale (JSON)']) {
    const wait = page.waitForEvent('download')
    await page.getByRole('button', { name: label }).click()
    downloads.push(readFileSync((await (await wait).path())!))
  }
  const packed = unzipSync(downloads[0])
  const result = JSON.parse(Buffer.from(packed['manifest.json']).toString('utf8'))
  const journals = JSON.parse(Buffer.from(packed['personal-journals.json']).toString('utf8')).journals
  expect(result.media).toBe(120)
  expect(result.journal.drafts[0].media).toHaveLength(11)
  expect(journals.find((journal: { tripId: string }) => journal.tripId === 'legacy-philippines-journal').chapters.map((chapter: { id: string }) => chapter.id)).toEqual(['miroir-seul'])
  const restored = await browser.newContext({ baseURL })
  try {
    const fresh = await restored.newPage()
    await fresh.goto('/#draft/principal')
    await stage(fresh, downloads[0], { name: 'family.json', mimeType: 'application/json', buffer: downloads[1] })
    await fresh.getByRole('button', { name: 'Importer sur cet appareil' }).click()
    await expect(fresh.getByRole('heading', { name: 'Titre modifié sans dupliquer les images' })).toBeVisible()
    await assertPhotoBytes(fresh)
    await fresh.goto('/#draft/photo-voisin-1')
    await expect(fresh.getByRole('heading', { name: 'Voisin des photos 1' })).toBeVisible()
    await assertPhotoBytes(fresh)
    await fresh.goto('/#journey/legacy-philippines-journal/miroir-seul')
    await expect(fresh.getByRole('heading', { name: 'Souvenir côté miroir' })).toBeVisible()
    await assertPhotoBytes(fresh)
  } finally { await restored.close() }
})

for (const capacity of ['chapters', 'journals'] as const) test(`carnet unilatéral : édition au plafond ${capacity}, voisins intacts`, async ({ page }) => {
  await page.goto('/#draft/principal')
  await stage(page, oneSidedArchive(capacity))
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  if (capacity === 'chapters') {
    await page.goto('/#journey/legacy-philippines-journal/miroir-seul')
    await expect(page.getByRole('heading', { name: 'Souvenir côté miroir' })).toBeVisible()
  }
  await page.getByRole('button', { name: 'Modifier cette journée' }).click({ timeout: 3000 })
  await page.getByLabel('Le titre de votre journée').fill('Édition sans création de miroir')
  await acceptChapter(page)
  await expect(page).toHaveURL(capacity === 'chapters' ? /#journey\/legacy-philippines-journal\/miroir-seul$/ : /#draft\/principal$/, { timeout: 3000 })
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Édition sans création de miroir' })).toBeVisible({ timeout: 3000 })
  await assertPhotoBytes(page)
  await page.getByRole('link', { name: 'Sauvegardes et hors connexion' }).click()
  await page.getByRole('button', { name: 'Préparer les deux sauvegardes' }).click()
  const wait = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Télécharger les voyages et carnets (ZIP)' }).click()
  const packed = unzipSync(readFileSync((await (await wait).path())!))
  const historical = JSON.parse(Buffer.from(packed['manifest.json']).toString('utf8')).journal.drafts
  const journals = JSON.parse(Buffer.from(packed['personal-journals.json']).toString('utf8')).journals
  if (capacity === 'journals') {
    expect(historical[0].title).toBe('Édition sans création de miroir')
    expect(journals).toHaveLength(12)
    expect(journals.some((journal: { tripId: string }) => journal.tripId === 'legacy-philippines-journal')).toBe(false)
  } else {
    expect(historical[0].title).toBe('Souvenir principal')
    const mirror = journals.find((journal: { tripId: string }) => journal.tripId === 'legacy-philippines-journal').chapters
    expect(mirror).toHaveLength(40)
    expect(mirror[0].title).toBe('Édition sans création de miroir')
    expect(mirror.some((chapter: { id: string }) => chapter.id === 'principal')).toBe(false)
  }
})

test('sauvegarde portable : une note concurrente survit entre contrôle ZIP et commit du chapitre', async ({ page, context }) => {
  await page.addInitScript(() => {
    const read = Blob.prototype.arrayBuffer
    let pause = false
    let resume: (() => void) | undefined
    Object.assign(window, { holdArchiveRead: () => { pause = true }, resumeArchiveRead: () => resume?.() })
    Blob.prototype.arrayBuffer = async function () {
      if (pause && this.type.startsWith('image/')) {
        pause = false
        await new Promise<void>(resolve => { resume = resolve; document.body.dataset.archiveReading = 'held' })
      }
      return read.call(this)
    }
  })
  await page.goto('/#draft/principal')
  await stage(page, oneSidedArchive('chapters'))
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  const rival = await context.newPage()
  await rival.goto('/#plan/alpha')
  await expect(rival.getByLabel('Notes de préparation')).toBeVisible()

  await page.getByRole('button', { name: 'Modifier cette journée' }).click()
  await page.getByLabel('Le titre de votre journée').fill('Chapitre accepté après relecture')
  await page.getByRole('button', { name: 'Prévisualiser' }).click()
  await page.evaluate(() => (window as unknown as { holdArchiveRead: () => void }).holdArchiveRead())
  await page.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-archive-reading', 'held')
  await expect(page.getByRole('button', { name: 'Ajouter au voyage' })).toBeDisabled()
  await rival.getByLabel('Notes de préparation').fill('Note préservée pendant le contrôle du ZIP')
  await rival.getByRole('button', { name: 'Enregistrer les notes' }).click()
  await expect(rival.getByText('Notes enregistrées.', { exact: true })).toBeVisible()
  const fresh = await context.newPage()
  await fresh.goto('/#draft/principal')
  await expect(fresh.getByRole('heading', { name: 'Souvenir principal' })).toBeVisible()
  await page.evaluate(() => (window as unknown as { resumeArchiveRead: () => void }).resumeArchiveRead())
  await expect(page).toHaveURL(/#draft\/principal$/)
  await fresh.reload()
  await expect(fresh.getByRole('heading', { name: 'Chapitre accepté après relecture' })).toBeVisible()
  await assertPhotoBytes(fresh)
  await fresh.goto('/#plan/alpha')
  await expect(fresh.getByLabel('Notes de préparation')).toHaveValue('Note préservée pendant le contrôle du ZIP')
})

test('sauvegarde portable : dimensions et octets de la photo ajoutée par l’atelier restaurés', async ({ page, browser, baseURL }) => {
  await page.goto('/#draft/principal')
  await stage(page)
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await page.getByRole('button', { name: 'Modifier cette journée' }).click()
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 36; canvas.height = 57
    const draw = canvas.getContext('2d')!
    draw.fillStyle = '#225566'; draw.fillRect(0, 0, 36, 57)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await page.getByLabel('Importer des photos').setInputFiles({ name: 'portrait-synthetique.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await expect(page.getByTestId('media-item')).toHaveCount(2)
  await acceptChapter(page)
  await expect(page).toHaveURL(/#draft\/principal$/)
  async function persistedPhoto(tab: Page) {
    return tab.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('unsoirlabas-workspace-v3')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      try {
        const snapshot = await new Promise(resolve => {
          const tx = db.transaction('documents', 'readonly')
          const request = tx.objectStore('documents').get('plan')
          tx.oncomplete = () => resolve(request.result)
        }) as import('../../src/transactional-transfer').TransferDocument
        const saved = snapshot.trip.drafts.find(item => item.id === 'principal')!.media.find(item => item.name === 'portrait-synthetique.png')!
        const { width, height, name, id } = saved
        const blob = snapshot.media.get(saved.storageRef!)!
        const decoded = await createImageBitmap(blob)
        const pixels = [decoded.width, decoded.height]; decoded.close()
        const bytes = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())))
        return { width, height, name, id, pixels, bytes }
      } finally { db.close() }
    })
  }
  const written = await persistedPhoto(page)
  expect(written).toMatchObject({ width: 36, height: 57, pixels: [36, 57] })
  await page.getByRole('link', { name: 'Sauvegardes et hors connexion' }).click()
  await page.getByRole('button', { name: 'Préparer les deux sauvegardes' }).click()
  const files = []
  for (const label of ['Télécharger les voyages et carnets (ZIP)', 'Télécharger la préparation familiale (JSON)']) {
    const wait = page.waitForEvent('download')
    await page.getByRole('button', { name: label }).click()
    files.push(readFileSync((await (await wait).path())!))
  }
  const restored = await browser.newContext({ baseURL })
  try {
    const fresh = await restored.newPage()
    await fresh.goto('/#draft/principal')
    await stage(fresh, files[0], { name: 'family.json', mimeType: 'application/json', buffer: files[1] })
    await fresh.getByRole('button', { name: 'Importer sur cet appareil' }).click()
    await expect(fresh.getByRole('heading', { name: 'Souvenir principal' })).toBeVisible()
    expect(await persistedPhoto(fresh)).toEqual(written)
  } finally { await restored.close() }
})

test('lecture fraîche transactionnelle : partager une modification validée dans un autre onglet', async ({ page, context }) => {
  await interceptReaderEntry(page)
  await page.goto('/#draft/principal')
  await stage(page)
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  const rival = await context.newPage()
  await rival.goto('/#draft/principal')
  const rename = async (title: string) => {
    await rival.getByRole('button', { name: 'Modifier cette journée' }).click()
    await rival.getByLabel('Le titre de votre journée').fill(title)
    await rival.getByRole('button', { name: 'Prévisualiser' }).click()
    await rival.getByRole('button', { name: 'Ajouter au voyage' }).click()
    await expect(rival).toHaveURL(/#draft\/principal$/)
    await expect(rival.getByRole('heading', { name: title })).toBeVisible()
  }
  await rename('Titre validé dans l’autre onglet')
  // Initial page intentionally missed the notification and focus refresh.
  await expect(page.getByRole('heading', { name: 'Souvenir principal' })).toBeVisible()
  await page.getByRole('button', { name: 'Préparer le partage' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-reader-held', 'yes')
  const studio = page.getByTestId('share-studio')
  await expect(page.getByRole('status').filter({ hasText: 'Lecture de la dernière copie locale' })).toBeVisible({ timeout: 3500 })
  await expect(studio).toHaveCount(0)
  await page.evaluate(() => Reflect.get(window, 'releaseReaderEntry')())
  await expect(studio.getByLabel('Titre retouchable')).toHaveValue('Titre validé dans l’autre onglet')
  await rename('Deuxième titre validé ailleurs')
  await expect(studio.getByLabel('Titre retouchable')).toHaveValue('Titre validé dans l’autre onglet')
  await studio.getByRole('link', { name: 'Retour à cette journée' }).click()
  await expect(page.getByRole('heading', { name: 'Deuxième titre validé ailleurs' })).toBeVisible()
})

for (const [route, selector] of [['historique-share/principal', '[data-testid="share-studio"]'], ['motion/alpha', '.journey-heading']] as const) {
  test(`lecture fraîche transactionnelle : refus sans lecteur sur #${route}`, async ({ page, context, baseURL }) => {
    await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort())
    await interceptReaderEntry(page, 'fail')
    await page.goto('/#draft/principal')
    await stage(page)
    await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
    await expect(page.getByRole('heading', { name: 'Souvenir principal' })).toBeVisible()
    await page.evaluate(route => { location.hash = route }, route)
    await expect(page.locator('html')).toHaveAttribute('data-reader-failed', 'yes')
    await expect(page.getByRole('alert').filter({ hasText: 'Impossible de lire la dernière copie locale' })).toBeVisible({ timeout: 3500 })
    await expect(page.locator(selector)).toHaveCount(0)
    await page.evaluate(() => Reflect.get(window, 'releaseReaderEntry')())
    await page.getByRole('link', { name: 'Mes voyages', exact: true }).click()
    await expect(page.getByTestId('upcoming-trips')).toBeVisible()
    await page.evaluate(route => { location.hash = route }, route)
    await expect(page.locator(selector)).toBeVisible()
  })
}

async function interceptReaderEntry(page: Page, failure: 'hold' | 'fail' = 'hold') {
  await page.addInitScript(failure => {
    const observe = window.addEventListener
    window.addEventListener = function (...args: Parameters<typeof observe>) {
      if (args[0] !== 'focus') Reflect.apply(observe, this, args)
    }
    BroadcastChannel.prototype.addEventListener = () => {}
    const tx = IDBDatabase.prototype.transaction
    const oncomplete = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete')!
    const callbacks: Array<() => void> = []
    let enabled = true
    Object.assign(window, { releaseReaderEntry: () => { enabled = false; callbacks.splice(0).forEach(run => run()) } })
    IDBDatabase.prototype.transaction = function (...args) {
      const [stores, mode] = args
      const reader = /^#(?:(?:historique|journal)-share|motion)\//.test(location.hash)
      if (!enabled || !reader || this.name !== 'unsoirlabas-workspace-v3' || stores !== 'documents' || mode !== 'readonly') return tx.apply(this, args)
      if (failure === 'fail') {
        document.documentElement.dataset.readerFailed = 'yes'
        throw new DOMException('Lecture synthétique indisponible', 'InvalidStateError')
      }
      const transaction = tx.apply(this, args)
      Object.defineProperty(transaction, 'oncomplete', { set(callback) {
        oncomplete.set!.call(transaction, (event: Event) => {
          if (!enabled) { callback.call(transaction, event); return }
          document.documentElement.dataset.readerHeld = 'yes'
          callbacks.push(() => callback.call(transaction, event))
        })
      } })
      return transaction
    }
  }, failure)
}

test('partage transactionnel : aucune URL d’aperçu après départ pendant l’encodage', async ({ page }) => {
  await page.addInitScript(() => {
    const urls = new Set<string>()
    const create = URL.createObjectURL
    const revoke = URL.revokeObjectURL
    URL.createObjectURL = function (object) {
      const url = create.call(this, object)
      if (object instanceof Blob && object.type === 'image/png') urls.add(url)
      return url
    }
    URL.revokeObjectURL = function (url) { urls.delete(url); revoke.call(this, url) }
    const toBlob = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
      toBlob.call(this, blob => {
        Object.assign(window, { releasePreview: () => new Promise<number>(resolve => {
          callback(blob)
          requestAnimationFrame(() => resolve(urls.size))
        }) })
      }, ...args)
    }
  })
  await page.goto('/#draft/principal')
  await stage(page)
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await page.getByRole('button', { name: 'Préparer le partage' }).click()
  await page.waitForFunction(() => typeof Reflect.get(window, 'releasePreview') === 'function')
  await page.getByRole('link', { name: 'Retour à cette journée' }).click()
  await expect(page.getByRole('heading', { name: 'Souvenir principal' })).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'releasePreview')())).toBe(0)
})

test('partage transactionnel : carte locale relue, photo IDB et carnet inchangé', async ({ page, context }) => {
  // Observe the real canvas calls while continuing to draw the exported PNG.
  await page.addInitScript(() => {
    const texts: string[] = []
    const images: string[] = []
    const text = CanvasRenderingContext2D.prototype.fillText
    CanvasRenderingContext2D.prototype.fillText = function (value, x, y, maxWidth) {
      texts.push(value)
      return maxWidth === undefined ? text.call(this, value, x, y) : text.call(this, value, x, y, maxWidth)
    }
    const draw = CanvasRenderingContext2D.prototype.drawImage
    CanvasRenderingContext2D.prototype.drawImage = function (image, ...args: number[]) {
      if (image instanceof HTMLImageElement) images.push(image.src)
      Reflect.apply(draw, this, [image, ...args])
    }
    Object.assign(window, { shareAudit: { texts, images } })
  })
  await page.goto('/#draft/principal')
  await stage(page)
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await expect(page.getByRole('heading', { name: 'Souvenir principal' })).toBeVisible()
  const original = await page.locator('main article p').allTextContents()
  await page.getByRole('button', { name: 'Préparer le partage' }).click({ timeout: 3500 })
  const studio = page.getByTestId('share-studio')
  await expect(studio.getByLabel('Titre retouchable')).toHaveValue('Souvenir principal')
  await studio.getByRole('checkbox', { name: 'Inclure le lieu du voyage' }).uncheck()
  await studio.getByLabel('Texte à partager').fill('Carte synthétique relue, une image choisie.')
  await studio.getByRole('button', { name: 'Carte postale · 4:5' }).click()
  const download = studio.getByRole('button', { name: 'Télécharger la carte postale' })
  await expect(download).toBeDisabled()
  await studio.getByRole('checkbox', { name: /J’ai relu cet aperçu/ }).check()
  const preview = await studio.getByTestId('story-preview').locator('img').evaluate(async (image: HTMLImageElement) => {
    await image.decode()
    return { size: [image.naturalWidth, image.naturalHeight], bytes: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await (await fetch(image.src)).arrayBuffer()))) }
  })
  expect(preview.size).toEqual([1080, 1350])
  await page.evaluate(() => { const audit = (window as unknown as { shareAudit: { texts: string[]; images: string[] } }).shareAudit; audit.texts.length = audit.images.length = 0 })
  const wait = page.waitForEvent('download')
  await download.click()
  const bytes = readFileSync((await (await wait).path())!)
  expect(Array.from(createHash('sha256').update(bytes).digest())).toEqual(preview.bytes)
  const rendered = await page.evaluate(async () => {
    const { texts, images } = (window as unknown as { shareAudit: { texts: string[]; images: string[] } }).shareAudit
    return { texts, images, sha: await Promise.all(images.map(async src => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await (await fetch(src)).arrayBuffer()))).map(b => b.toString(16).padStart(2, '0')).join(''))) }
  })
  const asset = JSON.parse(Buffer.from(unzipSync(archive)['manifest.json']).toString('utf8')).journal.drafts[0].media[0]
  expect(rendered.images).toHaveLength(1)
  expect(rendered.images[0]).toMatch(/^blob:/)
  expect(rendered.sha).toEqual([asset.sha256])
  expect(rendered.texts.join(' ')).toContain('Carte synthétique relue')
  expect(rendered.texts.join(' ')).not.toContain('Philippines')
  await studio.getByRole('link', { name: 'Retour à cette journée' }).click()
  await expect(page).toHaveURL(/#draft\/principal$/)
  const fresh = await context.newPage()
  await fresh.goto('/#draft/principal')
  await expect(fresh.getByRole('heading', { name: 'Souvenir principal' })).toBeVisible()
  expect(await fresh.locator('main article p').allTextContents()).toEqual(original)
  expect(await fresh.evaluate(() => Object.keys(localStorage))).toEqual([])
})

test('film transactionnel : le programme et la photo IDB composent la vraie arrivée et la vidéo locale', async ({ page, context, baseURL }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort())
  const files = unzipSync(archive)
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'))
  const journals = JSON.parse(Buffer.from(files['personal-journals.json']).toString('utf8'))
  const trip = manifest.upcoming.trips.find((item: { id: string }) => item.id === 'alpha')
  const chapter = journals.journals.find((journal: { tripId: string }) => journal.tripId === 'alpha').chapters[0]
  trip.plan.stops = [
    { id: 'film-depart', place: 'Départ synthétique', point: { lat: 9, lon: 122 } },
    { id: 'film-arrivee', place: 'Arrivée synthétique', point: { lat: 10, lon: 123 }, transport: 'plane', chapterId: chapter.id },
  ]
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest))
  await page.goto('/#plan/alpha')
  await stage(page, Buffer.from(zipSync(files)))
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await expect(page.getByRole('heading', { name: 'Le programme de votre voyage' })).toBeVisible()
  await page.getByRole('button', { name: 'Voir le voyage animé' }).click({ timeout: 4000 })
  await page.getByRole('button', { name: 'Voir l’arrivée' }).click({ timeout: 20_000 })
  const arrival = page.getByTestId('journey-arrival')
  await expect(arrival.getByRole('heading')).toHaveText('Arrivée synthétique')
  const photo = await arrival.getByRole('img').evaluate(async (img: HTMLImageElement) => {
    await img.decode()
    const bytes = await (await fetch(img.currentSrc)).arrayBuffer()
    const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('')
    return { sha, width: img.naturalWidth, src: img.currentSrc }
  })
  expect(photo.src).toMatch(/^blob:/)
  expect(photo.sha).toBe(chapter.media[0].sha256)
  expect(photo.width).toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Créer mon film' }).click()
  await page.getByRole('button', { name: 'Créer la vidéo', exact: true }).click()
  const download = page.getByRole('link', { name: 'Télécharger le film' })
  await expect(download).toBeVisible({ timeout: 50_000 })
  const video = page.getByLabel('Aperçu du film exporté')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight])).toEqual([1280, 720])
  const wait = page.waitForEvent('download')
  await download.click()
  expect(readFileSync((await (await wait).path())!).byteLength).toBeGreaterThan(1000)
  await page.getByRole('button', { name: 'Voir l’arrivée' }).click({ timeout: 20_000 })
  await arrival.getByRole('link', { name: new RegExp(chapter.title) }).click()
  await expect(page.getByRole('heading', { name: chapter.title })).toBeVisible()
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([])
})

test('rituel transactionnel : trois photos, reprise après abort et acceptation publique', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-11-20T12:00:00Z'))
  await holdFamilyWrites(page)
  await page.goto('/#carnet')
  await stage(page)
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await page.getByRole('button', { name: 'Préparer un voyage' }).click()
  const editor = page.getByRole('dialog')
  await editor.getByLabel('Destination').fill('Escale du rituel')
  await editor.getByLabel('Date de départ').fill('2026-11-20')
  await editor.getByRole('button', { name: 'Ajouter au décompte' }).click()
  const card = page.getByTestId('upcoming-trip').filter({ hasText: 'Escale du rituel' })
  await card.getByRole('button', { name: 'Ouvrir le carnet' }).click()
  await page.getByRole('link', { name: 'Écrire un chapitre' }).click()
  await expect(page.getByRole('heading', { name: 'Le rituel du soir' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Raconter à voix haute' })).toHaveCount(0)
  const files = unzipSync(archive)
  const photo = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8')).journal.drafts[0].media[0]
  await page.getByLabel('Ajouter jusqu’à 3 photos').setInputFiles(Array.from({ length: 4 }, (_, i) => ({ name: `rituel-${i}.png`, mimeType: 'image/png', buffer: Buffer.from(files[photo.path]) })))
  await expect(page.getByTestId('ritual-photo')).toHaveCount(3)
  await page.getByRole('button', { name: 'Écrire quelques lignes' }).click()
  await page.getByLabel('Votre texte du soir').fill('Un texte sans lieu ajouté ni détail inventé.')
  await page.getByRole('button', { name: 'Relire la proposition' }).click()
  await page.getByLabel('Titre', { exact: true }).fill('Premier soir écrit')
  const editorUrl = page.url()
  const readback = await context.newPage()
  await readback.goto(editorUrl.replace('#trip-create/', '#trip/'))
  await expect(readback.getByRole('heading', { name: 'Escale du rituel' })).toBeVisible()
  await expect(readback.getByRole('link', { name: 'Premier soir écrit' })).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { holdNextFamilyWrite: (mode: string) => void }).holdNextFamilyWrite('abort'))
  await page.getByRole('button', { name: 'Accepter et enregistrer dans Escale du rituel' }).click()
  await expect(page.getByTestId('creator').getByRole('alert')).toBeVisible()
  await expect(page.getByLabel('Votre récit relu')).toHaveValue('Un texte sans lieu ajouté ni détail inventé.')
  await page.close()
  const recovered = await context.newPage()
  await recovered.goto(editorUrl)
  await recovered.getByRole('button', { name: 'Reprendre le chapitre' }).click()
  await expect(recovered.getByLabel('Votre récit, à votre façon')).toHaveValue('Un texte sans lieu ajouté ni détail inventé.')
  await expect(recovered.getByTestId('media-item')).toHaveCount(3)
  await recovered.getByRole('button', { name: 'Prévisualiser' }).click()
  await recovered.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(recovered.getByRole('heading', { name: 'Premier soir écrit' })).toBeVisible()
  await readback.reload()
  await readback.getByRole('link', { name: 'Premier soir écrit' }).click()
  await expect(readback.getByText('Un texte sans lieu ajouté ni détail inventé.', { exact: true })).toBeVisible()
  const images = readback.locator('main img')
  await expect(images).toHaveCount(3)
  // Real chapter gallery images are lazy. Visit each before requiring all three to decode.
  for (const image of await images.all()) await image.scrollIntoViewIfNeeded()
  await expect.poll(() => images.evaluateAll(nodes => nodes.filter(node => (node as HTMLImageElement).naturalWidth > 0).length)).toBe(3)
  const widths = await images.evaluateAll(async nodes => Promise.all(nodes.map(async node => {
    const image = node as HTMLImageElement
    await image.decode()
    return image.naturalWidth
  })))
  expect(widths).toHaveLength(3)
  expect(widths.every(width => width > 0)).toBe(true)
  expect(await readback.evaluate(() => Object.keys(localStorage))).toEqual([])
})

test('cycle de vie transactionnel : création, fin, reprise, renommage et retrait conservent le carnet', async ({ page, context }) => {
  const now = new Date('2026-11-20T12:00:00Z')
  await page.clock.setFixedTime(now)
  await holdFamilyWrites(page)
  await page.goto('/#carnet')
  await stage(page)
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  const library = page.getByTestId('upcoming-trips')
  const editor = page.getByRole('dialog')
  await expect(library.getByRole('button', { name: 'Préparer un voyage' })).toBeVisible({ timeout: 5_000 })
  await library.getByRole('button', { name: 'Préparer un voyage' }).click()
  await editor.getByLabel('Destination').fill('Escale du jour')
  await editor.getByLabel('Date de départ').fill('2026-11-20')
  await editor.getByRole('button', { name: 'Ajouter au décompte' }).click()
  await expect(editor).toHaveCount(0)
  const current = library.getByTestId('upcoming-trip').filter({ hasText: 'Escale du jour' })
  await current.getByRole('button', { name: 'Terminer le voyage' }).click()
  const past = library.getByTestId('past-trip').filter({ hasText: 'Escale du jour' })
  await expect(past).toBeVisible()
  await past.getByRole('button', { name: 'Reprendre Escale du jour' }).click()
  await expect(current).toBeVisible()

  const rival = await context.newPage()
  await rival.goto('/#plan/alpha')
  await rival.getByLabel('Notes de préparation').fill('Notes concurrentes conservées')
  await library.getByRole('button', { name: 'Modifier alpha', exact: true }).click()
  await editor.getByLabel('Destination').fill('Cebu renommée')
  await page.evaluate(() => (window as unknown as { holdNextFamilyWrite: (mode: string) => void }).holdNextFamilyWrite('abort'))
  await editor.getByRole('button', { name: 'Enregistrer les modifications' }).click()
  await expect(editor.getByRole('alert')).toBeVisible()
  await expect(editor.getByLabel('Destination')).toHaveValue('Cebu renommée')
  await page.evaluate(() => (window as unknown as { holdNextFamilyWrite: (mode: string) => void }).holdNextFamilyWrite('hold'))
  await editor.getByRole('button', { name: 'Enregistrer les modifications' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-family-write-held', 'true')
  await expect(editor).toBeVisible()
  await expect(editor.getByRole('button', { name: 'Enregistrer les modifications' })).toBeDisabled()
  await rival.getByRole('button', { name: 'Enregistrer les notes' }).click()
  await page.evaluate(() => (window as unknown as { releaseFamilyWrite: () => void }).releaseFamilyWrite())
  await expect(editor).toHaveCount(0)
  await expect(rival.getByText('Notes enregistrées.', { exact: true })).toBeVisible()

  const fresh = await context.newPage()
  await fresh.clock.setFixedTime(now)
  await fresh.goto('/#plan/alpha')
  await expect(fresh.getByRole('navigation', { name: 'Navigation du voyage' })).toContainText('Cebu renommée')
  await expect(fresh.getByLabel('Notes de préparation')).toHaveValue('Notes concurrentes conservées')
  await fresh.goto('/#trip/alpha')
  await expect(fresh.getByRole('heading', { name: 'Cebu renommée' })).toBeVisible()
  await fresh.getByRole('link', { name: 'Mes voyages', exact: true }).click()
  const remove = fresh.getByRole('button', { name: 'Retirer Cebu renommée' })
  fresh.once('dialog', prompt => prompt.dismiss())
  await remove.click()
  await expect(remove).toBeVisible()
  fresh.once('dialog', prompt => prompt.accept())
  await remove.click()
  await expect(remove).toHaveCount(0)
  const retained = fresh.getByTestId('past-trip').filter({ hasText: 'Cebu renommée' })
  await expect(retained.locator('img')).toHaveJSProperty('complete', true)
  expect(await retained.locator('img').evaluate(async (img: HTMLImageElement) => { await img.decode(); return img.naturalWidth })).toBeGreaterThan(0)
  await retained.getByRole('button', { name: 'Ouvrir le carnet' }).click()
  await expect(fresh.getByRole('heading', { name: 'Cebu renommée' })).toBeVisible()
  await fresh.goto('/#journey/legacy-philippines-journal/principal')
  await assertPhotoBytes(fresh)
  expect(await fresh.evaluate(() => Object.keys(localStorage))).toEqual([])
})

test('cycle de vie transactionnel : un retrait concurrent ne ferme pas les éditeurs ouverts', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-11-20T12:00:00Z'))
  await page.goto('/#carnet')
  await stage(page)
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  const stale = await context.newPage()
  await stale.goto('/#carnet')
  await stale.getByRole('button', { name: 'Modifier alpha', exact: true }).click()
  await stale.getByRole('dialog').getByLabel('Destination').fill('Nom concurrent non validé')
  await page.getByRole('button', { name: 'Modifier alpha', exact: true }).click()
  await page.getByRole('dialog').getByLabel('Destination').fill('Nom validé A')
  await page.getByRole('dialog').getByRole('button', { name: 'Enregistrer les modifications' }).click()
  await expect(page.getByRole('button', { name: 'Modifier Nom validé A' })).toBeVisible()
  await stale.getByRole('dialog').getByRole('button', { name: 'Enregistrer les modifications' }).click()
  await expect(stale.getByRole('dialog').getByRole('alert')).toContainText('changé dans un autre onglet')
  await expect(stale.getByRole('dialog').getByLabel('Destination')).toHaveValue('Nom concurrent non validé')
  await stale.getByRole('dialog').getByRole('button', { name: 'Annuler', exact: true }).click()
  await stale.goto('/#plan/alpha')
  await stale.getByLabel('Notes de préparation').fill('Brouillon de notes, retrait ailleurs')

  const writer = await context.newPage()
  await writer.goto('/#trip-create/alpha')
  const title = writer.getByLabel('Le titre de votre journée')
  await title.fill('Brouillon de chapitre, retrait ailleurs', { timeout: 5_000 })
  await writer.getByLabel('Votre récit, à votre façon').fill('Le texte écrit avant le retrait doit rester visible.')
  const editing = await context.newPage()
  await editing.goto('/#trip-create/alpha/alpha')
  const existing = editing.getByLabel('Le titre de votre journée')
  await existing.fill('Modification concurrente du chapitre existant', { timeout: 5_000 })
  await editing.getByRole('button', { name: 'Prévisualiser' }).click()
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Retirer Nom validé A' }).click()
  await expect(page.getByTestId('past-trip').getByRole('heading', { name: 'Nom validé A' })).toBeVisible()
  await expect(stale.getByRole('alert').filter({ hasText: 'Ce voyage a été retiré' })).toBeVisible()
  await expect(stale.getByLabel('Notes de préparation')).toHaveValue('Brouillon de notes, retrait ailleurs')
  await expect(title).toHaveValue('Brouillon de chapitre, retrait ailleurs')
  await writer.getByRole('button', { name: 'Prévisualiser' }).click()
  await writer.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(writer.getByRole('alert')).toContainText('Ce voyage a été retiré')
  await expect(title).toHaveValue('Brouillon de chapitre, retrait ailleurs')
  await expect(editing.getByRole('navigation', { name: 'Navigation du voyage' }).getByRole('link', { name: 'Programme', exact: true })).toHaveCount(0)
  await editing.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(editing.getByRole('alert')).toContainText('Ce voyage a été retiré')
  await expect(existing).toHaveValue('Modification concurrente du chapitre existant')

  const fresh = await context.newPage()
  await fresh.goto('/#plan/alpha')
  await expect(fresh.getByRole('heading', { name: 'Ce voyage est introuvable' })).toBeVisible()
  await fresh.goto('/#plan/beta')
  await expect(fresh.getByLabel('Notes de préparation')).toHaveValue('notes beta')
  await fresh.goto('/#trip/alpha')
  await expect(fresh.getByRole('heading', { name: 'Nom validé A' })).toBeVisible()
  await expect(fresh.getByRole('link', { name: 'Brouillon de chapitre, retrait ailleurs' })).toHaveCount(0)
  const entries = unzipSync(archive)
  const original = JSON.parse(Buffer.from(entries['personal-journals.json']).toString()).journals.find((journal: { tripId: string }) => journal.tripId === 'alpha').chapters[0]
  await fresh.goto('/#journey/alpha/alpha')
  await expect(fresh.getByRole('heading', { name: original.title })).toBeVisible()
  const imageHash = await fresh.locator('main img').first().evaluate(async (img: HTMLImageElement) => {
    await img.decode()
    const digest = await crypto.subtle.digest('SHA-256', await (await fetch(img.currentSrc)).arrayBuffer())
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  })
  expect(imageHash).toBe(original.media[0].sha256)
  await editing.close()
  await fresh.goto('/#trip-create/alpha/alpha')
  await fresh.getByRole('button', { name: 'Reprendre le chapitre' }).click()
  await expect(fresh.getByLabel('Le titre de votre journée')).toHaveValue('Modification concurrente du chapitre existant')
  // A newly opened orphan editor can deliberately accept the recovered text;
  // it edits the retained carnet without recreating the removed programme.
  await fresh.getByRole('button', { name: 'Prévisualiser' }).click()
  await fresh.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(fresh.getByRole('heading', { name: 'Modification concurrente du chapitre existant' })).toBeVisible()
  await fresh.goto('/#plan/alpha')
  await expect(fresh.getByRole('heading', { name: 'Ce voyage est introuvable' })).toBeVisible()
  expect(await fresh.evaluate(() => Object.keys(localStorage))).toEqual([])
})

const legacyURL = 'http://127.0.0.1:16844'
const normalWorkspaceURL = 'http://127.0.0.1:16845'
function historicalEntries() {
  const orig = unzipSync(archive)
  const json = (name: string) => JSON.parse(Buffer.from(orig[name]).toString('utf8'))
  const manifest = json('manifest.json')
  const familyData: FamilyState = {
    ...JSON.parse(readFileSync(family, 'utf8')).data,
    dayNotes: Object.fromEntries(Array.from({ length: 21 }, (_, index) => [new Date(Date.UTC(2027, 1, 17 + index)).toISOString().slice(0, 10), `Note historique synthétique J${index + 1}`])),
    transfers: Object.fromEntries(stages.map(({ id }) => [id, { ...emptyTransfer(), departure: `Quai synthétique ${id}`, status: 'partial' }])),
    choices: { pescadores: { status: 'booked', date: '2027-02-17', notes: 'Réservation de test', cost: '420', paid: '100', reference: 'RÉSERVATION-SYNTHÉTIQUE', priceType: 'confirmed', checked: '' } },
    alternatives: ['2027-03-07'],
    budget: 12345,
    expenses: [
      { id: 'flights', label: 'Billets synthétiques', cost: 2400, paid: 1400, confirmed: true },
      ...stages.map(({ id }) => ({ id: `transfer-${id}`, label: `Transfert ${id}`, cost: 120, paid: 50, confirmed: true })),
    ],
  }
  const portableChapters = (chapters: { media: { id: string; name: string; mime: string; path: string }[] }[]) => chapters.map(chapter => ({ ...chapter, media: chapter.media.map(photo => ({
    id: photo.id, name: photo.name, src: `data:${photo.mime};base64,${Buffer.from(orig[photo.path]).toString('base64')}`,
  })) }))
  const journals = json('personal-journals.json')
  const entries: Record<string, unknown> = {
    'philippines-trip': { version: 1, drafts: portableChapters(manifest.journal.drafts) },
    'un-soir-la-bas-upcoming-v1': manifest.upcoming.trips,
    'un-soir-la-bas-journals-v1': { version: 1, journals: journals.journals.map((item: { chapters: Parameters<typeof portableChapters>[0] }) => ({ ...item, chapters: portableChapters(item.chapters) })) },
    'unsoirlabas-family-planner-v1': familyData,
  }
  return { entries, familyData }
}

async function seedHistorical(legacy: Page, entries: Record<string, unknown>, origin = legacyURL) {
  await legacy.addInitScript(({ entries, origin }) => {
    if (location.origin !== origin || localStorage.getItem('philippines-trip') !== null) return
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, JSON.stringify(value))
  }, { entries, origin })
}

async function historicalExports(legacy: Page) {
  await legacy.goto(`${legacyURL}/#tools`)
  const exportedZip = legacy.waitForEvent('download')
  await legacy.getByRole('button', { name: 'Sauvegarder dans Drive' }).click()
  const oldArchive = readFileSync((await (await exportedZip).path())!)
  await legacy.goto(`${legacyURL}/#philippines`)
  const exportedFamily = legacy.waitForEvent('download')
  await legacy.getByRole('button', { name: 'Exporter', exact: true }).click()
  const oldFamily = readFileSync((await (await exportedFamily).path())!)
  return { oldArchive, oldFamily }
}

test('les vraies sauvegardes associées refusent les mélanges et restent lisibles dans les anciens lecteurs', async ({ page, context }) => {
  const normal = normalWorkspaceURL
  const source = await context.newPage()
  const { entries, familyData } = historicalEntries()
  await seedHistorical(source, entries, normal)
  const download = async (target: Page, name: string) => {
    const pending = target.waitForEvent('download')
    await target.getByRole('button', { name, exact: true }).click({ timeout: 2500 })
    return readFileSync((await (await pending).path())!)
  }
  const pair = async (afterCapture?: () => Promise<void>) => {
    await source.goto(`${normal}/#tools`)
    await source.getByRole('button', { name: 'Préparer un transfert (ZIP et JSON)' }).click({ timeout: 2500 })
    await expect(source.getByText(/Copie prise le .* Pour inclure des modifications enregistrées depuis/)).toBeVisible({ timeout: 2500 })
    await afterCapture?.()
    const zip = await download(source, 'Télécharger les voyages et carnets (ZIP)')
    const json = await download(source, 'Télécharger la préparation familiale (JSON)')
    return { zip, json }
  }
  const secondNote = 'Nouveau départ, saisi dans le carnet source'
  const first = await pair(async () => {
    const rival = await context.newPage()
    await rival.goto(`${normal}/#plan/alpha`)
    await rival.getByLabel('Notes de préparation').fill(secondNote)
    await expect.poll(() => rival.evaluate(() => localStorage.getItem('un-soir-la-bas-upcoming-v1'))).toContain(secondNote)
    await rival.close()
    await expect(source.getByText(/Copie prise le .* Pour inclure des modifications enregistrées depuis/)).toBeVisible()
  })
  expect(JSON.parse(first.json.toString()).data).toEqual(familyData)
  expect(first.zip.includes('SECRET-SYNTHETIQUE')).toBe(false)
  const second = await pair()
  expect(second.zip.equals(first.zip)).toBe(false)

  const old = await context.newPage()
  await seedHistorical(old, entries)
  const unbound = await historicalExports(old)
  const select = (zip: Buffer<ArrayBuffer>, json: Buffer) => stage(page, zip, { name: 'opaque.json', mimeType: 'application/json', buffer: json })
  const expectMismatch = () => expect(page.getByRole('alert')).toContainText('ne forment pas la même paire')
  await page.goto('/#plan/alpha')
  for (const [zip, json] of [[first.zip, second.json], [first.zip, unbound.oldFamily], [unbound.oldArchive, first.json]] as const) {
    await select(zip, json)
    await expectMismatch()
    await expect(page.getByRole('button', { name: 'Importer sur cet appareil' })).toHaveCount(0)
  }
  const modified = JSON.parse(first.json.toString())
  modified.data.budget++
  await select(first.zip, Buffer.from(JSON.stringify(modified)))
  await expectMismatch()
  await select(first.zip, first.json)
  await expect(page.getByText('Paire de fichiers vérifiée.', { exact: false })).toBeVisible()
  await expect(page.getByText(/ni leur origine, ni leur fraîcheur/)).toBeVisible()
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await expect(page.getByLabel('Notes de préparation')).toHaveValue('notes alpha')

  await page.goto('/#tools')
  await select(second.zip, first.json)
  await expectMismatch()
  await expect(page.getByRole('button', { name: 'Appliquer les changements de l’ancien carnet' })).toHaveCount(0)
  await select(unbound.oldArchive, unbound.oldFamily)
  await expect(page.getByRole('alert')).toContainText('Nouvelle paire vérifiable nécessaire')
  await select(second.zip, second.json)
  await expect(page.getByText(secondNote, { exact: true })).toBeVisible()
  await page.getByRole('checkbox', { name: /même ancien navigateur/ }).check()
  await page.getByRole('button', { name: 'Appliquer les changements de l’ancien carnet' }).click()
  await expect(page.getByText('Changements repris sur cet appareil.')).toBeVisible()
  await page.reload()
  await page.goto('/#plan/alpha')
  await expect(page.getByLabel('Notes de préparation')).toHaveValue(secondNote)
  await page.goto('/#draft/principal')
  await assertPhotoBytes(page)

  // The previous build sees its normal manifest and family data, not an
  // unknown archive version. Preview uses its actual non-mutating ZIP reader.
  await old.goto(`${legacyURL}/#tools`)
  await old.getByLabel('Choisir une sauvegarde ZIP').setInputFiles({ name: 'pair.zip', mimeType: 'application/zip', buffer: second.zip })
  await expect(old.getByRole('heading', { name: 'Restaurer ce carnet ?' })).toBeVisible()
  expect(await old.evaluate(() => JSON.parse(localStorage.getItem('un-soir-la-bas-upcoming-v1')!)[0].plan.notes)).toBe('notes alpha')
  await old.goto(`${legacyURL}/#philippines`)
  await old.getByRole('button', { name: 'Avant le départ' }).click()
  const originalFamily = await old.evaluate(() => localStorage.getItem('unsoirlabas-family-planner-v1'))
  await old.getByLabel('Importer un fichier de préparation').setInputFiles({ name: 'pair.json', mimeType: 'application/json', buffer: second.json })
  await expect(old.getByRole('dialog')).toContainText('Préparation', { ignoreCase: true })
  expect(await old.evaluate(() => localStorage.getItem('unsoirlabas-family-planner-v1'))).toBe(originalFamily)
})

test('les anciens lieux Loboc et Panglao restent importables et réconciliables', async ({ page, context }) => {
  const legacy = await context.newPage()
  await seedHistorical(legacy, historicalEntries().entries)
  const first = await historicalExports(legacy)
  const oldFamily = JSON.parse(first.oldFamily.toString())
  const oldPlace = { kind: 'activity', description: '', family: '', caution: '', source: '', verified: false, tags: [], duration: '', lat: 10, lon: 123 }
  oldFamily.data.custom = ['loboc', 'panglao'].map(stage => ({ ...oldPlace, id: `custom-${stage}`, stage, name: `Lieu historique synthétique ${stage}` }))
  const select = (archive: Buffer<ArrayBuffer>) => stage(page, archive, { name: 'historic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(oldFamily)) })
  await page.goto('/#carnet')
  await select(first.oldArchive)
  await expect(page.getByText(/Anciens fichiers non associés/)).toBeVisible({ timeout: 2500 })
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await expect(page.getByTestId('upcoming-trips').getByRole('heading', { level: 1 })).toBeVisible()
  const next = await historicalExports(legacy)
  oldFamily.exportedAt = JSON.parse(next.oldFamily.toString()).exportedAt
  oldFamily.data.custom[0].name = 'Lieu Loboc synthétique actualisé'
  await page.goto('/#tools')
  await select(next.oldArchive)
  await expect(page.getByText('Lieu Loboc synthétique actualisé', { exact: true })).toBeVisible()
  await page.getByRole('checkbox', { name: /même ancien navigateur/ }).check()
  await page.getByRole('button', { name: 'Appliquer les changements de l’ancien carnet' }).click()
  await expect(page.getByText('Changements repris sur cet appareil.')).toBeVisible()
  await page.getByRole('button', { name: 'Préparer les deux sauvegardes' }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Télécharger la préparation familiale (JSON)', exact: true }).click()
  const restored = JSON.parse(readFileSync((await (await download).path())!, 'utf8'))
  expect(restored.data.custom).toEqual(oldFamily.data.custom.map((place: typeof oldPlace) => ({ ...place, stage: 'bohol' })))
})

test('l’ancien build continue hors ligne puis en ligne, sans écrire dans la copie importée', async ({ page: receiver, context, request }, info) => {
  expect(await (await request.get(`${legacyURL}/deployment.json`)).json()).toEqual({ commitSha: '23eb079b83d44342cd2bf71b0997048905383d4e' })
  const { entries, familyData } = historicalEntries()
  const legacy = await context.newPage()
  await seedHistorical(legacy, entries)
  const { oldArchive, oldFamily } = await historicalExports(legacy)
  expect(JSON.parse(oldFamily.toString('utf8')).data).toEqual(familyData)
  await receiver.goto('/#plan/alpha')
  await stage(receiver, oldArchive, { name: 'old-family.json', mimeType: 'application/json', buffer: oldFamily })
  await receiver.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await expect(receiver.getByLabel('Notes de préparation')).toHaveValue('notes alpha')
  await legacy.goto(`${legacyURL}/#plan/alpha`)
  const readLegacy = () => legacy.evaluate(() => JSON.parse(localStorage.getItem('un-soir-la-bas-upcoming-v1')!))
  await expect(legacy.getByLabel('Notes de préparation')).toHaveValue('notes alpha')
  await context.setOffline(true)
  await legacy.getByLabel('Notes de préparation').fill('Modification hors ligne ancienne')
  await expect.poll(async () => (await readLegacy())[0].plan.notes).toBe('Modification hors ligne ancienne')
  await expect(receiver.getByLabel('Notes de préparation')).toHaveValue('notes alpha')
  await context.setOffline(false)
  await legacy.getByLabel('Notes de préparation').fill('Modification après reprise ancienne')
  await expect.poll(async () => (await readLegacy())[0].plan.notes).toBe('Modification après reprise ancienne')
  await receiver.reload()
  await expect(receiver.getByLabel('Notes de préparation')).toHaveValue('notes alpha')
  await receiver.goto('/#draft/principal')
  await assertPhotoBytes(receiver)
  // This route now opens the v3 editor, not the legacy writer. The later
  // offline/online source edits must still remain isolated from this copy.
  await receiver.getByRole('button', { name: 'Modifier cette journée' }).click()
  await expect(receiver.getByLabel('Le titre de votre journée')).toHaveValue('Souvenir principal')
  await receiver.goto('/#philippines')
  await expect(receiver.getByRole('heading', { name: 'Le planning du voyage.' })).toBeVisible()
  await expect(receiver.locator('.fp-day')).toHaveCount(21)
  for (const [date, text] of Object.entries(familyData.dayNotes)) {
    await expect(receiver.locator(`#plan-${date} textarea`)).toHaveValue(text)
  }
  await expect(receiver.locator('#plan-2027-03-07')).toContainText('Alternative retenue pour la journée')
  await receiver.getByRole('button', { name: 'Avant le départ' }).click()
  await expect(receiver.getByText(/SECRET-SYNTHETIQUE/).first()).toBeVisible()
  const sheets = receiver.locator('.fp-transfer-sheet')
  await expect(sheets).toHaveCount(5)
  for (const [i, { id }] of stages.entries()) {
    await sheets.nth(i).locator('summary').click()
    await expect(sheets.nth(i).getByText(`Quai synthétique ${id}`, { exact: true })).toBeVisible()
  }
  await receiver.getByRole('button', { name: 'Notre budget' }).click()
  await expect(receiver.locator('.fp-budget-metrics')).toContainText('12 345,00')
  await expect(receiver.locator('.fp-budget-metrics')).toContainText('3 420,00')
  await expect(receiver.locator('.fp-budget-metrics')).toContainText('1 750,00')
  await receiver.getByRole('button', { name: /Pescadores Suites/ }).click()
  await receiver.getByRole('dialog').locator('summary').filter({ hasText: /prix|tarif/i }).click()
  await expect(receiver.getByRole('dialog').getByLabel(/Référence/)).toHaveValue('RÉSERVATION-SYNTHÉTIQUE')
  await receiver.getByRole('button', { name: 'Fermer la fiche' }).click()
  await receiver.getByRole('link', { name: 'Sauvegardes et hors connexion' }).click()
  await receiver.getByRole('button', { name: 'Préparer les deux sauvegardes' }).click()
  const newZip = receiver.waitForEvent('download')
  await receiver.getByRole('button', { name: 'Télécharger les voyages et carnets (ZIP)' }).click()
  const newFiles = unzipSync(readFileSync((await (await newZip).path())!))
  expect(Object.values(newFiles).every(bytes => !Buffer.from(bytes).includes('SECRET-SYNTHETIQUE'))).toBeTruthy()
  expect(JSON.parse(Buffer.from(newFiles['manifest.json']).toString('utf8')).upcoming).toEqual(JSON.parse(Buffer.from(unzipSync(oldArchive)['manifest.json']).toString('utf8')).upcoming)
  const newFamily = receiver.waitForEvent('download')
  await receiver.getByRole('button', { name: 'Télécharger la préparation familiale (JSON)' }).click()
  const reexportedFamily = readFileSync((await (await newFamily).path())!)
  expect(JSON.parse(reexportedFamily.toString('utf8')).data).toEqual(familyData)
  expect(await receiver.evaluate(() => Object.keys(localStorage))).toEqual([])
  await receiver.screenshot({ path: info.outputPath('sauvegardes.png'), fullPage: true })
  await receiver.getByRole('button', { name: /Télécharger pour le hors connexion|Actualiser la copie hors connexion/ }).click()
  await expect(receiver.getByText('Application disponible hors connexion.', { exact: false })).toBeVisible({ timeout: 65_000 })
  const destinationOrigin = new URL(receiver.url()).origin
  await legacy.close()
  await receiver.close()
  await context.setOffline(true)
  const offline = await context.newPage()
  await offline.goto(`${destinationOrigin}/#philippines`)
  await expect(offline.locator('.fp-day')).toHaveCount(21)
  const first = offline.locator('#plan-2027-02-17 textarea')
  await expect(first).toHaveValue(familyData.dayNotes['2027-02-17'])
  await first.fill('Note familiale durable hors connexion')
  await first.blur()
  await expect(offline.getByText('Notes enregistrées.', { exact: true })).toBeVisible()
  await offline.close()
  const reopened = await context.newPage()
  await reopened.goto(`${destinationOrigin}/#philippines`)
  await expect(reopened.locator('#plan-2027-02-17 textarea')).toHaveValue('Note familiale durable hors connexion')
  await expect(reopened.locator('#plan-2027-03-09 textarea')).toHaveValue(familyData.dayNotes['2027-03-09'])
  expect(await reopened.evaluate(() => Object.keys(localStorage))).toEqual([])
})

test('réconciliation explicite : reprise hors ligne, aperçu non mutant, annulation, abort, rejeu et conflit', async ({ page, context }) => {
  const legacy = await context.newPage()
  await seedHistorical(legacy, historicalEntries().entries)
  const initial = await historicalExports(legacy)
  const select = (tab: Page, pair: typeof initial) => stage(tab, pair.oldArchive, { name: 'old-family.json', mimeType: 'application/json', buffer: pair.oldFamily })
  const merge = (tab: Page) => tab.getByRole('button', { name: 'Appliquer les changements de l’ancien carnet' })
  const notes = (tab: Page) => tab.getByLabel('Notes de préparation')
  const familyNote = (tab: Page) => tab.locator('#plan-2027-02-17 .fp-day-note textarea')
  const legacyPlans = () => legacy.evaluate(() => localStorage.getItem('un-soir-la-bas-upcoming-v1'))
  const oldStorage = () => legacy.evaluate(() => Object.fromEntries(Object.keys(localStorage).sort().map(key => [key, localStorage.getItem(key)])))
  await holdFamilyWrites(page)
  await page.goto('/#philippines')
  await select(page, initial)
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await expect(familyNote(page)).toHaveValue('Note historique synthétique J1')
  const rival = await context.newPage()
  await rival.goto('/#plan/alpha')
  await expect(notes(rival)).toHaveValue('notes alpha')
  await legacy.goto(`${legacyURL}/#plan/alpha`)
  await expect(notes(legacy)).toHaveValue('notes alpha')
  await context.setOffline(true)
  await notes(legacy).fill('Ancien voyage édité hors ligne')
  await expect.poll(legacyPlans).toContain('Ancien voyage édité hors ligne')
  await familyNote(page).fill('Nouvelle note familiale hors ligne')
  await familyNote(page).blur()
  await expect(page.getByText('Notes enregistrées.', { exact: true })).toBeVisible()
  await context.setOffline(false)
  const newer = await historicalExports(legacy)
  const oldBytes = await oldStorage()
  await page.goto('/#tools')
  await expect(page.getByRole('heading', { name: 'Reprendre des changements de l’ancien carnet' })).toBeVisible({ timeout: 2500 })
  await select(page, newer)
  await expect(merge(page)).toBeVisible()
  await expect(merge(page)).toBeDisabled()
  await expect(page.getByText('Voyages et carnets : ancienne copie', { exact: true })).toBeVisible()
  await expect(page.getByText('Préparation familiale : nouvelle copie conservée', { exact: true })).toBeVisible()
  const changes = page.getByRole('group', { name: 'Valeurs à remplacer' })
  await expect(changes.getByText('notes alpha', { exact: true })).toBeVisible({ timeout: 2500 })
  await expect(changes.getByText('Ancien voyage édité hors ligne', { exact: true })).toBeVisible()
  await expect(notes(rival)).toHaveValue('notes alpha')
  await page.getByRole('button', { name: 'Annuler cet aperçu' }).click()
  await expect(merge(page)).toHaveCount(0)
  await select(page, newer)
  const confirm = () => page.getByRole('checkbox', { name: /même ancien navigateur/ }).check()
  await confirm()
  await page.evaluate(() => (window as unknown as { holdNextFamilyWrite: (mode: string) => void }).holdNextFamilyWrite('abort'))
  await merge(page).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(notes(rival)).toHaveValue('notes alpha')
  await expect(page.getByRole('button', { name: 'Préparer la copie d’avant cette reprise' })).toHaveCount(0)
  await expect(page.getByText('Changements repris sur cet appareil.')).toHaveCount(0)
  await select(page, newer)
  await confirm()
  await page.evaluate(() => (window as unknown as { holdNextFamilyWrite: (mode: string) => void }).holdNextFamilyWrite('hold'))
  await merge(page).click()
  await expect(page.locator('body')).toHaveAttribute('data-family-write-held', 'true')
  await expect(merge(page)).toBeDisabled()
  await expect(page.getByText('Changements repris sur cet appareil.')).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { releaseFamilyWrite: () => void }).releaseFamilyWrite())
  await expect(page.getByText('Changements repris sur cet appareil.')).toBeVisible()
  expect(await oldStorage()).toEqual(oldBytes)
  await page.getByRole('button', { name: 'Préparer la copie d’avant cette reprise' }).click()
  const beforeZip = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Télécharger les voyages et carnets (ZIP)', exact: true }).click()
  const beforeFiles = unzipSync(readFileSync((await (await beforeZip).path())!))
  const beforeManifest = JSON.parse(Buffer.from(beforeFiles['manifest.json']).toString('utf8'))
  expect(beforeManifest.upcoming.trips[0].plan.notes).toBe('notes alpha')
  const beforeFamily = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Télécharger la préparation familiale (JSON)', exact: true }).click()
  expect(JSON.parse(readFileSync((await (await beforeFamily).path())!, 'utf8')).data.dayNotes['2027-02-17']).toBe('Nouvelle note familiale hors ligne')
  const fresh = await context.newPage()
  await fresh.goto('/#plan/alpha')
  await expect(notes(fresh)).toHaveValue('Ancien voyage édité hors ligne')
  await fresh.goto('/#philippines')
  await expect(familyNote(fresh)).toHaveValue('Nouvelle note familiale hors ligne')
  await fresh.goto('/#draft/principal')
  await assertPhotoBytes(fresh)

  await select(page, newer)
  await expect(page.getByRole('alert')).toContainText('plus récentes')
  await select(page, await historicalExports(legacy))
  await expect(page.getByRole('alert')).toContainText('Aucun changement de l’ancien carnet')
  await expect(merge(page)).toHaveCount(0)

  // The old app can recreate the original values and put a newer timestamp on
  // that old state. Newer metadata alone must not silently replace anything.
  await legacy.goto(`${legacyURL}/#plan/alpha`)
  await notes(legacy).fill('notes alpha')
  await expect.poll(legacyPlans).toContain('notes alpha')
  await select(page, await historicalExports(legacy))
  await expect(changes.getByText('Ancien voyage édité hors ligne', { exact: true })).toBeVisible()
  await expect(changes.getByText('notes alpha', { exact: true })).toBeVisible()
  await expect(merge(page)).toBeDisabled()
  await expect(notes(rival)).toHaveValue('Ancien voyage édité hors ligne')
  await confirm()
  await merge(page).click()
  await expect(page.getByText('Changements repris sur cet appareil.')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Préparer la copie antérieure n°2' })).toBeVisible()
  await page.getByRole('button', { name: 'Préparer la copie d’avant cette reprise' }).click()
  const priorZip = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Télécharger les voyages et carnets (ZIP)', exact: true }).click()
  const priorFiles = unzipSync(readFileSync((await (await priorZip).path())!))
  expect(JSON.parse(Buffer.from(priorFiles['manifest.json']).toString('utf8')).upcoming.trips[0].plan.notes).toBe('Ancien voyage édité hors ligne')

  await legacy.goto(`${legacyURL}/#plan/alpha`)
  await notes(legacy).fill('Proposition de reprise concurrente')
  await expect.poll(legacyPlans).toContain('Proposition de reprise concurrente')
  const next = await historicalExports(legacy)
  await select(page, { ...next, oldFamily: initial.oldFamily })
  await expect(page.getByRole('alert')).toContainText('plus récentes')
  const shortenedZip = unzipSync(next.oldArchive)
  const shortenedManifest = JSON.parse(Buffer.from(shortenedZip['manifest.json']).toString('utf8'))
  shortenedManifest.upcoming.trips.pop()
  shortenedZip['manifest.json'] = Buffer.from(JSON.stringify(shortenedManifest))
  await select(page, { ...next, oldArchive: Buffer.from(zipSync(shortenedZip)) })
  await expect(page.getByRole('alert')).toContainText('Aucun retrait n’est appliqué ici')
  const refused = page.getByRole('region', { name: 'Comparaison sans reprise' })
  await expect(refused).toContainText('Voyages et carnets')
  await expect(refused).toContainText('notes beta')
  await expect(refused.getByRole('button')).toHaveCount(0)
  const truncatedFamily = JSON.parse(next.oldFamily.toString('utf8'))
  delete truncatedFamily.data.flights
  await select(page, { ...next, oldFamily: Buffer.from(JSON.stringify(truncatedFamily)) })
  // Same section changed locally; not even a valid-looking, shortened file
  // may replace it as part of an otherwise clean travel update.
  await expect(page.getByRole('alert')).toContainText('Préparation familiale a changé dans les deux copies')
  await expect(refused).toContainText('Nouvelle note familiale hors ligne')
  await expect(refused.getByText('notes beta', { exact: true })).toHaveCount(0)
  await expect(merge(page)).toHaveCount(0)
  const destinationState = async () => (await context.storageState({ indexedDB: true })).origins.find(row => row.origin === new URL(page.url()).origin)
  const beforeMixedRefusal = await destinationState()
  expect(beforeMixedRefusal).toBeDefined()
  expect(JSON.stringify(beforeMixedRefusal)).toContain('unsoirlabas-workspace-v3')
  await select(page, { oldArchive: Buffer.from(zipSync(shortenedZip)), oldFamily: Buffer.from(JSON.stringify(truncatedFamily)) })
  await expect(refused.getByRole('alert')).toContainText('Préparation familiale a changé dans les deux copies')
  await expect(refused.getByRole('alert')).toContainText('Aucun retrait n’est appliqué ici')
  await expect(refused).toContainText('notes beta')
  await expect(refused.getByText('Nouvelle note familiale hors ligne', { exact: true })).toBeVisible()
  await expect(refused.getByRole('button')).toHaveCount(0)
  expect(await destinationState()).toEqual(beforeMixedRefusal)
  await select(page, next)
  await expect(refused).toHaveCount(0)
  await confirm()
  await notes(rival).fill('Note locale après l’aperçu')
  await rival.getByRole('button', { name: 'Enregistrer les notes' }).click()
  await expect(rival.getByText('Notes enregistrées.', { exact: true })).toBeVisible()
  await merge(page).click()
  await expect(page.getByRole('alert')).toContainText('depuis l’aperçu')
  await select(page, next)
  await expect(page.getByRole('alert')).toContainText('Voyages et carnets ont changé dans les deux copies')
  await expect(refused.getByText('Note locale après l’aperçu', { exact: true })).toBeVisible()
  await expect(refused.getByText('Proposition de reprise concurrente', { exact: true })).toBeVisible()
  await expect(refused.getByRole('button')).toHaveCount(0)
  await expect(merge(page)).toHaveCount(0)
  await select(page, { ...next, oldFamily: Buffer.from(JSON.stringify(truncatedFamily)) })
  await expect(refused.getByRole('alert')).toContainText('Voyages et carnets ont changé dans les deux copies')
  await expect(refused.getByRole('alert')).toContainText('Préparation familiale a changé dans les deux copies')
  await expect(refused.getByText('Note locale après l’aperçu', { exact: true })).toBeVisible()
  await expect(refused.getByText('Nouvelle note familiale hors ligne', { exact: true })).toBeVisible()
  await expect(merge(page)).toHaveCount(0)

  const largeZip = unzipSync(next.oldArchive)
  const largeManifest = JSON.parse(Buffer.from(largeZip['manifest.json']).toString('utf8'))
  largeManifest.upcoming.trips.push({ id: 'grand-synthetique', destination: 'Très grand programme synthétique', departure: '2027-04-15',
    plan: { ideas: [], notes: '', stops: Array.from({ length: 8 }, (_, i) => ({ id: `synthetique-${i}`, place: `Étape ${i}`, notes: 'x'.repeat(1900) })) } })
  largeZip['manifest.json'] = Buffer.from(JSON.stringify(largeManifest))
  await select(page, { ...next, oldArchive: Buffer.from(zipSync(largeZip)) })
  await expect(refused.getByRole('alert')).toContainText('Voyages et carnets ont changé dans les deux copies')
  await expect(refused).toContainText('trop nombreuses ou trop longues')
  await expect(refused.getByRole('list')).toHaveCount(0)
  await expect(merge(page)).toHaveCount(0)
  await select(page, initial)
  await expect(page.getByRole('alert')).toContainText('plus récentes')
  await expect(refused).toHaveCount(0)
  await fresh.goto('/#plan/alpha')
  await expect(notes(fresh)).toHaveValue('Note locale après l’aperçu')
  expect(await legacyPlans()).toContain('Proposition de reprise concurrente')
})

test('une préimage v3 valide mais hors capacité d’export interdit la reprise', async ({ page, context }) => {
  const legacy = await context.newPage()
  await seedHistorical(legacy, historicalEntries().entries)
  const initial = await historicalExports(legacy)
  const select = (pair: typeof initial) => stage(page, pair.oldArchive, { name: 'old-family.json', mimeType: 'application/json', buffer: pair.oldFamily })
  await page.goto('/#carnet')
  await select(initial)
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await expect(page.getByTestId('upcoming-trips').getByRole('heading', { level: 1 })).toBeVisible()
  // Build a valid destination-only journal with 132 real photo references.
  // Keep the blob small: the archive reference limit, not quota or decoding,
  // is the failure under test. No write is made to the historical origin.
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('unsoirlabas-workspace-v3')
      open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error)
    })
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('documents', 'readwrite')
        const table = tx.objectStore('documents')
        const read = table.get('plan')
        read.onsuccess = () => {
          const doc = read.result
          const photo = doc.trip.drafts[0].media[0]
          doc.journals.journals.push({ tripId: 'carnet-large-synthetique', destination: 'Carnet large synthétique', departure: '', chapters: Array.from({ length: 11 }, (_, i) => ({
            id: `large-${i}`, title: `Chapitre de test ${i}`, memories: '', tone: '', story: '', status: 'draft', coverId: 'test-0',
            media: Array.from({ length: 12 }, (_, j) => ({ ...photo, id: `test-${j}` })),
          })) })
          table.put(doc, 'plan')
        }
        tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error)
      })
    } finally { db.close() }
  })
  await page.reload()
  await expect(page.getByTestId('past-trip').getByRole('heading', { name: 'Carnet large synthétique' })).toBeVisible()
  await legacy.goto(`${legacyURL}/#philippines`)
  const note = legacy.locator('#plan-2027-02-17 .fp-day-note textarea')
  await note.fill('Note familiale à ne pas reprendre faute d’export')
  await note.blur()
  await expect.poll(() => legacy.evaluate(() => localStorage.getItem('unsoirlabas-family-planner-v1'))).toContain('Note familiale à ne pas reprendre faute d’export')
  await page.goto('/#tools')
  await select(await historicalExports(legacy))
  await expect(page.getByRole('alert')).toContainText('La copie actuelle ne peut pas être sauvegardée intégralement', { timeout: 3500 })
  await expect(page.getByRole('button', { name: 'Appliquer les changements de l’ancien carnet' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Préparer la copie d’avant cette reprise' })).toHaveCount(0)
  await page.goto('/#philippines')
  await expect(page.locator('#plan-2027-02-17 .fp-day-note textarea')).toHaveValue('Note historique synthétique J1')
})

// Deliberately perturb the browser transaction, not the App's store or UI.
async function holdFamilyWrites(page: Page) {
  await page.addInitScript(() => {
    let mode: 'hold' | 'abort' | undefined
    let release = false
    Object.assign(window, {
      holdNextFamilyWrite: (value: typeof mode) => { mode = value; release = false },
      releaseFamilyWrite: () => { release = true },
    })
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (input, key) {
      const request = put.call(this, input, key)
      if (!mode || this.transaction.db.name !== 'unsoirlabas-workspace-v3' || this.name !== 'documents' || key !== 'plan') return request
      const current = mode
      mode = undefined
      request.addEventListener('success', () => {
        if (current === 'abort') { this.transaction.abort(); return }
        document.body.dataset.familyWriteHeld = 'true'
        const deadline = performance.now() + 12000
        const keep = () => {
          if (performance.now() > deadline) this.transaction.abort()
          else if (!release) this.get(key).onsuccess = keep
        }
        keep()
      })
      return request
    }
  })
}

test('vraie préparation : commit attendu, transfert et note concurrents, abort et conflit conservent le brouillon', async ({ page, context }) => {
  await context.addInitScript(() => {
    const historical = new Set(['unsoirlabas-family-planner-v1', 'un-soir-la-bas-upcoming-v1', 'un-soir-la-bas-journals-v1', 'philippines-trip'])
    for (const name of ['getItem', 'setItem', 'removeItem'] as const) {
      const access = Storage.prototype[name]
      Object.defineProperty(Storage.prototype, name, { value: function (this: Storage, key: string, value?: string) {
        if (historical.has(key)) {
          document.documentElement.dataset.historicalStorageAccess = name + ':' + key
          throw new Error('Legacy storage is not the authority here')
        }
        return (access as (key: string, value?: string) => string | null | void).call(this, key, value)
      } })
    }
  })
  await holdFamilyWrites(page)
  await page.goto('/#philippines')
  await stage(page)
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await expect(page.locator('.fp-day')).toHaveCount(21)
  const rival = await context.newPage()
  await rival.goto('/#philippines')
  const firstNote = (target: Page) => target.locator('#plan-2027-02-17 .fp-day-note textarea')
  await expect(firstNote(rival)).toBeVisible()
  const transfer = (target: Page) => target.locator('#plan-2027-03-07 .fp-transfer-sheet')
  const departure = (target: Page) => transfer(target).getByLabel('Port de départ, opérateur et traversée')
  async function edit(target: Page) {
    await transfer(target).locator('summary').click()
    await transfer(target).getByRole('button', { name: 'Modifier le transfert' }).click()
  }
  await edit(page)
  await departure(page).fill('Quai enregistré atomiquement')
  await transfer(page).getByLabel('Prix total du transfert pour quatre (€)').fill('90')
  await page.evaluate(() => (window as unknown as { holdNextFamilyWrite: (mode: string) => void }).holdNextFamilyWrite('hold'))
  await transfer(page).getByRole('button', { name: 'Enregistrer le transfert' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-family-write-held', 'true')
  await expect(transfer(page).getByRole('button', { name: 'Enregistrer le transfert' })).toBeDisabled()
  await expect(page.getByText('Enregistré sur cet appareil.', { exact: true })).toHaveCount(0)
  await firstNote(rival).fill('Nouvelle note en parallèle')
  await firstNote(rival).blur()
  await expect(firstNote(rival)).toHaveAttribute('readonly', '')
  await page.evaluate(() => (window as unknown as { releaseFamilyWrite: () => void }).releaseFamilyWrite())
  await expect(transfer(page)).toContainText('Quai enregistré atomiquement')
  await expect(rival.getByText('Notes enregistrées.', { exact: true })).toBeVisible()
  const fresh = await context.newPage()
  await fresh.goto('/#philippines')
  await expect(firstNote(fresh)).toHaveValue('Nouvelle note en parallèle')
  const date = '#plan-2027-03-07'
  await expect(transfer(fresh)).toHaveCount(1)
  await transfer(fresh).locator('summary').click()
  await expect(transfer(fresh)).toContainText('Quai enregistré atomiquement')
  await expect(transfer(fresh)).toContainText('90,00')

  await page.reload()
  await edit(page)
  await departure(page).fill('Brouillon non commis')
  await page.evaluate(() => (window as unknown as { holdNextFamilyWrite: (mode: string) => void }).holdNextFamilyWrite('abort'))
  await transfer(page).getByRole('button', { name: 'Enregistrer le transfert' }).click()
  await expect(transfer(page).getByRole('alert')).toContainText('n’a pas été enregistrée')
  await expect(departure(page)).toHaveValue('Brouillon non commis')
  await expect(page.getByText('Enregistré sur cet appareil.', { exact: true })).toHaveCount(0)
  await fresh.reload()
  await transfer(fresh).locator('summary').click()
  await expect(transfer(fresh)).toContainText('Quai enregistré atomiquement')

  await edit(rival)
  await departure(rival).fill('Valeur de l’autre onglet')
  await transfer(rival).getByRole('button', { name: 'Enregistrer le transfert' }).click()
  await expect(transfer(rival)).toContainText('Valeur de l’autre onglet')
  // Observe a separate field from the refresh before submitting the stale form.
  await rival.locator(date).getByRole('button', { name: 'Utiliser cette alternative' }).click()
  await expect(page.locator(date).getByText('Alternative retenue pour la journée')).toBeVisible()
  await transfer(page).getByRole('button', { name: 'Enregistrer le transfert' }).click()
  await expect(page.locator('.fp-notice')).toContainText('a changé dans un autre onglet')
  await expect(departure(page)).toHaveValue('Brouillon non commis')
  await fresh.reload()
  await transfer(fresh).locator('summary').click()
  await expect(transfer(fresh)).toContainText('Valeur de l’autre onglet')
  await expect(firstNote(fresh)).toHaveValue('Nouvelle note en parallèle')
  await Promise.all([rival, fresh].map(tab => tab.getByRole('button', { name: 'Notre carnet ↗' }).click()))
  for (const tab of [rival, fresh]) await expect(tab.getByRole('heading', { name: 'Philippines · notre voyage' })).toBeVisible()
  await fresh.getByRole('link', { name: 'Mes voyages', exact: true }).click()
  const cards = fresh.getByTestId('upcoming-trip').filter({ has: fresh.getByRole('heading', { name: 'Philippines · notre voyage', exact: true }) })
  await expect(cards).toHaveCount(1)
  await cards.getByRole('button', { name: 'Programme et parcours' }).click()
  await expect(fresh.getByRole('heading', { name: 'Le programme de votre voyage' })).toBeVisible()
  for (const tab of [page, rival, fresh]) await expect(tab.locator('html')).not.toHaveAttribute('data-historical-storage-access', /.+/)
  expect(await fresh.evaluate(() => Object.keys(localStorage))).toEqual([])
})


test('copie séparée historique sans modifier le programme actif', async ({ page, context }) => {
  await page.addInitScript(() => {
    const historical = new Set(['unsoirlabas-family-planner-v1', 'un-soir-la-bas-upcoming-v1', 'un-soir-la-bas-journals-v1', 'philippines-trip'])
    for (const name of ['getItem', 'setItem', 'removeItem'] as const) {
      const original = Storage.prototype[name]
      Object.defineProperty(Storage.prototype, name, { value: function (this: Storage, key: string, value?: string) {
        if (historical.has(key)) { document.documentElement.dataset.historicalStorageAccess = `${name}:${key}`; throw new Error('historical storage forbidden') }
        return (original as (key: string, value?: string) => string | null | void).call(this, key, value)
      } })
    }
  })
  const normal = normalWorkspaceURL
  const source = await context.newPage()
  const { entries } = historicalEntries()
  await seedHistorical(source, entries, normal)
  const pair = async () => {
    await source.goto(`${normal}/#tools`)
    await source.getByRole('button', { name: 'Préparer un transfert (ZIP et JSON)' }).click()
    const z = source.waitForEvent('download'); await source.getByRole('button', { name: 'Télécharger les voyages et carnets (ZIP)', exact: true }).click()
    const j = source.waitForEvent('download'); await source.getByRole('button', { name: 'Télécharger la préparation familiale (JSON)', exact: true }).click()
    return { zip: readFileSync((await (await z).path())!), json: readFileSync((await (await j).path())!) }
  }
  const first = await pair()
  await page.goto('/#plan/alpha')
  const select = (p: typeof first) => stage(page, p.zip, { name: 'family.json', mimeType: 'application/json', buffer: p.json })
  await select(first)
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  const note = page.getByLabel('Notes de préparation')
  await note.fill('Valeur active synthétique')
  await page.getByRole('button', { name: 'Enregistrer les notes' }).click()
  await expect(page.getByText('Notes enregistrées.', { exact: true })).toBeVisible()
  const writer = await context.newPage()
  await writer.goto(`${new URL(page.url()).origin}/#trip-create/alpha`)
  const unsavedTitle = 'Brouillon de chapitre à conserver'
  await writer.getByLabel('Le titre de votre journée').fill(unsavedTitle)
  await writer.getByLabel('Votre récit, à votre façon').fill('Texte non enregistré qui doit rester disponible.')
  await source.goto(`${normal}/#plan/alpha`)
  await source.getByLabel('Notes de préparation').fill('Valeur historique synthétique')
  await expect.poll(() => source.evaluate(() => localStorage.getItem('un-soir-la-bas-upcoming-v1'))).toContain('Valeur historique synthétique')
  const second = await pair()
  const sourceState = await source.evaluate(() => JSON.stringify(localStorage))
  await page.goto('/#tools')
  const state = () => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('unsoirlabas-workspace-v3'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction(['documents', 'chapter-recovery'], 'readonly')
        const table = tx.objectStore('documents'), plan = table.get('plan'), revision = table.get('revision'), drafts = tx.objectStore('chapter-recovery').getAll()
        tx.oncomplete = () => resolve({ plan: { ...plan.result, media: [...plan.result.media].map(([id, blob]: [string, Blob]) => [id, blob.size, blob.type]) }, revision: revision.result, drafts: drafts.result })
        tx.onabort = () => reject(tx.error)
      })
    } finally { db.close() }
  })
  await expect.poll(async () => JSON.stringify(await state())).toContain(unsavedTitle)
  const before = await state()
  const copies = () => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('unsoirlabas-workspace-v3'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
    try { return await new Promise<number>((resolve, reject) => { const tx = db.transaction('documents'); const keys = tx.objectStore('documents').getAllKeys(); tx.oncomplete = () => resolve(keys.result.filter(k => String(k).startsWith('legacy-separate:')).length); tx.onabort = () => reject(tx.error) }) } finally { db.close() }
  })
  await select({ zip: second.zip, json: first.json })
  await expect(page.getByRole('alert')).toContainText('ne forment pas la même paire')
  await expect(page.getByRole('button', { name: 'Conserver comme copie séparée' })).toHaveCount(0)
  await select(second)
  await expect(page.getByText('Valeur historique synthétique', { exact: true })).toBeVisible()
  expect(await state()).toEqual(before)
  expect(await copies()).toBe(0)
  const saveCopy = page.getByRole('button', { name: 'Conserver comme copie séparée' })
  for (const [mode, message] of [
    ['absent', 'Capacité locale inconnue'], ['invalid', 'Capacité locale inconnue'], ['small', 'Espace local insuffisant'],
  ] as const) {
    await page.evaluate(mode => Object.defineProperty(navigator.storage, 'estimate', { configurable: true, value: mode === 'absent' ? undefined : async () => ({ quota: mode === 'invalid' ? NaN : 1, usage: 0 }) }), mode)
    await saveCopy.click()
    await expect(page.getByRole('alert').filter({ hasText: message })).toBeVisible({ timeout: 4000 })
    expect(await copies()).toBe(0)
    expect(await state()).toEqual(before)
  }
  await page.evaluate(() => {
    Reflect.deleteProperty(navigator.storage, 'estimate')
    const original = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (value, key) {
      const request = original.call(this, value, key)
      if (this.name === 'documents' && typeof key === 'string' && key.startsWith('legacy-separate:')) {
        IDBObjectStore.prototype.add = original
        request.addEventListener('success', () => {
          document.documentElement.dataset.separateCopyAborted = 'true'
          this.transaction.abort()
        }, { once: true })
      }
      return request
    }
  })
  await saveCopy.click()
  await expect(page.locator('html')).toHaveAttribute('data-separate-copy-aborted', 'true')
  await expect(page.getByRole('alert').filter({ hasText: 'Copie séparée non enregistrée' })).toBeVisible()
  expect(await copies()).toBe(0)
  expect(await state()).toEqual(before)
  await saveCopy.click()
  await expect(page.getByText('Copie séparée conservée sur cet appareil.')).toBeVisible()
  await page.reload()
  expect(await state()).toEqual(before)
  expect(await copies()).toBe(1)
  await page.getByRole('button', { name: 'Préparer la copie séparée n°1' }).click()
  const z = page.waitForEvent('download'); await page.getByRole('button', { name: 'Télécharger les voyages et carnets (ZIP)', exact: true }).click()
  const exportedZip = readFileSync((await (await z).path())!)
  const files = unzipSync(exportedZip)
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString())
  expect(manifest.upcoming.trips[0].plan.notes).toBe('Valeur historique synthétique')
  const original = unzipSync(second.zip)
  const originalManifest = JSON.parse(Buffer.from(original['manifest.json']).toString())
  expect(files[manifest.journal.drafts[0].media[0].path]).toEqual(original[originalManifest.journal.drafts[0].media[0].path])
  const j = page.waitForEvent('download'); await page.getByRole('button', { name: 'Télécharger la préparation familiale (JSON)', exact: true }).click()
  const exportedFamily = readFileSync((await (await j).path())!)
  expect(JSON.parse(exportedFamily.toString()).data.flights.source).toBe('SECRET-SYNTHETIQUE')
  await select({ zip: exportedZip, json: exportedFamily })
  await expect(page.getByRole('button', { name: 'Conserver comme copie séparée' })).toBeVisible()
  expect(await state()).toEqual(before)
  for (let i = 1; i < 4; i++) {
    await page.getByRole('button', { name: 'Conserver comme copie séparée' }).click()
    await expect(page.getByText('Copie séparée conservée sur cet appareil.')).toBeVisible()
    await select(second)
  }
  expect(await copies()).toBe(4)
  await page.getByRole('button', { name: 'Conserver comme copie séparée' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Limite de quatre copies séparées atteinte' })).toBeVisible()
  expect(await copies()).toBe(4)
  expect(await state()).toEqual(before)
  expect(await source.evaluate(() => JSON.stringify(localStorage))).toBe(sourceState)
  await expect(page.locator('html')).not.toHaveAttribute('data-historical-storage-access', /.+/)
  await page.goto('/#plan/alpha'); await expect(note).toHaveValue('Valeur active synthétique')
  await expect(writer.getByLabel('Le titre de votre journée')).toHaveValue(unsavedTitle)
})
