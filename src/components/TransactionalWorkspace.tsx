import './workspace.css'
import './book-export.css'
import { initialState } from '../family-store'
import { familyId } from '../family-guide'
import ExportBook from './ExportBook'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { openProofStore } from '../transactional-plan-store'
import { backupTransactionalDocument, prepareLegacyTransferPair } from '../transactional-transfer'
import type { TransferDocument } from '../transactional-transfer'
import { checkpointFor, sectionNames, type LegacyCheckpoint, type LegacyReconciliation, type RefusedLegacyUpdate } from '../transactional-reconciliation'
import { coverOf, type Media, type PlannedStepLink } from '../journal'
import { comparableChapter, legacyId } from '../trip-journals'
import TripPlanner from './TripPlanner'
import TransactionalChapter from './TransactionalChapter'
import OfflineAccess from './OfflineAccess'
import FamilyPlanner from './FamilyPlanner'
import UpcomingTrips from './UpcomingTrips'
import { dateParts, type UpcomingTrip } from '../upcoming-trips'
import type { Draft } from '../journal'
import { TodayPanel } from './Today'
import TransactionalQuickMemory from './TransactionalQuickMemory'

const JourneyPlayer = lazy(() => import('./JourneyPlayer'))
const databaseName = 'unsoirlabas-workspace-v3'
type Store = Awaited<ReturnType<typeof openProofStore>>
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Le stockage local est indisponible.'
const isSnapshotRoute = (route: string) => route === 'motion' || route === 'historique-share' || route === 'journal-share'

export default function TransactionalWorkspace() {
  const [boot, setBoot] = useState<{ store: Store; document?: TransferDocument } | { error: string }>()
  useEffect(() => {
    let active = true
    let store: Store | undefined
    void (async () => {
      try {
        store = await openProofStore(databaseName)
        if (!active) { store.close(); return }
        const document = await store.readTransfer()
        if (active) setBoot({ store, document })
      } catch {
        store?.close(); store = undefined
        if (active) setBoot({ error: 'Le stockage de destination est indisponible ou illisible. Aucun transfert ni remplacement n’a été effectué.' })
      }
    })()
    return () => { active = false; store?.close() }
  }, [])
  return <>
    <a className="skip-link" href="#main">Aller au contenu</a>
    <header className="site-header workspace-header">
      <a className="wordmark" href="#carnet" aria-label="Un soir là-bas · Mes voyages"><span className="brand-symbol" aria-hidden="true"><i /><i /><i /></span><span>un soir <em>là-bas</em><small>ESPACE DE TRANSFERT LOCAL</small></span></a>
      {import.meta.env.VITE_TRANSACTIONAL_PORTAL === '1' && <a className="text-button" href="/#tools" aria-label="Revenir à l’ancien carnet">← Ancien carnet</a>}
      {boot && 'store' in boot && boot.document && <nav aria-label="Navigation principale"><a href="#carnet">Mes voyages</a><a href="#philippines">Préparation familiale</a><a href="#tools">Sauvegardes et hors connexion</a></nav>}
    </header>
    <main id="main" tabIndex={-1}>
      {!boot ? <p className="page-width" role="status">Ouverture du stockage local…</p>
        : 'error' in boot ? <p className="page-width error-message" role="alert">{boot.error}</p>
        : boot.document ? <WorkspaceRoutes store={boot.store} initial={boot.document} />
        : <TransferImport store={boot.store} onCommit={document => setBoot({ store: boot.store, document })} />}
    </main>
  </>
}

function TransferImport({ store, onCommit, onReconciled }: { store: Store; onCommit?: (value: TransferDocument) => void; onReconciled?: () => void }) {
  const [staged, setStaged] = useState<{ document: TransferDocument; checkpoint: LegacyCheckpoint }>()
  const [comparison, setComparison] = useState<LegacyReconciliation | RefusedLegacyUpdate>()
  const [separate, setSeparate] = useState<{ document: TransferDocument; paired: boolean }>()
  const update = comparison?.kind === 'ready' ? comparison : undefined
  const refusal = comparison?.kind === 'refused' ? comparison : undefined
  const [attested, setAttested] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [hasFiles, setHasFiles] = useState(false)
  const zip = useRef<HTMLInputElement>(null)
  const family = useRef<HTMLInputElement>(null)
  function clearPreview() { setHasFiles(Boolean(zip.current?.files?.length || family.current?.files?.length)); setStaged(undefined); setSeparate(undefined); setComparison(undefined); setAttested(false); setError(''); setSuccess('') }
  async function startEmpty() {
    if (!onCommit || pending.current || staged || zip.current?.files?.length || family.current?.files?.length) return
    pending.current = true; setBusy(true); setError('')
    try {
      const document: TransferDocument = { version: 3, trip: { version: 1, drafts: [] }, trips: [], journals: { version: 1, journals: [] }, family: initialState(), media: new Map() }
      // A deliberately empty baseline has no historical export date. A later
      // import still requires comparison, review and explicit confirmation.
      const baseline = await checkpointFor({ document, paired: false, times: { archiveAt: 0, familyAt: 0 } })
      const created = await store.publishTransfer(document, undefined, baseline)
      window.location.hash = 'philippines'
      onCommit(created)
    } catch (cause) { setError(errorText(cause)) }
    finally { pending.current = false; setBusy(false) }
  }
  async function review(event: FormEvent) {
    event.preventDefault()
    const archive = zip.current?.files?.[0]
    const familyJson = family.current?.files?.[0]
    if (pending.current || !archive || !familyJson) return
    pending.current = true; setBusy(true); clearPreview()
    try {
      const pair = await prepareLegacyTransferPair(archive, familyJson)
      if (onCommit) setStaged({ document: pair.document, checkpoint: await checkpointFor(pair) })
      else { setSeparate({ document: pair.document, paired: pair.paired }); setComparison(await store.previewLegacyUpdate(pair)) }
    }
    catch (cause) { setError(errorText(cause)) }
    finally { pending.current = false; setBusy(false) }
  }
  async function saveSeparate() {
    if (!separate || pending.current) return
    pending.current = true; setBusy(true); setError('')
    try {
      await store.saveSeparateLegacy(separate.document)
      clearPreview(); setSuccess('Copie séparée conservée sur cet appareil.')
      onReconciled?.()
    } catch (cause) { setError(errorText(cause)) }
    finally { pending.current = false; setBusy(false) }
  }
  async function publish() {
    if ((!staged && (!update || !attested)) || pending.current) return
    pending.current = true; setBusy(true); setError('')
    try {
      if (staged && onCommit) onCommit(await store.publishTransfer(staged.document, undefined, staged.checkpoint))
      else if (update && attested) {
        await store.applyLegacyUpdate(update)
        clearPreview()
        setSuccess('Changements repris sur cet appareil.')
        onReconciled?.()
      }
    } catch (cause) {
      if (onCommit) setError(`${errorText(cause)} Si un autre onglet a importé les fichiers, rechargez pour ouvrir sa copie.`)
      else {
        clearPreview()
        setError(`${errorText(cause)} Cette reprise n’a rien remplacé.`)
      }
    }
    finally { pending.current = false; setBusy(false) }
  }
  return <section className="workspace-heading page-width" aria-labelledby="transfer-title">
    <p className="eyebrow">Copie locale · aucune synchronisation</p>
    {onCommit ? <>
      {!hasFiles && !staged && <section className="family-day-card">
        <p className="eyebrow">Première visite · Philippines 2027</p>
        <strong>Commencer sans sauvegarde</strong>
        <p>Ouvrez les 21 journées dans un nouveau carnet sur cet appareil. Rien n’est repris de l’ancien carnet. Si vous avez déjà préparé votre voyage, importez plutôt vos deux fichiers ci-dessous.</p>
        <button className="button" disabled={busy} onClick={() => void startEmpty()}>Créer mon espace et ouvrir les Philippines</button>
      </section>}
      <h1 id="transfer-title">Importer mes voyages</h1>
      <p>Choisissez les deux sauvegardes du même appareil. Elles restent dans ce navigateur et rien n’est envoyé en ligne.</p>
      <p>L’ancien carnet reste intact. Les changements ultérieurs de l’ancien carnet ne seront pas repris automatiquement. Les brouillons non enregistrés, l’audio et les préférences ne font pas partie de ces deux fichiers.</p>
      <p>Cette version locale n’a pas encore toutes les fonctions de l’ancien carnet. Ne l’utilisez pas pour le remplacer.</p>
    </> : <>
      <h2 id="transfer-title">Reprendre des changements de l’ancien carnet</h2>
      <p>Exportez à nouveau les deux fichiers depuis l’ancien carnet, après avoir enregistré vos changements. Gardez aussi une nouvelle sauvegarde de la copie actuelle. La préparation familiale et les voyages sont comparés séparément. Si un même ensemble a changé différemment des deux côtés, rien n’est remplacé.</p>
      <p>Préférez les deux fichiers créés ensemble depuis la rubrique Sauvegardes. Même associés, ils ne prouvent ni leur navigateur d’origine ni l’ordre des modifications. Rien n’est envoyé en ligne.</p>
    </>}
    <form onSubmit={review}>
      <fieldset disabled={busy}>
        <legend>Les deux fichiers à vérifier</legend>
        <label>Archive des voyages et carnets (ZIP)<input type="file" accept=".zip,application/zip" ref={zip} onChange={clearPreview} required /></label>
        <label>Sauvegarde de la préparation familiale (JSON)<input type="file" accept=".json,application/json" ref={family} onChange={clearPreview} required /></label>
        <button className="button">Vérifier les deux fichiers</button>
      </fieldset>
    </form>
    {error && <p role="alert" className="error-message">{error}</p>}
    {success && <p role="status">{success}</p>}
    {separate && <div>
      <p>Conservez ces fichiers comme une copie séparée, exportable mais non modifiable ici. Le programme actif et ses brouillons restent inchangés. Quatre copies au maximum, sans effacement automatique.</p>
      <p>{separate.paired ? 'Paire vérifiée : cela ne prouve ni son origine ni sa fraîcheur.' : 'Fichiers non associés : leur origine commune ne peut pas être vérifiée.'}</p>
      <button className="button" disabled={busy} onClick={() => void saveSeparate()}>Conserver comme copie séparée</button>
    </div>}
    {refusal && <section aria-labelledby="refused-transfer-title">
      <h3 id="refused-transfer-title">Comparaison sans reprise</h3>
      <p role="alert" className="error-message">{refusal.message}</p>
      <p>{refusal.sections.map(section => sectionNames[section]).join(' · ')} — gardez les deux sauvegardes séparées. Aucune reprise n’est possible ici.</p>
      {refusal.changes?.length ? <TransferDifferences changes={refusal.changes} left="Dans cette copie (au moment de la comparaison)" right="Dans les fichiers sélectionnés" />
        : <p>Les différences sont trop nombreuses ou trop longues pour être affichées intégralement.</p>}
    </section>}
    {staged && <>
      <p role="status">Fichiers vérifiés : {staged.document.trips.length} voyages, {staged.document.journals.journals.length} carnets et {staged.document.media.size} fichiers photo distincts. Rien n’a encore été importé.</p>
      <p>{staged.checkpoint.paired ? 'Paire de fichiers vérifiée. La vérification confirme que les fichiers vont ensemble, mais ne prouve ni leur origine, ni leur fraîcheur.' : 'Anciens fichiers non associés : le carnet ne peut pas vérifier qu’ils viennent de la même sauvegarde. Avant d’importer, assurez-vous qu’ils viennent du même profil.'}</p>
      <button className="button" disabled={busy} onClick={() => void publish()}>Importer sur cet appareil</button>
    </>}
    {update && <div aria-label="Aperçu de reprise">
      <p role="status">Comparaison prête. Rien n’a encore été modifié.</p>
      <p>{update.checkpoint.paired ? 'Paire de fichiers vérifiée.' : 'Anciens fichiers non associés : vérifiez leur origine avant de poursuivre.'}</p>
      <ul>{(['travel', 'family'] as const).map(section => <li key={section}>{sectionNames[section]} : {update.accepted.includes(section) ? 'ancienne copie' : 'nouvelle copie conservée'}</li>)}</ul>
      <fieldset disabled={busy}>
        <legend>Valeurs à remplacer</legend>
        <p>Une date d’export récente ne garantit pas que la version soit la dernière. Vérifiez les valeurs ci-dessous. La copie actuelle sera conservée sur cet appareil avant le remplacement.</p>
        {update.changes.length ? <TransferDifferences changes={update.changes} left="Actuellement" right="Après reprise" />
          : <p>Les deux copies ont déjà les mêmes valeurs pour cet ensemble.</p>}
        <label><input type="checkbox" checked={attested} onChange={event => setAttested(event.target.checked)} /> Ces deux fichiers viennent du même ancien navigateur que mon premier transfert, et j’accepte les valeurs affichées.</label>
      </fieldset>
      <div className="form-actions">
        <button className="button" disabled={busy || !attested} onClick={() => void publish()}>Appliquer les changements de l’ancien carnet</button>
        <button className="button" disabled={busy} onClick={clearPreview}>Annuler cet aperçu</button>
      </div>
    </div>}
  </section>
}

function TransferDifferences({ changes, left, right }: { changes: LegacyReconciliation['changes']; left: string; right: string }) {
  return <ol>{changes.map(({ path, before, after }, index) => <li key={index}>
    <strong>{path}</strong>
    <dl style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><dt>{left}</dt><dd>{before}</dd><dt>{right}</dt><dd>{after}</dd></dl>
  </li>)}</ol>
}

function WorkspaceRoutes({ store, initial }: { store: Store; initial: TransferDocument }) {
  const [data, setData] = useState(initial)
  const [error, setError] = useState('')
  const [view, setView] = useState(() => location.hash.slice(1))
  const refresh = useRef<() => Promise<void>>(async () => {})
  useEffect(() => {
    let alive = true, generation = 0
    const reload = async () => {
      const version = ++generation
      try {
        const latest = await store.readTransfer()
        if (!latest) throw new Error('Le document de destination est absent.')
        if (alive && version === generation) { setData(latest); setError('') }
      } catch {
        if (alive && version === generation) setError('La dernière copie locale ne peut pas être lue. Ne fermez pas votre brouillon avant d’en conserver le texte.')
      }
    }
    refresh.current = reload
    const update = () => { void reload() }
    const route = () => {
      const next = location.hash.slice(1)
      if (next !== 'main') setView(next)
      if (!isSnapshotRoute(next.split('/')[0])) update()
    }
    const unsubscribe = store.subscribe(update)
    window.addEventListener('hashchange', route)
    window.addEventListener('focus', update)
    update()
    return () => {
      alive = false; unsubscribe()
      window.removeEventListener('hashchange', route)
      window.removeEventListener('focus', update)
    }
  }, [store])
  const parts = view.split('/').map(part => { try { return decodeURIComponent(part) } catch { return '' } })
  const [route, tripId, chapterId] = parts
  const validDay = route === 'today' && tripId && tripId !== legacyId &&
    (parts.length === 2 || (parts.length === 3 && dateParts(parts[2]) !== null))
  const historicalEdit = route === 'historique-create'
  const historicalSharing = route === 'historique-share'
  const historical = route === 'draft' || historicalEdit || historicalSharing
  const journalSharing = route === 'journal-share'
  const trip = data.trips.find(item => item.id === tripId)
  const journal = data.journals.journals.find(item => item.tripId === tripId)
  const family = trip?.id === familyId ? data.family : undefined
  const journey = (id: string) => `journey/${encodeURIComponent(tripId)}/${encodeURIComponent(id)}`
  const edit = (id?: string) => `trip-create/${encodeURIComponent(tripId)}${id ? `/${encodeURIComponent(id)}` : ''}`
  const journalRoute = `trip/${encodeURIComponent(tripId)}`
  const go = (path: string) => window.location.assign(`#${path}`)
  const linkedStep: PlannedStepLink | undefined = route === 'trip-create' && chapterId === 'planned' && parts.length === 5 && parts[3] && parts[4]
    ? { tripId, stepId: parts[3], place: parts[4] } : undefined
  const isEditor = route === 'trip-create' || historicalEdit
  const historicalEditor = (id?: string) => `historique-create${id ? `/${encodeURIComponent(id)}` : ''}`
  const mirrorOnlyEditor = route === 'trip-create' && tripId === legacyId && Boolean(chapterId) && parts.length === 3
  const editorAllowed = mirrorOnlyEditor || tripId !== legacyId && Boolean(trip || (journal && chapterId && !linkedStep))
  const legacyMirror = route === 'journey' && tripId === legacyId ? journal?.chapters.find(item => item.id === chapterId) : undefined
  const mirroredHistory = legacyMirror && data.trip.drafts.find(item => item.id === chapterId)
  const editChapter = historical ? () => go(historicalEditor(tripId))
    : legacyMirror ? !mirroredHistory ? () => go(edit(chapterId))
      : comparableChapter(mirroredHistory) === comparableChapter(legacyMirror) ? () => go(historicalEditor(mirroredHistory.id)) : undefined
    : editorAllowed ? () => go(edit(chapterId)) : undefined
  // Let the keyed editor decide eligibility once at entry. A later refresh
  // must not unmount the current draft when another tab removes its trip.
  const showChapter = historicalEdit || ((route === 'journey' || journalSharing) && tripId && chapterId) || ((route === 'draft' || historicalSharing) && tripId) || (isEditor && tripId && (tripId !== legacyId || mirrorOnlyEditor))
  const shareReturn = historicalSharing ? `#draft/${encodeURIComponent(tripId)}` : journalSharing ? `#${journey(chapterId)}` : undefined
  const shareChapter = route === 'draft' ? () => go(`historique-share/${encodeURIComponent(tripId)}`)
    : route === 'journey' ? () => go(`journal-share/${encodeURIComponent(tripId)}/${encodeURIComponent(chapterId)}`) : undefined
  const chapterView = (document: TransferDocument) => <TransactionalChapter key={view} document={document} tripId={historical ? legacyId : tripId} chapterId={historical ? tripId : linkedStep ? undefined : chapterId} editing={isEditor} allowEditing={historical || editorAllowed} historical={historical} mirrorOnly={mirrorOnlyEditor} plannedStep={linkedStep} shareReturn={shareReturn}
    openRecovery={store.openChapterRecovery} home={() => go(historical ? 'historique' : journalRoute)} edit={editChapter} share={shareChapter} saveChapter={async (id, draft, expected, recovery, openingHadTrip, side) => {
      await store.saveChapter(id, draft, expected, undefined, recovery, openingHadTrip, side)
      await refresh.current()
      if (location.hash.slice(1) === view) go(historical ? `draft/${encodeURIComponent(draft.id)}` : journey(draft.id))
    }} />
  return <>
    {error && <p role="alert" className="error-message page-width">{error}</p>}
    {tripId && (trip || journal) && <nav className="trip-navigation workspace-trip page-width" aria-label="Navigation du voyage"><span>{trip?.destination ?? journal?.destination}</span><div>
      {trip && <><a aria-current={route === 'plan' && parts[2] !== 'map' ? 'page' : undefined} href={`#plan/${encodeURIComponent(tripId)}`}>Programme</a><a aria-current={route === 'plan' && parts[2] === 'map' ? 'page' : undefined} aria-label="Carte des étapes" href={`#plan/${encodeURIComponent(tripId)}/map`}>Carte</a>{tripId !== legacyId && <a aria-current={validDay ? 'page' : undefined} href={`#today/${encodeURIComponent(tripId)}`}>Aujourd’hui</a>}</>}
      <a aria-current={['trip', 'journey', 'trip-create', 'journal-share'].includes(route) ? 'page' : undefined} href={`#${journalRoute}`}>Carnet</a>
    </div></nav>}
    {['', 'carnet', 'main'].includes(route) && <>
      <WorkspaceLibrary data={data} error={error} update={async operation => { await store.updateTripMetadata(operation); await refresh.current() }} />
      <section className="page-width">
        <p><a href="#historique">Journées du carnet d’origine</a></p>

      </section>
    </>}
    {route === 'tools' && <><WorkspaceBackups store={store} document={data} /><TransferImport store={store} onReconciled={() => { void refresh.current() }} /></>}
    {route === 'philippines' && <FamilyPlanner authority={{
      data: data.family,
      read: async () => {
        const latest = await store.readTransfer()
        if (!latest) throw new Error('La préparation locale est absente.')
        return latest.family
      },
      update: async operation => { await store.updateFamily(operation); await refresh.current() },
      ensureTrip: async familyTrip => { await store.ensureFamilyTrip(familyTrip); await refresh.current() },
    }} />}
    {route === 'plan' && <TripPlanner family={family} key={view} authority={store} id={tripId} panel={parts[2] === 'map' ? 'map' : 'programme'} back={() => go('carnet')} openJournal={() => go(journalRoute)} openMotion={() => go(`motion/${encodeURIComponent(tripId)}`)} openPlannedStep={stop => go(`${edit()}/planned/${encodeURIComponent(stop.id)}/${encodeURIComponent(stop.place)}`)} />}
    {validDay && <TodayPanel family={family} key={view} initialDate={parts[2]} id={tripId} trip={trip} plan={() => go(`plan/${encodeURIComponent(tripId)}`)} open={id => go(journey(id))}
      capture={(date, stops) => <TransactionalQuickMemory key={date} date={date} stops={stops} tripAvailable={Boolean(trip)} tripId={tripId} store={store} open={id => go(journey(id))} />} />}
    {route === 'motion' && <FreshReader key={view} store={store}>{document => {
      const current = document.trips.find(item => item.id === tripId)
      const chapters = document.journals.journals.find(item => item.tripId === tripId)?.chapters ?? []
      return current ? <WorkspaceFilm trip={current} chapters={chapters} media={document.media}
        back={() => go(journalRoute)} plan={() => go(`plan/${encodeURIComponent(tripId)}`)} /> : <p role="alert" className="page-width">Ce voyage n’est plus disponible pour le film.</p>
    }}</FreshReader>}
    {route === 'trip' && (trip || journal) && <section className="trip-journal page-width"><p className="eyebrow">Carnet personnel</p><h1>{journal?.destination ?? trip?.destination}</h1>
      {trip && trip.id !== legacyId && <a className="button" href={`#${edit()}`}>Écrire un chapitre</a>}
      {tripId === legacyId && <a href="#historique">Journées du carnet d’origine</a>}
      {journal && journal.chapters.length > 0 && <WorkspaceBook key={tripId} store={store} tripId={tripId} />}
      <ul>{journal?.chapters.map(chapter => <li key={chapter.id}><a href={`#${journey(chapter.id)}`}>{chapter.title}</a></li>)}</ul>
    </section>}
    {route === 'historique' && <section className="trip-journal page-width"><h1>Journées du carnet d’origine</h1><p>Les modifications restent dans cette copie. Elles ne changent pas l’ancien carnet.</p><a className="button" href={`#${historicalEditor()}`}>Écrire dans le carnet d’origine</a><ul>{data.trip.drafts.map(draft => <li key={draft.id}><a href={`#draft/${encodeURIComponent(draft.id)}`}>{draft.title}</a></li>)}</ul></section>}
    {showChapter && (shareReturn ? <FreshReader key={view} store={store}>{chapterView}</FreshReader> : chapterView(data))}
    {(!['', 'carnet', 'main', 'tools', 'plan', 'motion', 'trip', 'today', 'historique', 'historique-create', 'historique-share', 'draft', 'journey', 'journal-share', 'trip-create', 'philippines'].includes(route) || (route === 'today' && !validDay) || (route === 'trip' && !trip && !journal) || ((route === 'journey' || historical || journalSharing || isEditor) && !showChapter)) && <section className="workspace-heading page-width"><h1>Cette page n’est pas disponible dans l’espace de transfert</h1><p>Aucune action n’a été effectuée sur l’ancien carnet.</p><a href="#carnet">Retour aux voyages</a></section>}
  </>
}

function WorkspaceBook({ store, tripId }: { store: Store; tripId: string }) {
  const [open, setOpen] = useState(false)
  return <>
    <button className="button button-outline book-open-button" onClick={() => setOpen(true)}>Composer mon livre PDF</button>
    {open && <FreshReader store={store}>{snapshot => {
      const journal = snapshot.journals.journals.find(item => item.tripId === tripId)
      return journal ? <ExportBook destination={journal.destination} chapters={journal.chapters} blobs={snapshot.media} close={() => setOpen(false)} />
        : <p role="alert">Ce carnet n’est plus disponible.</p>
    }}</FreshReader>}
  </>
}

// Each route entry owns one coherent, read-only copy. Broadcasts can update the
// rest of the workspace but never replace the content already being reviewed.
function FreshReader({ store, children }: { store: Store; children: (document: TransferDocument) => ReactNode }) {
  const [state, setState] = useState<TransferDocument | 'unavailable'>()
  useEffect(() => {
    let active = true
    void store.readTransfer().then(document => {
      if (active) setState(document ?? 'unavailable')
    }, () => { if (active) setState('unavailable') })
    return () => { active = false }
  }, [store])
  if (state === 'unavailable') return <p role="alert" className="error-message page-width">Impossible de lire la dernière copie locale. Aucun aperçu ni export n’a été ouvert.</p>
  if (!state) return <p role="status" className="page-width">Lecture de la dernière copie locale…</p>
  return children(state)
}

function WorkspaceFilm({ trip, chapters, media, back, plan }: { trip: UpcomingTrip; chapters: Draft[]; media: ReadonlyMap<string, Blob>; back: () => void; plan: () => void }) {
  const [opening] = useState(() => ({ trip, chapters, media }))
  const [state, setState] = useState<{ trip: UpcomingTrip; chapters: Draft[] } | { error: string }>()
  useEffect(() => {
    const urls = new Map<string, string>()
    try {
      const linked = new Set(opening.trip.plan?.stops.map(stop => stop.chapterId))
      const chapters = opening.chapters.filter(chapter => linked.has(chapter.id)).map(chapter => ({ ...chapter, media: chapter.media.map(photo => {
        const ref = photo.storageRef ?? ''
        const blob = opening.media.get(ref)
        if (!blob) throw new Error('Une photo de ce film n’est plus lisible dans le carnet.')
        const src = urls.get(ref) ?? URL.createObjectURL(blob)
        urls.set(ref, src)
        return { ...photo, src }
      }) }))
      // oxlint-disable-next-line react/set-state-in-effect -- keeps the film inputs and photo URLs stable until departure
      setState({ trip: opening.trip, chapters })
    } catch (cause) { setState({ error: errorText(cause) }) }
    return () => { for (const url of urls.values()) URL.revokeObjectURL(url) }
  }, [opening])
  if (state && 'error' in state) return <p role="alert" className="page-width">{state.error}</p>
  const loading = <p role="status" className="page-width">Ouverture du film…</p>
  return state ? <Suspense fallback={loading}><JourneyPlayer id={state.trip.id} back={back} plan={plan} snapshot={state} /></Suspense> : loading
}

function WorkspaceLibrary({ data, error, update }: { data: TransferDocument; error: string; update: (operation: Parameters<Store['updateTripMetadata']>[0]) => Promise<void> }) {
  const [display, setDisplay] = useState<{ source: TransferDocument; covers: Map<string, Media> }>()
  useEffect(() => {
    const covers = new Map<string, Media>()
    for (const journal of data.journals.journals) {
      const photo = journal.chapters.map(coverOf).find(Boolean)
      const blob = photo?.storageRef ? data.media.get(photo.storageRef) : undefined
      if (photo && blob) covers.set(journal.tripId, { ...photo, src: URL.createObjectURL(blob) })
    }
    // oxlint-disable-next-line react/set-state-in-effect -- the view owns the lifetime of these object URLs
    setDisplay({ source: data, covers })
    return () => { for (const photo of covers.values()) URL.revokeObjectURL(photo.src) }
  }, [data])
  return <UpcomingTrips journals={data.journals.journals}
    authority={{ trips: data.trips, error, update, covers: display?.source === data ? display.covers : new Map() }}
    openPlanner={id => { location.hash = `plan/${encodeURIComponent(id)}` }}
    openMap={id => { location.hash = `plan/${encodeURIComponent(id)}/map` }}
    openJournal={trip => { location.hash = `trip/${encodeURIComponent(trip.id)}` }} />
}

function WorkspaceBackups({ store, document: current }: { store: Store; document: TransferDocument }) {
  const [backup, setBackup] = useState<Awaited<ReturnType<typeof backupTransactionalDocument>> & { name: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [previous, setPrevious] = useState<Awaited<ReturnType<Store['beforeReconciliationKeys']>>>([])
  const [separate, setSeparate] = useState<Awaited<ReturnType<Store['separateLegacyKeys']>>>([])
  const [historyError, setHistoryError] = useState('')
  useEffect(() => {
    let active = true
    void store.beforeReconciliationKeys().then(keys => {
      if (active) { setPrevious(keys); setHistoryError('') }
    }).catch(() => { if (active) setHistoryError('Impossible de lister les copies d’avant reprise.') })
    void store.separateLegacyKeys().then(keys => { if (active) setSeparate(keys) }).catch(() => { if (active) setHistoryError('Impossible de lister les copies séparées.') })
    return () => { active = false }
  }, [store, current])
  async function prepare(before?: typeof previous[number], isSeparate = false) {
    setBusy(true); setBackup(undefined); setError('')
    try {
      const snapshot = await (before ? isSeparate ? store.readSeparateLegacy(before.id) : store.readBeforeReconciliation(before.id) : store.readTransfer())
      if (!snapshot) throw new Error('Le document de destination est absent.')
      setBackup({ ...await backupTransactionalDocument(snapshot, before?.createdAt), name: before ? `${isSeparate ? 'copie-separee' : 'avant-reprise'}-${before.createdAt.replaceAll(':', '-')}` : 'copie-actuelle' })
    } catch (error) { setError(errorText(error)) }
    finally { setBusy(false) }
  }
  function download(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url; anchor.download = filename; anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
  }
  return <section className="tools-page page-width" aria-labelledby="workspace-backup"><h1 id="workspace-backup">Sauvegardes et hors connexion</h1>
    <OfflineAccess scope={import.meta.env.VITE_TRANSACTIONAL_PORTAL === '1' ? '/espace-local/' : '/'} />
    <button className="button" disabled={busy} onClick={() => void prepare()}>Préparer les deux sauvegardes</button>
    {separate.length > 0 && <section aria-label="Copies séparées de l’ancien carnet">
      <h2>Copies séparées de l’ancien carnet</h2>
      <p>Ces copies ne sont pas le programme actif et ne sont pas modifiables ici. Téléchargez les deux fichiers pour les garder hors de ce navigateur.</p>
      <ul>{separate.map((copy, index) => <li key={copy.id}>
        <time dateTime={copy.createdAt}>{new Date(copy.createdAt).toLocaleString('fr-FR')}</time>{' '}
        <button className="button" disabled={busy} onClick={() => void prepare(copy, true)}>Préparer la copie séparée n°{index + 1}</button>
      </li>)}</ul>
    </section>}
    {previous.length > 0 && <section aria-label="Copies d’avant reprise">
      <h2>Copies d’avant reprise</h2>
      <p>Ces copies locales ne sont pas remplacées lors d’une nouvelle reprise. Téléchargez-les pour les conserver en dehors de ce navigateur.</p>
      <ul>{previous.map((before, index) => <li key={before.id}>
        <time dateTime={before.createdAt}>{new Date(before.createdAt).toLocaleString('fr-FR')}</time>{' '}
        <button className="button" disabled={busy} onClick={() => void prepare(before)}>{index === 0 ? 'Préparer la copie d’avant cette reprise' : `Préparer la copie antérieure n°${index + 1}`}</button>
      </li>)}</ul>
    </section>}
    {historyError && <p role="alert" className="error-message">{historyError}</p>}
    {backup && <>
      <p role="status">Les deux fichiers sont prêts. Gardez-les ensemble dans un dossier privé.</p>
      <button className="button" onClick={() => download(backup.archive, `voyages-et-carnets-${backup.name}.zip`)}>Télécharger les voyages et carnets (ZIP)</button>
      <button className="button" onClick={() => download(new Blob([backup.familyJson], { type: 'application/json' }), `preparation-familiale-${backup.name}.json`)}>Télécharger la préparation familiale (JSON)</button>
    </>}
    {error && <p role="alert" className="error-message">{error}</p>}
  </section>
}