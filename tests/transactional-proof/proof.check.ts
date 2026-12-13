import { test, expect, type Page } from '@playwright/test'

const path = '/tests/transactional-proof/'
const doc = { version: 1, trip: { id: 'trip-1', destination: 'Philippines', departure: '2027-01-01', endDate: '2027-01-20', plan: { ideas: [], stops: [], notes: '', options: [] } } }
const option = { id: 'same-id', title: 'Repère', place: 'Palawan', sourceUrl: 'https://example.org/', verifiedAt: '2026-01-01', status: 'to-check', conflict: false }
const api = async (page: Page, input: unknown, method = 'importV1') => {
  await page.waitForFunction(() => !!(window as any).proof)
  return page.evaluate(async ({ input, method }) => {
    try { return { ok: true, value: await (window as any).proof.store[method](input) } } catch (error) { return { ok: false, error: String(error) } }
  }, { input, method })
}
async function form(page: Page, title: string) {
  await expect(page.getByRole('status')).toHaveText('Prêt')
  await page.getByLabel('Nom de la proposition').fill(title)
  await page.getByLabel('Lieu de la proposition').fill('Palawan')
  await page.getByLabel('URL de la source').fill('https://example.org/source')
  await page.getByLabel('Vérifiée le').fill('2026-01-01')
}
async function setRaw(page: Page, value: unknown) {
  await page.evaluate(async value => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('isolated-transactional-proof', 1); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
    await new Promise<void>((resolve, reject) => { const t = db.transaction('documents', 'readwrite'); t.objectStore('documents').put(value, 'plan'); t.oncomplete = () => resolve(); t.onabort = () => reject(t.error) })
    db.close()
  }, value)
}

test('deux formulaires en chevauchement : troisième page puis réouverture conservent les deux', async ({ context, page }) => {
  await page.goto(`${path}?mode=hold`)
  await page.evaluate(() => localStorage.setItem('un-soir-la-bas-upcoming-v1', 'legacy-sentinel'))
  const envelope = { version: 2, trips: [doc.trip, { id: 'other', destination: 'Kyoto', departure: '2027-02-01' }], journals: { version: 1, journals: [{ tripId: 'trip-1', destination: 'Philippines', departure: '2027-01-01', chapters: [] }] } }
  expect((await api(page, envelope, 'importV2')).ok).toBe(true)
  const b = await context.newPage(); await b.goto(path)
  await Promise.all([form(page, 'Option un'), form(b, 'Option deux')])
  await page.getByRole('button', { name: 'Ajouter à mes propositions' }).click()
  await expect(page.getByRole('status')).toHaveText('Écriture préparée')
  await b.getByRole('button', { name: 'Ajouter à mes propositions' }).click()
  await expect(b.getByRole('status')).toHaveText('Enregistrement en cours')
  // B has submitted while A's real transaction remains active; B cannot complete early.
  await page.waitForTimeout(150)
  await expect(b.getByRole('status')).toHaveText('Enregistrement en cours')
  await page.evaluate(() => { const c = new BroadcastChannel('proof-release'); c.postMessage('release'); c.close() })
  await expect(page.getByRole('status')).toHaveText('Enregistré')
  await expect(b.getByRole('status')).toHaveText('Enregistré')
  const third = await context.newPage(); await third.goto(path)
  await expect(third.locator('#options li')).toHaveText(['Option un', 'Option deux'])
  expect(await third.evaluate(() => localStorage.getItem('un-soir-la-bas-upcoming-v1'))).toBe('legacy-sentinel')
  const result = (await api(third, undefined, 'read')).value
  expect(result.journals).toEqual(envelope.journals); expect(result.trips[1]).toEqual(envelope.trips[1])
  await third.close(); await page.close(); await b.close()
  const reopened = await context.newPage(); await reopened.goto(path)
  await expect(reopened.locator('#options li')).toHaveText(['Option un', 'Option deux'])
})

test('abort après put et quota simulé : aucun succès ni écriture legacy', async ({ context, page }) => {
  await page.goto(`${path}?mode=abort`); expect((await api(page, doc)).ok).toBe(true)
  await page.evaluate(() => localStorage.setItem('un-soir-la-bas-upcoming-v1', 'legacy-sentinel'))
  await form(page, 'Annulée'); await page.getByRole('button', { name: 'Ajouter à mes propositions' }).click()
  await expect(page.getByRole('status')).toContainText('Échec')
  await expect(page.getByLabel('Nom de la proposition')).toHaveValue('Annulée')
  const b = await context.newPage(); await b.goto(path); await expect(b.getByRole('status')).toHaveText('Prêt'); await expect(b.locator('#options li')).toHaveCount(0)
  await b.evaluate(() => { IDBObjectStore.prototype.put = function () { throw new DOMException('synthetic quota', 'QuotaExceededError') } })
  await form(b, 'Quota'); await b.getByRole('button', { name: 'Ajouter à mes propositions' }).click()
  await expect(b.getByRole('status')).toContainText('Échec')
  await expect(b.getByLabel('Nom de la proposition')).toHaveValue('Quota')
  const third = await context.newPage(); await third.goto(path)
  await expect(third.getByRole('status')).toHaveText('Prêt')
  await expect(third.locator('#options li')).toHaveCount(0)
  expect(await third.evaluate(() => localStorage.getItem('un-soir-la-bas-upcoming-v1'))).toBe('legacy-sentinel')
})

test('import explicite versionné, conflit, corruption et données privées rejetés sans remplacement', async ({ page }) => {
  await page.goto(path)
  expect((await api(page, { ...doc, version: 2 })).ok).toBe(false)
  expect((await api(page, { ...doc, trip: { ...doc.trip, family: ['private'] } })).ok).toBe(false)
  expect((await api(page, { ...doc, unexpected: true })).ok).toBe(false)
  expect((await api(page, doc)).ok).toBe(true)
  expect((await api(page, doc)).ok).toBe(false)
  const add = (opt: unknown) => page.evaluate(async opt => { try { await (window as any).proof.store.addOption('trip-1', opt); return true } catch { return false } }, opt)
  expect(await add(option)).toBe(true)
  expect(await add({ ...option, title: 'Conflit' })).toBe(false)
  expect(await add({ ...option, id: 'invalid', privateFamily: 'secret' })).toBe(false)
  expect((await api(page, doc)).ok).toBe(false)
  const read = await api(page, undefined, 'read')
  expect(read.value.trip.plan.options).toEqual([option])
  const corrupt = { ...doc, version: 2 }
  await setRaw(page, corrupt)
  expect(await add({ ...option, id: 'other' })).toBe(false)
  expect((await api(page, undefined, 'read')).ok).toBe(false)
  expect((await api(page, doc)).ok).toBe(false)
  const raw = await page.evaluate(async () => { const db = await new Promise<IDBDatabase>(resolve => { const r = indexedDB.open('isolated-transactional-proof', 1); r.onsuccess = () => resolve(r.result) }); return await new Promise(resolve => { const r = db.transaction('documents').objectStore('documents').get('plan'); r.onsuccess = () => resolve(r.result) }) })
  expect(raw).toEqual(corrupt)
})

test('absence IndexedDB : erreur explicite, aucun repli localStorage', async ({ page }) => {
  await page.goto(path)
  await page.waitForFunction(() => !!(window as any).proof)
  const result = await page.evaluate(async () => {
    localStorage.setItem('un-soir-la-bas-upcoming-v1', 'legacy-sentinel')
    const { openProofStore } = (window as any).proof
    Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true })
    try { await openProofStore('unsupported-proof'); return 'unexpected success' } catch (error) { return String(error) }
  })
  expect(result).toContain('IndexedDB unavailable')
  expect(await page.evaluate(() => localStorage.getItem('un-soir-la-bas-upcoming-v1'))).toBe('legacy-sentinel')
})

 test('formulaire partagé : statut initial et validation de confidentialité du planificateur', async ({ page }) => {
  await page.goto(path); expect((await api(page, doc)).ok).toBe(true)
  await form(page, 'Source privée')
  await expect(page.getByLabel('État factuel')).toHaveValue('to-check')
  await page.getByLabel('URL de la source').fill('https://user:secret@example.org/')
  await page.getByRole('button', { name: 'Ajouter à mes propositions' }).click()
  await expect(page.getByRole('status')).toContainText('Retirez le nom d’utilisateur')
  await expect(page.getByLabel('Nom de la proposition')).toHaveValue('Source privée')
})

test('enveloppe versionnée : plusieurs voyages et carnet lié conservés intégralement', async ({ page }) => {
  await page.goto(path)
  const trips = [{ ...doc.trip, plan: { ...doc.trip.plan, notes: 'Notes à conserver', stops: [{ id: 'step-1', place: 'Palawan', chapterId: 'chapter-1' }] } }, { id: 'trip-2', destination: 'Kyoto', departure: '2027-03-01' }]
  const journals = { version: 1, journals: [{ tripId: 'trip-1', destination: 'Philippines', departure: '2027-01-01', chapters: [{ id: 'chapter-1', title: 'Souvenir', memories: 'Mer', tone: 'Calme', story: 'Récit', media: [], coverId: '', status: 'draft', plannedStep: { tripId: 'trip-1', stepId: 'step-1', place: 'Palawan' } }] }] }
  const input = { version: 2, trips, journals }
  expect((await api(page, input, 'importV2')).ok).toBe(true)
  await form(page, 'Option conservée'); await page.getByRole('button', { name: 'Ajouter à mes propositions' }).click()
  await expect(page.getByRole('status')).toHaveText('Enregistré')
  const saved = (await api(page, undefined, 'read')).value
  expect(saved.journals).toEqual(journals); expect(saved.trips[1]).toEqual(trips[1])
  expect(saved.trips[0].plan.stops).toEqual(trips[0].plan.stops); expect(saved.trips[0].plan.notes).toBe('Notes à conserver')
})

test('import v2 hostile refuse photos, champs privés et rejeu sans écrasement', async ({ page }) => {
  await page.goto(path)
  const base = { version: 2, trips: [doc.trip], journals: { version: 1, journals: [] } }
  expect((await api(page, { ...base, trips: [{ ...doc.trip, family: { private: true } }] }, 'importV2')).ok).toBe(false)
  const chapter = { id: 'c', title: 'Image', memories: '', tone: '', story: '', media: [{ id: 'm', name: 'a', src: 'data:image/jpeg;base64,/9j/2Q==' }], coverId: 'm', status: 'draft' }
  const photos = { version: 1, journals: [{ tripId: 'trip-1', destination: 'Philippines', departure: '2027-01-01', chapters: [chapter] }] }
  expect((await api(page, { ...base, journals: photos }, 'importV2')).ok).toBe(false)
  expect((await api(page, base, 'importV2')).ok).toBe(true)
  expect((await api(page, { ...base, trips: [] }, 'importV2')).ok).toBe(false)
  expect((await api(page, undefined, 'read')).value).toEqual(base)
})
