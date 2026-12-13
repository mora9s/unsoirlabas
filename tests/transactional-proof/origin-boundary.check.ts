/// <reference types="node" />
import { createServer, type Server } from 'node:http'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname, isAbsolute, join, resolve, sep } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { unzipSync } from 'fflate'

function requiredPath(name: string) {
  const value = process.env[name]
  if (!value || !isAbsolute(value)) throw new Error(`Set ${name} to an absolute path`)
  return value
}
const legacy = requiredPath('LEGACY_WORKSPACE_DIST')
const candidate = requiredPath('WORKSPACE_DIST')
const dedicated = requiredPath('DEDICATED_WORKSPACE_DIST')
const fixtures = requiredPath('LEGACY_TRANSFER_FIXTURES')
const baseline = '23eb079b83d44342cd2bf71b0997048905383d4e'
const host = 'http://127.0.0.1:18940'
const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.webm': 'video/webm', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json' }
let server: Server
let selected: string
let rejectChildWorker = false

test.beforeAll(async () => {
  expect(JSON.parse(await readFile(join(legacy, 'deployment.json'), 'utf8')).commitSha).toBe(baseline)
})

test.beforeEach(async () => {
  selected = legacy
  rejectChildWorker = false
  server = createServer(async (req, res) => {
    const path = new URL(req.url!, host).pathname
    if (rejectChildWorker && path === '/espace-local/offline-worker.js') { res.writeHead(503).end(); return }
    let file = resolve(selected, `.${path === '/' || (path === '/espace-local/' && selected === legacy) ? '/index.html' : path === '/espace-local/' ? '/espace-local/index.html' : path}`)
    if (!file.startsWith(resolve(selected) + sep)) { res.writeHead(403).end(); return }
    try {
      const bytes = await readFile(file)
      res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }).end(bytes)
    } catch { res.writeHead(404).end() }
  })
  await new Promise<void>((done, fail) => server.once('error', fail).listen(18940, '127.0.0.1', done))
})
test.afterEach(async () => { await new Promise<void>(done => server.close(() => done())) })

async function prepareOld(page: Page) {
  await page.goto('/#tools')
  await page.getByRole('button', { name: /Télécharger pour le hors connexion|Actualiser la copie hors connexion/ }).click()
  await expect(page.getByText('Application disponible hors connexion.', { exact: false })).toBeVisible({ timeout: 65_000 })
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toBe(`${host}/offline-worker.js`)
}

test('caractérisation : le worker historique contrôle aussi le chemin enfant et ne le sert pas hors ligne', async ({ page, context }) => {
  await prepareOld(page)
  const child = await context.newPage()
  await child.goto('/espace-local/')
  expect(await child.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toBe(`${host}/offline-worker.js`)
  const oldCaches = await page.evaluate(() => caches.keys())
  expect(oldCaches.some(name => name.startsWith('unsoirlabas-offline-'))).toBe(true)
  await context.setOffline(true)
  const reopened = await context.newPage()
  await expect(reopened.goto('/espace-local/')).rejects.toThrow()
  const legacyAgain = await context.newPage()
  await legacyAgain.goto('/#tools')
  await expect(legacyAgain.getByRole('heading', { name: 'Outils du carnet' })).toBeVisible()
  expect(await legacyAgain.evaluate(() => caches.keys())).toEqual(oldCaches)
})

test('caractérisation : le build dédié livré à la racine initialise effectivement la DB v3', async ({ page, context }) => {
  await prepareOld(page)
  selected = dedicated
  const fresh = await context.newPage()
  await fresh.goto('/#carnet')
  await expect(fresh.getByRole('heading', { name: 'Importer mes voyages' })).toBeVisible()
  const names = await fresh.evaluate(async () => (await indexedDB.databases()).map(item => item.name))
  expect(names).toContain('unsoirlabas-workspace-v3')
})

test('la copie historique prête ne vaut pas confirmation du mode dédié', async ({ page, context }) => {
  await prepareOld(page)
  selected = dedicated
  const workspace = await context.newPage()
  await workspace.goto('/#tools')
  await workspace.getByLabel('Archive des voyages et carnets (ZIP)').setInputFiles(join(fixtures, 'old-export.zip'))
  await workspace.getByLabel('Sauvegarde de la préparation familiale (JSON)').setInputFiles(join(fixtures, 'old-family.json'))
  await workspace.getByRole('button', { name: 'Vérifier les deux fichiers' }).click()
  await workspace.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  const status = workspace.getByRole('complementary', { name: 'Disponibilité hors connexion' })
  await expect(status.getByRole('button', { name: 'Télécharger pour le hors connexion' })).toBeVisible()
  // Give the active worker's real STATUS response a deterministic UI boundary.
  await workspace.reload()
  const download = status.getByRole('button', { name: /Télécharger pour le hors connexion|Actualiser la copie hors connexion/ })
  await expect(download).toBeVisible()
  await expect(workspace.getByRole('heading', { name: 'Sauvegardes et hors connexion' })).toBeVisible()
  await workspace.evaluate(async () => {
    const worker = (await navigator.serviceWorker.getRegistration('/'))?.active
    if (!worker) throw Error('historical worker absent')
    const channel = new MessageChannel()
    const result = await new Promise<{ ready: boolean; version: string }>(resolve => {
      channel.port1.onmessage = event => resolve(event.data)
      worker.postMessage('STATUS', [channel.port2])
    })
    channel.port1.close()
    if (!result.ready || result.version !== 'unsoirlabas-offline-17d120896db940b1') throw Error('historical fixture not ready')
  })
  // Flush paint for the response already delivered to the mounted control.
  await workspace.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await expect(status.getByText('Application non préparée', { exact: false })).toBeVisible()
  await expect(status.getByRole('button', { name: 'Actualiser la copie hors connexion' })).toHaveCount(0)
  await context.setOffline(true)
  const offline = await context.newPage()
  await offline.goto('/#tools')
  await expect(offline.getByRole('heading', { name: 'Outils du carnet' })).toBeVisible()
})

test('nettoyage sans énumérateur IndexedDB : ne crée pas une base historique vide', async ({ page }) => {
  selected = candidate
  await page.addInitScript(() => {
    const prototype = Object.getPrototypeOf(indexedDB)
    const original = indexedDB.open
    const opens: string[] = []
    Object.defineProperty(prototype, 'databases', { configurable: true, value: undefined })
    indexedDB.open = (name, version) => { opens.push(name); return original.call(indexedDB, name, version) }
    Object.defineProperty(window, 'testOpenedDatabases', { value: opens })
  })
  await page.goto('/#tools')
  await expect(page.getByRole('heading', { name: 'Outils du carnet' })).toBeVisible()
  // A pass through the shared media lock fences the initial storage preparation.
  await page.evaluate(async () => { await navigator.locks.request('un-soir-la-bas-media-durability-v1', () => undefined) })
  const opens = await page.evaluate(() => (window as unknown as { testOpenedDatabases: string[] }).testOpenedDatabases)
  expect(opens).not.toContain('un-soir-la-bas-media-v1')
})

test('caractérisation : import choisi et notes séparées malgré un ancien onglet hors ligne', async ({ page, context }) => {
  const zip = await readFile(join(fixtures, 'old-export.zip'))
  const files = unzipSync(zip)
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString())
  const photo = manifest.journal.drafts[0].media[0]
  const photoBytes = Buffer.from(files[photo.path])
  expect(createHash('sha256').update(photoBytes).digest('hex')).toBe(photo.sha256)
  await prepareOld(page)
  await page.evaluate(({ trips, image }) => {
    localStorage.setItem('un-soir-la-bas-upcoming-v1', JSON.stringify(trips))
    localStorage.setItem('frontiere-photo-synthetique', image)
  }, { trips: manifest.upcoming.trips, image: photoBytes.toString('base64') })
  await page.goto('/#plan/alpha')
  await expect(page.getByLabel('Notes de préparation')).toBeVisible()
  selected = candidate
  const rootPage = await context.newPage()
  await rootPage.goto('/#tools')
  await rootPage.getByRole('link', {name: 'Ouvrir l’espace local'}).click()
  const workspace = rootPage
  await expect(workspace.getByRole('heading', {name:'Importer mes voyages'})).toBeVisible()
  await expect(workspace.getByRole('link', { name: 'Revenir à l’ancien carnet' })).toHaveAttribute('href', '/#tools')
  await workspace.getByLabel('Archive des voyages et carnets (ZIP)').setInputFiles({ name: 'old-export.zip', mimeType: 'application/zip', buffer: zip })
  await workspace.getByLabel('Sauvegarde de la préparation familiale (JSON)').setInputFiles(join(fixtures, 'old-family.json'))
  await workspace.getByRole('button', { name: 'Vérifier les deux fichiers' }).click()
  await workspace.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await expect(workspace.getByRole('navigation', { name: 'Navigation principale' })).toBeVisible()
  await workspace.goto('/espace-local/#plan/alpha')
  await expect(workspace.getByText('Le programme de votre voyage', { exact: true })).toBeVisible()
  await workspace.getByLabel('Notes de préparation').fill('V3 synthétique')
  await workspace.getByRole('button', { name: 'Enregistrer les notes' }).click()
  await expect(workspace.getByText('Notes enregistrées.', { exact: true })).toBeVisible()
  const rival = await context.newPage()
  await rival.goto('/espace-local/#plan/alpha')
  for (const [tab, title] of [[workspace, 'Piste locale A'], [rival, 'Piste locale B']] as const) {
    await tab.getByLabel('Nom de la proposition').fill(title)
    await tab.getByLabel('Lieu de la proposition').fill('Destination synthétique')
    await tab.getByLabel('URL de la source').fill('https://example.com/synthetique')
    await tab.getByLabel('Vérifiée le').fill('2026-11-19')
  }
  await Promise.all([workspace, rival].map(tab => tab.getByRole('button', { name: 'Ajouter à mes propositions' }).click()))
  await expect(workspace.getByRole('heading', { name: 'Piste locale A' })).toBeVisible()
  await expect(rival.getByRole('heading', { name: 'Piste locale B' })).toBeVisible()
  await rival.close()
  await workspace.goto('/espace-local/#tools')
  await expect(workspace.getByText('Application non préparée', {exact:false})).toBeVisible()
  const legacyCaches = await workspace.evaluate(() => caches.keys())
  rejectChildWorker = true
  await workspace.getByRole('button', {name:'Télécharger pour le hors connexion'}).click()
  await expect(workspace.getByText('Téléchargement incomplet.', {exact:false})).toBeVisible()
  expect(await workspace.evaluate(() => caches.keys())).toEqual(legacyCaches)
  expect(await workspace.evaluate(() => navigator.serviceWorker.getRegistration('/').then(r => r?.active?.scriptURL))).toBe(`${host}/offline-worker.js`)
  rejectChildWorker = false
  await workspace.getByRole('button', {name:/Télécharger pour le hors connexion|Actualiser la copie hors connexion/}).click()
  await expect(workspace.getByText('Application disponible hors connexion.', {exact:false})).toBeVisible({timeout:65000})
  expect(await workspace.evaluate(() => navigator.serviceWorker.getRegistration('/espace-local/').then(r => r?.scope))).toBe(`${host}/espace-local/`)
  const cacheNames = await workspace.evaluate(() => caches.keys())
  expect(cacheNames.some(n=>n.startsWith('unsoirlabas-offline-'))).toBe(true)
  expect(cacheNames.some(n=>n.startsWith('unsoirlabas-workspace-offline-'))).toBe(true)
  await context.setOffline(true)
  await page.getByLabel('Notes de préparation').fill('Ancien synthétique hors ligne')
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('un-soir-la-bas-upcoming-v1')!)[0].plan.notes)).toBe('Ancien synthétique hors ligne')
  const oldStorage = await page.evaluate(() => ({ ...localStorage }))
  const oldReopened = await context.newPage()
  await oldReopened.goto('/#tools')
  await expect(oldReopened.getByRole('heading', {name:'Outils du carnet'})).toBeVisible()
  const readback = await context.newPage()
  await readback.goto('/espace-local/#plan/alpha')
  expect(await readback.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toBe(`${host}/espace-local/offline-worker.js`)
  await expect(readback.getByLabel('Notes de préparation')).toHaveValue('V3 synthétique')
  for (const title of ['Piste locale A', 'Piste locale B']) await expect(readback.getByRole('heading', { name: title })).toBeVisible()
  expect(await readback.evaluate(() => ({ ...localStorage }))).toEqual(oldStorage)
  await readback.goto('/espace-local/#journey/legacy-philippines-journal/principal')
  const image = readback.locator('main img').first()
  await expect(image).toBeVisible()
  const hash = await image.evaluate(async (element: HTMLImageElement) => {
    await element.decode()
    const digest = await crypto.subtle.digest('SHA-256', await (await fetch(element.currentSrc)).arrayBuffer())
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  })
  expect(hash).toBe(photo.sha256)
  expect(await readback.evaluate(() => ({ ...localStorage }))).toEqual(oldStorage)
})

test('après livraison même origine, la racine reste historique et ne crée pas la DB transactionnelle', async ({ page, context }) => {
  await prepareOld(page)
  await page.evaluate(() => localStorage.setItem('frontiere-synthetique', 'ancien'))
  const before = await page.evaluate(async () => ({ storage: { ...localStorage }, databases: await indexedDB.databases() }))
  selected = candidate
  const fresh = await context.newPage()
  await fresh.goto('/#tools')
  await expect(fresh.getByRole('heading', { name: 'Outils du carnet' })).toBeVisible()
  const after = await fresh.evaluate(async () => ({ storage: { ...localStorage }, databases: await indexedDB.databases() }))
  expect(after).toEqual(before)
})

test('la consultation préserve les accès famille et démo sans proposer de création interdite', async ({ page }) => {
  selected = candidate
  await page.goto('/#philippines')
  await expect(page.locator('.fp-day')).toHaveCount(21)
  const nav = page.getByRole('navigation', { name: 'Préparation familiale' })
  await expect(nav.getByRole('button', { name: /Notre carnet/ })).toHaveCount(0)
  await nav.getByRole('link', { name: 'Préparer le transfert' }).click()
  await expect(page.getByRole('button', { name: /Préparer un transfert/ })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Ouvrir l’espace local' })).toHaveCount(1)
  await page.goto('/#visayas')
  await expect(page.getByRole('link', { name: /Explorer le voyage animé/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Ajouter cet exemple/ })).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('un-soir-la-bas-upcoming-v1'))).toBeNull()
  const saved = JSON.stringify([{id:'family-philippines-2027', destination:'Séjour déjà enregistré', departure:'2027-02-15'}])
  await page.evaluate(value => localStorage.setItem('un-soir-la-bas-upcoming-v1', value), saved)
  await page.goto('/#philippines')
  await nav.getByRole('button', { name: /Notre carnet/ }).click()
  await expect(page).toHaveURL(/#trip\/family-philippines-2027$/)
  await expect(page.getByText('Séjour déjà enregistré', { exact: true }).first()).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('un-soir-la-bas-upcoming-v1'))).toBe(saved)
})

test('même origine : sauver la divergence de l’ancien onglet en copie séparée, sans toucher au voyage actif', async ({ page: old, context }) => {
  const key = 'un-soir-la-bas-upcoming-v1'
  const files = unzipSync(await readFile(join(fixtures, 'old-export.zip')))
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString())
  const chapter = manifest.journal.drafts[0]
  const image = Buffer.from(files[chapter.media[0].path])
  const trip = { version: 1, drafts: [{ ...chapter, media: [{ id: chapter.media[0].id, name: 'souvenir.jpg', src: `data:image/jpeg;base64,${image.toString('base64')}` }] }] }
  await prepareOld(old)
  await old.evaluate(({ key, trips, trip }) => {
    localStorage.setItem(key, JSON.stringify(trips))
    localStorage.setItem('philippines-trip', JSON.stringify(trip))
  }, { key, trips: manifest.upcoming.trips, trip })
  await old.goto('/#plan/alpha')
  await expect(old.getByLabel('Notes de préparation')).toHaveValue('notes alpha')
  const original = await old.evaluate(() => localStorage.getItem('philippines-trip'))
  selected = candidate
  async function download(tab: Page, name: string) {
    const pending = tab.waitForEvent('download')
    await tab.getByRole('button', { name, exact: true }).click()
    return readFile(await (await pending).path())
  }
  async function collect(tab: Page) {
    const zip = await download(tab, 'Télécharger les voyages et carnets (ZIP)')
    const json = await download(tab, 'Télécharger la préparation familiale (JSON)')
    const entries = unzipSync(zip)
    const record = JSON.parse(Buffer.from(entries['manifest.json']).toString())
    expect(Buffer.from(entries[record.journal.drafts[0].media[0].path]).equals(image)).toBe(true)
    return { zip, json, note: record.upcoming.trips[0].plan.notes }
  }
  async function capture(tab: Page) {
    await tab.goto('/#tools')
    await tab.getByRole('button', { name: 'Préparer un transfert (ZIP et JSON)' }).click()
    return collect(tab)
  }
  const active = await context.newPage()
  const initial = await capture(active)
  expect(initial.note).toBe('notes alpha')
  await active.getByRole('link', { name: 'Ouvrir l’espace local' }).click()
  async function inspect(pair: Awaited<ReturnType<typeof collect>>) {
    await active.getByLabel('Archive des voyages et carnets (ZIP)').setInputFiles({ name: 'source.zip', mimeType: 'application/zip', buffer: pair.zip })
    await active.getByLabel('Sauvegarde de la préparation familiale (JSON)').setInputFiles({ name: 'source.json', mimeType: 'application/json', buffer: pair.json })
    await active.getByRole('button', { name: 'Vérifier les deux fichiers' }).click()
  }
  await inspect(initial)
  await active.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await expect(active.getByRole('navigation', { name: 'Navigation principale' })).toBeVisible()
  await active.goto('/espace-local/#plan/alpha')
  await active.getByLabel('Notes de préparation').fill('Nouveau carnet actif')
  await active.getByRole('button', { name: 'Enregistrer les notes' }).click()
  await expect(active.getByText('Notes enregistrées.', { exact: true })).toBeVisible()
  await context.setOffline(true)
  await old.getByLabel('Notes de préparation').fill('Ancienne note hors connexion')
  await expect.poll(() => old.evaluate(key => localStorage.getItem(key), key)).toContain('Ancienne note hors connexion')
  await context.setOffline(false)
  const source = await context.newPage()
  await source.goto('/#plan/alpha')
  await expect(source.getByText('Ancienne note hors connexion', { exact: true })).toBeVisible()
  await expect(source.getByLabel('Notes de préparation')).toHaveCount(0)
  const changed = await capture(source)
  expect(changed.note).toBe('Ancienne note hors connexion')
  await active.goto('/espace-local/#tools')
  await inspect(changed)
  await expect(active.getByRole('heading', { name: 'Comparaison sans reprise' })).toBeVisible()
  await expect(active.getByRole('button', { name: /Appliquer les changements/ })).toHaveCount(0)
  await active.getByRole('button', { name: 'Conserver comme copie séparée' }).click()
  await expect(active.getByText('Copie séparée conservée sur cet appareil.')).toBeVisible()
  await active.close()
  const fresh = await context.newPage()
  await fresh.goto('/espace-local/#tools')
  await fresh.getByRole('button', { name: 'Préparer la copie séparée n°1' }).click()
  expect((await collect(fresh)).note).toBe('Ancienne note hors connexion')
  await fresh.goto('/espace-local/#plan/alpha')
  await expect(fresh.getByLabel('Notes de préparation')).toHaveValue('Nouveau carnet actif')
  expect(await fresh.evaluate(() => localStorage.getItem('philippines-trip'))).toBe(original)
  expect(await fresh.evaluate(key => localStorage.getItem(key), key)).toContain('Ancienne note hors connexion')
})

test('Philippines sur mobile : de la carte J1 au chapitre du soir, hors connexion après fermeture', async ({ page, context }, info) => {
  selected = candidate
  await context.route('https://tile.openstreetmap.org/**', route => route.abort())
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/espace-local/#philippines')
  await page.getByLabel('Archive des voyages et carnets (ZIP)').setInputFiles(join(fixtures, 'old-export.zip'))
  await page.getByLabel('Sauvegarde de la préparation familiale (JSON)').setInputFiles(join(fixtures, 'old-family.json'))
  await page.getByRole('button', { name: 'Vérifier les deux fichiers' }).click()
  await page.getByRole('button', { name: 'Importer sur cet appareil' }).click()
  await expect(page.locator('.fp-day')).toHaveCount(21)
  await page.getByRole('button', { name: /Notre carnet/ }).click()
  await expect(page).toHaveURL(/#trip\/family-philippines-2027$/)
  await page.getByRole('link', { name: 'Sauvegardes et hors connexion' }).click()
  await page.getByRole('button', { name: 'Télécharger pour le hors connexion' }).click()
  await expect(page.getByText('Application disponible hors connexion.', {exact:false})).toBeVisible({timeout:65000})
  await page.close()
  await context.setOffline(true)
  const day = await context.newPage()
  await day.setViewportSize({ width: 390, height: 844 })
  await day.goto('/espace-local/#trip/family-philippines-2027')
  const nav = day.getByRole('navigation', { name: 'Navigation du voyage' })
  await nav.getByRole('link', { name: 'Carte des étapes' }).click()
  const days = day.getByLabel('Journée sur la carte')
  await expect(days.locator('option[value="2027-02-20"]')).toHaveText('J4 · 20 févr.')
  await expect(days.locator('option[value="2027-02-17"]')).toHaveText('J1 · 17 févr.')
  const shortcut = day.getByRole('link', { name: 'Raconter cette journée' })
  await expect(shortcut).toHaveCount(0)
  await days.selectOption('2027-02-17')
  await expect(day.locator('.route-stop-strip li')).toHaveCount(1)
  await expect(day.locator('.route-stop-strip li')).toContainText('Moalboal')
  await expect(day.locator('.leaflet-marker-icon')).toHaveCount(1)
  await shortcut.click()
  await expect(day.getByLabel('Journée affichée')).toHaveValue('2027-02-17')
  await expect(day.getByRole('heading', { name: 'Moalboal' })).toBeVisible()
  await day.getByLabel('Associer le souvenir à').selectOption({ label: 'Moalboal' })
  const story = 'Essai hors connexion · Moalboal'
  await day.getByLabel('Quelques mots').fill(story)
  const photo = await readFile(join(candidate, 'assets/visayas/apo.jpg'))
  await day.getByLabel('Ajouter une photo').setInputFiles({ name: 'essai.jpg', mimeType: 'image/jpeg', buffer: photo })
  const preview = day.locator('.quick-photos img')
  await expect(preview).toBeVisible()
  const digest = async (target: Page, selector: string) => target.locator(selector).first().evaluate(async (img: HTMLImageElement) => {
    await img.decode()
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await (await fetch(img.currentSrc)).arrayBuffer())))
  })
  const expected = await digest(day, '.quick-photos img')
  await day.getByRole('button', { name: 'Garder ce souvenir' }).click()
  await day.getByRole('button', { name: 'Lire le chapitre' }).click()
  await expect(day).toHaveURL(/#journey\/family-philippines-2027\//)
  const url = day.url()
  await day.close()
  const evening = await context.newPage()
  await evening.setViewportSize({ width: 390, height: 844 })
  await evening.goto(url)
  await expect(evening.getByText(story, {exact:true}).first()).toBeVisible()
  expect(await digest(evening, 'main img')).toEqual(expected)
  expect(await evening.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
  await expect(evening.locator('.personal-metadata')).not.toContainText('Ton choisi')
  await expect(evening.locator('.chapter-heading time')).toHaveText('17 février 2027')
  await expect(evening.locator('.chapter-heading h1')).toHaveText('Moalboal')
  for (const width of [390, 320]) {
    await evening.setViewportSize({width, height: width === 390 ? 844 : 700})
    const header = evening.locator('header.site-header')
    await expect(header.getByRole('navigation')).toBeVisible()
    expect(await header.evaluate(el => el.getBoundingClientRect().bottom <= document.querySelector('main')!.getBoundingClientRect().top + 1)).toBe(true)
    expect(await evening.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
    expect(await evening.locator('.trip-navigation a, .site-header nav a').evaluateAll(links => links.every(el => el.getBoundingClientRect().height >= 44 && el.getBoundingClientRect().right <= innerWidth))).toBe(true)
    await evening.screenshot({path: info.outputPath(`chapitre-${width}.png`), fullPage:true})
  }
  expect(await evening.evaluate(() => localStorage.getItem('un-soir-la-bas-upcoming-v1'))).toBeNull()
})

test('Premier voyage : 21 jours, guide hors réseau, souvenir libre, livre et restauration', async ({ browser, page, context }, info) => {
  selected = candidate
  await context.route('https://tile.openstreetmap.org/**', route => route.abort())
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/espace-local/')
  const stale = await context.newPage()
  await stale.goto('/espace-local/')
  const create = 'Créer mon espace et ouvrir les Philippines'
  await expect(stale.getByRole('button', { name: create })).toBeVisible()
  await page.getByRole('button', { name: create }).click()
  await expect(page.locator('.fp-day')).toHaveCount(21)
  await stale.getByRole('button', { name: create }).click()
  await expect(stale.getByRole('alert')).toContainText('Aucun remplacement')
  await stale.close()
  await page.getByRole('button', { name: /Notre carnet/ }).click()
  await expect(page).toHaveURL(/#trip\/family-philippines-2027$/)
  const tools = 'Sauvegardes et hors connexion'
  await page.getByRole('link', { name: tools }).click()
  await page.getByRole('button', { name: 'Télécharger pour le hors connexion' }).click()
  await expect(page.getByText('Application disponible hors connexion.', { exact: false })).toBeVisible({ timeout: 65000 })
  await page.close()
  await context.setOffline(true)
  const mobile = await context.newPage()
  await mobile.setViewportSize({ width: 390, height: 844 })
  await mobile.goto('/espace-local/#plan/family-philippines-2027/map')
  const dates = mobile.getByLabel('Journée sur la carte')
  await expect(dates.locator('option')).toHaveCount(23)
  for (let i=0; i<21; i++) {
    const date = new Date(Date.UTC(2027,1,17+i)).toISOString().slice(0,10)
    await dates.selectOption(date)
    await expect(dates.locator('option:checked')).toContainText(`J${i+1} ·`)
    await expect(mobile.locator('.family-day-card strong')).not.toBeEmpty()
    await expect(mobile.locator('.leaflet-marker-icon')).toHaveCount(1)
    await expect(mobile.getByRole('link',{ name:'Raconter cette journée' })).toHaveAttribute('href', `#today/family-philippines-2027/${date}`)
  }
  await dates.selectOption('2027-02-18')
  await expect(mobile.locator('.route-stop-strip li')).toHaveCount(0)
  await expect(mobile.locator('.family-day-card')).toContainText('White Beach')
  await mobile.locator('.family-day-card').scrollIntoViewIfNeeded()
  await mobile.screenshot({path: info.outputPath('programme.png')})
  const guide = mobile.getByRole('region',{ name:'Guide des Visayas' })
  for (const name of ['Dauin & Apo','Siquijor','Bohol','Mactan','Moalboal']) {
    await guide.getByRole('button',{name}).click()
    await expect(mobile.locator('.stay-map-actions')).toContainText(name)
    await expect(mobile.locator('.stay-results [data-stay-place]').first()).toBeVisible()
    await expect(mobile.locator('.stay-results a').first()).toHaveAttribute('href',/^https:\/\/www.openstreetmap.org\/(node|way)\/\d+$/)
  }
  const wish = await mobile.locator('.stay-results strong').first().innerText()
  await mobile.locator('.stay-results').getByRole('button',{ name:'Garder', exact:true }).first().click()
  await expect(mobile.locator('.stay-wishes')).toContainText(wish)
  await mobile.locator('.stay-guide').evaluate(el=>el.scrollIntoView({block:'start'}))
  await mobile.screenshot({path:info.outputPath('guide.png')})
  await mobile.getByRole('link',{name:'Raconter cette journée'}).click()
  await expect(mobile.getByLabel('Journée affichée')).toHaveValue('2027-02-18')
  await expect(mobile.getByLabel('Associer le souvenir à')).toHaveValue('')
  await expect(mobile.locator('.family-day-card')).toContainText('White Beach')
  const story = 'Essai de lecture avec une photo hors connexion.'
  await mobile.getByLabel('Quelques mots').fill(story)
  await mobile.getByLabel('Ajouter une photo').setInputFiles(join(candidate, 'assets/visayas/moalboal.jpg'))
  await expect(mobile.locator('.quick-photos img')).toBeVisible()
  await mobile.getByRole('button',{name:'Garder ce souvenir'}).click()
  await mobile.getByRole('button',{name:'Lire le chapitre'}).click()
  await expect(mobile.locator('main')).toContainText(story)
  await expect(mobile.locator('.chapter-heading time')).toHaveText('18 février 2027')
  const chapter = mobile.url()
  await mobile.getByRole('button',{name:'Retour au carnet'}).click()
  await mobile.getByRole('button',{name:'Composer mon livre PDF'}).click()
  await mobile.getByLabel('Titre de couverture').fill('Nos Visayas')
  await mobile.getByLabel('Ajouter une photo de couverture').check()
  await mobile.getByRole('dialog').getByRole('combobox').selectOption({index:1})
  const save = async (label:string, file:string) => {
    const download = mobile.waitForEvent('download', {timeout: 10000})
    await mobile.getByRole('button',{name:label}).click()
    const path = info.outputPath(file)
    await (await download).saveAs(path)
    return path
  }
  const pdf = await save('Télécharger le PDF','visayas.pdf')
  const text = execFileSync('pdftotext',[pdf,'-'],{encoding:'utf8'}).replace(/\s+/g,' ')
  expect(text).toContain(story)
  expect(text).toContain('Nos Visayas')
  expect(text).toContain('18 février 2027')
  expect(text).not.toContain('2027-02-18')
  expect(execFileSync('pdfimages',['-list',pdf],{encoding:'utf8'})).toContain('jpeg')
  await mobile.getByRole('button',{name:'Fermer le carnet PDF'}).click()
  await mobile.getByRole('link',{name:tools}).click()
  await mobile.getByRole('button',{name:'Préparer les deux sauvegardes'}).click()
  const archive = await save('Télécharger les voyages et carnets (ZIP)','voyage.zip')
  const family = await save('Télécharger la préparation familiale (JSON)','famille.json')
  const restored = await browser.newPage({ viewport:{width:320,height:700} })
  await restored.goto(chapter)
  await restored.getByLabel('Archive des voyages et carnets (ZIP)').setInputFiles(archive)
  await restored.getByLabel('Sauvegarde de la préparation familiale (JSON)').setInputFiles(family)
  await restored.getByRole('button',{name:'Vérifier les deux fichiers'}).click()
  await restored.getByRole('button',{name:'Importer sur cet appareil'}).click()
  await expect(restored.locator('main')).toContainText(story)
  await restored.locator('main img').first().evaluate(async (img:HTMLImageElement)=>img.decode())
  await restored.getByRole('link',{name:'Carte des étapes'}).click()
  await expect(restored.locator('.stay-wishes')).toContainText(wish)
  await expect(restored.locator('.route-stop-strip li')).toHaveCount(5)
  expect(await restored.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1)
  await restored.close()
})

test('Heure de Manille : le plan B et la note suivent la journée sans créer d’étape', async ({ browser }) => {
  selected = candidate
  const page = await browser.newPage({ timezoneId: 'Europe/Paris', viewport: { width: 390, height: 844 } })
  await page.route('https://tile.openstreetmap.org/**', route => route.abort())
  await page.clock.setFixedTime(new Date('2027-02-17T17:10:00Z'))
  await page.goto(`${host}/espace-local/`)
  await page.getByRole('button', { name: 'Créer mon espace et ouvrir les Philippines' }).click()
  await page.getByRole('button', { name: 'Jour par jour' }).click()
  const day = page.locator('#plan-2027-02-18')
  const planB = await day.locator('.fp-day-backup p').innerText()
  await day.getByRole('button', { name: 'Utiliser cette alternative' }).click()
  await expect(day.getByRole('button', { name: 'Revenir au programme initial' })).toBeVisible()
  const note = 'Prévoir les serviettes de piscine.'
  await day.locator('.fp-day-note textarea').fill(note)
  await day.locator('h3').click()
  await page.getByRole('button', { name: /Notre carnet/ }).click()
  await page.getByRole('link', { name: 'Aujourd’hui', exact: true }).click()
  await expect(page.getByLabel('Journée affichée')).toHaveValue('2027-02-18')
  const card = page.locator('.family-day-card')
  await expect(card).toContainText(note)
  await expect(card.locator('strong')).toHaveText(planB)
  await expect(page.getByLabel('Associer le souvenir à')).toHaveValue('')
  await page.reload()
  await page.getByRole('link', { name: 'Carte des étapes' }).click()
  await page.getByLabel('Journée sur la carte').selectOption('2027-02-18')
  await expect(card).toContainText(note)
  await expect(card.locator('strong')).toHaveText(planB)
  await expect(page.locator('.route-stop-strip li')).toHaveCount(0)
  await page.close()
})
