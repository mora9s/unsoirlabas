import { canonicalTransferJson as canonical, portableTravel, prepareLegacyTransferPair, validateTransferDocument, type TransferDocument } from './transactional-transfer'

type Pair = Awaited<ReturnType<typeof prepareLegacyTransferPair>>
const sections = ['travel', 'family'] as const
export const sectionNames = { travel: 'Voyages et carnets', family: 'Préparation familiale' }
type Fingerprints = Record<typeof sections[number], string>
type Section = typeof sections[number]
type Change = { path: string; before: string; after: string }
export type LegacyCheckpoint = Pair['times'] & Fingerprints & { paired?: true }
export type LegacyReconciliation = {
  kind: 'ready'
  revision: string
  checkpoint: LegacyCheckpoint
  document: TransferDocument
  accepted: Section[]
  changes: Change[]
}
export type RefusedLegacyUpdate = {
  kind: 'refused'
  message: string
  sections: Section[]
  changes?: Change[]
}

export function validLegacyCheckpoint(value: unknown): value is LegacyCheckpoint {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as LegacyCheckpoint
  const isHash = (hash: unknown) => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash)
  const paired = Object.hasOwn(row, 'paired')
  return Object.keys(row).length === (paired ? 5 : 4) && (!paired || row.paired === true) &&
    Number.isFinite(row.archiveAt) && Number.isFinite(row.familyAt) && isHash(row.travel) && isHash(row.family)
}

async function digest(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function fingerprints(travelData: Awaited<ReturnType<typeof portableTravel>>, familyData: TransferDocument['family']): Promise<Fingerprints> {
  const hash = (value: unknown) => digest(new TextEncoder().encode(canonical(value)).buffer)
  const [travel, family] = await Promise.all([
    hash(travelData), hash(familyData),
  ])
  return { travel, family }
}

export async function checkpointFor(pair: Pair): Promise<LegacyCheckpoint> {
  return buildCheckpoint(pair, await portableTravel(pair.document))
}

async function buildCheckpoint(pair: Pair, travel: Awaited<ReturnType<typeof portableTravel>>): Promise<LegacyCheckpoint> {
  return { ...pair.times, ...await fingerprints(travel, pair.document.family), ...(pair.paired ? { paired: true as const } : {}) }
}

function preservesEntries(previous: unknown, incoming: unknown): boolean {
  // No implicit deletion from an incomplete snapshot. Objects/collections at
  // known schema paths are retained; primitive field values may be edited.
  if (previous === undefined) return true
  if (Array.isArray(previous)) {
    if (!Array.isArray(incoming) || incoming.length < previous.length) return false
    const identity = (entry: unknown) => {
      if (typeof entry === 'string' || typeof entry === 'number') return entry
      if (!entry || typeof entry !== 'object') return undefined
      const row = entry as Record<string, unknown>
      return row.id ?? row.tripId ?? row.key
    }
    // Unidentified structured lists may represent authored content in order;
    // preserve the common positions instead of guessing record identity.
    return previous.every((entry, index) => {
      const id = identity(entry)
      const next = id === undefined ? incoming[index] : incoming.find(candidate => identity(candidate) === id)
      return next !== undefined && preservesEntries(entry, next)
    })
  }
  if (previous && typeof previous === 'object') return !!incoming && typeof incoming === 'object' && !Array.isArray(incoming) &&
    Object.entries(previous).every(([key, value]) => Object.hasOwn(incoming, key) && preservesEntries(value, (incoming as Record<string, unknown>)[key]))
  return incoming !== undefined
}

class ComparisonTooLarge extends Error {}

function showChanges(changes: Change[], path: string, before: unknown, after: unknown) {
  const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object'
  if (before === after) return
  if (object(before) && object(after) && Array.isArray(before) === Array.isArray(after)) {
    const left = before
    const right = after
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      showChanges(changes, `${path} / ${Array.isArray(left) || Array.isArray(right) ? `n°${Number(key) + 1}` : key}`, Object.hasOwn(left, key) ? left[key] : undefined, Object.hasOwn(right, key) ? right[key] : undefined)
    }
    return
  }
  // Refuse a preview too large to review rather than omitting changes.
  const display = (value: unknown) => value === undefined ? '(non renseigné)' : value === '' ? '(vide)' : typeof value === 'string' ? value : canonical(value)
  const previous = display(before)
  const next = display(after)
  if (changes.length >= 100 || previous.length + next.length > 12000) throw new ComparisonTooLarge('Trop de valeurs diffèrent pour vérifier cette reprise. Conservez les deux sauvegardes séparées.')
  changes.push({ path, before: previous, after: next })
}

export async function reviewLegacyUpdate(pair: Pair, current: TransferDocument, baseline: LegacyCheckpoint, revision: string): Promise<LegacyReconciliation | RefusedLegacyUpdate> {
  if (baseline.paired && !pair.paired) throw new Error('Nouvelle paire vérifiable nécessaire : préparez un nouveau transfert depuis le carnet d’origine.')
  const incoming = pair.document
  const incomingTravel = await portableTravel(incoming)
  const checkpoint = await buildCheckpoint(pair, incomingTravel)
  if (checkpoint.archiveAt <= baseline.archiveAt || checkpoint.familyAt <= baseline.familyAt) {
    throw new Error('Les deux sauvegardes doivent être plus récentes que la dernière paire acceptée.')
  }
  const currentTravel = await portableTravel(current)
  const here = await fingerprints(currentTravel, current.family)
  const existing = { travel: currentTravel, family: current.family }
  const uploaded = { travel: incomingTravel, family: incoming.family }
  const compare = (selected: Section[]) => {
    const changes: Change[] = []
    for (const section of selected) showChanges(changes, sectionNames[section], existing[section], uploaded[section])
    return changes
  }
  function refused(message: string, unavailable: Section[]): RefusedLegacyUpdate {
    let changes: Change[] | undefined
    try { changes = compare(unavailable) }
    catch (error) { if (!(error instanceof ComparisonTooLarge)) throw error }
    // A refused comparison carries no writable document, lineage or revision.
    return { kind: 'refused', message, sections: unavailable, changes }
  }
  const accepted = sections.filter(section => checkpoint[section] !== baseline[section])
  if (!accepted.length) throw new Error('Aucun changement de l’ancien carnet depuis la dernière reprise.')
  const replaced = accepted.filter(section => here[section] !== checkpoint[section])
  const conflicting = replaced.filter(section => here[section] !== baseline[section])
  const removed = replaced.filter(section => !preservesEntries(existing[section], uploaded[section]))
  const rejected = replaced.filter(section => conflicting.includes(section) || removed.includes(section))
  if (rejected.length) {
    const reasons = conflicting.map(section => `${sectionNames[section]} ${section === 'travel' ? 'ont changé' : 'a changé'} dans les deux copies.`)
    if (removed.length) reasons.push(`Éléments absents des fichiers : ${removed.map(section => sectionNames[section]).join(' et ')}. Aucun retrait n’est appliqué ici.`)
    return refused([...reasons, 'Aucun changement n’a été repris.'].join(' '), rejected)
  }
  // Move each coupled envelope in full: never splice a plan away from linked
  // chapters or detach amounts/reservations from the family budget.
  const document = { ...(replaced.includes('travel') ? incoming : current), family: replaced.includes('family') ? incoming.family : current.family }
  if (!validateTransferDocument(document)) throw new Error('Les deux copies ne forment pas un document valide. Aucun changement n’a été repris.')
  return { kind: 'ready', revision, checkpoint, document, accepted, changes: compare(replaced) }
}
