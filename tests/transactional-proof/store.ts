// Isolated proof only: no production entry imports this module.
import { validateUpcomingTrips } from '../../src/upcoming-trips'
import type { SourcedOption, UpcomingTrip } from '../../src/upcoming-trips'
import { validateJournals } from '../../src/trip-journals'
import type { Journals } from '../../src/trip-journals'

type Document = { version: 1; trip: UpcomingTrip } | { version: 2; trips: UpcomingTrip[]; journals: Journals }
type Staged = (store: IDBObjectStore, tx: IDBTransaction) => void
const key = 'plan'

function validDocument(value: unknown): value is Document {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const doc = value as Record<string, unknown>
  if (doc.version === 1) return Object.keys(doc).length === 2 && validateUpcomingTrips([doc.trip]) && !!(doc.trip as UpcomingTrip).plan
  if (doc.version !== 2 || Object.keys(doc).length !== 3 || !validateUpcomingTrips(doc.trips) || !validateJournals(doc.journals)) return false
  // This proof has no media store: do not import references or photo bytes it cannot own.
  return doc.journals.journals.every(journal => journal.chapters.every(chapter => chapter.media.length === 0))
}

export async function openProofStore(name: string) {
  if (!globalThis.indexedDB) throw new Error('IndexedDB unavailable')
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => { request.result.createObjectStore('documents') }
    let blocked = false
    request.onsuccess = () => { if (blocked) request.result.close(); else resolve(request.result) }
    request.onerror = () => reject(request.error ?? new Error('Cannot open database'))
    request.onblocked = () => { blocked = true; reject(new Error('Database blocked')) }
  })
  db.onversionchange = () => db.close()

  function mutate(update: (current: unknown) => Document, staged?: Staged): Promise<Document> {
    return new Promise((resolve, reject) => {
      let result: Document | undefined
      let failure: unknown
      let tx: IDBTransaction
      try {
        tx = db.transaction('documents', 'readwrite')
        const store = tx.objectStore('documents')
        const request = store.get(key)
        request.onsuccess = () => {
          try {
            // Never await between get and put: both belong to the same IDB transaction.
            result = update(request.result)
            if (!validDocument(result)) throw new Error('Invalid document')
            store.put(result, key)
            staged?.(store, tx)
          } catch (error) { failure = error; tx.abort() }
        }
        tx.oncomplete = () => result ? resolve(result) : reject(new Error('Missing result'))
        tx.onabort = () => reject(failure ?? tx.error ?? new Error('Transaction aborted'))
      } catch (error) { reject(error) }
    })
  }

  return {
    close: () => db.close(),
    // Explicit import, never automatic localStorage access; refuse replacement or replay.
    importV1: (input: unknown) => mutate(current => {
      if (current !== undefined) throw new Error('Document already exists')
      if (!validDocument(input)) throw new Error('Invalid or unsupported import')
      return structuredClone(input)
    }),
    importV2: (input: unknown) => mutate(current => {
      if (current !== undefined) throw new Error('Document already exists')
      if (!validDocument(input) || input.version !== 2) throw new Error('Invalid or unsupported import')
      return structuredClone(input)
    }),
    addOption: (tripId: string, option: SourcedOption, staged?: Staged) => mutate(current => {
      if (!validDocument(current)) throw new Error('Missing, corrupt or unsupported document')
      const trip = current.version === 1 ? current.trip : current.trips.find(item => item.id === tripId)
      if (!trip || trip.id !== tripId || !trip.plan) throw new Error('Trip conflict')
      const plan = trip.plan!
      if ((plan.options ?? []).some(item => item.id === option.id)) throw new Error('Option conflict')
      if (option.date && (option.date < trip.departure || (trip.endDate && option.date > trip.endDate))) throw new Error('Date outside trip')
      const updated = { ...trip, plan: { ...plan, options: [...(plan.options ?? []), option] } }
      return current.version === 1 ? { version: 1, trip: updated } : { ...current, trips: current.trips.map(item => item.id === tripId ? updated : item) }
    }, staged),
    read: () => new Promise<Document>((resolve, reject) => {
      try {
        const tx = db.transaction('documents', 'readonly')
        const request = tx.objectStore('documents').get(key)
        let result: Document | undefined
        request.onsuccess = () => { if (validDocument(request.result)) result = request.result }
        tx.oncomplete = () => result ? resolve(result) : reject(new Error('Missing, corrupt or unsupported document'))
        tx.onabort = () => reject(tx.error ?? new Error('Read aborted'))
      } catch (error) { reject(error) }
    }),
  }
}
