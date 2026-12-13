import { decodePortablePhoto, previewArchive } from './archive'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { validateFamily } from './family-store'
import type { FamilyState } from './family-store'
import { createId } from './id'
import type { Draft, Media, Trip } from './journal'
import { validateTrip } from './journal'
import { bytesFromDataUrl } from './media-store'
import type { Journals } from './trip-journals'
import { validateJournals } from './trip-journals'
import type { UpcomingTrip } from './upcoming-trips'
import { validateUpcomingTrips } from './upcoming-trips'
import { canonicalTransferJson, createTransferPair, readTransferFamily, verifyTransferPair } from './transfer-pair'

export { canonicalTransferJson } from './transfer-pair'

const maxPhotoBytes = 5 * 1024 * 1024
const maxImportedPhotos = 120
const mimeTypes = new Set(['image/jpeg', 'image/png', 'image/webp'])
const reference = (id: string) => `idb:media:${id}`

// The document owns its Blob handles. A put/abort/readonly snapshot therefore
// covers both metadata and pictures, without a second DB or orphan cleanup.
export type TransferDocument = {
  version: 3
  trip: Trip
  trips: UpcomingTrip[]
  journals: Journals
  family: FamilyState
  media: Map<string, Blob>
}

function validPhoto(blob: unknown): blob is Blob {
  return blob instanceof Blob && mimeTypes.has(blob.type) && blob.size > 0 && blob.size <= maxPhotoBytes
}

/** Decode new pictures before opening the write transaction; existing references stay opaque. */
export async function stageChapterPhotos(chapter: Draft) {
  if (!validateTrip({ version: 1, drafts: [chapter] })) throw new Error('Ce chapitre a un format invalide.')
  const media = new Map<string, Blob>()
  const photos: Media[] = []
  for (const photo of chapter.media) {
    if (photo.storageRef) {
      if (photo.src !== reference(photo.storageRef) && !photo.src.startsWith('blob:')) throw new Error('La référence de cette photo est invalide.')
      photos.push({ ...photo, src: reference(photo.storageRef) })
    } else {
      const { blob, width, height } = await decodedPhoto(photo, 'Une photo ne peut pas être décodée ou ses dimensions sont invalides. Votre travail reste ouvert ici.')
      if (!matchingDimensions(photo, { width, height })) throw new Error('Les dimensions de cette photo ne correspondent pas à son image.')
      const id = createId()
      if (media.has(id)) throw new Error('Deux photos ont reçu le même identifiant. Réessayez l’enregistrement.')
      media.set(id, blob)
      photos.push({ ...photo, width, height, src: reference(id), storageRef: id })
    }
  }
  return { chapter: { ...chapter, media: photos }, media }
}

export function transferMediaReferences(trip: Trip, journals: Journals) {
  return [...trip.drafts, ...journals.journals.flatMap(item => item.chapters)].flatMap(draft => draft.media)
}

export function validateTransferDocument(value: unknown): value is TransferDocument {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const doc = value as Record<string, unknown>
  if (doc.version !== 3 || Object.keys(doc).length !== 6 || !validateTrip(doc.trip) || !validateUpcomingTrips(doc.trips) ||
    !validateJournals(doc.journals) || !validateFamily(doc.family) || !(doc.media instanceof Map)) return false
  const media = doc.media as Map<string, unknown>
  const live = new Set<string>()
  for (const item of transferMediaReferences(doc.trip, doc.journals)) {
    const ref = item.storageRef
    if (!ref || item.src !== reference(ref) || !validPhoto(media.get(ref))) return false
    live.add(ref)
  }
  return live.size === media.size
}

function matchingDimensions(expected: Pick<Media, 'width' | 'height'>, actual: Pick<Media, 'width' | 'height'>) {
  return (expected.width === undefined || expected.width === actual.width) && (expected.height === undefined || expected.height === actual.height)
}

async function decodedPhoto(photo: Media, message = 'Une photo de l’archive ne peut pas être décodée. Aucun transfert n’a été effectué.') {
  try {
    const { mime, bytes } = bytesFromDataUrl(photo.src)
    if (bytes.length > maxPhotoBytes) throw new Error('invalid photo')
    return await decodePortablePhoto(mime, bytes)
  } catch { throw new Error(message) }
}

// Pure staging: never consult Local Storage or publish before the user confirms.
// Older/partial ZIPs remain valid backups but cannot represent a complete transfer.
export async function prepareLegacyTransferPair(zip: File, familyJson: File) {
  const familyFile = await readTransferFamily(familyJson)
  const family = familyFile.data
  const source = await previewArchive(zip)
  const paired = verifyTransferPair(source, familyFile)
  if (!source.upcomingTrips || !source.personalJournals) throw new Error('Cette archive est incomplète pour un transfert : exportez les voyages et tous les carnets depuis la version précédente.')
  const media = new Map<string, Blob>()
  const refs = new Map<string, { id: string; width: number; height: number }>()
  let photoCount = 0
  async function stageChapter(chapter: Draft): Promise<Draft> {
    const photos: Media[] = []
    for (const photo of chapter.media) {
      if (++photoCount > maxImportedPhotos) throw new Error('L’archive contient trop de photos pour un transfert.')
      let asset = refs.get(photo.src)
      if (!asset) {
        const id = createId()
        if (media.has(id)) throw new Error('Deux photos ont reçu le même identifiant. Réessayez le transfert.')
        const { blob, width, height } = await decodedPhoto(photo)
        media.set(id, blob)
        asset = { id, width, height }
        refs.set(photo.src, asset)
      }
      if (!matchingDimensions(photo, asset)) throw new Error('Les dimensions d’une photo de l’archive ne correspondent pas à son image.')
      const { id, width, height } = asset
      photos.push({ ...photo, width, height, src: reference(id), storageRef: id })
    }
    return { ...chapter, media: photos }
  }

  const drafts: Draft[] = []
  for (const draft of source.trip.drafts) drafts.push(await stageChapter(draft))
  const journals: Journals = { version: 1, journals: [] }
  for (const journal of source.personalJournals.journals) {
    const chapters: Draft[] = []
    for (const chapter of journal.chapters) chapters.push(await stageChapter(chapter))
    journals.journals.push({ ...journal, chapters })
  }
  const document: TransferDocument = { version: 3, trip: { version: 1, drafts }, trips: source.upcomingTrips, journals, family, media }
  if (!validateTransferDocument(document)) throw new Error('Les données ne forment pas un transfert complet et valide.')
  return { document, paired, times: { archiveAt: Date.parse(source.createdAt), familyAt: Date.parse(familyFile.exportedAt) } }
}

export async function prepareLegacyTransfer(zip: File, familyJson: File): Promise<TransferDocument> {
  return (await prepareLegacyTransferPair(zip, familyJson)).document
}

export async function backupTransactionalDocument(snapshot: TransferDocument, createdAt = new Date().toISOString()) {
  if (!validateTransferDocument(snapshot)) throw new Error('Les données transactionnelles sont invalides. Aucun export n’a été créé.')
  // Capture a detached snapshot before the first async media read. The IDB
  // read gives Blob handles, so later writes cannot change these bytes.
  const document = structuredClone(snapshot)
  return createTransferPair(document.trip, document.family, {
    upcomingTrips: document.trips,
    personalJournals: document.journals,
    readMedia: async photo => {
      const blob = document.media.get(photo.storageRef ?? '')
      if (!validPhoto(blob)) throw new Error('Une photo est absente du document transactionnel.')
      return { mime: blob.type, bytes: new Uint8Array(await blob.arrayBuffer()) }
    },
  }, createdAt)
}

export async function portableTravel(document: TransferDocument) {
  // IDB storage IDs are regenerated at restore. Dimensions are derived from
  // image bytes and were absent from v2 ZIP descriptors; verify any known
  // dimensions separately rather than changing the reconciliation lineage.
  const media = new Map<string, string>()
  for (const [id, blob] of document.media) media.set(id, `${blob.type}:${bytesToHex(sha256(new Uint8Array(await blob.arrayBuffer())))}`)
  const chapter = (value: Draft) => ({ ...value, media: value.media.map(({ storageRef, width: _width, height: _height, ...photo }) => ({ ...photo, src: media.get(storageRef!) })) })
  return { drafts: document.trip.drafts.map(chapter), trips: document.trips, journals: document.journals.journals.map(journal => ({ ...journal, chapters: journal.chapters.map(chapter) })) }
}

/** Validate the exact portable format and the content it restores. */
export async function checkPortableBackup(snapshot: TransferDocument) {
  const { archive, familyJson } = await backupTransactionalDocument(snapshot)
  const restored = await prepareLegacyTransfer(new File([archive], 'verification.zip'), new File([familyJson], 'verification.json'))
  const references = transferMediaReferences(snapshot.trip, snapshot.journals)
  const recovered = transferMediaReferences(restored.trip, restored.journals)
  if (references.length !== recovered.length || references.some((photo, index) => !matchingDimensions(photo, recovered[index])) ||
    canonicalTransferJson(await portableTravel(snapshot)) !== canonicalTransferJson(await portableTravel(restored)) ||
    canonicalTransferJson(snapshot.family) !== canonicalTransferJson(restored.family)) {
    throw new Error('La sauvegarde ne restitue pas exactement les données enregistrées.')
  }
}