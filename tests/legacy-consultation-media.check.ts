/// <reference types="node" />
import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'

for (const [source, payload] of [['principal', 'YQ=='], ['personnel', 'iVBORw0KGgo=']]) {
  test(`photo illisible du carnet ${source} : ni faux ZIP ni transfert`, async ({page}) => {
    await page.goto('/#tools')
    await page.evaluate(({source, payload}) => {
      const chapter = {id:'ch', title:'Journée', story:'Texte', memories:'', tone:'', coverId:'p', status:'draft',
        media:[{id:'p',name:'abimee.png',src:`data:image/png;base64,${payload}`}]}
      if (source === 'principal') localStorage.setItem('philippines-trip', JSON.stringify({version:1,drafts:[chapter]}))
      else localStorage.setItem('un-soir-la-bas-journals-v1', JSON.stringify({version:1,journals:[{tripId:'ailleurs',destination:'Ailleurs',departure:'',chapters:[chapter]}]}))
    }, {source,payload})
    await page.reload()
    const before = await page.evaluate(() => ({...localStorage}))
    const downloads: string[] = []
    page.on('download', file => downloads.push(file.suggestedFilename()))
    await page.getByRole('button',{name:'Sauvegarder dans Drive'}).click()
    await expect(page.getByRole('alert').filter({hasText:'abimee.png'})).toContainText('illisible')
    await page.getByRole('button',{name:'Préparer un transfert (ZIP et JSON)'}).click()
    await expect(page.getByRole('button',{name:'Préparer un transfert (ZIP et JSON)'})).toBeEnabled()
    await expect(page.getByRole('alert').filter({hasText:'abimee.png'})).toContainText('illisible')
    await expect(page.getByRole('button',{name:'Télécharger les voyages et carnets (ZIP)'})).toHaveCount(0)
    expect(downloads).toEqual([])
    expect(await page.evaluate(() => ({...localStorage}))).toEqual(before)
  })
}

test('la consultation et les exports conservent les octets du carnet historique avec photo inline', async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('consultation-photo-fixture')) return
    sessionStorage.setItem('consultation-photo-fixture', '1')
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 8
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#a13547'
    ctx.fillRect(0, 0, 8, 8)
    const chapter = { id: 'fixture-photo', title: 'Photo historique synthétique', memories: 'Souvenir', tone: 'Contemplatif', story: 'Récit', status: 'draft', coverId: 'img', media: [{ id: 'img', name: 'consultation.jpg', src: canvas.toDataURL('image/jpeg') }] }
    const trip = JSON.stringify({ version: 1, drafts: [chapter] })
    sessionStorage.setItem('original-photo-fixture', trip)
    localStorage.setItem('philippines-trip', trip)
  })
  await page.goto('/#draft/fixture-photo')
  await expect(page.getByRole('heading', { name: 'Photo historique synthétique' })).toBeVisible()
  await expect.poll(() => page.locator('img').evaluateAll(imgs => imgs.some(image => image instanceof HTMLImageElement && image.naturalWidth === 8 && image.naturalHeight === 8))).toBe(true)
  const snapshot = () => page.evaluate(async () => ({
    sourceExact: localStorage.getItem('philippines-trip') === sessionStorage.getItem('original-photo-fixture'),
    storageMetadata: Object.keys(localStorage).filter(key => /media-migration|trip-journals|legacy-backup/.test(key)),
    dbs: (await indexedDB.databases()).map(db => db.name),
  }))
  expect(await snapshot()).toEqual({ sourceExact: true, storageMetadata: [], dbs: [] })
  await page.goto('/#tools')
  await page.getByRole('button', { name: 'Préparer un transfert (ZIP et JSON)' }).click()
  const zip = page.getByRole('button', { name: 'Télécharger les voyages et carnets (ZIP)' })
  const [download] = await Promise.all([page.waitForEvent('download'), zip.click()])
  const zipPath = await download.path()
  expect(zipPath).not.toBeNull()
  const archived = unzipSync(await readFile(zipPath!))
  const original = await page.evaluate(() => (JSON.parse(sessionStorage.getItem('original-photo-fixture')!).drafts[0].media[0].src as string).split(',')[1])
  const originalBytes = Buffer.from(original, 'base64')
  expect(Object.values(archived).some(bytes => Buffer.from(bytes).equals(originalBytes))).toBe(true)
  expect(await snapshot()).toEqual({ sourceExact: true, storageMetadata: [], dbs: [] })
})

test('le refuge consulte et exporte une photo déjà durable sans réécrire ou collecter ses blobs', async ({ page }) => {
  await page.goto('/offline-version.json')
  const original = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 11
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#346383'
    ctx.fillRect(0, 0, 11, 11)
    const base64 = canvas.toDataURL('image/jpeg').split(',')[1]
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0)).buffer
    const fixtureId = 'stored-11-pixel-photo'
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('un-soir-la-bas-media-v1', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('blobs', { keyPath: 'id' })
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = database.transaction('blobs', 'readwrite')
        tx.objectStore('blobs').add({ id: fixtureId, mime: 'image/jpeg', bytes })
        tx.objectStore('blobs').add({ id: 'other-client-orphan-fixture', mime: 'image/jpeg', bytes })
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
      })
    } finally { database.close() }
    const saved = JSON.stringify({ version: 1, drafts: [{ id: 'fixture-stored', title: 'Photo durable synthétique', memories: 'Souvenir', tone: '', story: 'Récit', status: 'draft', coverId: 'img', media: [{ id: 'img', name: 'durable.jpg', src: `idb:media:${fixtureId}`, storageRef: fixtureId }] }] })
    localStorage.setItem('philippines-trip', saved)
    return { base64, document: saved }
  })
  await page.addInitScript(() => {
    const openTx = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase['transaction']>) {
      if (this.name === 'un-soir-la-bas-media-v1' && args[1] === 'readwrite') {
        document.documentElement.dataset.mediaMutationAttempted = 'true'
      }
      return openTx.apply(this, args)
    }
  })
  await page.goto('/#draft/fixture-stored')
  await expect(page.getByRole('heading', { name: 'Photo durable synthétique' })).toBeVisible()
  await expect.poll(() => page.locator('img').evaluateAll(imgs => imgs.some(img => img instanceof HTMLImageElement && img.src.startsWith('blob:') && img.naturalWidth === 11))).toBe(true)
  await expect(page.locator('html')).not.toHaveAttribute('data-media-mutation-attempted', 'true')
  await page.goto('/#tools')
  await page.getByRole('button', { name: 'Préparer un transfert (ZIP et JSON)' }).click()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Télécharger les voyages et carnets (ZIP)' }).click()])
  const zipPath = await download.path()
  expect(zipPath).not.toBeNull()
  expect(Object.values(unzipSync(await readFile(zipPath!))).some(bytes => Buffer.from(bytes).equals(Buffer.from(original.base64, 'base64')))).toBe(true)
  const stored = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('un-soir-la-bas-media-v1', 1)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const records = await new Promise<{ id: string; bytes: ArrayBuffer }[]>((resolve, reject) => {
        const request = database.transaction('blobs').objectStore('blobs').getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      return { document: localStorage.getItem('philippines-trip'), records: records.map(entry => [entry.id, btoa(String.fromCharCode(...new Uint8Array(entry.bytes)))]) }
    } finally { database.close() }
  })
  expect(stored).toEqual({ document: original.document, records: [['other-client-orphan-fixture', original.base64], ['stored-11-pixel-photo', original.base64]] })
  await expect(page.locator('html')).not.toHaveAttribute('data-media-mutation-attempted', 'true')
})
