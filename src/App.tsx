import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import Home from './components/Home'
import Today from './components/Today'
import Demo from './components/Demo'
import Chapter from './components/Chapter'
import CustomChapter from './components/CustomChapter'
import Creator from './components/Creator'
import ShareStudio from './components/ShareStudio'
import ChapterShareStudio from './components/ChapterShareStudio'
import Icon from './components/Icon'
import { readTrip } from './journal'
import { isLegacyConsultation } from './legacy-consultation'
import { readJournals, journalForTrip, saveChapter, upcomingForJournal } from './trip-journals'
import { hydrateJournals, hydrateTrip, prepareMediaStorage, releaseHydratedMedia } from './media-store'
import type { PersonalJournal } from './trip-journals'
import TripJournal from './components/TripJournal'
import ShareChapterPicker from './components/ShareChapterPicker'
import Backup from './components/Backup'
import TripPlanner from './components/TripPlanner'
import type { ShareChoice } from './components/ShareChapterPicker'
import type { Draft, PlannedStepLink } from './journal'
import './journal.css'

const DiscoveryMap = lazy(() => import('./components/DiscoveryMap'))
const FamilyPlanner = lazy(() => import('./components/FamilyPlanner'))
const VisayasShowcase = lazy(() => import('./components/VisayasShowcase'))
const JourneyPlayer = lazy(() => import('./components/JourneyPlayer'))
const TransactionalWorkspace = (import.meta.env.VITE_TRANSACTIONAL_WORKSPACE_ORIGIN || import.meta.env.VITE_TRANSACTIONAL_PORTAL === '1')
  ? lazy(() => import('./components/TransactionalWorkspace')) : null

type View = string
function currentView(): View {
  const hash = window.location.hash.slice(1)
  if (/^(draft|share|share-trip|trip|plan|motion|journey|journal-share|trip-create|today|explore)\//.test(hash)) return hash
  const base = hash.split('/')[0]
  if (['philippines', 'explore', 'create', 'share', 'share-demo', 'demo', 'visayas', 'tools', 'day-1', 'day-3', 'day-8'].includes(base)) return base
  return ['', 'carnet', 'main'].includes(hash) ? 'home' : 'missing'
}

function initialMediaReady() {
  try { return ![localStorage.getItem('philippines-trip'), localStorage.getItem('un-soir-la-bas-journals-v1')].some(value => value?.includes('idb:media:')) }
  catch { return true }
}

function draftId(view: View): string | undefined {
  const parts = view.split('/')
  if ((parts.length !== 2 && !(parts[0] === 'plan' && parts.length === 3 && parts[2] === 'map')) || !parts[1]) return undefined
  try { return decodeURIComponent(parts[1]) } catch { return undefined }
}

function plannedStepLabel(tripId: string, link?: PlannedStepLink): string | undefined {
  if (!link) return undefined
  const stop = link.tripId === tripId ? upcomingForJournal(tripId)?.plan?.stops.find(item => item.id === link.stepId) : undefined
  return stop ? `Étape prévue · ${stop.place}` : `Étape prévue retirée du plan · ${link.place}`
}

export default function App() {
  if (TransactionalWorkspace && import.meta.env.VITE_TRANSACTIONAL_PORTAL === '1' && (window.location.pathname === '/espace-local/' || window.location.pathname === '/espace-local/index.html')) {
    if (!window.isSecureContext) return <main role="alert">Cet espace nécessite un contexte sécurisé.</main>
    return <Suspense fallback={<p role="status">Ouverture de l’espace de transfert…</p>}><TransactionalWorkspace /></Suspense>
  }
  if (TransactionalWorkspace && import.meta.env.VITE_TRANSACTIONAL_WORKSPACE_ORIGIN) {
    const destination = import.meta.env.VITE_TRANSACTIONAL_WORKSPACE_ORIGIN
    // Until an independent destination is qualified, this build is loopback-only.
    // Do not mount the historical app on a mismatch (nor pick a mode from the URL).
    if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]*$/.test(destination) || window.location.origin !== destination || !window.isSecureContext) {
      return <main className="workspace-heading page-width"><h1>Espace de transfert indisponible</h1><p role="alert">Ce build ne peut être ouvert que sur son origine de destination dédiée.</p></main>
    }
    return <Suspense fallback={<p role="status">Ouverture de l’espace de transfert…</p>}><TransactionalWorkspace /></Suspense>
  }
  return <LegacyApp />
}

function LegacyApp() {
  const [view, setView] = useState<View>(currentView)
  const [stored, setStored] = useState(readTrip)
  const [journals, setJournals] = useState(readJournals)
  const [editing, setEditing] = useState<Draft>()
  const [openedTripEdit, setOpenedTripEdit] = useState<{ route: View; draft: Draft; context: { id: string; destination: string; departure: string } }>()
  const [newDraftNumber, setNewDraftNumber] = useState(0)
  const [creatorOpened, setCreatorOpened] = useState(view === 'create' || view.startsWith('trip-create/'))
  const [savedId, setSavedId] = useState<string>()
  const [mediaReady, setMediaReady] = useState(initialMediaReady)
  const [mediaError, setMediaError] = useState('')
  const personalRoute = view.startsWith('draft/') || view.startsWith('share/')
  const draft = personalRoute ? stored.trip.drafts.find(item => item.id === draftId(view)) : undefined
  const tripParts = view.split('/').map(part => { try { return decodeURIComponent(part) } catch { return '' } })
  const journalTripId = tripParts[1] ?? ''
  const journal = journals.data.journals.find(item => item.tripId === journalTripId) ?? (() => { const upcoming = upcomingForJournal(journalTripId); return upcoming ? journalForTrip(journals.data, upcoming) : undefined })()
  const journalChapterId = tripParts[2]
  const journalChapter = journal?.chapters.find(item => item.id === journalChapterId)
  const tripCreating = view.startsWith('trip-create/')
  const plannedRoute = tripCreating && tripParts[2] === 'planned'
  const blockedPlannedCreation = plannedRoute && isLegacyConsultation()
  const tripCreatePlanLink: PlannedStepLink | undefined = plannedRoute && tripParts[3] && tripParts[4] ? { tripId: journalTripId, stepId: tripParts[3], place: tripParts[4] } : undefined
  const liveCreateContext = tripCreating && journal ? { id: journal.tripId, destination: journal.destination, departure: journal.departure } : undefined
  const liveEditDraft = tripCreating && !plannedRoute ? journalChapter : undefined
  const openEdit = openedTripEdit?.route === view ? openedTripEdit : undefined
  // Once opened, this editor keeps its route and opening snapshot even if another tab removes the chapter.
  // A first visit to an absent chapter still fails; the save checks the captured snapshot under the lock.
  if (!openEdit) {
    if (mediaReady && liveEditDraft && liveCreateContext) {
      setOpenedTripEdit({ route: view, draft: liveEditDraft, context: liveCreateContext })
    } else if (openedTripEdit) setOpenedTripEdit(undefined)
  }
  const tripCreateContext = liveCreateContext ?? openEdit?.context
  const tripEditDraft = openEdit?.draft ?? liveEditDraft
  const journalRoute = view.startsWith('trip/') || view.startsWith('journey/') || view.startsWith('journal-share/')
  const journalSharing = view.startsWith('journal-share/')
  const tripSharing = view.startsWith('share-trip/')
  const shareTripId = tripSharing ? tripParts[1] : ''
  const shareChapterId = tripSharing ? tripParts[2] : ''
  const shareJournal = tripSharing ? journals.data.journals.find(item => item.tripId === shareTripId) : undefined
  const shareDraft = shareJournal?.chapters.find(item => item.id === shareChapterId)
  const invalidTripCreation = tripCreating && (!tripCreateContext || (plannedRoute ? !tripCreatePlanLink || tripParts.length !== 5 : Boolean(journalChapterId) && !tripEditDraft))
  const missing = view === 'missing' || (personalRoute && !draft) || (tripSharing && !shareDraft) || invalidTripCreation || (journalRoute && (!journal || (tripParts[0] !== 'trip' && !journalChapter)))
  const sharing = view === 'share' || view === 'share-demo' || view.startsWith('share/') || tripSharing || journalSharing
  const shareChoices: ShareChoice[] = [
    ...stored.trip.drafts.filter(item => !journals.data.journals.some(journalItem => journalItem.chapters.some(chapter => chapter.id === item.id))).map(item => ({ key: `legacy:${item.id}`, title: item.title, source: 'Philippines · carnet personnel', image: item.media.find(media => media.id === item.coverId)?.src ?? item.media[0]?.src, open: () => navigate(`share/${encodeURIComponent(item.id)}`) })),
    ...journals.data.journals.flatMap(journalItem => journalItem.chapters.map(chapter => ({ key: `${journalItem.tripId}:${chapter.id}`, title: chapter.title, source: `${journalItem.destination} · carnet personnel`, image: chapter.media.find(media => media.id === chapter.coverId)?.src ?? chapter.media[0]?.src, open: () => navigate(`share-trip/${encodeURIComponent(journalItem.tripId)}/${encodeURIComponent(chapter.id)}`) }))),
  ]
  const mainRef = useRef<HTMLElement>(null)
  const lastView = useRef(view)

  async function refreshStorage() {
    const migrationError = await prepareMediaStorage()
    const nextTrip = readTrip()
    const nextJournals = readJournals()
    try {
      setStored({ trip: await hydrateTrip(nextTrip.trip), error: nextTrip.error })
      setJournals({ data: await hydrateJournals(nextJournals.data), error: nextJournals.error })
      setMediaError(migrationError)
    } catch (error) {
      setStored(nextTrip)
      setJournals(nextJournals)
      setMediaError(error instanceof Error ? error.message : migrationError)
    } finally { setMediaReady(true) }
  }

  useEffect(() => {
    const updateView = () => {
      if (window.location.hash === '#main') return
      const next = currentView()
      setView(next)
      setSavedId(undefined)
      void refreshStorage()
      if (next === 'create' || next.startsWith('trip-create/')) setCreatorOpened(true)
    }
    const updateStorage = () => { void refreshStorage() }
    window.addEventListener('upcoming-trips-updated', updateStorage)
    window.addEventListener('trip-journals-updated', updateStorage)
    window.addEventListener('popstate', updateView)
    window.addEventListener('hashchange', updateView)
    window.addEventListener('storage', updateStorage)
    const bootstrap = window.setTimeout(() => { void refreshStorage() }, 0)
    return () => {
      window.clearTimeout(bootstrap)
      releaseHydratedMedia()
      window.removeEventListener('trip-journals-updated', updateStorage)
      window.removeEventListener('upcoming-trips-updated', updateStorage)
      window.removeEventListener('popstate', updateView)
      window.removeEventListener('hashchange', updateView)
      window.removeEventListener('storage', updateStorage)
    }
  }, [])

  const destinationTitle = tripCreateContext?.destination
  useEffect(() => {
    const title = view.startsWith('explore') ? 'Explorer la carte' : view.startsWith('today/') ? `Aujourd’hui — ${upcomingForJournal(journalTripId)?.destination ?? 'Voyage'}` : view.startsWith('motion/') ? `Voyage animé — ${journalTripId === 'visayas' ? '20 jours dans les Visayas' : journalTripId === 'demo' ? 'Cap sur les Philippines' : upcomingForJournal(journalTripId)?.destination ?? 'Voyage'}` : missing ? 'Cette page est introuvable' : draft ? `${sharing ? 'Partager — ' : ''}${draft.title}` : view === 'visayas' ? '20 jours dans les Visayas' : view === 'home' ? 'La bibliothèque des voyages' : view === 'demo' ? 'Démonstration Philippines' : view === 'tools' ? 'Outils du carnet' : view === 'create' ? 'Créer une journée' : sharing ? 'Studio de partage' : journalChapter ? `${journalChapter.title} — ${journal?.destination}` : tripCreating ? `Écrire — ${destinationTitle}` : journal ? `Carnet — ${journal.destination}` : view.startsWith('plan/') ? `Préparer — ${upcomingForJournal(journalTripId)?.destination ?? 'Voyage'}` : `Jour ${view.slice(4)} — Philippines`
    document.title = `${view === 'philippines' ? 'Notre voyage aux Philippines 2027' : title} · Un soir là-bas`
    if (lastView.current !== view) {
      mainRef.current?.focus({ preventScroll: true })
      const anchor = document.getElementById(window.location.hash.slice(1))
      if (anchor) anchor.scrollIntoView({ behavior: 'instant' })
      else window.scrollTo({ top: 0, behavior: 'instant' })
      lastView.current = view
    }
  }, [view, draft, missing, sharing, journalChapter, journal, tripCreating, destinationTitle, journalTripId])

  function navigate(next: View) {
    setSavedId(undefined)
    window.history.pushState(null, '', next === 'home' ? '#carnet' : `#${next}`)
    setView(next)
    if (next === 'create' || next.startsWith('trip-create/')) setCreatorOpened(true)
    if (next === view) {
      mainRef.current?.focus({ preventScroll: true })
      window.scrollTo({ top: 0, behavior: 'instant' })
    }
  }

  function openDay(day: number) { navigate(`day-${day}` as View) }
  function editDraft(item: Draft) {
    setEditing(item)
    navigate('create')
  }
  function newDay() {
    setEditing(undefined)
    setNewDraftNumber(previous => previous + 1)
    navigate('create')
  }
  function openUpcomingJournal(trip: { id: string; destination: string; departure: string }) {
    navigate(`trip/${encodeURIComponent(trip.id)}`)
  }
  function createTripChapter(item: PersonalJournal) {
    setEditing(undefined)
    setNewDraftNumber(previous => previous + 1)
    navigate(`trip-create/${encodeURIComponent(item.tripId)}`)
  }
  function editTripChapter(item: PersonalJournal, chapter: Draft) {
    navigate(`trip-create/${encodeURIComponent(item.tripId)}/${encodeURIComponent(chapter.id)}`)
  }

  const contextTrip = /^(plan|trip|today|motion|journey|trip-create|explore)\//.test(view) ? upcomingForJournal(journalTripId) : undefined
  const contextId = encodeURIComponent(journalTripId)

  return <>
    <a className="skip-link" href="#main">Aller au contenu</a>
    <header className="site-header">
      <button className="wordmark" onClick={() => navigate('home')} aria-label="Un soir là-bas — accueil">
        <span className="brand-symbol" aria-hidden="true"><i /><i /><i /></span>
        <span>un soir <em>là-bas</em><small>RACONTÉ SUR PLACE. PARTAGÉ EN DIX MINUTES.</small></span>
      </button>
      <nav aria-label="Navigation principale">
        <button aria-current={view === 'philippines' ? 'page' : undefined} onClick={() => navigate('philippines')}><span>Philippines 2027</span></button>
        <button className={view === 'home' ? 'active' : ''} aria-current={view === 'home' ? 'page' : undefined} onClick={() => navigate('home')}><Icon name="book" /><span>Mes voyages</span></button>
        {view !== 'home' && view !== 'philippines' && <button className={view === 'create' ? 'active' : ''} aria-label="Créer une journée" aria-current={view === 'create' ? 'page' : undefined} onClick={() => contextTrip ? navigate(`trip-create/${contextId}`) : newDay()}><Icon name="plus" /><span>Créer</span></button>}
        <button onClick={() => view === 'philippines' ? window.dispatchEvent(new Event('family-show-map')) : navigate(contextTrip ? `explore/${contextId}` : 'explore')} aria-current={view.startsWith('explore') ? 'page' : undefined}><span>Carte</span></button>
        {view !== 'philippines' && <button className={`share-nav ${sharing ? 'active' : ''}`} aria-current={sharing ? 'page' : undefined} onClick={() => navigate('share')}><Icon name="share" /><span>Partager</span></button>}
      </nav>
    </header>
    {contextTrip && <nav className="trip-navigation page-width" aria-label="Navigation du voyage"><span>{contextTrip.destination}</span><div>{[
      ...(journalTripId === 'family-philippines-2027' ? [['Préparation familiale', 'philippines']] : []), ['Carte', `explore/${contextId}`], ['Programme', `plan/${contextId}`], ['Carnet', `trip/${contextId}`], ['Film', `motion/${contextId}`], ['Aujourd’hui', `today/${contextId}`],
    ].map(([label,route]) => <a key={route} href={`#${route}`} aria-current={view === route ? 'page' : undefined}>{label}</a>)}</div></nav>}
    <main id="main" ref={mainRef} tabIndex={-1}>
      {isLegacyConsultation() && view !== 'tools' && <aside className="page-width"><p>Programme historique en consultation. Pour poursuivre les modifications, préparez un transfert depuis les outils du carnet. Les carnets et photos restent accessibles.</p>{import.meta.env.VITE_TRANSACTIONAL_PORTAL === '1' && window.isSecureContext && <a href="/espace-local/">Ouvrir l’espace local</a>}</aside>}
      {!mediaReady ? <p role="status" className="page-width">Ouverture de vos médias locaux…</p> : <>
      {view === 'philippines' && <Suspense fallback={<p className="page-width" role="status">Préparation du voyage…</p>}><FamilyPlanner /></Suspense>}
      {(journals.error || stored.error || mediaError) && <p role="alert" className="error-message page-width">{journals.error || stored.error || mediaError}</p>}
      {view === 'home' && (
        <Home
          openDay={day => day === 0 ? navigate('demo') : openDay(day)}
          openTools={() => navigate('tools')}
          create={newDay}
          drafts={stored.trip.drafts}
          openDraft={draft => navigate(`draft/${encodeURIComponent(draft.id)}`)}
          editDraft={editDraft}
          onOpenJournal={openUpcomingJournal}
          openPlanner={id => navigate(`plan/${encodeURIComponent(id)}`)}
          openMap={id => navigate(`explore/${encodeURIComponent(id)}`)}
          journals={journals.data.journals}
        />
      )}
      {(view === 'explore' || view.startsWith('explore/')) && <Suspense fallback={<p className="page-width" role="status">Ouverture de la carte…</p>}><DiscoveryMap key={view} id={draftId(view)} /></Suspense>}
      {view === 'visayas' && <Suspense fallback={<p className="page-width" role="status">Ouverture des Visayas…</p>}><VisayasShowcase /></Suspense>}
      {view === 'demo' && <Demo openDay={openDay} />}
      {view === 'tools' && <section className="tools-page page-width" aria-labelledby="tools-title"><p className="eyebrow">Réglages et conservation</p><h1 id="tools-title">Outils du carnet</h1>{import.meta.env.VITE_TRANSACTIONAL_PORTAL === '1' && window.isSecureContext && <p>Espace séparé : ses données sont indépendantes et ne se synchronisent pas automatiquement avec ce carnet. <a href="/espace-local/">Ouvrir l’espace local</a></p>}<Backup trip={stored.trip} onRestore={() => { void refreshStorage() }} /></section>}
      {view.startsWith('motion/') && <Suspense fallback={<p className="page-width" role="status">Ouverture du voyage…</p>}><JourneyPlayer key={view} id={draftId(view) ?? ''} back={() => navigate(journalTripId === 'visayas' ? 'visayas' : journalTripId === 'demo' ? 'demo' : `trip/${encodeURIComponent(journalTripId)}`)} plan={() => navigate(journalTripId === 'visayas' ? 'visayas' : journalTripId === 'demo' ? 'home' : `plan/${encodeURIComponent(journalTripId)}`)} /></Suspense>}
      {view.startsWith('today/') && <Today key={view} id={draftId(view) ?? ''} readOnly={isLegacyConsultation()} plan={() => navigate(`plan/${encodeURIComponent(journalTripId)}`)} open={chapter => navigate(`journey/${encodeURIComponent(journalTripId)}/${encodeURIComponent(chapter)}`)} />}
      {view.startsWith('plan/') && <TripPlanner key={`${journalTripId}:${tripParts[2] ?? ''}`} panel={tripParts[2] === 'map' ? 'map' : 'programme'} id={draftId(view) ?? ''} openMotion={() => navigate(`motion/${encodeURIComponent(journalTripId)}`)} back={() => navigate('home')} openJournal={() => navigate(`trip/${encodeURIComponent(journalTripId)}`)} openPlannedStep={stop => { setEditing(undefined); navigate(`trip-create/${encodeURIComponent(journalTripId)}/planned/${encodeURIComponent(stop.id)}/${encodeURIComponent(stop.place)}`) }} />}
      {view.startsWith('day') && (
        <Chapter
          dayNumber={Number(view.slice(4))}
          openDay={openDay}
          home={() => navigate('home')}
          share={() => navigate('share')}
        />
      )}
      {view.startsWith('trip/') && journal && <TripJournal openMotion={upcomingForJournal(journal.tripId) ? () => navigate(`motion/${encodeURIComponent(journal.tripId)}`) : undefined} journal={journal} open={chapter => navigate(`journey/${encodeURIComponent(journal.tripId)}/${encodeURIComponent(chapter.id)}`)} create={() => createTripChapter(journal)} edit={chapter => editTripChapter(journal, chapter)} />}
      {view.startsWith('journey/') && journal && journalChapter && <CustomChapter draft={journalChapter} plannedStepLabel={plannedStepLabel(journal.tripId, journalChapter.plannedStep)} home={() => navigate(`trip/${encodeURIComponent(journal.tripId)}`)} edit={() => editTripChapter(journal, journalChapter)} share={() => navigate(`journal-share/${encodeURIComponent(journal.tripId)}/${encodeURIComponent(journalChapter.id)}`)} />}
      {blockedPlannedCreation && <p role="alert" className="page-width">Programme historique en consultation. Exportez vos voyages pour les modifier après transfert volontaire dans l’espace local.</p>}
      {tripCreating && tripCreateContext && !invalidTripCreation && !blockedPlannedCreation && <Creator localStore={false} firstChapter={Boolean(!tripEditDraft && journal?.chapters.length === 0)} personalDestination={tripCreateContext.destination} plannedStep={tripEditDraft?.plannedStep ?? tripCreatePlanLink} recoveryScope={`trip:${tripCreateContext.id}:${tripEditDraft?.id ?? (tripCreatePlanLink ? `planned:${tripCreatePlanLink.stepId}` : 'new')}`} key={`${view}:${newDraftNumber}`} initialDraft={tripEditDraft} onSave={async (_trip, saved, expected) => {
        await saveChapter(tripCreateContext.id, tripCreateContext.destination, tripCreateContext.departure, saved, expected)
        await refreshStorage()
        navigate(`journey/${encodeURIComponent(tripCreateContext.id)}/${encodeURIComponent(saved.id)}`)
      }} />}
      {journalSharing && journalChapter && <ChapterShareStudio key={`trip-${journalTripId}-${journalChapter.id}`} draft={journalChapter} destination={journal?.destination ?? ''} departure={journal?.departure ?? ''} returnHref={`#journey/${encodeURIComponent(journalTripId)}/${encodeURIComponent(journalChapter.id)}`} />}
      {missing && <section className="workspace-heading page-width recovery-page">
        <p className="eyebrow">Le carnet personnel</p><h1>Cette page est introuvable</h1>
        <p>Ce chapitre n’est pas disponible dans ce navigateur. Les journées personnelles restent sur l’appareil où elles ont été enregistrées.</p>
        <button className="button" onClick={() => navigate('home')}>Retour au carnet<Icon name="left" /></button>
      </section>}
      {view.startsWith('draft/') && draft && <>
        {/* Keep the creation receipt accessible after leaving the editor. */}
        {savedId === draft.id && <div className="page-width" data-testid="creator"><p role="status" aria-live="polite" className="success-message">Votre journée a été ajoutée au voyage. Le brouillon est enregistré sur cet appareil, jamais publié.</p></div>}
        <CustomChapter draft={draft} home={() => navigate('home')} edit={() => editDraft(draft)} share={() => navigate(`share/${encodeURIComponent(draft.id)}`)} />
      </>}
      {creatorOpened && view === 'create' && (
        <div>
          <Creator
            key={editing?.id ?? `new-${newDraftNumber}`}
            recoveryScope={editing ? `personal:chapter:${editing.id}` : 'personal:new'}
            initialDraft={editing}
            onSave={async (trip, saved) => {
              const hydrated = await hydrateTrip(trip)
              setStored({ trip: hydrated, error: '' })
              setEditing(hydrated.drafts.find(item => item.id === saved.id) ?? saved)
              setCreatorOpened(false)
              navigate(`draft/${encodeURIComponent(saved.id)}`)
              setSavedId(saved.id)
            }}
          />
        </div>
      )}
      {sharing && !journalSharing && !missing && view === 'share' && <ShareChapterPicker choices={shareChoices} demo={() => navigate('share-demo')} />}
      {view === 'share-demo' && <ShareStudio key="el-nido" />}
      {sharing && !journalSharing && !missing && view.startsWith('share/') && draft && <ShareStudio key={draft.id} draft={draft} />}
      {tripSharing && shareDraft && <ChapterShareStudio key={`trip-${shareTripId}-${shareDraft.id}`} draft={shareDraft} destination={shareJournal?.destination ?? ''} departure={shareJournal?.departure ?? ''} returnHref={`#journey/${encodeURIComponent(shareTripId)}/${encodeURIComponent(shareDraft.id)}`} />}
      </>}
    </main>
    <footer className="site-footer page-width">
      <div className="footer-brand">
        un soir <em>là-bas</em><p>Vos voyages, vos images, vos histoires.</p>
        <button className="text-button" onClick={() => navigate('home')}>Le carnet</button>
      </div>
      <div>
        <span>La bibliothèque de vos voyages</span>
        <small>Prototype local · rien n’est publié en ligne<br />Chapitres de démonstration : fonds Wikimedia fourni.<br />Journées personnelles : vos photos et vos mots.</small>
      </div>
      <button
        className="text-button"
        onClick={() => window.scrollTo({
          top: 0,
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        })}
      >Tout là-haut ↑</button>
    </footer>
  </>
}