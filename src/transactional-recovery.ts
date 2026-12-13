import { createId } from './id'
import { validateTrip, type Draft } from './journal'
import { storedDraft } from './media-store'
import { comparableChapter } from './trip-journals'

export const recoveryTable = 'chapter-recovery'
export type RecoveryKey = [scope: string, session: string]
export type LegacyChapterSide = 'historical' | 'mirror' | 'paired'
type RecoverySnapshot = { version: 1; updatedAt: number; draft: Draft; expected: Draft | null; legacySide?: LegacyChapterSide; quickChapterId?: string | null }

const readError = 'Le brouillon transactionnel ne peut pas être lu. Les données existantes sont conservées.'
const writeError = 'La copie de reprise n’a pas pu être enregistrée. Votre travail reste ouvert ici.'

function isSnapshot(value: unknown): value is RecoverySnapshot {
  if (!value || typeof value !== 'object') return false
  const row = value as RecoverySnapshot
  const hasSide = Object.hasOwn(row, 'legacySide')
  const quick = Object.hasOwn(row, 'quickChapterId')
  return Object.keys(row).length === 4 + Number(hasSide) + Number(quick) && row.version === 1 && Number.isFinite(row.updatedAt) &&
    (!hasSide || row.expected !== null && ['historical', 'mirror', 'paired'].includes(row.legacySide ?? '')) &&
    (!quick || !hasSide && row.expected === null && (row.quickChapterId === null || typeof row.quickChapterId === 'string' && row.quickChapterId.length > 0 && row.quickChapterId.length <= 160)) &&
    validateTrip({ version: 1, drafts: [row.draft] }) &&
    row.draft.media.every(photo => !photo.storageRef && photo.src.startsWith('data:image/') && photo.src.length <= 7_000_000) &&
    (row.expected === null || validateTrip({ version: 1, drafts: [row.expected] }) && row.expected.id === row.draft.id &&
      row.expected.media.every(photo => photo.storageRef && photo.src === `idb:media:${photo.storageRef}`))
}

function record<T>(db: IDBDatabase, mode: IDBTransactionMode, action: (table: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(recoveryTable, mode)
    const request = action(tx.objectStore(recoveryTable))
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error ?? new Error('Transaction de reprise interrompue.'))
  })
}

function readScope(db: IDBDatabase, range: IDBKeyRange): Promise<{ key: IDBValidKey; value: unknown }[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(recoveryTable, 'readonly')
    const request = tx.objectStore(recoveryTable).openCursor(range)
    const rows: { key: IDBValidKey; value: unknown }[] = []
    request.onsuccess = () => {
      const cursor = request.result
      if (cursor) { rows.push({ key: cursor.key, value: cursor.value }); cursor.continue() }
    }
    tx.oncomplete = () => resolve(rows)
    tx.onabort = () => reject(tx.error ?? new Error(readError))
  })
}

function claim(db: IDBDatabase, key: RecoveryKey): Promise<(() => void) | undefined> {
  // A lease only assigns a draft slot to one open editor. IDB owns the data
  // and the ordering of writes; no Local Storage reads rely on this lock.
  return new Promise((resolve, reject) => {
    void navigator.locks.request(JSON.stringify([db.name, recoveryTable, key]), { ifAvailable: true }, lease => {
      if (!lease) { resolve(undefined); return }
      return new Promise<void>(release => resolve(release))
    }).catch(reject)
  })
}

function photoData(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error(writeError))
    reader.onerror = reader.onabort = () => reject(new Error(writeError))
    reader.readAsDataURL(blob)
  })
}

export async function openChapterRecovery(db: IDBDatabase, scope: string, openingMedia: ReadonlyMap<string, Blob>, signal?: AbortSignal, openingLegacySide?: LegacyChapterSide) {
  if (!navigator.locks) throw new Error('La protection des brouillons entre onglets est indisponible.')
  if (!scope) throw new Error(readError)
  const range = IDBKeyRange.bound([scope, ''], [scope, '\uffff'])
  const snapshots = await readScope(db, range)
  signal?.throwIfAborted()
  if (!snapshots.every(({ key, value }) => Array.isArray(key) && key.length === 2 && key[0] === scope && typeof key[1] === 'string' && isSnapshot(value))) {
    throw new Error(readError)
  }
  const candidates = snapshots.sort((a, b) => (b.value as RecoverySnapshot).updatedAt - (a.value as RecoverySnapshot).updatedAt)
  let key: RecoveryKey = [scope, createId()]
  let release: (() => void) | undefined
  let snapshot: RecoverySnapshot | undefined
  for (const candidate of candidates) {
    const candidateKey = candidate.key as RecoveryKey
    const releaseCandidate = await claim(db, candidateKey)
    if (!releaseCandidate) continue
    try {
      signal?.throwIfAborted()
      // Another editor might have consumed or updated this slot after listing.
      const current = await record(db, 'readonly', table => table.get(candidateKey))
      signal?.throwIfAborted()
      if (current !== undefined) {
        if (!isSnapshot(current)) throw new Error(readError)
        key = candidateKey
        snapshot = current
        release = releaseCandidate
        break
      }
    } finally { if (release !== releaseCandidate) releaseCandidate() }
  }
  if (!release) release = await claim(db, key)
  if (!release) throw new Error(readError)
  if (signal?.aborted) { release(); signal.throwIfAborted() }
  const releaseSlot = release
  // Do not recalculate a recovered draft's original side from the new view.
  // Older rows have no proof of counterpart absence and must remain drafts.
  let legacySide = snapshot ? snapshot.legacySide : openingLegacySide
  let queue = Promise.resolve()
  let closed = false
  let consumed = false
  const encoded = new WeakMap<Blob, Promise<string>>()
  function enqueue<T>(action: () => Promise<T>) {
    if (closed) return Promise.reject(new Error(writeError))
    const pending = queue.then(() => {
      if (consumed) throw new Error(writeError)
      return action()
    })
    queue = pending.then(() => undefined, () => undefined)
    return pending
  }
  return {
    read: () => snapshot ? { draft: snapshot.draft, expected: snapshot.expected, quickChapterId: snapshot.quickChapterId, error: '' } : { error: '' },
    write: (_scope: string, draft: Draft, expected: Draft | null, quickChapterId?: string | null) => enqueue(async () => {
      const media = await Promise.all(draft.media.map(async photo => {
        if (!photo.storageRef) return photo
        const blob = openingMedia.get(photo.storageRef)
        if (!blob) throw new Error(writeError)
        const pending = encoded.get(blob) ?? photoData(blob)
        encoded.set(blob, pending)
        const { storageRef: _ref, ...copy } = photo
        try { return { ...copy, src: await pending } }
        catch (error) { encoded.delete(blob); throw error }
      }))
      const next: RecoverySnapshot = { version: 1, updatedAt: Date.now(), draft: { ...draft, media }, expected: expected && storedDraft(expected), ...(legacySide ? { legacySide } : {}), ...(quickChapterId !== undefined ? { quickChapterId } : {}) }
      if (!isSnapshot(next)) throw new Error(writeError)
      await record(db, 'readwrite', table => table.put(next, key))
      return ''
    }).catch(() => writeError),
    discard: () => enqueue(async () => { await record(db, 'readwrite', table => table.delete(key)); legacySide = openingLegacySide; return '' }).catch(() => writeError),
    commit: <T>(save: (slot: RecoveryKey, side?: LegacyChapterSide) => Promise<T>) => enqueue(async () => {
      const result = await save(key, legacySide)
      consumed = true
      return result
    }),
    close: () => {
      closed = true
      void queue.then(releaseSlot)
    },
  }
}

export type ChapterRecovery = Awaited<ReturnType<typeof openChapterRecovery>>

export function consumeChapterRecovery(tx: IDBTransaction, key: RecoveryKey, scope: string, draftId: string, expected: Draft | null, legacySide?: LegacyChapterSide, quickChapterId?: string | null) {
  if (key[0] !== scope) throw new Error(readError)
  const table = tx.objectStore(recoveryTable)
  const request = table.get(key)
  request.onsuccess = () => {
    const row: unknown = request.result
    if (!isSnapshot(row) || row.draft.id !== draftId || row.legacySide !== legacySide || row.quickChapterId !== quickChapterId ||
      (row.expected && comparableChapter(row.expected)) !== (expected && comparableChapter(expected))) {
      tx.abort()
      return
    }
    table.delete(key)
  }
}

export function chapterRecoveryScope(tripId: string, chapterId?: string, stepId?: string, mirrorSide = false) {
  return JSON.stringify(['trip', tripId, chapterId === undefined ? stepId === undefined ? ['new'] : ['planned', stepId] : [mirrorSide ? 'edit-legacy-mirror' : 'edit', chapterId]])
}

export function quickMemoryRecoveryScope(tripId: string, date: string) {
  return JSON.stringify(['quick', tripId, date])
}
