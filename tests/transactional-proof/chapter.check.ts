/// <reference types="node" />
import { expect, test, type Page } from '@playwright/test'

const entry = '/tests/transactional-proof/planner.html'

const stop = { id: 'cebu', place: 'Cebu' }
const trip = { id: 'trip-1', destination: 'Philippines', departure: '2027-01-01', plan: { ideas: [], stops: [stop], notes: 'Notes intactes' } }
const neighbour = { id: 'other', destination: 'Kyoto', departure: '2027-02-01' }
const linked = { tripId: trip.id, stepId: stop.id, place: stop.place }
const chapter = (id: string, title: string) => ({ id, title, memories: '', story: `Récit : ${title}`, tone: '', media: [], coverId: '', status: 'draft' })

async function open(page: Page) {
  await page.goto(entry)
  await page.waitForFunction(() => !!(window as any).plannerProof)
}

async function seed(page: Page) {
  await open(page)
  return page.evaluate(async ({ trip, neighbour, neighbourChapter }) => {
    const modulePath = '/src/family-store.ts'
    const { initialState } = await import(/* @vite-ignore */ modulePath)
    const document = {
      version: 3, trip: { version: 1, drafts: [] }, trips: [trip, neighbour],
      journals: { version: 1, journals: [{ tripId: neighbour.id, destination: neighbour.destination, departure: neighbour.departure, chapters: [neighbourChapter] }] },
      family: initialState(), media: new Map(),
    }
    await (window as any).plannerProof.publishTransfer(document)
    return document.family
  }, { trip, neighbour, neighbourChapter: chapter('neighbour-chapter', 'Kyoto intact') })
}

test('un chapitre, sa photo et son lien sont atomiques, sans perdre le plan voisin', async ({ page, context }) => {
  const family = await seed(page)
  const other = await context.newPage()
  await open(other)
  const src = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    return canvas.toDataURL('image/png')
  })
  const draft = { ...chapter('new-chapter', 'Jardin de Cebu'), plannedStep: linked, coverId: 'pixel', media: [{ id: 'pixel', name: 'pixel.png', src }] }
  const attempt = (abort: boolean) => page.evaluate(({ draft, tripId, abort }) => (window as any).plannerProof.saveChapter(tripId, draft, null, abort ? (_: unknown, tx: IDBTransaction) => tx.abort() : undefined), { draft, tripId: trip.id, abort })
  await expect(attempt(true)).rejects.toThrow(/abort/i)
  expect(await other.evaluate(async () => {
    const saved = await (window as any).plannerProof.read()
    return { journals: saved.journals.journals.map((j: any) => j.tripId), media: saved.media.size, stop: saved.trips[0].plan.stops[0] }
  })).toEqual({ journals: [neighbour.id], media: 0, stop })
  await Promise.all([
    attempt(false),
    other.evaluate(tripId => (window as any).plannerProof.updatePlan(tripId, (plan: Record<string, unknown>) => ({ ...plan, notes: 'Mise à jour concurrente' })), trip.id),
  ])
  await page.close()
  const fresh = await context.newPage()
  await open(fresh)
  const result = await fresh.evaluate(async tripId => {
    const saved = await (window as any).plannerProof.read()
    const chapter = saved.journals.journals.find((j: any) => j.tripId === tripId).chapters[0]
    const blob = saved.media.get(chapter.media[0].storageRef)
    const image = await createImageBitmap(blob)
    const width = image.width
    image.close()
    return { chapter, width, photoCount: saved.media.size, trips: saved.trips, neighbour: saved.journals.journals[0], family: saved.family }
  }, trip.id)
  expect(result.chapter).toMatchObject({ id: draft.id, title: draft.title, plannedStep: linked, coverId: 'pixel', media: [{ src: expect.stringMatching(/^idb:media:/) }] })
  expect(result.photoCount).toBe(1)
  expect(result.width).toBe(1)
  expect(result.trips).toEqual([{ ...trip, plan: { ...trip.plan, notes: 'Mise à jour concurrente' } }, neighbour])
  expect(result.neighbour.chapters).toEqual([chapter('neighbour-chapter', 'Kyoto intact')])
  expect(result.family).toEqual(family)
})

test('refuse un chapitre périmé ou une étape retirée, conserve un lien historique existant', async ({ page }) => {
  await seed(page)
  const initial = { ...chapter('chapter', 'Avant'), plannedStep: linked }
  const result = await page.evaluate(async ({ tripId, initial }) => {
    const store = (window as any).plannerProof
    await store.saveChapter(tripId, initial, null)
    await store.updatePlan(tripId, (plan: object) => ({ ...plan, stops: [] }))
    const updated = { ...initial, title: 'Après' }
    await store.saveChapter(tripId, updated, initial)
    const refusal = (error: Error) => error.message
    const stale = await store.saveChapter(tripId, { ...initial, title: 'Périmé' }, initial).catch(refusal)
    const deletedStep = await store.saveChapter(tripId, { ...initial, id: 'second' }, null).catch(refusal)
    const saved = await store.read()
    return { stale, deletedStep, chapters: saved.journals.journals.find((j: any) => j.tripId === tripId).chapters }
  }, { tripId: trip.id, initial })
  expect(result.stale).toMatch(/autre onglet/)
  expect(result.deletedStep).toMatch(/étape.*retirée/)
  expect(result.chapters).toEqual([{ ...initial, title: 'Après' }])
})

test('le vrai atelier attend le commit, garde la saisie à l’abandon et relit la photo en UI', async ({ page, context }) => {
  await seed(page)
  const pixel = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 2
    return canvas.toDataURL('image/png').split(',')[1]
  })
  async function fill(target: Page, title: string) {
    const editor = target.getByTestId('creator')
    await editor.getByLabel('Le titre de votre journée').fill(title)
    await editor.getByLabel('Votre récit, à votre façon').fill('Un récit écrit par le voyageur.')
    await editor.locator('input[type=file]').setInputFiles({ name: 'synthetique.png', mimeType: 'image/png', buffer: Buffer.from(pixel, 'base64') })
    await expect(editor.locator('.media-grid img')).toHaveCount(1)
    await editor.getByRole('button', { name: 'Prévisualiser', exact: true }).click()
    await editor.getByRole('button', { name: 'Ajouter au voyage' }).click()
    return editor
  }
  await page.goto(`${entry}?chapter=new&mode=abort`)
  const editor = await fill(page, 'Ne pas publier')
  await expect(editor.getByRole('alert')).toContainText(/abort/i)
  await expect(editor.getByLabel('Le titre de votre journée')).toHaveValue('Ne pas publier')
  await expect(editor.getByLabel('Votre récit, à votre façon')).toHaveValue('Un récit écrit par le voyageur.')
  await expect(page.getByTestId('custom-chapter')).toHaveCount(0)
  const saving = await context.newPage()
  await saving.goto(`${entry}?chapter=new&mode=hold`)
  const pending = await fill(saving, 'Photo de Cebu')
  await expect(saving.locator('body')).toHaveAttribute('data-held', 'true')
  await expect(pending).toBeVisible()
  await expect(pending.getByRole('status')).toContainText('Enregistrement en cours…')
  await expect(pending.locator('.creator-layout')).toHaveAttribute('inert', '')
  await expect(pending.getByRole('button', { name: 'Ajouter au voyage' })).toBeDisabled()
  await expect(saving.getByTestId('custom-chapter')).toHaveCount(0)
  await saving.evaluate(() => { const channel = new BroadcastChannel('planner-proof-release'); channel.postMessage('release'); channel.close() })
  const committed = saving.getByTestId('custom-chapter')
  await expect(committed.getByRole('heading', { name: 'Photo de Cebu' })).toBeVisible()
  const checkImage = (target: Page) => target.getByRole('img', { name: 'Couverture : synthetique.png' }).evaluate(async (image: HTMLImageElement) => {
    await image.decode()
    return { width: image.naturalWidth, src: image.getAttribute('src') }
  })
  expect(await checkImage(saving)).toEqual({ width: 2, src: expect.stringMatching(/^blob:/) })
  const id = await saving.evaluate(async () => {
    const next = await (window as any).plannerProof.read()
    if (next.media.size !== 1) throw new Error('Unexpected durable pictures')
    return next.journals.journals.find((j: any) => j.tripId === 'trip-1').chapters[0].id
  })
  await saving.close()
  const fresh = await context.newPage()
  await fresh.goto(`${entry}?chapter=${id}`)
  await expect(fresh.getByTestId('custom-chapter').getByRole('heading', { name: 'Photo de Cebu' })).toBeVisible()
  expect(await checkImage(fresh)).toEqual({ width: 2, src: expect.stringMatching(/^blob:/) })
})

test('un abort conserve texte et photo à la réouverture, sans prendre la copie d’un autre onglet', async ({ page, context }) => {
  await seed(page)
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 3
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await page.goto(`${entry}?chapter=new&mode=abort`)
  const editor = page.getByTestId('creator')
  await editor.getByLabel('Le titre de votre journée').fill('Brouillon A')
  await editor.getByLabel('Votre récit, à votre façon').fill('Récit A, intact après abandon.')
  await editor.locator('input[type=file]').setInputFiles({ name: 'reprise.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await expect(editor.locator('.media-grid img')).toHaveCount(1)
  await editor.getByRole('button', { name: 'Prévisualiser', exact: true }).click()
  await editor.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(editor.getByRole('alert')).toContainText(/abort/i)

  const other = await context.newPage()
  await other.goto(`${entry}?chapter=new&mode=abort`)
  const second = other.getByTestId('creator')
  await expect(other.getByTestId('chapter-recovery')).toHaveCount(0)
  await second.getByLabel('Le titre de votre journée').fill('Brouillon B')
  await second.getByLabel('Votre récit, à votre façon').fill('Récit B, indépendant.')
  await second.getByRole('button', { name: 'Prévisualiser', exact: true }).click()
  await second.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(second.getByRole('alert')).toContainText(/abort/i)

  await page.close()
  const reopened = await context.newPage()
  await reopened.goto(`${entry}?chapter=new`)
  await expect(reopened.getByTestId('chapter-recovery')).toContainText('Brouillon A')
  await reopened.getByRole('button', { name: 'Reprendre le chapitre' }).click()
  const resumed = reopened.getByTestId('creator')
  await expect(resumed.getByLabel('Votre récit, à votre façon')).toHaveValue('Récit A, intact après abandon.')
  const width = await resumed.locator('.media-grid img').evaluate(async (img: HTMLImageElement) => { await img.decode(); return img.naturalWidth })
  expect(width).toBe(3)
  await resumed.getByRole('button', { name: 'Prévisualiser', exact: true }).click()
  await resumed.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(reopened.getByTestId('custom-chapter')).toContainText('Brouillon A')
  await other.close()
  await reopened.goto(`${entry}?chapter=new`)
  await expect(reopened.getByTestId('chapter-recovery')).toContainText('Brouillon B')
  await reopened.getByRole('button', { name: 'Abandonner ce brouillon' }).click()
  await expect(reopened.getByTestId('creator')).toBeVisible()
  await reopened.reload()
  await expect(reopened.getByTestId('creator')).toBeVisible()
  await expect(reopened.getByTestId('chapter-recovery')).toHaveCount(0)
})

test('reprendre un brouillon ne substitue pas une version récente à sa base de conflit', async ({ page, context }) => {
  await seed(page)
  const initial = { ...chapter('chapter', 'Base ouverte'), plannedStep: linked }
  const save = (tab: Page, draft: typeof initial, expected: typeof initial | null) => tab.evaluate(({ id, draft, expected }) => (window as any).plannerProof.saveChapter(id, draft, expected), { id: trip.id, draft, expected })
  await save(page, initial, null)
  const editorUrl = `${entry}?chapter=${initial.id}&edit`
  await page.goto(`${editorUrl}&mode=abort`)
  const editor = page.getByTestId('creator')
  await editor.getByLabel('Le titre de votre journée').fill('Mon travail initial')
  await editor.getByRole('button', { name: 'Prévisualiser', exact: true }).click()
  await editor.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(editor.getByRole('alert')).toContainText(/abort/i)
  await page.close()

  const other = await context.newPage()
  await open(other)
  await save(other, { ...initial, title: 'Version concurrente' }, initial)
  const reopened = await context.newPage()
  await reopened.goto(editorUrl)
  await expect(reopened.getByTestId('chapter-recovery')).toContainText('Mon travail initial')
  await reopened.getByRole('button', { name: 'Reprendre le chapitre' }).click()
  const resumed = reopened.getByTestId('creator')
  await resumed.getByRole('button', { name: 'Prévisualiser', exact: true }).click()
  await resumed.getByRole('button', { name: 'Ajouter au voyage' }).click()
  await expect(resumed.getByRole('alert')).toContainText(/changé.*autre onglet/)
  await expect(resumed.getByLabel('Le titre de votre journée')).toHaveValue('Mon travail initial')
  await other.goto(`${entry}?chapter=${initial.id}`)
  await expect(other.getByTestId('custom-chapter')).toContainText('Version concurrente')
  await reopened.reload()
  await expect(reopened.getByTestId('chapter-recovery')).toContainText('Mon travail initial')
})

test('un enregistrement de reprise corrompu bloque son scope, sans altérer ni le carnet ni les autres scopes', async ({ page }) => {
  await seed(page)
  const key = ['["trip","trip-1",["planned","cebu"]]', 'bad-row']
  const original = await page.evaluate(async key => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('isolated-real-planner-proof')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('chapter-recovery', 'readwrite')
      tx.objectStore('chapter-recovery').put({ version: 99, title: 'Ne pas écraser' }, key)
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
    })
    db.close()
    return (window as any).plannerProof.read()
  }, key)
  await page.goto(`${entry}?chapter=new`)
  await expect(page.getByRole('alert')).toContainText('Les données existantes sont conservées')
  await expect(page.getByTestId('creator')).toHaveCount(0)
  await page.goto(`${entry}?chapter=neighbour&edit`)
  await expect(page.getByText('Cette journée n’est plus disponible.')).toBeVisible()
  const result = await page.evaluate(async key => {
    const db = await new Promise<IDBDatabase>(resolve => { const r = indexedDB.open('isolated-real-planner-proof'); r.onsuccess = () => resolve(r.result) })
    const row = await new Promise(resolve => { const r = db.transaction('chapter-recovery').objectStore('chapter-recovery').get(key); r.onsuccess = () => resolve(r.result) })
    db.close()
    return { row, document: await (window as any).plannerProof.read() }
  }, key)
  expect(result.row).toEqual({ version: 99, title: 'Ne pas écraser' })
  expect(result.document).toEqual(original)
})