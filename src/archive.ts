import { unzipSync, zipSync } from 'fflate'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type { Draft, Media, Trip } from './journal'
import { validateTrip } from './journal'
import { readJournals, validateJournals } from './trip-journals'
import type { Journals, PersonalJournal } from './trip-journals'
import { readUpcoming, validateUpcomingTrips } from './upcoming-trips'
import type { UpcomingTrip } from './upcoming-trips'
import { mediaBytes } from './media-store'

export const archiveFormat = 'les-jours-au-large-journal'
export const archiveVersion = 2
export const tripId = 'philippines-18-jours'
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const MAX_ARCHIVE_BYTES = 25 * 1024 * 1024
const MAX_EXPANDED_BYTES = 80 * 1024 * 1024
const MAX_FILES = 160
const MAX_RECORDS = 40
const MAX_MEDIA = 120
const MAX_MEDIA_BYTES = 5 * 1024 * 1024
const transferCommentPrefix = 'unsoirlabas:transfer:'
const transferCommentV1 = `${transferCommentPrefix}v1:`
const sha256Pattern = /^[a-f0-9]{64}$/

type ArchiveMedia = { id: string; name: string; mime: string; path: string; bytes: number; sha256: string }
type ArchiveDraft = Omit<Draft, 'media'> & { media: ArchiveMedia[] }
type ArchivePersonalJournal = Omit<PersonalJournal, 'chapters'> & { chapters: ArchiveDraft[] }
type PersonalJournalDescriptor = { path: 'personal-journals.json'; bytes: number; sha256: string }
type ArchiveProduct = 'Un soir là-bas' | 'Les jours au large'
const compatibleProducts: readonly ArchiveProduct[] = ['Un soir là-bas', 'Les jours au large']
type Manifest = {
  product: ArchiveProduct
  format: typeof archiveFormat
  version: 1 | typeof archiveVersion
  tripId: typeof tripId
  createdAt: string
  records: number
  media: number
  bytes: number
  journal: { version: 1; drafts: ArchiveDraft[] }
  upcoming?: { version: 1; trips: UpcomingTrip[] }
  // v2 originally embedded data URLs in this collection. New archives use a
  // checksummed JSON collection whose chapter media live as ZIP entries.
  personalJournals?: Journals | PersonalJournalDescriptor
}

type Preview = { trip: Trip; upcomingTrips?: UpcomingTrip[]; personalJournals?: Journals; createdAt: string; records: number; media: number; bytes: number; transfer?: { familySha256: string; archiveSha256: string } }

function fail(message: string): never { throw new Error(message) }
function exactObject(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const actual = Object.keys(value)
  return actual.length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key))
}
function safeSegment(value: string) { return value.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-').slice(0, 80) || 'item' }

function bytesDataUrl(mime: string, bytes: Uint8Array) {
  let binary = ''
  for (const value of bytes) binary += String.fromCharCode(value)
  return `data:${mime};base64,${btoa(binary)}`
}
function extension(mime: string) { return mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : 'webp' }
function matchesMime(mime: string, bytes: Uint8Array) {
  if (mime === 'image/jpeg') return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9
  if (mime === 'image/png') return bytes.length >= 8 && bytes.slice(0, 8).every((value, index) => value === [137, 80, 78, 71, 13, 10, 26, 10][index])
  return mime === 'image/webp' && bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
}

// Match the journal's image decoder on both sides of a transfer. Some older
// photos render in an <img> but fail createImageBitmap(blob) in Chromium.
export async function decodePortablePhoto(mime: string, bytes: Uint8Array) {
  if (!matchesMime(mime, bytes)) throw new Error('Signature de photo invalide.')
  const blob = new Blob([bytes.slice()], { type: mime })
  const url = URL.createObjectURL(blob)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const { naturalWidth: width, naturalHeight: height } = image
    if (!width || !height) throw new Error('Dimensions de photo invalides.')
    return { blob, width, height }
  } finally { URL.revokeObjectURL(url) }
}
function digest(bytes: Uint8Array) {
  // Keep backup and restore available on an insecure phone LAN origin, where
  // Web Crypto subtle may be unavailable.
  return bytesToHex(sha256(bytes))
}
function exactPaths(manifest: Manifest) {
  const paths = new Set(['manifest.json'])
  if (manifest.personalJournals && !('journals' in manifest.personalJournals)) paths.add(manifest.personalJournals.path)
  for (const draft of manifest.journal.drafts) for (const media of draft.media) {
    if (paths.has(media.path)) fail('L’archive contient des chemins dupliqués.')
    paths.add(media.path)
  }
  return paths
}
function validPath(path: string) {
  return /^(?:media\/[a-zA-Z0-9_-]+|personal\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+)\/[a-zA-Z0-9_-]+\.(jpg|png|webp)$/.test(path) && !path.includes('..')
}
function parseManifest(value: unknown): Manifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Le manifeste contient des champs inconnus ou incomplets.')
  const version = (value as { version?: unknown }).version
  const keys = version === 1
    ? ['product', 'format', 'version', 'tripId', 'createdAt', 'records', 'media', 'bytes', 'journal']
    : ['product', 'format', 'version', 'tripId', 'createdAt', 'records', 'media', 'bytes', 'journal', 'upcoming']
  if (!exactObject(value, keys) && !(version === 2 && exactObject(value, [...keys, 'personalJournals']))) fail('Le manifeste contient des champs inconnus ou incomplets.')
  const manifest = value as Manifest
  if (!compatibleProducts.includes(manifest.product) || manifest.format !== archiveFormat || ![1, archiveVersion].includes(manifest.version) || manifest.tripId !== tripId) fail('Cette sauvegarde n’est pas compatible avec ce carnet.')
  if (typeof manifest.createdAt !== 'string' || Number.isNaN(Date.parse(manifest.createdAt)) || !exactObject(manifest.journal, ['version', 'drafts']) || manifest.journal.version !== 1 || !Array.isArray(manifest.journal.drafts)) fail('Le manifeste de sauvegarde est invalide.')
  if (manifest.version === 2 && (!exactObject(manifest.upcoming, ['version', 'trips']) || manifest.upcoming.version !== 1 || !validateUpcomingTrips(manifest.upcoming.trips))) fail('Les décomptes de cette archive sont invalides.')
  if (typeof manifest.records !== 'number' || !Number.isSafeInteger(manifest.records) || manifest.records < 0 || typeof manifest.media !== 'number' || !Number.isSafeInteger(manifest.media) || manifest.media < 0 || typeof manifest.bytes !== 'number' || !Number.isSafeInteger(manifest.bytes) || manifest.bytes < 0) fail('Les décomptes de cette archive sont invalides.')
  if (manifest.personalJournals !== undefined) {
    const value = manifest.personalJournals
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Les carnets personnels de cette archive sont invalides.')
    if ('journals' in value) {
      if (!validateJournals(value)) fail('Les carnets personnels de cette archive sont invalides.')
    } else if (!exactObject(value, ['path', 'bytes', 'sha256']) || value.path !== 'personal-journals.json' || !Number.isSafeInteger(value.bytes) || value.bytes < 0 || !/^[a-f0-9]{64}$/.test(value.sha256)) fail('Les carnets personnels de cette archive sont invalides.')
  }
  if (manifest.journal.drafts.length > MAX_RECORDS) fail('Cette sauvegarde contient trop de chapitres.')
  for (const draft of manifest.journal.drafts) {
    if (!exactObject(draft, ['id', 'title', 'memories', 'tone', 'story', 'coverId', 'status', 'media']) &&
      !exactObject(draft, ['id', 'title', 'memories', 'tone', 'story', 'coverId', 'status', 'media', 'plannedStep']) || !Array.isArray(draft.media)) fail('Un chapitre du manifeste contient des champs inconnus ou incomplets.')
    for (const media of draft.media) {
      if (!exactObject(media, ['id', 'name', 'mime', 'path', 'bytes', 'sha256'])) fail('Un média du manifeste contient des champs inconnus ou incomplets.')
    }
  }
  return manifest
}

async function restorePersonalJournals(value: Journals | PersonalJournalDescriptor | undefined, contents: Record<string, Uint8Array>) {
  if (!value) return { journals: undefined, media: 0, bytes: 0, paths: new Set<string>() }
  // Compatibility with the original v2 format, which stored data URLs inline.
  if ('journals' in value) return { journals: value, media: 0, bytes: 0, paths: new Set<string>() }
  const payload = contents[value.path]
  if (!payload || payload.byteLength !== value.bytes || await digest(payload) !== value.sha256) fail('Les carnets personnels de l’archive ont été modifiés ou sont incomplets.')
  let parsed: unknown
  try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload)) } catch { fail('Les carnets personnels de l’archive sont invalides.') }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !exactObject(parsed, ['version', 'journals']) || parsed.version !== 1 || !Array.isArray(parsed.journals) || parsed.journals.length > 12) fail('Les carnets personnels de l’archive sont invalides.')
  const journals: PersonalJournal[] = []
  const journalIds = new Set<string>()
  const paths = new Set<string>()
  let mediaCount = 0
  let mediaBytes = 0
  for (const journal of parsed.journals) {
    if (!journal || typeof journal !== 'object' || Array.isArray(journal) || !exactObject(journal, ['tripId', 'destination', 'departure', 'chapters']) || !Array.isArray(journal.chapters) || typeof journal.tripId !== 'string' || !journal.tripId || typeof journal.destination !== 'string' || typeof journal.departure !== 'string' || journal.chapters.length > MAX_RECORDS || journalIds.has(journal.tripId)) fail('Un carnet personnel de l’archive est invalide.')
    journalIds.add(journal.tripId)
    const chapters: Draft[] = []
    const chapterIds = new Set<string>()
    for (const chapter of journal.chapters) {
      const baseChapterKeys = ['id', 'title', 'memories', 'tone', 'story', 'coverId', 'status', 'media']
      if (!chapter || typeof chapter !== 'object' || Array.isArray(chapter) || (!exactObject(chapter, baseChapterKeys) && !exactObject(chapter, [...baseChapterKeys, 'plannedStep'])) || typeof chapter.id !== 'string' || chapterIds.has(chapter.id) || !Array.isArray(chapter.media)) fail('Un chapitre personnel de l’archive est invalide.')
      chapterIds.add(chapter.id)
      const media: Draft['media'] = []
      const ids = new Set<string>()
      for (const asset of chapter.media) {
        if (!asset || typeof asset !== 'object' || Array.isArray(asset) || !exactObject(asset, ['id', 'name', 'mime', 'path', 'bytes', 'sha256']) || typeof asset.id !== 'string' || ids.has(asset.id) || typeof asset.name !== 'string' || typeof asset.path !== 'string' || !validPath(asset.path) || !asset.path.startsWith('personal/') || !['image/jpeg', 'image/png', 'image/webp'].includes(String(asset.mime)) || typeof asset.bytes !== 'number' || !Number.isSafeInteger(asset.bytes) || asset.bytes < 0 || typeof asset.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(asset.sha256)) fail('Un média personnel de l’archive est invalide.')
        ids.add(asset.id)
        if (paths.has(asset.path)) fail('L’archive contient des chemins dupliqués.')
        paths.add(asset.path)
        const data = contents[asset.path]
        if (!data || data.byteLength > MAX_MEDIA_BYTES || data.byteLength !== asset.bytes || !matchesMime(String(asset.mime), data) || await digest(data) !== asset.sha256 || !asset.path.endsWith(`.${extension(String(asset.mime))}`)) fail('Un média personnel de l’archive a été modifié ou est incomplet.')
        mediaBytes += data.byteLength
        mediaCount += 1
        if (mediaCount > MAX_MEDIA) fail('Cette archive contient trop de médias.')
        media.push({ id: asset.id, name: asset.name, src: bytesDataUrl(String(asset.mime), data) })
      }
      const { media: _archiveMedia, ...draft } = chapter
      chapters.push({ ...draft, media } as Draft)
    }
    journals.push({ tripId: journal.tripId, destination: journal.destination, departure: journal.departure, chapters })
  }
  const result: unknown = { version: 1, journals }
  if (!validateJournals(result)) fail('Les carnets personnels de l’archive sont invalides.')
  return { journals: result, media: mediaCount, bytes: mediaBytes, paths }
}

function preflightZip(bytes: Uint8Array) {
  // Read the ZIP central directory before fflate inflates anything.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let eocd = -1
  for (let index = bytes.length - 22; index >= Math.max(0, bytes.length - 65_557); index -= 1) {
    if (view.getUint32(index, true) === 0x06054b50) { eocd = index; break }
  }
  if (eocd < 0) fail('Cette archive ZIP ne peut pas être ouverte.')
  if (view.getUint16(eocd + 4, true) !== 0 || view.getUint16(eocd + 6, true) !== 0) fail('Les archives ZIP réparties sur plusieurs fichiers ne sont pas prises en charge.')
  const count = view.getUint16(eocd + 10, true)
  if (view.getUint16(eocd + 8, true) !== count) fail('Cette archive ZIP ne peut pas être ouverte.')
  const directorySize = view.getUint32(eocd + 12, true)
  const directoryOffset = view.getUint32(eocd + 16, true)
  if (count === 0 || count > MAX_FILES || directoryOffset + directorySize > bytes.length) fail('Cette archive contient trop de fichiers.')
  let cursor = directoryOffset
  let expanded = 0
  let familySha256: string | undefined
  const paths = new Set<string>()
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) fail('Cette archive ZIP ne peut pas être ouverte.')
    const flags = view.getUint16(cursor + 8, true)
    const method = view.getUint16(cursor + 10, true)
    const fileBytes = view.getUint32(cursor + 24, true)
    if ((flags & 1) !== 0 || ![0, 8].includes(method) || fileBytes === 0xffffffff) fail('Cette archive ZIP utilise une option non prise en charge.')
    expanded += fileBytes
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    const nameEnd = cursor + 46 + nameLength
    const commentStart = nameEnd + extraLength
    const next = commentStart + commentLength
    if (next > directoryOffset + directorySize) fail('Cette archive ZIP ne peut pas être ouverte.')
    const path = decoder.decode(bytes.subarray(cursor + 46, nameEnd))
    if (!path || paths.has(path)) fail('L’archive contient des chemins dupliqués.')
    paths.add(path)
    if (path === 'manifest.json' && commentLength) {
      const comment = decoder.decode(bytes.subarray(commentStart, next))
      if (comment.startsWith(transferCommentPrefix)) {
        const hash = comment.slice(transferCommentV1.length)
        if (!comment.startsWith(transferCommentV1) || !sha256Pattern.test(hash)) fail('La liaison de cette archive de transfert est invalide.')
        familySha256 = hash
      }
    }
    cursor = next
    if (expanded > MAX_EXPANDED_BYTES) fail('Cette archive est trop volumineuse après ouverture.')
  }
  if (cursor !== directoryOffset + directorySize) fail('Cette archive ZIP ne peut pas être ouverte.')
  return familySha256
}

type ArchiveSource = { upcomingTrips: UpcomingTrip[]; personalJournals: Journals; readMedia?: typeof mediaBytes; transferFamilySha256?: string }
type PhotoDescriptor = Pick<ArchiveMedia, 'mime' | 'bytes' | 'sha256'>
type ArchiveEntry = { photo: Media; prefix: string }
type ArchiveEntries = { metadata: Record<string, Uint8Array>; photoSizes: Map<string, number>; comment?: string }
const placeholderSha = '0'.repeat(64)

// Keep path generation and JSON bytes identical for the writer and the IDB
// write guard. The guard supplies sizes from Blob handles, not photo bytes.
function* archiveEntries(trip: Trip, createdAt: string, source?: ArchiveSource, measureOnly = false): Generator<ArchiveEntry, ArchiveEntries, PhotoDescriptor> {
  if (!validateTrip(trip)) fail('Le carnet local ne peut pas être sauvegardé.')
  const upcoming = source ? { trips: source.upcomingTrips, error: '' } : readUpcoming()
  if (upcoming.error || !validateUpcomingTrips(upcoming.trips)) fail('Les décomptes locaux ne peuvent pas être sauvegardés tant que leur stockage est invalide.')
  const personal = source ? { data: source.personalJournals, error: '' } : readJournals()
  if (personal.error || !validateJournals(personal.data)) fail('Les carnets locaux ne peuvent pas être sauvegardés tant que leur stockage est invalide.')
  const photoSizes = new Map<string, number>()
  let payloadBytes = 0
  function* chapter(record: Draft, prefix: string): Generator<ArchiveEntry, ArchiveDraft, PhotoDescriptor> {
    const media: ArchiveMedia[] = []
    for (const [index, photo] of record.media.entries()) {
      const entry = `${prefix}/${archiveSegment(index, photo.id)}`
      const { mime, bytes, sha256 } = yield { photo, prefix: entry }
      const path = `${entry}.${extension(mime)}`
      if (bytes > MAX_MEDIA_BYTES) fail(`« ${photo.name} » est trop volumineuse pour cette sauvegarde portable.`)
      if (photoSizes.has(path)) fail('Deux médias produisent le même chemin de sauvegarde.')
      photoSizes.set(path, bytes)
      payloadBytes += bytes
      if (photoSizes.size > MAX_MEDIA || payloadBytes > MAX_EXPANDED_BYTES) fail('Le carnet est trop volumineux pour une sauvegarde portable.')
      media.push({ id: photo.id, name: photo.name, mime, path, bytes, sha256 })
    }
    const { media: _media, ...text } = record
    return { ...text, media }
  }
  const drafts: ArchiveDraft[] = []
  for (const [index, draft] of trip.drafts.entries()) {
    drafts.push(yield* chapter(draft, `media/${archiveSegment(index, draft.id)}`))
  }
  const archivedJournals: ArchivePersonalJournal[] = []
  for (const [journalIndex, journal] of personal.data.journals.entries()) {
    const chapters: ArchiveDraft[] = []
    for (const [chapterIndex, draft] of journal.chapters.entries()) {
      chapters.push(yield* chapter(draft, `personal/${archiveSegment(journalIndex, journal.tripId)}/${archiveSegment(chapterIndex, draft.id)}`))
    }
    archivedJournals.push({ tripId: journal.tripId, destination: journal.destination, departure: journal.departure, chapters })
  }
  const personalBytes = encoder.encode(JSON.stringify({ version: 1, journals: archivedJournals }))
  const familySha256 = source?.transferFamilySha256
  if (familySha256 !== undefined && !sha256Pattern.test(familySha256)) fail('L’association de la sauvegarde familiale est invalide.')
  const manifest: Manifest = { product: 'Un soir là-bas', format: archiveFormat, version: archiveVersion, tripId, createdAt, records: drafts.length, media: photoSizes.size, bytes: payloadBytes, journal: { version: 1, drafts }, upcoming: { version: 1, trips: upcoming.trips }, personalJournals: { path: 'personal-journals.json', bytes: personalBytes.byteLength, sha256: measureOnly ? placeholderSha : digest(personalBytes) } }
  return { metadata: { 'personal-journals.json': personalBytes, 'manifest.json': encoder.encode(JSON.stringify(manifest, null, 2)) }, photoSizes, comment: familySha256 && transferCommentV1 + familySha256 }
}

function archiveSegment(index: number, id: string) {
  return `${String(index + 1).padStart(3, '0')}-${safeSegment(id)}`
}

function checkedZipSize({ metadata, photoSizes, comment }: ArchiveEntries) {
  // fflate stores entries without compression or extra fields: EOCD, one
  // local and one central header per entry, UTF-8 path twice, comment once.
  let bytes = 22 + (comment ? encoder.encode(comment).length : 0)
  for (const [path, data] of Object.entries(metadata)) bytes += 76 + 2 * encoder.encode(path).length + data.byteLength
  for (const [path, size] of photoSizes) bytes += 76 + 2 * encoder.encode(path).length + size
  if (bytes > MAX_ARCHIVE_BYTES) fail('Cette modification dépasserait la limite de 25 Mo de la sauvegarde portable.')
  return bytes
}

export function assertPortableZip(trip: Trip, source: Pick<ArchiveSource, 'upcomingTrips' | 'personalJournals'>, blobs: ReadonlyMap<string, Blob>) {
  const entries = archiveEntries(trip, '2000-01-01T00:00:00.000Z', { ...source, transferFamilySha256: placeholderSha }, true)
  let next = entries.next()
  while (!next.done) {
    const blob = blobs.get(next.value.photo.storageRef ?? '')
    if (!blob) fail('Une photo est absente de cette sauvegarde portable.')
    next = entries.next({ mime: blob.type, bytes: blob.size, sha256: placeholderSha })
  }
  return checkedZipSize(next.value)
}

export async function createArchive(trip: Trip, createdAt = new Date().toISOString(), source?: ArchiveSource): Promise<Blob> {
  const entries = archiveEntries(trip, createdAt, source)
  const readMedia = source?.readMedia ?? mediaBytes
  const files: Record<string, Uint8Array> = {}
  const decoded = new Set<string>()
  let next = entries.next()
  while (!next.done) {
    const { prefix, photo } = next.value
    const { mime, bytes } = await readMedia(photo)
    if (bytes.byteLength > MAX_MEDIA_BYTES) fail(`« ${photo.name} » est trop volumineuse pour cette sauvegarde portable.`)
    const sha256 = digest(bytes)
    const key = `${mime}:${sha256}`
    // Both the ZIP reader and the workspace importer must accept the photo.
    // The historical mirror often references the very same bytes twice.
    if (!decoded.has(key)) {
      const unreadable = `La photo « ${photo.name} » est illisible. La sauvegarde n’a pas été créée. Vos originaux sont conservés.`
      try { await decodePortablePhoto(mime, bytes) } catch { fail(unreadable) }
      decoded.add(key)
    }
    files[`${prefix}.${extension(mime)}`] = bytes
    next = entries.next({ mime, bytes: bytes.byteLength, sha256 })
  }
  const expectedSize = checkedZipSize(next.value)
  const { metadata, comment } = next.value
  Object.assign(files, metadata)
  // Keep the v2 manifest byte schema valid for older ZIP readers. The
  // central-directory comment contains only a salted digest, no family data.
  const archive = new Blob([zipSync(comment ? { ...files, 'manifest.json': [metadata['manifest.json'], { comment }] } : files, { level: 0 })], { type: 'application/zip' })
  if (archive.size !== expectedSize) fail('La taille de cette sauvegarde portable n’a pas pu être vérifiée.')
  return archive
}

export async function previewArchive(file: File): Promise<Preview> {
  if (!file.name.toLowerCase().endsWith('.zip') || file.size <= 0 || file.size > MAX_ARCHIVE_BYTES) fail('Choisissez une sauvegarde ZIP compatible, de moins de 25 Mo.')
  const input = new Uint8Array(await file.arrayBuffer())
  let contents: Record<string, Uint8Array>
  let familySha256: string | undefined
  try { familySha256 = preflightZip(input); contents = unzipSync(input) } catch (error) { fail(error instanceof Error ? error.message : 'Cette archive ZIP ne peut pas être ouverte.') }
  const entries = Object.entries(contents)
  if (entries.length === 0 || entries.length > MAX_FILES) fail('Cette archive contient trop de fichiers.')
  let expanded = 0
  for (const [path, bytes] of entries) {
    if (!path || path.startsWith('/') || path.includes('\\') || path.split('/').some(part => part === '..' || part === '.')) fail('Cette archive contient un chemin interdit.')
    expanded += bytes.byteLength
  }
  if (expanded > MAX_EXPANDED_BYTES) fail('Cette archive est trop volumineuse après ouverture.')
  const manifestBytes = contents['manifest.json']
  if (!manifestBytes) fail('Le manifeste de sauvegarde est introuvable.')
  let manifest: Manifest
  try { manifest = parseManifest(JSON.parse(decoder.decode(manifestBytes))) } catch (error) { fail(error instanceof Error ? error.message : 'Le manifeste de sauvegarde est invalide.') }
  const expected = exactPaths(manifest)
  const personal = await restorePersonalJournals(manifest.personalJournals, contents)
  for (const path of personal.paths) {
    if (expected.has(path)) fail('L’archive contient des chemins dupliqués.')
    expected.add(path)
  }
  if (expected.size !== entries.length || entries.some(([path]) => !expected.has(path))) fail('Cette archive contient des fichiers inattendus ou manquants.')
  const drafts: Draft[] = []
  const ids = new Set<string>()
  let mediaCount = personal.media
  let payloadBytes = personal.bytes
  for (const archiveDraft of manifest.journal.drafts) {
    if (typeof archiveDraft.id !== 'string' || ids.has(archiveDraft.id)) fail('Cette archive contient des identifiants dupliqués.')
    ids.add(archiveDraft.id)
    const media = []
    const mediaIds = new Set<string>()
    for (const asset of archiveDraft.media ?? []) {
      if (!asset || typeof asset.id !== 'string' || mediaIds.has(asset.id) || typeof asset.name !== 'string' || typeof asset.path !== 'string' || !validPath(asset.path) || !asset.path.startsWith('media/') || !['image/jpeg', 'image/png', 'image/webp'].includes(asset.mime) || typeof asset.bytes !== 'number' || !Number.isSafeInteger(asset.bytes) || asset.bytes < 0 || typeof asset.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(asset.sha256)) fail('Un média de cette archive est invalide.')
      mediaIds.add(asset.id)
      const bytes = contents[asset.path]
      if (!bytes || bytes.byteLength > MAX_MEDIA_BYTES || bytes.byteLength !== asset.bytes || !matchesMime(asset.mime, bytes) || await digest(bytes) !== asset.sha256) fail('Un média de cette archive a été modifié, n’est pas du type annoncé ou est incomplet.')
      const suffix = extension(asset.mime)
      if (!asset.path.endsWith(`.${suffix}`)) fail('Le type d’un média ne correspond pas à son fichier.')
      payloadBytes += bytes.byteLength
      mediaCount += 1
      if (mediaCount > MAX_MEDIA) fail('Cette archive contient trop de médias.')
      media.push({ id: asset.id, name: asset.name, src: bytesDataUrl(asset.mime, bytes) })
    }
    const { media: _assets, ...record } = archiveDraft
    drafts.push({ ...record, media } as Draft)
  }
  const trip: Trip = { version: 1, drafts }
  if (!validateTrip(trip) || manifest.records !== drafts.length || manifest.media !== mediaCount || manifest.bytes !== payloadBytes) fail('Les données du carnet sont invalides ou incomplètes.')
  return { trip, upcomingTrips: manifest.upcoming?.trips, personalJournals: personal.journals, createdAt: manifest.createdAt, records: manifest.records, media: manifest.media, bytes: manifest.bytes,
    ...(familySha256 ? { transfer: { familySha256, archiveSha256: await digest(input) } } : {}) }
}

export function archiveFilename(date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `un-soir-la-bas-carnet-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}.zip`
}
