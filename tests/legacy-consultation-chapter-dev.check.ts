import { test, expect } from '@playwright/test'

test('un chapitre indépendant ne redirige pas une étape en cas de divergence historique', async ({ page }) => {
  await page.goto('/#tools')
  const result = await page.evaluate(async () => {
    const url = '/src/trip-journals.ts'
    const { savePersonalChapter, journalsKey, legacyId, saveChapter } = await import(url) as typeof import('../src/trip-journals')
    const base = { id: 'lie', title: 'Avant', story: 'Texte source', memories: '', tone: '', media: [], coverId: '', status: 'draft' as const }
    const mirror = { ...base, story: 'Texte différent' }
    const linked = [{id:'voyage', destination:'Voyage', departure:'2027-02-17', plan:{ideas:[],notes:'',stops:[{id:'escale',place:'Moalboal',chapterId:base.id}]}}]
    localStorage.setItem('un-soir-la-bas-upcoming-v1', JSON.stringify(linked))
    localStorage.setItem('philippines-trip', JSON.stringify({version:1,drafts:[base]}))
    localStorage.setItem(journalsKey, JSON.stringify({version:1,journals:[{tripId:legacyId,destination:'Philippines',departure:'',chapters:[mirror]}]}))
    const before = {...localStorage}
    let message = ''
    try { await savePersonalChapter({...base,id:'autre'}, null) } catch (error) { message = String(error) }
    const after = {...localStorage}
    await saveChapter('voyage', 'Voyage', '2027-02-17', {...base,id:'nouveau'}, null)
    const journals = JSON.parse(localStorage.getItem(journalsKey)!).journals
    return { before, after, message, original: localStorage.getItem('philippines-trip'),
      mirror: journals.find((j: {tripId: string}) => j.tripId === legacyId).chapters,
      independent: journals.find((j: {tripId: string}) => j.tripId === 'voyage').chapters[0].id }
  })
  expect(result.after).toEqual(result.before)
  expect(result.message).toMatch(/deux versions/)
  expect(result.original).toBe(result.before['philippines-trip'])
  expect(result.mirror).toEqual(JSON.parse(result.before['un-soir-la-bas-journals-v1']).journals[0].chapters)
  expect(result.independent).toBe('nouveau')
})

test('édition indépendante, lien inchangé et refus tardif sans effet sur les blobs tiers', async ({ page }) => {
  await page.goto('/')
  const result = await page.evaluate(async () => {
    const moduleUrl = '/src/trip-journals.ts'
    const { saveChapter, journalsKey } = await import(moduleUrl) as typeof import('../src/trip-journals')
    const base = { id: 'chap', title: 'Avant', story: 'Avant', memories: '', tone: '', media: [], coverId: '', status: 'draft' as const }
    const link = { tripId: 'fixture', stepId: 'stop', place: 'Lieu fictif' }
    const linked = { ...base, id: 'linked', plannedStep: link }
    const original = { version: 1, journals: [{ tripId: 'fixture', destination: 'Lieu synthétique', departure: '', chapters: [base, linked] }] }
    localStorage.setItem(journalsKey, JSON.stringify(original))
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('un-soir-la-bas-media-v1', 1); r.onupgradeneeded = () => r.result.createObjectStore('blobs', { keyPath: 'id' }); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
    await new Promise<void>((resolve, reject) => { const t = db.transaction('blobs', 'readwrite'); t.objectStore('blobs').add({ id: 'existing-unreferenced', mime: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer }); t.oncomplete = () => resolve(); t.onerror = () => reject(t.error) }); db.close()
    const photo = { id: 'photo', name: 'fixture.png', src: 'data:image/png;base64,iVBORw0KGgo=' }
    const rawBefore = localStorage.getItem(journalsKey)
    let earlyError = ''
    try { await saveChapter('fixture', 'Lieu synthétique', '', { ...base, plannedStep: link, media: [photo], coverId: 'photo' }, base) } catch (e) { earlyError = String(e) }
    let removeError = ''
    try { await saveChapter('fixture', 'Lieu synthétique', '', { ...base, id: 'linked' }, linked) } catch (e) { removeError = String(e) }
    const rawAfter = localStorage.getItem(journalsKey)
    await saveChapter('fixture', 'Lieu synthétique', '', { ...base, title: 'Texte indépendant', media: [photo], coverId: 'photo' }, base)
    const first = JSON.parse(localStorage.getItem(journalsKey)!).journals[0].chapters[0]
    await saveChapter('fixture', 'Lieu synthétique', '', { ...linked, story: 'Lien conservé' }, linked)
    const afterLink = JSON.parse(localStorage.getItem(journalsKey)!).journals[0].chapters[1]
    const records = async () => { const d = await new Promise<IDBDatabase>(resolve => { const r = indexedDB.open('un-soir-la-bas-media-v1', 1); r.onsuccess = () => resolve(r.result) }); const all = await new Promise<{ id: string; bytes: ArrayBuffer }[]>(resolve => { const r = d.transaction('blobs').objectStore('blobs').getAll(); r.onsuccess = () => resolve(r.result) }); d.close(); return all.map(x => ({ id: x.id, bytes: Array.from(new Uint8Array(x.bytes)) })).sort((a,b) => a.id.localeCompare(b.id)) }
    const beforeRecords = await records()
    const prototype = IDBObjectStore.prototype; const add = prototype.add; const put = prototype.put
    const intercept = function(this: IDBObjectStore, method: typeof add, value: unknown, key?: IDBValidKey) {
      this.transaction.addEventListener('complete', () => { const data = JSON.parse(localStorage.getItem(journalsKey)!); data.journals[0].chapters[0].plannedStep = link; localStorage.setItem(journalsKey, JSON.stringify(data)) }, { once: true })
      return Reflect.apply(method, this, key === undefined ? [value] : [value, key])
    }
    prototype.add = function(value, key) { return intercept.call(this, add, value, key) }
    prototype.put = function(value, key) { return intercept.call(this, put, value, key) }
    let error = ''
    try { await saveChapter('fixture', 'Lieu synthétique', '', { ...first, title: 'Rejeté', media: [...first.media, { ...photo, id: 'photo2' }] }, first) } catch (e) { error = String(e) }
    prototype.add = add; prototype.put = put
    return { first, afterLink, earlyError, removeError, rawBefore, rawAfter, beforeRecords, afterRecords: await records(), error, final: JSON.parse(localStorage.getItem(journalsKey)!).journals[0].chapters[0] }
  })
  expect(result.earlyError).toContain('consultation')
  expect(result.removeError).toContain('consultation')
  expect(result.rawAfter).toBe(result.rawBefore)
  expect(result.first.title).toBe('Texte indépendant')
  expect(result.first.media[0].src).toMatch(/^idb:media:/)
  expect(result.afterLink.plannedStep).toEqual({ tripId: 'fixture', stepId: 'stop', place: 'Lieu fictif' })
  expect(result.afterLink.story).toBe('Lien conservé')
  expect(result.beforeRecords).toContainEqual({ id: 'existing-unreferenced', bytes: [1, 2, 3] })
  expect(result.error).toContain('consultation')
  expect(result.afterRecords).toEqual(result.beforeRecords)
  expect(result.final.title).toBe('Texte indépendant')
  expect(result.final.plannedStep.stepId).toBe('stop')
})

test('si le carnet principal ne peut pas être rétabli, sa photo publiée reste lisible', async ({ page }) => {
  await page.goto('/')
  const result = await page.evaluate(async () => {
    const moduleUrl = '/src/trip-journals.ts'
    const { savePersonalChapter, journalsKey } = await import(moduleUrl) as typeof import('../src/trip-journals')
    const key = 'philippines-trip'
    const base = { id: 'chapter', title: 'Avant', story: 'Avant', memories: '', tone: '', media: [], coverId: '', status: 'draft' as const }
    const before = JSON.stringify({ version: 1, drafts: [base] })
    localStorage.setItem(key, before)
    const set = Storage.prototype.setItem
    let blocked = 0
    Storage.prototype.setItem = function (name, value) {
      if (this === localStorage && (name === journalsKey || (name === key && value === before))) {
        blocked++
        throw new DOMException('Stockage injecté', 'QuotaExceededError')
      }
      return set.call(this, name, value)
    }
    let message = ''
    try {
      await savePersonalChapter({ ...base, title: 'Après', coverId: 'photo', media: [{ id: 'photo', name: 'fixture.png', src: 'data:image/png;base64,iVBORw0KGgo=' }] }, base)
    } catch (error) { message = String(error) }
    finally { Storage.prototype.setItem = set }
    const stored = JSON.parse(localStorage.getItem(key)!).drafts[0]
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('un-soir-la-bas-media-v1')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const record = await new Promise<{ bytes: ArrayBuffer } | undefined>((resolve, reject) => {
        const request = db.transaction('blobs').objectStore('blobs').get(stored.media[0].storageRef)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      return { blocked, message, title: stored.title, bytes: record && Array.from(new Uint8Array(record.bytes)) }
    } finally { db.close() }
  })
  expect(result.blocked).toBe(2)
  expect(result.title).toBe('Après')
  expect(result.bytes).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
  expect(result.message).toContain('rétablissement du carnet principal est incomplet')
})
