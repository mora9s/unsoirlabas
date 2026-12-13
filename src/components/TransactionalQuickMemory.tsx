import { useEffect, useRef, useState } from 'react'
import { createId } from '../id'
import { importImage, type Draft, type PlannedStepLink } from '../journal'
import { quickMemoryRecoveryScope, type ChapterRecovery } from '../transactional-recovery'
import type { openProofStore } from '../transactional-plan-store'
import type { PlanStop } from '../upcoming-trips'

type Store = Pick<Awaited<ReturnType<typeof openProofStore>>, 'openChapterRecovery' | 'appendQuickMemory'>
type Props = { store: Store; tripId: string; date: string; stops: PlanStop[]; tripAvailable: boolean; open: (id: string) => void }
const noPhotos = new Map<string, Blob>()
const message = (error: unknown) => error instanceof Error ? error.message : 'Le souvenir n’a pas été enregistré. Votre saisie reste disponible.'

export default function TransactionalQuickMemory({ store, tripId, date, stops, tripAvailable, open }: Props) {
  const [saved, setSaved] = useState('')
  const [cycle, setCycle] = useState(0)
  const [state, setState] = useState<{ cycle: number; session: ChapterRecovery } | { cycle: number; error: string }>()
  const scope = quickMemoryRecoveryScope(tripId, date)
  useEffect(() => {
    const controller = new AbortController()
    let session: ChapterRecovery | undefined
    void store.openChapterRecovery(scope, noPhotos, controller.signal).then(opened => {
      if (controller.signal.aborted) { opened.close(); return }
      session = opened
      setState({ cycle, session: opened })
    }, error => { if (!controller.signal.aborted) setState({ cycle, error: message(error) }) })
    return () => { controller.abort(); session?.close() }
  }, [scope, cycle, store])
  const current = state?.cycle === cycle ? state : undefined
  return <div className="quick-memory">
    {saved && <p role="status">Souvenir enregistré. <button type="button" className="text-button" onClick={() => open(saved)}>Lire le chapitre</button></p>}
    {!current ? <p role="status">Ouverture du brouillon…</p> : 'error' in current ? <p role="alert">{current.error}</p> : <MemoryForm key={cycle}
      tripId={tripId} date={date} stops={stops} tripAvailable={tripAvailable} scope={scope} session={current.session}
      append={store.appendQuickMemory} onChange={() => setSaved('')} onSaved={id => { setSaved(id); setCycle(value => value + 1) }} />}
  </div>
}

function MemoryForm({ tripId, date, stops, tripAvailable, scope, session, append, onChange, onSaved }: {
  tripId: string; date: string; stops: PlanStop[]; tripAvailable: boolean; scope: string; session: ChapterRecovery;
  append: Store['appendQuickMemory']; onChange: () => void; onSaved: (id: string) => void;
}) {
  const linkFor = (stop?: PlanStop): PlannedStepLink | undefined => stop && { tripId, stepId: stop.id, place: stop.place }
  const [draft, setDraft] = useState<Draft>(() => {
    const recovered = session.read().draft
    if (recovered) return recovered
    const plannedStep = linkFor(stops[0])
    return { id: `quick-free-${createId()}`, title: date, story: '', memories: '', tone: '', media: [], coverId: '', status: 'draft', ...(plannedStep ? { plannedStep } : {}) }
  })
  const [binding, setBinding] = useState(() => {
    const recovered = session.read()
    return recovered.draft ? recovered.quickChapterId : stops[0]?.chapterId ?? null
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const active = useRef(false)
  const writes = useRef(0)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  const linked = draft.plannedStep
  const target = linked && stops.find(stop => stop.id === linked.stepId && stop.place === linked.place)
  const oldTarget = linked && !target
  const hasDraft = Boolean(draft.story || draft.media.length)
  // An empty editor may have mounted just before its programme refreshed
  // after a save. Capture the actual displayed target at the first edit.
  const openingBinding = !hasDraft && target ? target.chapterId ?? null : binding
  const changedBinding = target && (openingBinding === undefined || (openingBinding !== null && (target.chapterId ?? null) !== openingBinding))
  function change(next: Draft, chapterId = openingBinding) {
    setDraft(next)
    setBinding(chapterId)
    onChange()
    const generation = ++writes.current
    void (next.story || next.media.length ? session.write(scope, next, null, chapterId) : session.discard()).then(problem => {
      if (active.current && writes.current === generation) setError(problem)
    })
  }
  if (!tripAvailable && !hasDraft) return null
  return <form className="daily-stop" onSubmit={async event => {
    event.preventDefault()
    if (pending.current || !tripAvailable || (!draft.story.trim() && !draft.media.length)) return
    if (binding === undefined) { setError('Vérifiez la destination de ce brouillon avant de l’ajouter.'); return }
    pending.current = true; ++writes.current; setBusy(true); setError('')
    try {
      const problem = await session.write(scope, draft, null, binding)
      if (problem) throw new Error(problem)
      const id = await session.commit(slot => append(tripId, date, draft, binding, slot))
      if (active.current) onSaved(id)
    } catch (error) { if (active.current) setError(message(error)) }
    finally { pending.current = false; if (active.current) setBusy(false) }
  }}>
    <h2>Un souvenir, pendant qu’il est frais.</h2>
    <p>Quelques mots ou une photo suffisent. Le souvenir rejoint le chapitre de l’escale, ou une nouvelle page datée.</p>
    <label className="today-date">Associer le souvenir à<select value={oldTarget ? 'removed:' : changedBinding || binding === undefined ? 'changed:' : linked ? `stop:${linked.stepId}` : ''} disabled={busy || !tripAvailable} onChange={event => {
      if (pending.current) return
      const { plannedStep: _previous, ...unlinked } = draft
      const stop = stops.find(stop => `stop:${stop.id}` === event.target.value)
      const plannedStep = linkFor(stop)
      change(plannedStep ? { ...unlinked, plannedStep } : unlinked, stop?.chapterId ?? null)
    }}>
      {oldTarget && <option value="removed:" disabled>{linked.place} (étape modifiée ou retirée)</option>}
      {(changedBinding || binding === undefined) && <option value="changed:" disabled>{linked?.place ?? 'La journée'} (destination à vérifier)</option>}
      {stops.map(stop => <option key={stop.id} value={`stop:${stop.id}`}>{stop.place}</option>)}
      <option value="">La journée du {date}</option>
    </select></label>
    {!tripAvailable && <p>Ce voyage a été retiré. Vous pouvez relire votre brouillon, mais il n’est plus possible de l’ajouter à ce voyage.</p>}
    <label>Quelques mots<textarea rows={4} maxLength={4000} value={draft.story} readOnly={!tripAvailable} disabled={busy} onChange={event => { if (!pending.current) change({ ...draft, story: event.target.value }) }} /></label>
    <label>Ajouter une photo<input type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" disabled={busy || !tripAvailable || draft.media.length >= 3} onChange={async event => {
      const file = event.target.files?.[0]; event.target.value = ''
      if (!file || pending.current) return
      pending.current = true; setBusy(true); setError('')
      try {
        const photo = await importImage(file)
        if (active.current) change({ ...draft, media: [...draft.media, photo], coverId: draft.coverId || photo.id })
      } catch (error) { if (active.current) setError(message(error)) }
      finally { pending.current = false; if (active.current) setBusy(false) }
    }} /></label>
    <div className="quick-photos">{draft.media.map(photo => <div key={photo.id}>
      <img src={photo.src} alt={photo.name} /><button type="button" className="text-button" disabled={busy || !tripAvailable} onClick={() => {
        if (pending.current) return
        const media = draft.media.filter(item => item.id !== photo.id)
        change({ ...draft, media, coverId: draft.coverId === photo.id ? media[0]?.id ?? '' : draft.coverId })
      }}>Retirer {photo.name}</button>
    </div>)}</div>
    {busy && <p role="status">Un instant…</p>}
    {error && <p role="alert">{error}</p>}
    <button className="button" disabled={busy || !tripAvailable || (!draft.story.trim() && !draft.media.length)}>Garder ce souvenir</button>
  </form>
}
