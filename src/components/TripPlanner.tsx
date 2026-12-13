import { isLegacyConsultation } from '../legacy-consultation'
import StopDetails from './StopDetails'
import TransactionalStopDetails from './TransactionalStopDetails'
import ProposalForm from './ProposalForm'
import DailyPlan from './DailyPlan'
import OfflineAccess from './OfflineAccess'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useHydratedJournals } from '../use-hydrated-journals'
import type { FormEvent } from 'react'
import { createId } from '../id'
import { mergeStopUpdate } from '../plan-updates'
import { withDurabilityLock } from '../durability-lock'
import { daysUntil, readUpcoming, validateUpcomingTrips } from '../upcoming-trips'
import type { PlanStop, SourcedOption, UpcomingTrip } from '../upcoming-trips'
import { saveUpcomingMetadataUnlocked } from '../trip-journals'

import { updateStaySelection } from '../stay-composer'
import type { StayPlan } from '../stay-composer'
import StayComposer from './StayComposer'
import type { FamilyState } from '../family-store'
import type { openProofStore } from '../transactional-plan-store'
import type { Journals } from '../trip-journals'
import type { Draft } from '../journal'

const RouteBuilder = lazy(() => import('./RouteBuilder'))

const emptyPlan = () => ({ ideas: [], stops: [], notes: '', options: [] }) as NonNullable<UpcomingTrip['plan']>
const noChapters: Draft[] = []

type Authority = Pick<Awaited<ReturnType<typeof openProofStore>>, 'read' | 'updatePlan' | 'subscribe'> & Partial<Pick<Awaited<ReturnType<typeof openProofStore>>, 'removeMapStop'>>
type Props = { family?: FamilyState; id: string; panel?: 'programme' | 'map'; back: () => void; openJournal: () => void; openMotion: () => void; openPlannedStep: (stop: PlanStop) => void; authority?: Authority }

export default function TripPlanner(props: Props) {
  return props.authority ? <Planner {...props} /> : <LegacyPlanner {...props} />
}
function LegacyPlanner(props: Props) {
  const journals = useHydratedJournals()
  return <Planner {...props} legacyJournals={journals.data} />
}
function Planner({ id, family, panel = 'programme', back, openJournal, openMotion, openPlannedStep, authority, legacyJournals }: Props & { legacyJournals?: Journals }) {
  const readOnly = !authority && isLegacyConsultation()
  const [stored, setStored] = useState<ReturnType<typeof readUpcoming>>(() => authority ? { trips: [], error: '' } : readUpcoming())
  const [journals, setJournals] = useState<Journals>({ version: 1, journals: [] })
  const [media, setMedia] = useState<ReadonlyMap<string, Blob>>()
  const refreshAuthority = useRef<() => Promise<void>>(async () => {})
  useEffect(() => {
    if (!authority) return
    let active = true, generation = 0
    const refresh = async () => {
      const current = ++generation
      try {
        const doc = await authority.read()
        if (!active || current !== generation) return
        if (doc.version === 1) throw new Error('Version non prise en charge')
        setStored(previous => {
          const retained = previous.trips.find(trip => trip.id === id)
          if (retained && !doc.trips.some(trip => trip.id === id)) {
            return { trips: [retained], error: 'Ce voyage a été retiré dans un autre onglet. L’enregistrement est bloqué ; copiez votre saisie avant de quitter cette page.' }
          }
          return { trips: doc.trips, error: '' }
        }); setJournals(doc.journals); setMedia(doc.version === 3 ? doc.media : undefined)
      } catch (error) {
        if (active && current === generation) setStored(previous => ({ ...previous, error: String(error) }))
      }
    }
    refreshAuthority.current = refresh
    const unsubscribe = authority.subscribe(() => { void refresh() })
    void refresh()
    return () => { active = false; unsubscribe(); refreshAuthority.current = async () => {} }
  }, [authority, id])
  const [idea, setIdea] = useState('')
  const [place, setPlace] = useState('')
  const [date, setDate] = useState('')
  const [message, setMessage] = useState('')
  const [listBusy, setListBusy] = useState(false)
  const listInFlight = useRef(false)
  const [detail, setDetail] = useState<{ stop: PlanStop; first: boolean }>()
  const trip = stored.trips.find(item => item.id === id)
  const plan = trip?.plan ?? emptyPlan()
  const rawChapters = (authority ? journals : legacyJournals ?? journals).journals.find(j => j.tripId === id)?.chapters ?? noChapters
  const photos = usePlannerPhotos(rawChapters, media)
  const chapters = authority ? photos.chapters : rawChapters

  async function save(update: (current: NonNullable<UpcomingTrip['plan']>) => NonNullable<UpcomingTrip['plan']>, onError: (message: string) => void = setMessage): Promise<boolean> {
    if (!trip || stored.error) { onError(stored.error || 'Ce voyage n’est plus accessible.'); return false }
    try {
      if (authority) {
        await authority.updatePlan(id, update)
        await refreshAuthority.current()
        setMessage('')
        return true
      }
      return await withDurabilityLock(async () => {
        // Read only after acquiring the cross-tab lock; apply an updater to the latest plan.
        const latest = readUpcoming()
        if (latest.error || !latest.trips.some(item => item.id === id)) {
          const failure = 'Le voyage a changé ou n’est plus lisible. Copiez votre saisie avant de recharger cette page.'
          // Keep the already-open editor mounted; this snapshot cannot be saved.
          setStored(previous => ({ ...previous, error: failure }))
          onError(failure)
          return false
        }
        let updated: UpcomingTrip[]
        try {
          updated = latest.trips.map(item => item.id === id ? { ...item, plan: update(item.plan ?? emptyPlan()) } : item)
        } catch (error) {
          setStored(latest)
          throw error
        }
        if (!validateUpcomingTrips(updated)) {
          onError('La limite de préparation est atteinte ou une donnée est invalide.')
          return false
        }
        try {
          saveUpcomingMetadataUnlocked(updated)
          setStored({ trips: updated, error: '' })
          window.dispatchEvent(new Event('upcoming-trips-updated'))
          setMessage('')
          return true
        } catch {
          onError('Impossible d’enregistrer sur cet appareil. Libérez de l’espace avant de continuer.')
          return false
        }
      })
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Enregistrement multi-onglets indisponible ; aucune modification n’a été écrite.')
      return false
    }
  }
  function saveStay(next: StayPlan, expected: string) {
    return save(current => updateStaySelection(current, next, expected))
  }
  async function saveList(update: Parameters<typeof save>[0]) {
    if (listInFlight.current) return false
    listInFlight.current = true; setListBusy(true)
    try { return await save(update) }
    finally { listInFlight.current = false; setListBusy(false) }
  }

  async function addIdea(event: FormEvent) {
    event.preventDefault()
    const text = idea.trim()
    if (text && await saveList(current => ({ ...current, ideas: [...current.ideas, { id: createId(), text }] }))) setIdea('')
  }
  async function addStop(event: FormEvent) {
    event.preventDefault()
    const name = place.trim()
    if (name && await saveList(current => ({ ...current, stops: [...current.stops, { id: createId(), place: name, ...(date ? { date } : {}) }] }))) { setPlace(''); setDate('') }
  }
  function importOption(option: SourcedOption) {
    void saveList(current => { if (authority) requireUnchanged(current.options ?? [], option)
      return ({ ...current, stops: [...current.stops, { id: createId(), place: option.place, ...(option.date ? { date: option.date } : {}), sourceUrl: option.sourceUrl, verifiedAt: option.verifiedAt, status: option.status, conflict: option.conflict, ...(option.transferMinutes !== undefined ? { transferMinutes: option.transferMinutes } : {}) }], options: (current.options ?? []).filter(item => item.id !== option.id) }) })
  }
  function moveOption(optionId: string, direction: number) {
    const options = plan.options ?? []
    void saveList(current => ({ ...current, options: reorder(current.options ?? [], options, optionId, direction, !!authority) }))
  }
  function move(stopId: string, direction: number) {
    void saveList(current => ({ ...current, stops: reorder(current.stops, plan.stops, stopId, direction, !!authority) }))
  }
  function removeItem<K extends 'ideas' | 'stops' | 'options'>(key: K, item: NonNullable<typeof plan[K]>[number]) {
    void saveList(current => {
      const entries = current[key] ?? []
      if (authority) requireUnchanged(entries, item)
      return { ...current, [key]: entries.filter(entry => entry.id !== item.id) }
    })
  }

  return <section className="planner page-width" aria-labelledby="planner-title">
    {!authority && <button className="text-button" onClick={back}>← Tous les voyages</button>}
    {stored.error && <p role="alert" className="error-message">{stored.error}</p>}
    {message && <p role="alert" className="error-message">{message}</p>}
    {!trip ? <div className="planner-empty"><p className="eyebrow">Le voyage</p><h1 id="planner-title">Ce voyage est introuvable</h1><p>Il n’est plus enregistré dans ce navigateur. Vos autres voyages restent accessibles depuis l’accueil.</p>{!authority && <button className="button" onClick={back}>Retour au carnet</button>}</div> : <>
      {readOnly && <p>Programme historique en consultation. <a href="#tools">Préparer le transfert pour le modifier dans l’espace local →</a></p>}
      <header className="planner-intro"><p className="eyebrow">{panel === 'map' ? 'Situer les envies, relier les escales' : 'Un jour, une nouvelle découverte'}</p><h1 id="planner-title">{panel === 'map' ? 'Votre voyage sur la carte' : 'Le programme de votre voyage'}</h1><p>Départ le {new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long' }).format(new Date(`${trip.departure}T12:00:00`))}{(daysUntil(trip.departure,new Date()) ?? 0) > 0 ? ` · J−${daysUntil(trip.departure,new Date())}` : ''}</p>{!authority && <button className="button button-outline" onClick={openJournal}>Ouvrir le carnet</button>}<button className="button button-outline" onClick={openMotion}>Voir le voyage animé</button></header>
      <div><Suspense fallback={<p role="status">Ouverture de la carte…</p>}><RouteBuilder family={family} departure={trip.departure} canTellDay={Boolean(authority)} readOnly={readOnly} tripId={id} stops={plan.stops} chapters={chapters}
        save={(update, onError) => save(current => ({ ...current, stops: update(current.stops) }), onError)}
        removeStop={authority?.removeMapStop ? async (opening, shown) => {
          const restore = await authority.removeMapStop!(id, opening, shown)
          await refreshAuthority.current()
          return async () => { await restore(); await refreshAuthority.current() }
        } : undefined} /></Suspense></div>
      {authority && photos.missing && <p role="alert" className="error-message">Une photo du programme n’est plus lisible dans le carnet.</p>}
      <div hidden={panel !== 'programme'}><DailyPlan readOnly={readOnly} chapters={chapters} trip={trip} update={updated => save(current => ({ ...current, stops: mergeStopUpdate(current.stops, plan.stops.find(item => item.id === updated.id)!, updated) }))}
        commit={authority ? (base, updated, onError) => save(current => ({ ...current, stops: mergeStopUpdate(current.stops, base, updated) }), onError) : undefined} />
      </div>{!authority && <OfflineAccess />}
      <StayComposer showGuide={!!family || /philippines|cebu|panglao|bohol|siquijor/i.test(trip.destination)} readOnly={readOnly} key={id} selection={plan} destination={trip.destination} transactional={!!authority} onSave={saveStay} />
      <details className="planner-organize" open><summary>Organiser mes étapes, envies et notes</summary><div className="planner-grid">
        <section className="planner-panel" aria-labelledby="ideas-title"><p className="eyebrow">01 · L’inspiration</p><h2 id="ideas-title">Ce qui vous attire.</h2><p>Gardez des envies sans décider encore du programme.</p>
          <ul>{plan.ideas.map(item => <li key={item.id}><span>{item.text}</span>{!readOnly && <button className="text-button" aria-label={`Retirer l’envie ${item.text}`} disabled={listBusy} onClick={() => removeItem('ideas', item)}>Retirer</button>}</li>)}</ul>
          {!readOnly && <form onSubmit={addIdea}><label>Nouvelle envie<input value={idea} readOnly={listBusy} onChange={event => setIdea(event.target.value)} maxLength={160} required placeholder="Un lieu, une expérience…" /></label><button className="button" disabled={listBusy || plan.ideas.length >= 30}>Ajouter une envie</button></form>}
        </section>
        <section className="planner-panel" aria-labelledby="stops-title"><p className="eyebrow">02 · Le parcours</p><h2 id="stops-title">Les étapes prennent forme.</h2><p>Une date est facultative ; l’ordre reste modifiable. Les parcours cartographiques ne garantissent pas la faisabilité des trajets.</p>
          <ol>{plan.stops.map((stop, index) => <li key={stop.id}><span><strong>{stop.place}</strong>{stop.date && <small>{stop.date}</small>}{stop.sourceUrl && <small> · {stop.status === 'confirmed' ? 'confirmé (déclaré)' : stop.status === 'estimated' ? 'estimé' : 'à vérifier'} · source vérifiée le {stop.verifiedAt} · transfert {stop.transferMinutes !== undefined ? `${stop.transferMinutes} min estimé` : 'non renseigné'}{stop.conflict ? ' · sources contradictoires, à vérifier' : ''} · <a href={stop.sourceUrl} target="_blank" rel="noreferrer">source</a></small>}</span><span className="planner-controls">{!readOnly && <>
            <button className="text-button" aria-label={`Monter ${stop.place}`} disabled={listBusy || index === 0} onClick={() => move(stop.id, -1)}>↑</button>
            <button className="text-button" aria-label={`Descendre ${stop.place}`} disabled={listBusy || index === plan.stops.length - 1} onClick={() => move(stop.id, 1)}>↓</button>
            <button className="text-button" aria-label={`Retirer l’étape ${stop.place}`} disabled={listBusy || detail?.stop.id === stop.id} onClick={() => removeItem('stops', stop)}>Retirer</button>
            <button className="text-button" onClick={() => openPlannedStep(stop)} aria-label={`Raconter ${stop.place}`}>Raconter →</button>
            </>}{readOnly && chapters.some(chapter => chapter.id === stop.chapterId || (chapter.plannedStep?.tripId === id && chapter.plannedStep.stepId === stop.id)) && <a href={`#journey/${encodeURIComponent(id)}/${encodeURIComponent((chapters.find(chapter => chapter.id === stop.chapterId || (chapter.plannedStep?.tripId === id && chapter.plannedStep.stepId === stop.id))!).id)}`}>Lire le souvenir →</a>}
            {authority && <button type="button" className="text-button" disabled={!!detail} aria-label={`Modifier le détail de ${stop.place}`} onClick={() => setDetail({ stop, first: index === 0 })}>Modifier le détail</button>}
          </span>{!authority && <StopDetails readOnly={readOnly} stop={stop} first={index === 0} chapters={chapters} update={updated => save(current => ({ ...current, stops: mergeStopUpdate(current.stops, stop, updated) }))} />}</li>)}</ol>
          {detail && <TransactionalStopDetails key={detail.stop.id} stop={detail.stop} first={detail.first} chapters={chapters} close={() => setDetail(undefined)}
            save={(updated, onError) => save(current => ({ ...current, stops: mergeStopUpdate(current.stops, detail.stop, updated) }), onError)} />}
          {!readOnly && <form onSubmit={addStop}><label>Nouvelle étape<input value={place} readOnly={listBusy} onChange={event => setPlace(event.target.value)} maxLength={160} required placeholder="Une ville, une escale…" /></label><label>Date de l’étape<input type="date" value={date} readOnly={listBusy} onChange={event => setDate(event.target.value)} /></label><button className="button" disabled={listBusy || plan.stops.length >= 30}>Ajouter une étape</button></form>}
        </section>
      </div>
      <section className="planner-panel planner-sourced-options" aria-labelledby="sourced-options-title"><p className="eyebrow">04 · Vos repères sourcés</p><h2 id="sourced-options-title">Des pistes, à vérifier.</h2><p>Ajoutez vous-même une source et sa date de vérification. Nous ne consultons pas le web : horaires, prix et disponibilités restent à vérifier auprès de la source. Les plages libres ne sont jamais remplies automatiquement.</p>
        {!readOnly && <ProposalForm trip={trip} disabled={listBusy || (plan.options ?? []).length >= 30} onError={setMessage} onSave={option => saveList(current => ({ ...current, options: [...(current.options ?? []), option] }))} />}
        {(plan.options ?? []).length === 0 ? <p>Aucune proposition enregistrée. Les journées et plages libres restent vides.</p> : <ol>{(plan.options ?? []).map((option, index) => <li key={option.id}><article><h3>{option.title}</h3><p>{option.place}{option.date ? ` · ${option.date}` : ''}</p><p>État : {option.status === 'confirmed' ? 'Confirmé (déclaré par vous)' : option.status === 'estimated' ? 'Estimé' : 'À vérifier'}{option.transferMinutes !== undefined ? ` · Transfert : ${option.transferMinutes} min, estimé` : ''}</p><p><a href={option.sourceUrl} target="_blank" rel="noreferrer">Consulter la source (ouvre un nouvel onglet)</a> · vérification déclarée le {option.verifiedAt}</p>{(option.status !== 'confirmed' || option.conflict) && <p role="alert" className="error-message">{option.conflict ? 'Sources indisponibles ou contradictoires : impossible de comparer ; vérifiez manuellement.' : 'Cette information est estimée ou à vérifier ; la date de vérification est déclarative, non confirmée par une consultation automatique.'}</p>}{!readOnly && <><button className="button" onClick={() => importOption(option)} aria-label={`Ajouter au parcours : ${option.title}`} disabled={listBusy || plan.stops.length >= 30}>Ajouter au parcours</button><button className="text-button" aria-label={`Monter la proposition ${option.title}`} disabled={listBusy || index === 0} onClick={() => moveOption(option.id, -1)}>↑</button><button className="text-button" aria-label={`Descendre la proposition ${option.title}`} disabled={listBusy || index === (plan.options ?? []).length - 1} onClick={() => moveOption(option.id, 1)}>↓</button><button className="text-button" aria-label={`Retirer la proposition ${option.title}`} disabled={listBusy} onClick={() => removeItem('options', option)}>Retirer</button></>}</article></li>)}</ol>}
      </section>
      {readOnly ? <section className="planner-panel planner-notes"><p className="eyebrow">03 · À garder en tête</p><h2>Quelques repères.</h2><p style={{whiteSpace: 'pre-wrap'}}>{plan.notes || 'Aucune note de préparation.'}</p></section> : authority ? <PreparationNotes notes={plan.notes} save={saveNotes} /> : <LegacyPreparationNotes notes={plan.notes} save={saveNotes} />}
      </details>{!authority && <p className="local-note">Envies, étapes et notes sont enregistrées dans ce navigateur et incluses dans les nouvelles archives ZIP du carnet. Aucun voyage n’est réservé ni publié ici.</p>}
    </>}
  </section>

  function saveNotes(base: string, notes: string) {
    return save(current => {
      if (current.notes !== base) throw new Error('Les notes ont changé dans un autre onglet. Votre saisie reste ouverte : copiez-la avant de relire les notes enregistrées.')
      return { ...current, notes }
    })
  }
}

function requireUnchanged(entries: readonly { id: string }[], expected: { id: string }) {
  if (JSON.stringify(entries.find(entry => entry.id === expected.id)) !== JSON.stringify(expected)) throw new Error('Cet élément a changé ou a été retiré dans un autre onglet.')
}

function reorder<T extends { id: string }>(current: T[], shown: T[], id: string, direction: number, strict: boolean) {
  const index = current.findIndex(item => item.id === id)
  const next = index + direction
  const from = shown.findIndex(item => item.id === id)
  if (strict && (index < 0 || !shown[from + direction] || current[next]?.id !== shown[from + direction].id)) throw new Error('L’ordre a changé dans un autre onglet. Vérifiez le parcours avant de réessayer.')
  if (index < 0 || next < 0 || next >= current.length) return current
  const result = [...current]
  ;[result[index], result[next]] = [result[next], result[index]]
  return result
}

function usePlannerPhotos(source: Draft[], media?: ReadonlyMap<string, Blob>) {
  const [snapshot, setSnapshot] = useState<{ source: Draft[]; media: ReadonlyMap<string, Blob>; chapters: Draft[]; missing: boolean }>()
  useEffect(() => {
    if (!media || !source.length) return
    const urls = new Map<string, string>()
    let missing = false
    const chapters = source.map(chapter => ({ ...chapter, media: chapter.media.flatMap(photo => {
      const ref = photo.storageRef
      const blob = ref && media.get(ref)
      if (!ref || !blob) { missing = true; return [] }
      const src = urls.get(ref) ?? URL.createObjectURL(blob)
      urls.set(ref, src)
      return [{ ...photo, src }]
    }) }))
    // oxlint-disable-next-line react/set-state-in-effect -- create object URLs only for committed renders
    setSnapshot({ source, media, chapters, missing })
    return () => { for (const url of urls.values()) URL.revokeObjectURL(url) }
  }, [source, media])
  return snapshot?.source === source && snapshot.media === media ? snapshot : { chapters: noChapters, missing: false }
}

function PreparationNotes({ notes, save }: { notes: string; save: (base: string, value: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState<{ base: string; value: string }>()
  const inFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const [confirmation, setConfirmation] = useState('')
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!draft || draft.value === draft.base || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    try {
      if (await save(draft.base, draft.value)) { setDraft(undefined); setConfirmation('Notes enregistrées.') }
    } finally { inFlight.current = false; setBusy(false) }
  }
  return <form className="planner-panel planner-notes" onSubmit={submit}>
    <p className="eyebrow">03 · À garder en tête</p><h2>Quelques repères.</h2>
    <label>Notes de préparation<textarea value={draft?.value ?? notes} onChange={event => {
      setConfirmation('')
      setDraft({ base: draft?.base ?? notes, value: event.currentTarget.value })
    }} readOnly={busy} maxLength={4000} rows={5} placeholder="Réservations, idées pratiques, petits détails…" /></label>
    <button className="button" disabled={busy || !draft || draft.value === draft.base}>Enregistrer les notes</button>
    {draft && draft.base !== notes && <button type="button" className="text-button" disabled={busy} onClick={() => setDraft(undefined)}>Relire les notes enregistrées</button>}
    {confirmation && <p role="status">{confirmation}</p>}
  </form>
}

function LegacyPreparationNotes({ notes, save }: { notes: string; save: (base: string, value: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState<string>()
  const [state, setState] = useState<'saving' | 'failed'>()
  const pending = useRef<{ saved: string; value: string; running: boolean; failed: boolean } | undefined>(undefined)
  async function change(value: string) {
    const session = pending.current ??= { saved: notes, value, running: false, failed: false }
    session.value = value
    setDraft(value)
    if (session.running) return
    session.running = true
    setState('saving')
    // Keep typed text while the legacy lock is held. A retry still compares
    // against the last saved value, not another writer's changed notes.
    while (session.failed || session.saved !== session.value) {
      const next = session.value
      if (!await save(session.saved, next)) {
        session.failed = true
        session.running = false
        setState('failed')
        return
      }
      session.saved = next
      session.failed = false
    }
    pending.current = undefined
    setDraft(undefined)
    setState(undefined)
  }
  return <section className="planner-panel planner-notes">
    <p className="eyebrow">03 · À garder en tête</p><h2>Quelques repères.</h2>
    <label>Notes de préparation<textarea value={draft ?? notes} onChange={event => { void change(event.currentTarget.value) }} maxLength={4000} rows={5} placeholder="Réservations, idées pratiques, petits détails…" /></label>
    {state === 'saving' && <p role="status">Enregistrement des notes…</p>}
    {state === 'failed' && <p role="alert" className="error-message">Notes non enregistrées. Copiez votre texte avant de quitter cette page.</p>}
  </section>
}