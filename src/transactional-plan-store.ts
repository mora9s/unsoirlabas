import { validateUpcomingTrips } from './upcoming-trips'
import type { PlanStop, SourcedOption, UpcomingTrip } from './upcoming-trips'
import { comparableChapter, legacyId, replaceChapter, validateJournals } from './trip-journals'
import type { Journals } from './trip-journals'
import type { Draft } from './journal'
import { checkPortableBackup, stageChapterPhotos, transferMediaReferences, validateTransferDocument } from './transactional-transfer'
import type { TransferDocument } from './transactional-transfer'
import { assertPortableZip } from './archive'
import { reviewLegacyUpdate, validLegacyCheckpoint, type LegacyCheckpoint, type LegacyReconciliation } from './transactional-reconciliation'
import { createId } from './id'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type { FamilyState } from './family-store'
import { assertPortableFamily } from './transfer-pair'
import { chapterRecoveryScope, consumeChapterRecovery, openChapterRecovery, quickMemoryRecoveryScope, recoveryTable, type LegacyChapterSide, type RecoveryKey } from './transactional-recovery'

type Document = { version: 1; trip: UpcomingTrip } | { version: 2; trips: UpcomingTrip[]; journals: Journals } | TransferDocument
type Staged = (store: IDBObjectStore, tx: IDBTransaction) => void
type RevisionFence = { kind: 'reconciliation' | 'chapter'; revision: string }
const key = 'plan'
const revisionKey = 'revision'
const chapterRevisionChanged = Symbol('chapter revision changed')
const checkpointKey = 'legacy-checkpoint'
const beforePrefix = 'legacy-before:'
const separatePrefix = 'legacy-separate:'
const separateRange = () => IDBKeyRange.bound(separatePrefix, `${separatePrefix}\uffff`)
const maxBeforeCopies = 8
const beforeRange = () => IDBKeyRange.bound(beforePrefix, `${beforePrefix}\uffff`)

function validDocument(value: unknown): value is Document {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const doc = value as Record<string, unknown>
  if (doc.version === 1) return Object.keys(doc).length === 2 && validateUpcomingTrips([doc.trip]) && !!(doc.trip as UpcomingTrip).plan
  if (doc.version === 3) return validateTransferDocument(doc)
  if (doc.version !== 2 || Object.keys(doc).length !== 3 || !validateUpcomingTrips(doc.trips) || !validateJournals(doc.journals)) return false
  // This proof has no media store: do not import references or photo bytes it cannot own.
  return doc.journals.journals.every(journal => journal.chapters.every(chapter => chapter.media.length === 0))
}

function assertPortableDomains(before: TransferDocument | undefined, next: TransferDocument) {
  if (before?.family !== next.family) assertPortableFamily(next.family)
  if (before?.trip !== next.trip || before.trips !== next.trips || before.journals !== next.journals || before.media !== next.media) {
    assertPortableZip(next.trip, { upcomingTrips: next.trips, personalJournals: next.journals }, next.media)
  }
}

export async function openProofStore(name: string) {
  if (!globalThis.indexedDB) throw new Error('IndexedDB unavailable')
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    // Fence older dedicated-workspace binaries which could write without the
    // portable-save and recovery guards. Their onversionchange closes the DB.
    const request = indexedDB.open(name, 4)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains('documents')) db.createObjectStore('documents')
      if (!db.objectStoreNames.contains(recoveryTable)) db.createObjectStore(recoveryTable)
    }
    let blocked = false
    request.onsuccess = () => { if (blocked) request.result.close(); else resolve(request.result) }
    request.onerror = () => reject(request.error ?? new Error('Cannot open database'))
    request.onblocked = () => { blocked = true; reject(new Error('Database blocked')) }
  })
  db.onversionchange = () => db.close()

  function mutate<T extends Document = Document>(update: (current: unknown, exists: boolean) => T, staged?: Staged, includeRecovery = false, fence?: RevisionFence): Promise<T> {
    return new Promise((resolve, reject) => {
      let result: T | undefined
      let failure: unknown
      let tx: IDBTransaction
      try {
        tx = db.transaction(includeRecovery ? ['documents', recoveryTable] : 'documents', 'readwrite')
        const store = tx.objectStore('documents')
        const request = store.get(key)
        const revision = fence ? store.get(revisionKey) : undefined
        const reconciliation = fence?.kind === 'reconciliation' ? fence : undefined
        const drafts = reconciliation ? tx.objectStore(recoveryTable).count() : undefined
        const beforeCopies = reconciliation ? store.count(beforeRange()) : undefined
        const count = store.count(key)
        count.onsuccess = () => {
          try {
            // Never await between get and put: both belong to the same IDB transaction.
            if (fence && revision?.result !== fence.revision) {
              if (fence.kind === 'chapter') throw chapterRevisionChanged
              throw new Error('La nouvelle copie a changé depuis l’aperçu. Vérifiez les sauvegardes à nouveau.')
            }
            if (drafts?.result) throw new Error('Un brouillon est en cours dans la nouvelle copie. Enregistrez-le avant de reprendre les changements.')
            if (beforeCopies && beforeCopies.result >= maxBeforeCopies) throw new Error('La limite de copies de sécurité est atteinte. Aucun fichier existant n’est supprimé.')
            result = update(request.result, count.result > 0)
            if (!validDocument(result)) throw new Error('Invalid document')
            if (result.version === 3 && fence?.kind !== 'chapter') {
              const before = request.result as Document | undefined
              assertPortableDomains(before?.version === 3 ? before : undefined, result)
            }
            if (reconciliation) store.add(request.result, `${beforePrefix}${new Date().toISOString()}:${reconciliation.revision}`)
            store.put(result, key)
            if (result.version === 3) store.put(createId(), revisionKey)
            staged?.(store, tx)
          } catch (error) { failure = error; tx.abort() }
        }
        tx.oncomplete = () => result ? resolve(result) : reject(new Error('Missing result'))
        tx.onabort = () => reject(failure ?? tx.error ?? new Error('La modification n’a pas été enregistrée. Réessayez.'))
      } catch (error) { reject(error) }
    })
  }

  const channel = new BroadcastChannel(`transactional-plan:${name}`)
  function notify() {
    // Notifications only refresh views; failure cannot undo a commit.
    try { channel.postMessage('refresh') } catch { /* the committed write remains authoritative */ }
  }
  type Plan = NonNullable<UpcomingTrip['plan']>
  const emptyPlan = (): Plan => ({ ideas: [], stops: [], notes: '', options: [] })
  function readChapterBase(): Promise<{ document: TransferDocument; revision: string }> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('documents', 'readonly')
      const table = tx.objectStore('documents')
      const document = table.get(key)
      const revision = table.get(revisionKey)
      tx.oncomplete = () => {
        if (!validateTransferDocument(document.result) || typeof revision.result !== 'string' || !revision.result) {
          reject(new Error('Le carnet transactionnel est absent ou invalide.'))
        } else resolve({ document: document.result, revision: revision.result })
      }
      tx.onabort = () => reject(tx.error ?? new Error('Lecture du carnet interrompue.'))
    })
  }
  async function commitPortableChapter(project: (base: TransferDocument) => TransferDocument, stage?: Staged, includeRecovery = false) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const { document, revision } = await readChapterBase()
      const candidate = project(document)
      try { await checkPortableBackup(candidate) }
      catch { throw new Error('Cette modification dépasserait les limites de la sauvegarde portable ou contient une photo illisible. Aucun changement n’a été enregistré ; votre brouillon reste disponible.') }
      // Compression et décodage se font hors transaction. Ne publier que la
      // copie vérifiée contre la révision qui a servi à la produire.
      try {
        const result = await mutate<TransferDocument>(() => candidate, stage, includeRecovery, { kind: 'chapter', revision })
        notify()
        return result
      } catch (error) { if (error !== chapterRevisionChanged) throw error }
    }
    throw new Error('Le carnet a été modifié pendant la vérification. Réessayez l’enregistrement ; votre brouillon reste disponible.')
  }
  function readDocument<T extends Document>(validate: (value: unknown) => value is T, missingAllowed: boolean, recordKey = key): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction('documents', 'readonly')
        const request = tx.objectStore('documents').get(recordKey)
        const count = tx.objectStore('documents').count(recordKey)
        tx.oncomplete = () => {
          if (count.result === 0 && missingAllowed) resolve(undefined)
          else if (validate(request.result)) resolve(request.result)
          else reject(new Error('Missing, corrupt or unsupported document'))
        }
        tx.onabort = () => reject(tx.error ?? new Error('Read aborted'))
      } catch (error) { reject(error) }
    })
  }
  return {
    subscribe: (refresh: () => void) => { channel.addEventListener('message', refresh); return () => channel.removeEventListener('message', refresh) },
    readTransfer: () => readDocument(validateTransferDocument, true),
    saveSeparateLegacy: async (input: TransferDocument) => {
      const snapshot = structuredClone(input)
      if (!validateTransferDocument(snapshot)) throw new Error('Copie séparée invalide.')
      await checkPortableBackup(snapshot)
      let estimate: StorageEstimate | undefined
      try { estimate = await navigator.storage?.estimate?.() } catch { /* no reliable estimate; do not attempt to store the copy */ }
      const { quota, usage } = estimate ?? {}
      if (typeof quota !== 'number' || typeof usage !== 'number' || !Number.isFinite(quota) || !Number.isFinite(usage) || quota < 0 || usage < 0) {
        throw new Error('Capacité locale inconnue. Aucune copie séparée enregistrée.')
      }
      const bytes = JSON.stringify({ ...snapshot, media: [] }).length * 2 + [...snapshot.media.values()].reduce((sum, blob) => sum + blob.size, 0)
      if (quota - usage < bytes * 2 + 10 * 1024 * 1024) throw new Error('Espace local insuffisant. Aucune copie séparée enregistrée.')
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('documents', 'readwrite')
        const table = tx.objectStore('documents')
        const count = table.count(separateRange())
        let failure: Error | undefined
        count.onsuccess = () => {
          if (count.result >= 4) { failure = new Error('Limite de quatre copies séparées atteinte. Aucune copie existante n’est effacée.'); tx.abort(); return }
          table.add(snapshot, `${separatePrefix}${new Date().toISOString()}:${createId()}`)
        }
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(failure ?? tx.error ?? new Error('Copie séparée non enregistrée.'))
      })
      notify()
    },
    separateLegacyKeys: () => new Promise<{ id: string; createdAt: string }[]>((resolve, reject) => {
      const tx = db.transaction('documents', 'readonly')
      const request = tx.objectStore('documents').getAllKeys(separateRange())
      tx.oncomplete = () => {
        const rows = request.result.map(id => ({ id: String(id), createdAt: String(id).slice(separatePrefix.length, separatePrefix.length + 24) })).reverse()
        if (rows.some(row => !Number.isFinite(Date.parse(row.createdAt)))) reject(new Error('Copie séparée non identifiable.'))
        else resolve(rows)
      }
      tx.onabort = () => reject(tx.error ?? new Error('Lecture des copies séparées interrompue.'))
    }),
    readSeparateLegacy: (id: string) => {
      if (!id.startsWith(separatePrefix)) throw new Error('Copie séparée inconnue.')
      return readDocument(validateTransferDocument, false, id)
    },
    beforeReconciliationKeys: () => new Promise<{ id: string; createdAt: string }[]>((resolve, reject) => {
      const tx = db.transaction('documents', 'readonly')
      const request = tx.objectStore('documents').getAllKeys(beforeRange())
      tx.oncomplete = () => {
        const rows = request.result.map(id => ({ id: String(id), createdAt: String(id).slice(beforePrefix.length, beforePrefix.length + 24) })).reverse()
        if (rows.some(row => !Number.isFinite(Date.parse(row.createdAt)))) reject(new Error('Une copie de sécurité ne peut pas être identifiée.'))
        else resolve(rows)
      }
      tx.onabort = () => reject(tx.error ?? new Error('Lecture des copies de sécurité interrompue.'))
    }),
    readBeforeReconciliation: (id: string) => {
      if (!id.startsWith(beforePrefix)) throw new Error('Copie de sécurité inconnue.')
      return readDocument(validateTransferDocument, false, id)
    },
    previewLegacyUpdate: async (pair: Parameters<typeof reviewLegacyUpdate>[0]) => {
      const snapshot = await new Promise<{ document: TransferDocument; checkpoint: LegacyCheckpoint; revision: string }>((resolve, reject) => {
        const tx = db.transaction('documents', 'readonly')
        const table = tx.objectStore('documents')
        const document = table.get(key)
        const checkpoint = table.get(checkpointKey)
        const revision = table.get(revisionKey)
        tx.oncomplete = () => {
          if (!validateTransferDocument(document.result) || !validLegacyCheckpoint(checkpoint.result) || typeof revision.result !== 'string' || !revision.result) {
            reject(new Error('Aucun transfert de référence vérifiable. Conservez les deux copies séparées.'))
          } else resolve({ document: document.result, checkpoint: checkpoint.result, revision: revision.result })
        }
        tx.onabort = () => reject(tx.error ?? new Error('Lecture du point de reprise interrompue.'))
      })
      const preview = await reviewLegacyUpdate(pair, snapshot.document, snapshot.checkpoint, snapshot.revision)
      if (preview.kind === 'refused') return preview
      // Recovery of the preimage uses the portable pair. Verify that exact
      // path on the same snapshot before offering to replace any of its values.
      // The write-side revision check still fences all later edits.
      try {
        await checkPortableBackup(snapshot.document)
      } catch {
        throw new Error('La copie actuelle ne peut pas être sauvegardée intégralement dans ce format. Aucun changement n’a été repris.')
      }
      assertPortableDomains(undefined, preview.document)
      return preview
    },
    applyLegacyUpdate: async (preview: LegacyReconciliation) => {
      const plan = structuredClone(preview)
      if (plan.kind !== 'ready' || !validLegacyCheckpoint(plan.checkpoint) || typeof plan.revision !== 'string' || !plan.revision) throw new Error('Aperçu de reprise invalide.')
      await mutate(current => {
        if (!validateTransferDocument(current)) throw new Error('La copie locale est invalide. Aucun changement n’a été repris.')
        return plan.document
      }, table => { table.put(plan.checkpoint, checkpointKey) }, true, { kind: 'reconciliation', revision: plan.revision })
      notify()
    },
    updateFamily: async (operation: (family: FamilyState) => FamilyState) => {
      const result = await mutate<TransferDocument>(current => {
        if (!validateTransferDocument(current)) throw new Error('La préparation locale est absente ou invalide.')
        const family = operation(structuredClone(current.family))
        return { ...current, family }
      })
      notify()
      return result.family
    },
    ensureFamilyTrip: async (trip: UpcomingTrip) => {
      await mutate<TransferDocument>(current => {
        if (!validateTransferDocument(current)) throw new Error('Le document de voyage est absent ou invalide.')
        if (current.trips.some(item => item.id === trip.id) || current.journals.journals.some(item => item.tripId === trip.id)) return current
        return { ...current, trips: [...current.trips, trip] }
      })
      notify()
    },
    updateTripMetadata: async (operation: (trips: UpcomingTrip[]) => UpcomingTrip[] | null) => {
      const result = await mutate<TransferDocument>(current => {
        if (!validateTransferDocument(current)) throw new Error('Le document de voyage est absent ou invalide.')
        const trips = operation(structuredClone(current.trips))
        if (!trips || !validateUpcomingTrips(trips)) throw new Error('Les voyages ont changé ou une limite est atteinte. Aucun changement enregistré.')
        const previous = new Map(current.trips.map(trip => [trip.id, trip]))
        if (trips.some(trip => !previous.has(trip.id) && current.journals.journals.some(journal => journal.tripId === trip.id))) {
          throw new Error('Un carnet porte déjà cet identifiant. Aucun changement enregistré.')
        }
        const metadata = new Map(trips.map(trip => [trip.id, trip]))
        const journals = { ...current.journals, journals: current.journals.journals.map(journal => {
          const trip = metadata.get(journal.tripId)
          const before = previous.get(journal.tripId)
          if (!trip || !before) return journal // Retirer la préparation ne retire jamais le carnet.
          return {
            ...journal,
            destination: trip.destination !== before.destination ? trip.destination : journal.destination,
            departure: trip.departure !== before.departure ? trip.departure : journal.departure,
          }
        }) }
        return { ...current, trips, journals }
      })
      notify()
      return result
    },
    openChapterRecovery: (scope: string, media: ReadonlyMap<string, Blob>, signal?: AbortSignal, side?: LegacyChapterSide) => openChapterRecovery(db, scope, media, signal, side),
    removeMapStop: async (tripId: string, opening: PlanStop, shown: PlanStop[]) => {
      const stopId = opening.id
      const openingStop = JSON.stringify(opening)
      const shownRoute = JSON.stringify(shown)
      const changeRoute = (current: unknown, update: (route: PlanStop[], chapters: Draft[]) => PlanStop[]): TransferDocument => {
        if (!validateTransferDocument(current)) throw new Error('Le document de voyage est absent ou invalide.')
        const trip = current.trips.find(item => item.id === tripId)
        if (!trip?.plan) throw new Error('Le parcours de ce voyage n’est plus disponible.')
        const chapters = current.journals.journals.find(journal => journal.tripId === tripId)?.chapters ?? []
        const plan = { ...trip.plan, stops: update(trip.plan.stops, chapters) }
        return { ...current, trips: current.trips.map(item => item.id === tripId ? { ...trip, plan } : item) }
      }
      let before!: PlanStop[]
      let after!: string
      let removed!: PlanStop
      let alreadyOrphaned = false
      await mutate(current => changeRoute(current, (route, chapters) => {
        const stop = route.find(item => item.id === stopId)
        if (!stop || JSON.stringify(stop) !== openingStop || JSON.stringify(route) !== shownRoute) {
          throw new Error('Le parcours a changé dans un autre onglet. Rouvrez l’étape avant de la retirer.')
        }
        before = route
        removed = stop
        alreadyOrphaned = !!stop.chapterId && !chapters.some(chapter => chapter.id === stop.chapterId)
        const next = route.filter(item => item.id !== stopId)
        after = JSON.stringify(next)
        return next
      }))
      notify()
      // Only a committed removal can issue this one-shot inverse. It takes no
      // replacement input, so it cannot introduce arbitrary missing references.
      let spent = false
      let pending = false
      return async () => {
        if (spent || pending) throw new Error('Annulation indisponible.')
        pending = true
        try {
          await mutate(current => changeRoute(current, (route, chapters) => {
            if (JSON.stringify(route) !== after) throw new Error('Le parcours a changé depuis ce retrait. Annulation indisponible.')
            if (!alreadyOrphaned && removed.chapterId && !chapters.some(chapter => chapter.id === removed.chapterId)) {
              throw new Error('Le chapitre lié a disparu depuis ce retrait. Annulation indisponible.')
            }
            return before
          }))
          spent = true
          notify()
        } finally { pending = false }
      }
    },
    updatePlan: async (tripId: string, operation: (plan: Plan) => Plan, expectedStay?: Plan['stay'], compareStay = false, staged?: Staged) => {
      const result = await mutate(current => {
        if (!validDocument(current) || current.version === 1) throw new Error('Enveloppe absente ou invalide')
        const trip = current.trips.find(item => item.id === tripId)
        if (!trip || current.trips.filter(item => item.id === tripId).length !== 1) throw new Error('Voyage absent ou ambigu')
        if (compareStay && JSON.stringify(trip.plan?.stay) !== JSON.stringify(expectedStay)) throw new Error('Cette préparation a changé dans un autre onglet.')
        const plan = trip.plan ?? emptyPlan()
        const next = operation(structuredClone(plan))
        const optionDatesBefore = new Map((plan.options ?? []).map(option => [option.id, option.date]))
        if (next.options?.some(option => option.date && option.date !== optionDatesBefore.get(option.id) &&
          (option.date < trip.departure || (trip.endDate && option.date > trip.endDate)))) {
          throw new Error('La date de la proposition doit être comprise entre le départ et la fin du voyage.')
        }
        if (current.version === 3) {
          const linksBefore = new Map(plan.stops.map(stop => [stop.id, stop.chapterId]))
          const chapters = current.journals.journals.find(journal => journal.tripId === tripId)?.chapters ?? []
          if (next.stops.some(stop => stop.chapterId && stop.chapterId !== linksBefore.get(stop.id) && !chapters.some(chapter => chapter.id === stop.chapterId))) {
            throw new Error('Ce chapitre n’est plus disponible dans le carnet de ce voyage. Aucun lien n’a été enregistré.')
          }
        }
        return { ...current, trips: current.trips.map(item => item.id === tripId ? { ...item, plan: next } : item) }
      }, staged)
      notify()
      return result
    },
    saveChapter: async (tripId: string, input: Draft, expected: Draft | null, staged?: Staged, recovery?: RecoveryKey, openingHadTrip?: boolean, side?: LegacyChapterSide) => {
      const opening = expected && comparableChapter(expected)
      const next = await stageChapterPhotos(structuredClone(input))
      const project = (current: TransferDocument): TransferDocument => {
        const trip = current.trips.find(item => item.id === tripId)
        const journal = current.journals.journals.find(item => item.tripId === tripId)
        const historical = tripId === legacyId
        const original = historical ? current.trip.drafts.find(item => item.id === next.chapter.id) : undefined
        const mirrored = journal?.chapters.find(item => item.id === next.chapter.id)
        const previous = historical && side !== 'mirror' ? original : mirrored
        if (opening === null ? Boolean(previous) : !previous || comparableChapter(previous) !== opening) {
          throw new Error('Cette journée a changé ou a été supprimée dans un autre onglet. Votre travail reste ouvert ici.')
        }
        if (historical) {
          if (opening !== null && !side) throw new Error('Ce brouillon ancien ne permet pas de vérifier les deux copies. Copiez son texte avant de rouvrir la journée.')
          if (opening === null ? Boolean(original || mirrored)
            : side === 'paired' ? !mirrored || comparableChapter(mirrored) !== opening
              : side === 'historical' ? Boolean(mirrored) : Boolean(original)) {
            throw new Error('Les deux versions de cette journée d’origine diffèrent ou ont changé. Aucune n’a été remplacée.')
          }
        }
        const identity = journal ?? (historical ? { tripId, destination: 'Philippines', departure: '' } : trip && { tripId, destination: trip.destination, departure: trip.departure })
        if (!identity || (!historical && !trip && (openingHadTrip || !previous))) throw new Error('Ce voyage a été retiré. Votre travail reste ouvert ici ; copiez-le avant de quitter cette page.')
        const link = next.chapter.plannedStep
        const priorLink = previous?.plannedStep
        if (previous && (link?.tripId !== priorLink?.tripId || link?.stepId !== priorLink?.stepId || link?.place !== priorLink?.place)) {
          throw new Error('Le lien d’origine ne peut pas être remplacé depuis cet atelier.')
        }
        if (!previous && link && (link.tripId !== tripId || !trip?.plan?.stops.some(item => item.id === link.stepId && item.place === link.place))) {
          throw new Error('Cette étape a changé ou a été retirée. Votre travail reste ouvert ici.')
        }
        const priorRefs = new Set(previous?.media.map(item => item.storageRef))
        const media = new Map(current.media)
        for (const [ref, blob] of next.media) {
          if (media.has(ref)) throw new Error('Un identifiant de photo existe déjà. Réessayez l’enregistrement.')
          media.set(ref, blob)
        }
        if (next.chapter.media.some(item => !item.storageRef || (!priorRefs.has(item.storageRef) && !next.media.has(item.storageRef)))) {
          throw new Error('Une photo ne fait plus partie de cette journée. Votre travail reste ouvert ici.')
        }
        const entry = {
          ...identity,
          chapters: replaceChapter(journal?.chapters ?? [], next.chapter),
        }
        const journals: Journals = historical && side === 'historical' ? current.journals : { version: 1, journals: journal
          ? current.journals.journals.map(item => item.tripId === tripId ? entry : item)
          : [...current.journals.journals, entry] }
        const historicalTrip = historical && side !== 'mirror' ? { ...current.trip, drafts: replaceChapter(current.trip.drafts, next.chapter) } : current.trip
        const live = new Set(transferMediaReferences(historicalTrip, journals).map(item => item.storageRef))
        for (const ref of media.keys()) if (!live.has(ref)) media.delete(ref)
        return { ...current, trip: historicalTrip, journals, media }
      }
      return commitPortableChapter(project, (store, tx) => {
        if (recovery) consumeChapterRecovery(tx, recovery, chapterRecoveryScope(tripId, expected?.id, next.chapter.plannedStep?.stepId, side === 'mirror'), next.chapter.id, expected, side)
        staged?.(store, tx)
      }, Boolean(recovery))
    },
    appendQuickMemory: async (tripId: string, date: string, input: Draft, expectedChapterId: string | null, recovery: RecoveryKey) => {
      if (tripId === legacyId || !/^\d{4}-\d{2}-\d{2}$/.test(date) || input.story.length > 4000 || input.media.length > 3 ||
        input.media.some(photo => photo.storageRef) || (!input.story.trim() && !input.media.length)) {
        throw new Error('Ce souvenir ne peut pas être enregistré. Votre saisie reste disponible.')
      }
      const { chapter: memory, media: stagedMedia } = await stageChapterPhotos(structuredClone(input))
      const link = memory.plannedStep
      // Only another first capture for this exact step can create the same
      // ID. An unrelated chapter attached while the draft was open is not it.
      const newId = link ? `quick-${bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([tripId, date, link.stepId, link.place]))))}` : memory.id
      let savedId = ''
      await commitPortableChapter(current => {
        const trip = current.trips.find(item => item.id === tripId)
        const stop = link && trip?.plan?.stops.find(item => link.tripId === tripId && item.id === link.stepId && item.date === date && item.place === link.place)
        if (!trip || (link && !stop)) throw new Error('Ce voyage ou cette étape a changé. Votre saisie reste disponible ; copiez-la avant de quitter cette page.')
        const existing = current.journals.journals.find(item => item.tripId === tripId)
        const journal = existing ?? { tripId, destination: trip.destination, departure: trip.departure, chapters: [] }
        const previous = stop?.chapterId ? journal.chapters.find(item => item.id === stop.chapterId) : undefined
        if (expectedChapterId !== null ? stop?.chapterId !== expectedChapterId
          : stop?.chapterId && (stop.chapterId !== newId || previous?.plannedStep?.tripId !== tripId || previous.plannedStep?.stepId !== link?.stepId || previous.plannedStep?.place !== link?.place)) {
          throw new Error('La liaison du chapitre a changé. Votre saisie reste disponible ; choisissez à nouveau sa destination.')
        }
        if (stop?.chapterId && !previous) throw new Error('Le chapitre lié a disparu. Votre saisie reste disponible.')
        if (!previous && journal.chapters.some(item => item.id === newId)) throw new Error('Un souvenir précédent existe déjà sans liaison avec cette étape. Aucun ajout n’a été enregistré.')
        const photos = [...(previous?.media ?? []), ...memory.media]
        const plannedStep = previous ? previous.plannedStep : link
        const chapter: Draft = {
          id: previous?.id ?? newId, title: previous?.title ?? `${stop?.place ?? trip.destination} · ${date}`.slice(0, 120),
          story: [previous?.story, `${date}\n${memory.story.trim()}`].filter(Boolean).join('\n\n'),
          media: photos, coverId: previous?.coverId || photos[0]?.id || '', memories: previous?.memories ?? '', tone: previous?.tone ?? '', status: 'draft',
          ...(plannedStep ? { plannedStep } : {}),
        }
        const entry = { ...journal, chapters: replaceChapter(journal.chapters, chapter) }
        const journals: Journals = { version: 1, journals: existing
          ? current.journals.journals.map(item => item.tripId === tripId ? entry : item) : [...current.journals.journals, entry] }
        const media = new Map(current.media)
        for (const [ref, blob] of stagedMedia) {
          if (media.has(ref)) throw new Error('Un identifiant de photo existe déjà. Réessayez l’enregistrement.')
          media.set(ref, blob)
        }
        const trips = !stop ? current.trips : current.trips.map(item => item.id === tripId && item.plan ? {
          ...item, plan: { ...item.plan, stops: item.plan.stops.map(candidate => candidate.id === stop.id ? { ...candidate, chapterId: chapter.id } : candidate) },
        } : item)
        savedId = chapter.id
        return { ...current, trips, journals, media }
      }, (_table, tx) => consumeChapterRecovery(tx, recovery, quickMemoryRecoveryScope(tripId, date), memory.id, null, undefined, expectedChapterId), true)
      return savedId
    },
    close: () => { channel.close(); db.close() },
    publishTransfer: async (value: TransferDocument, staged?: Staged, checkpoint?: LegacyCheckpoint) => {
      const input = structuredClone(value)
      const baseline = structuredClone(checkpoint)
      const result = await mutate((_current, exists) => {
        if (exists) throw new Error('Ce navigateur contient déjà des données dans le nouveau carnet. Aucun remplacement n’a été effectué.')
        if (!validateTransferDocument(input)) throw new Error('Ce transfert est invalide. Aucun changement n’a été effectué.')
        return input
      }, (table, tx) => {
        if (baseline !== undefined) {
          if (!validLegacyCheckpoint(baseline)) throw new Error('La sauvegarde de référence est invalide.')
          table.put(baseline, checkpointKey)
        }
        staged?.(table, tx)
      })
      notify()
      return result
    },
    // Explicit import, never automatic localStorage access; refuse replacement or replay.
    importV1: (value: unknown) => { const input = structuredClone(value); return mutate((_current, exists) => {
      if (exists) throw new Error('Document already exists')
      if (!validDocument(input) || input.version !== 1) throw new Error('Invalid or unsupported import')
      return input
    }) },
    importV2: (value: unknown) => { const input = structuredClone(value); return mutate((_current, exists) => {
      if (exists) throw new Error('Document already exists')
      if (!validDocument(input) || input.version !== 2) throw new Error('Invalid or unsupported import')
      return input
    }) },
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
    read: async () => {
      const result = await readDocument(validDocument, false)
      if (!result) throw new Error('Missing, corrupt or unsupported document')
      return result
    },
  }
}
