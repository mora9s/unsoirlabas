import { expect, test, type Page } from '@playwright/test'

async function prepare(page: Page) {
  await page.goto('/#tools')
  await page.getByRole('button', { name: /^(Télécharger pour le hors connexion|Actualiser la copie hors connexion)$/ }).click()
  await expect(page.getByRole('status')).toContainText('Application disponible hors connexion', { timeout: 30000 })
}

test('installe le carnet comme PWA et ouvre la bibliothèque après un chargement hors ligne', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await prepare(page)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Pages personnelles' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker?.controller))).toBe(true)

  const manifest = await page.locator('link[rel="manifest"]').getAttribute('href')
  expect(manifest).toBeTruthy()
  const manifestResponse = await page.request.get(manifest!)
  expect(manifestResponse.ok()).toBeTruthy()
  const manifestJson = await manifestResponse.json()
  expect(manifestJson).toMatchObject({ name: 'Un soir là-bas', display: 'standalone', start_url: '/' })
  for (const size of ['192x192', '512x512']) {
    const icon = manifestJson.icons.find((entry: { sizes: string }) => entry.sizes === size)
    expect(icon, `manifest icon ${size}`).toBeTruthy()
    const iconResponse = await page.request.get(icon.src)
    expect(iconResponse.ok()).toBeTruthy()
    expect(iconResponse.headers()['content-type']).toContain('image/png')
    const dimensions = await page.evaluate(async src => {
      const image = new Image()
      image.src = src
      await image.decode()
      return [image.naturalWidth, image.naturalHeight]
    }, icon.src)
    expect(dimensions).toEqual(size.split('x').map(Number))
  }

  await context.setOffline(true)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Pages personnelles' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Outils et sauvegarde du carnet' })).toBeVisible()
  await expect(page.getByText(/hors ligne|sans réseau/i)).toHaveCount(0)
  await page.getByRole('button', { name: 'Créer une journée', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('Hors ligne : la transcription et le récit vocal ne sont pas garantis.')
  await page.getByLabel('Le titre de votre journée').fill('Un café sans réseau')
  await page.getByLabel('Souvenirs de la journée').fill('Le café du matin, noté sans connexion.')
  await page.getByRole('button', { name: 'Générer le récit' }).click()
  await page.getByRole('button', { name: 'Prévisualiser', exact: true }).click()
  await page.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(page.getByText(/ajoutée au voyage/i)).toBeVisible()
  expect(await page.evaluate(() => Boolean(localStorage.getItem('philippines-trip')))).toBe(true)
  await context.setOffline(false)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Un café sans réseau' })).toBeVisible()
})

test('versionne le shell complet et refuse hors ligne un bundle sans preuve de publication', async ({ page, context }) => {
  await prepare(page)
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker?.controller))).toBe(true)
  const result = await page.evaluate(async () => {
    const names = (await caches.keys()).filter(name => /^unsoirlabas-offline-[a-f0-9]{16}$/.test(name))
    const { version } = await (await fetch('/offline-version.json')).json()
    if (!names.includes(version)) throw new Error('Copie de la version active absente')
    const shell = await caches.open(version)
    return {
      names,
      paths: (await shell.keys()).map(request => new URL(request.url).pathname),
      version,
    }
  })
  expect(result.names).toEqual([result.version])
  expect(result.paths).toContain('/')
  expect(result.paths).toContain('/manifest.webmanifest')
  expect(result.paths).toContain('/icons/icon-192.png')
  expect(result.paths).toContain('/icons/icon-512.png')
  expect(result.paths.some(path => path.startsWith('/assets/') && path.endsWith('.js'))).toBe(true)
  expect(result.paths.some(path => path.startsWith('/assets/') && path.endsWith('.css'))).toBe(true)
  await page.evaluate(async () => {
    const unverified = await caches.open('unsoirlabas-offline-abcdef0123456789')
    await unverified.put(new Request(`${location.origin}/assets/index-unverified1234.js`), new Response('unverified bundle'))
  })
  await context.setOffline(true)
  expect(await page.evaluate(() => fetch('/assets/index-unverified1234.js').then(() => false, () => true))).toBe(true)
})

test('le reçu ne confirme que la version publiée et son inventaire complet', async ({ page }) => {
  await prepare(page)
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker?.controller))).toBe(true)
  const result = await page.evaluate(async () => {
    const { version } = await (await fetch('/offline-version.json')).json()
    const worker = navigator.serviceWorker.controller!
    const status = () => new Promise(resolve => {
      const channel = new MessageChannel()
      channel.port1.onmessage = event => { channel.port1.close(); resolve(event.data) }
      worker.postMessage('STATUS', [channel.port2])
    })
    const shell = await caches.open(version)
    const receipt = await shell.match('/__offline_receipt__')
    const installed = await receipt!.json()
    const cached = (await shell.keys()).map(request => new URL(request.url).pathname).filter(path => path !== '/__offline_receipt__')
    const before = await status()
    // Leaving the receipt intact is insufficient if even one member is missing.
    await shell.delete('/icons/icon-192.png')
    return { version, installed, cached, before, after: await status() }
  })
  expect(result.installed).toMatchObject({ name: result.version, identity: 'legacy', document: '/' })
  expect(result.installed.publication).toEqual(expect.any(String))
  expect([...result.installed.files].sort()).toEqual(result.cached.sort())
  expect(result.before).toMatchObject({ ready: true, version: result.version, identity: 'legacy' })
  expect(result.after).toMatchObject({ ready: false, version: result.version, identity: 'legacy' })
})

test('ne met jamais en cache API vocale, pièces audio ni réponses sensibles', async ({ page }) => {
  await prepare(page)
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker?.controller))).toBe(true)
  const cachedRequests = await page.evaluate(async () => {
    const names = await caches.keys()
    const entries = await Promise.all(names.map(async name => (await caches.open(name)).keys()))
    return entries.flat().map(request => new URL(request.url).pathname)
  })
  expect(cachedRequests.some(path => /^\/assets\/[^/]+\.js$/.test(path))).toBe(true)
  expect(cachedRequests).not.toContain('/api/voice/health')
  expect(cachedRequests.some(path => path.startsWith('/api/'))).toBe(false)
  expect(cachedRequests.some(path => /audio|recordings|drafts/i.test(path))).toBe(false)
})
