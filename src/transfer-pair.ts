import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { createArchive } from './archive'
import { normalizeFamily, serializeFamilyExport, validateFamily, type FamilyState } from './family-store'
import type { Trip } from './journal'

const maxFamilyBytes = 2_000_000
const encoder = new TextEncoder()
const digest = (bytes: Uint8Array) => bytesToHex(sha256(bytes))

type Binding = { version: 1; nonce: string; archiveSha256: string }
export function canonicalTransferJson(value: unknown) {
  return JSON.stringify(value, (_key, entry: unknown) => entry && typeof entry === 'object' && !Array.isArray(entry)
    ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : entry)
}
function familyDigest(nonce: string, data: unknown, exportedAt: string) {
  return digest(encoder.encode(canonicalTransferJson({ nonce, data, exportedAt })))
}
function isBinding(value: unknown): value is Binding {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { version, nonce, archiveSha256 } = value as Record<string, unknown>
  return Object.keys(value).length === 3 && version === 1 && typeof nonce === 'string' && /^[a-f0-9]{32}$/.test(nonce) &&
    typeof archiveSha256 === 'string' && /^[a-f0-9]{64}$/.test(archiveSha256)
}

function formatPairedFamily(body: object, transfer: Binding) {
  const familyJson = JSON.stringify({ ...body, transfer }, null, 2)
  if (encoder.encode(familyJson).byteLength > maxFamilyBytes) throw new Error('La préparation familiale dépasse la limite de son fichier de transfert.')
  return familyJson
}

export function assertPortableFamily(family: FamilyState) {
  if (!validateFamily(family)) throw new Error('La préparation familiale ne peut pas être sauvegardée.')
  // Timestamp and binding values have the same byte lengths as a real export.
  formatPairedFamily(JSON.parse(serializeFamilyExport(family, '2000-01-01T00:00:00.000Z')), {
    version: 1, nonce: '0'.repeat(32), archiveSha256: '0'.repeat(64),
  })
}

export async function createTransferPair(trip: Trip, family: FamilyState, source: NonNullable<Parameters<typeof createArchive>[2]>, exportedAt = new Date().toISOString()) {
  if (!validateFamily(family) || !Number.isFinite(Date.parse(exportedAt))) throw new Error('La préparation familiale ne peut pas être sauvegardée.')
  const body = JSON.parse(serializeFamilyExport(family, exportedAt)) as { format: string; exportedAt: string; data: FamilyState }
  const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(16)))
  const archive = await createArchive(trip, exportedAt, { ...source, transferFamilySha256: familyDigest(nonce, body.data, exportedAt) })
  const transfer: Binding = { version: 1, nonce, archiveSha256: digest(new Uint8Array(await archive.arrayBuffer())) }
  const familyJson = formatPairedFamily(body, transfer)
  return { archive, familyJson }
}

export async function readTransferFamily(file: File) {
  const invalid = () => new Error('Le fichier de préparation familiale est invalide ou incompatible.')
  if (!file.name.toLowerCase().endsWith('.json') || file.size <= 0 || file.size > maxFamilyBytes) throw invalid()
  let value: unknown
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())) } catch { throw invalid() }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid()
  const record = value as Record<string, unknown>
  const paired = Object.hasOwn(record, 'transfer')
  const data = normalizeFamily(record.data)
  if (Object.keys(record).length !== (paired ? 4 : 3) || record.format !== 'unsoirlabas-family' || typeof record.exportedAt !== 'string' ||
    !Number.isFinite(Date.parse(record.exportedAt)) || !validateFamily(data) || (paired && !isBinding(record.transfer))) throw invalid()
  return { data, rawData: record.data, exportedAt: record.exportedAt, transfer: isBinding(record.transfer) ? record.transfer : undefined }
}

export function verifyTransferPair(archive: { createdAt: string; transfer?: { familySha256: string; archiveSha256: string } }, family: Awaited<ReturnType<typeof readTransferFamily>>) {
  if (!archive.transfer && !family.transfer) return false
  if (!archive.transfer || !family.transfer || archive.createdAt !== family.exportedAt ||
    archive.transfer.archiveSha256 !== family.transfer.archiveSha256 ||
    archive.transfer.familySha256 !== familyDigest(family.transfer.nonce, family.rawData, family.exportedAt)) {
    throw new Error('Le ZIP et le JSON ne forment pas la même paire. Choisissez les deux fichiers du même transfert.')
  }
  return true
}
