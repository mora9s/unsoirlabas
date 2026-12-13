import { saveUpcomingMetadataUnlocked } from '../trip-journals'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { calendarDate, daysUntil, newUpcoming, readUpcoming, tripIsPast, upcomingKey } from '../upcoming-trips'
import type { UpcomingTrip } from '../upcoming-trips'
import type { PersonalJournal } from '../trip-journals'
import { coverOf, type Media } from '../journal'
import { withDurabilityLock } from '../durability-lock'
import { isLegacyConsultation } from '../legacy-consultation'

function dateLabel(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  return new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(year, month - 1, day))
}

type UpdateTrips = (latest: UpcomingTrip[]) => UpcomingTrip[] | null
type Authority = { trips: UpcomingTrip[]; error: string; update: (operation: UpdateTrips) => Promise<void>; covers: ReadonlyMap<string, Media> }

export default function UpcomingTrips({ openJournal, openPlanner, openMap, journals = [], authority }: { openJournal: (trip: UpcomingTrip) => void; openPlanner: (id: string) => void; openMap: (id: string) => void; journals?: PersonalJournal[]; authority?: Authority }) {
  const [legacy, setStored] = useState(() => authority ? { trips: [], error: '' } : readUpcoming())
  const stored = authority ?? legacy
  const transactional = Boolean(authority)
  const consultation = !transactional && isLegacyConsultation()
  const [now, setNow] = useState(() => new Date())
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<UpcomingTrip>()
  const [saving, setSaving] = useState(false)
  const pending = useRef(false)
  const [destination, setDestination] = useState('')
  const [departure, setDeparture] = useState('')
  const [endDate, setEndDate] = useState('')
  const [message, setMessage] = useState('')
  const [announcement, setAnnouncement] = useState('')
  const openerRef = useRef<HTMLButtonElement>(null)
  const destinationRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const refresh = () => setNow(new Date())
    const sync = (event: StorageEvent) => { if (event.key === upcomingKey || event.key === null) setStored(readUpcoming()) }
    const restored = () => setStored(readUpcoming())
    const timer = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    if (!transactional) {
      window.addEventListener('storage', sync)
      window.addEventListener('upcoming-trips-updated', restored)
    }
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh); window.removeEventListener('storage', sync); window.removeEventListener('upcoming-trips-updated', restored) }
  }, [transactional])

  const today = calendarDate(now)
  const trips = [...stored.trips].sort((a, b) => a.departure.localeCompare(b.departure) || a.destination.localeCompare(b.destination))
  const futureTrips = trips.filter(trip => !tripIsPast(trip, now))
  const pastTrips = trips.filter(trip => tripIsPast(trip, now))
  const next = futureTrips.find(trip => trip.departure <= today) ?? futureTrips[0]
  const underway = Boolean(next && next.departure <= today)
  const compactTrips = futureTrips.filter(trip => trip.id !== next?.id)
  const cover = (id: string) => authority ? authority.covers.get(id) : journals.find(item => item.tripId === id)?.chapters.map(coverOf).find(Boolean)
  const nextCover = next && cover(next.id)

  function startEdit(trip?: UpcomingTrip, opener?: HTMLButtonElement) {
    if (opener) openerRef.current = opener
    if (pending.current) return
    setEditing(trip)
    setDestination(trip?.destination ?? '')
    setDeparture(trip?.departure ?? '')
    setEndDate(trip?.endDate ?? '')
    setMessage('')
    setAnnouncement('Formulaire de préparation ouvert.')
    setOpen(true)
  }
  useEffect(() => {
    const dialog = dialogRef.current
    if (open && dialog && !dialog.open) dialog.showModal()
    if (!open && dialog?.open) dialog.close()
    if (open) destinationRef.current?.focus()
  }, [open])
  function closeForm(notice: string) {
    if (pending.current) return
    dialogRef.current?.close()
    setOpen(false); setEditing(undefined); setMessage(''); setAnnouncement(notice)
    window.requestAnimationFrame(() => openerRef.current?.focus())
  }
  async function save(update: UpdateTrips): Promise<boolean> {
    if (pending.current || stored.error) return false
    pending.current = true; setSaving(true); setMessage('')
    try {
      if (authority) { await authority.update(update); return true }
      return await withDurabilityLock(async () => {
        const latest = readUpcoming()
        if (latest.error) { setStored(latest); setMessage(latest.error); return false }
        const tripsToSave = update(latest.trips)
        if (!tripsToSave) { setStored(latest); setMessage('Les voyages ont changé ou une limite est atteinte. Vérifiez la liste avant de recommencer.'); return false }
        saveUpcomingMetadataUnlocked(tripsToSave)
        setStored({ trips: tripsToSave, error: '' }); setMessage(''); window.dispatchEvent(new Event('upcoming-trips-updated'))
        return true
      })
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Enregistrement multi-onglets indisponible ; aucune modification n’a été écrite.'); return false }
    finally { pending.current = false; setSaving(false) }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (stored.error || pending.current) return
    const name = destination.trim()
    if (!name || name.length > 80 || !departure || daysUntil(departure, now) === null || (!editing && departure < today)) {
      setMessage('Indiquez une destination et une date de départ valide, aujourd’hui ou plus tard pour un nouveau voyage.'); return
    }
    if (endDate && (daysUntil(endDate, now) === null || endDate < departure)) {
      setMessage('La date de fin doit être valide et ne peut pas précéder le départ.'); return
    }
    const successMessage = editing ? `${name} a été modifié dans le décompte.` : `${name} a été ajouté au décompte.`
    void save(latest => {
      if (!editing && latest.length >= 12) return null
      if (editing && !latest.some(item => item.id === editing.id)) throw new Error('Ce voyage a été retiré. Votre saisie reste ouverte.')
      return editing
      ? latest.map(trip => {
        if (trip.id !== editing.id) return trip
        const updatedTrip = { ...trip }
        const changed = (key: 'destination' | 'departure' | 'endDate', value?: string) => {
          if (value === editing[key]) return false
          if (trip[key] !== editing[key] && trip[key] !== value) throw new Error('Ces dates ou cette destination ont changé dans un autre onglet. Votre saisie reste ouverte.')
          return true
        }
        if (changed('destination', name)) updatedTrip.destination = name
        if (changed('departure', departure)) updatedTrip.departure = departure
        if (changed('endDate', endDate || undefined)) {
          if (endDate) updatedTrip.endDate = endDate
          else delete updatedTrip.endDate
        }
        if (updatedTrip.endDate && updatedTrip.endDate < updatedTrip.departure) throw new Error('Les dates modifiées dans les deux onglets sont incompatibles. Votre saisie reste ouverte.')
        return updatedTrip
      })
      : [...latest, { ...newUpcoming(name, departure), ...(endDate ? { endDate } : {}) }]
    }).then(success => { if (success) closeForm(successMessage) })
  }

  function setCompleted(opening: UpcomingTrip, completed: boolean) {
    void save(latest => {
      const current = latest.find(trip => trip.id === opening.id)
      if (!current || current.completed !== opening.completed || current.departure !== opening.departure || current.endDate !== opening.endDate) {
        throw new Error('Ce voyage a changé dans un autre onglet. Vérifiez sa fiche avant de continuer.')
      }
      return latest.map(trip => {
        if (trip.id !== opening.id) return trip
        if (completed) return { ...trip, completed: true }
        const reopened = { ...trip }
        delete reopened.completed
        return reopened
      })
    })
  }

  function remove(opening: UpcomingTrip) {
    if (pending.current) return
    if (transactional && !window.confirm(`Retirer « ${opening.destination} » et sa préparation de la liste ? Les chapitres et leurs photos restent dans le carnet.`)) return
    void save(latest => {
      if (transactional && JSON.stringify(latest.find(trip => trip.id === opening.id)) !== JSON.stringify(opening)) {
        throw new Error('Ce voyage ou son programme a changé dans un autre onglet. Vérifiez-le avant de le retirer.')
      }
      return latest.filter(trip => trip.id !== opening.id)
    })
  }

  const archivedJournalIds = new Set(trips.map(trip => trip.id))
  const orphanJournals = journals.filter(journal => !archivedJournalIds.has(journal.tripId))
  const allPastCount = pastTrips.length + orphanJournals.length

  return <section className="travel-library upcoming-trips page-width" data-testid="upcoming-trips" aria-labelledby="upcoming-title">
    <div className="library-heading upcoming-heading">
      <div><p className="eyebrow">La bibliothèque des voyages</p><h1 id="upcoming-title">Partir, <em>puis se souvenir.</em></h1><p className="library-deck">Vos prochains ailleurs et les histoires que vous en rapportez.</p></div>
      {consultation ? <a className="button button-outline" href="#tools">Préparer un transfert</a> : <button ref={openerRef} className="button button-outline" onClick={event => startEdit(undefined, event.currentTarget)} disabled={!!stored.error || trips.length >= 12}>Préparer un voyage <span aria-hidden="true">＋</span></button>}
    </div>
    {announcement && <p className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">{announcement}</p>}
    {stored.error && <p role="alert" className="error-message">{stored.error}</p>}
    {!open && message && <p role="alert" className="error-message">{message}</p>}
    <section className="library-upcoming" aria-labelledby="future-title">
      <div className="library-section-heading"><div><p className="eyebrow">À l’horizon</p><h2 id="future-title">À venir et en cours</h2></div><span>{futureTrips.length} voyage{futureTrips.length === 1 ? '' : 's'}</span></div>
      {next ? <article className="next-departure" data-testid="upcoming-trip" aria-label={`Prochain départ : ${next.destination}`}>
        <div className="next-landscape" aria-hidden="true">{nextCover ? <img src={nextCover.src} alt="" /> : <><span className="landscape-sun"/><span className="landscape-ridge ridge-back"/><span className="landscape-ridge ridge-front"/></>}</div>
        <div className="next-copy"><span className="eyebrow">{underway ? 'Vous y êtes' : 'Votre prochain ailleurs'}</span><h3>{next.destination}</h3><p className="upcoming-date">Départ le {dateLabel(next.departure)}{next.endDate ? ` · retour le ${dateLabel(next.endDate)}` : ''}</p><div className="next-actions">{underway ? <button className="button button-light" onClick={() => openMap(next.id)}>Ouvrir la carte →</button> : <button className="button button-light" onClick={() => openMap(next.id)} aria-label={`Ouvrir la carte de ${next.destination}`}>Ouvrir la carte →</button>}
          <details className="trip-actions-menu" open><summary>Autres actions</summary>{!transactional && <a className="text-button" href={`#today/${encodeURIComponent(next.id)}`}>Aujourd’hui</a>}<button className="text-button" onClick={() => openJournal(next)}>Ouvrir le carnet</button><button className="text-button" onClick={() => openPlanner(next.id)}>Programme et parcours</button>{!consultation && <><button className="text-button" onClick={event => startEdit(next, event.currentTarget)} disabled={saving || !!stored.error} aria-label={`Modifier ${next.destination}`}>Modifier</button>{underway && <button className="text-button" onClick={() => setCompleted(next, true)} disabled={saving || !!stored.error}>Terminer le voyage</button>}<button className="text-button" onClick={() => remove(next)} disabled={saving || !!stored.error} aria-label={`Retirer ${next.destination}`}>Retirer de la liste</button></>}</details></div></div>
        <div className="departure-badge next-count">{daysUntil(next.departure, now) === 0 ? 'C’est le grand départ' : underway ? 'Votre voyage en cours' : <span>J−<strong>{daysUntil(next.departure, now)}</strong></span>} · {next.plan?.stops.length ?? 0} étapes</div>
      </article> : <div className="library-empty"><span className="eyebrow">L’horizon vous attend</span>{consultation ? <p>Aucun voyage historique à venir ou en cours sur cet appareil.</p> : <><p>Le prochain départ se prépare ici.</p><span>Ajoutez une destination pour commencer votre collection.</span></>}</div>}
      {compactTrips.length > 0 && <div className="trip-card-grid" aria-label="Autres voyages à venir">{compactTrips.map(trip => {
        const remaining = daysUntil(trip.departure, now) ?? -1
        const image = cover(trip.id)
        return <article key={trip.id} data-testid="upcoming-trip" className="trip-card trip-card-future">
          <div className="trip-card-art" aria-hidden="true">{image ? <img src={image.src} alt="" /> : <><span>{trip.destination.slice(0, 1).toLocaleUpperCase('fr-FR')}</span><i/></>}</div>
          <div className="trip-card-body"><span className="eyebrow">{remaining < 0 ? 'Voyage en cours · fin non renseignée' : remaining === 0 ? 'Départ aujourd’hui' : `J−${remaining}`}</span><h3>{trip.destination}</h3><div className="upcoming-trip-copy"><p>{dateLabel(trip.departure)}{trip.endDate ? ` — ${dateLabel(trip.endDate)}` : ''}</p></div>
            <div className="trip-card-actions upcoming-actions"><button className="text-button" onClick={() => openMap(trip.id)} aria-label={`Carte de ${trip.destination}`}>Carte</button><details className="trip-actions-menu" open><summary>Autres actions</summary>{!transactional && <a className="text-button" href={`#today/${encodeURIComponent(trip.id)}`}>Aujourd’hui</a>}<button className="text-button" onClick={() => openPlanner(trip.id)}>Programme et parcours</button><button className="text-button" onClick={() => openJournal(trip)}>Carnet</button>{!consultation && <><button className="text-button" onClick={event => startEdit(trip, event.currentTarget)} disabled={saving || !!stored.error} aria-label={`Modifier ${trip.destination}`}>Modifier</button>{remaining <= 0 && <button className="text-button" onClick={() => setCompleted(trip, true)} disabled={saving || !!stored.error} aria-label={`Terminer ${trip.destination}`}>Terminer</button>}<button className="text-button" onClick={() => remove(trip)} disabled={saving || !!stored.error} aria-label={`Retirer ${trip.destination}`}>Retirer</button></>}</details></div>
          </div>
        </article>
      })}</div>}
    </section>
    <section className="library-memories" aria-labelledby="memories-title">
      <div className="library-section-heading"><div><p className="eyebrow">Les pages déjà vécues</p><h2 id="memories-title">Souvenirs de voyage</h2></div><span>{allPastCount} carnet{allPastCount === 1 ? '' : 's'}</span></div>
      {allPastCount === 0 ? <p className="memories-empty">Vos carnets terminés trouveront leur place ici. Un voyage sans date de fin reste dans vos départs.</p> : <div className="memory-grid">
        {pastTrips.map(trip => {
          const journal = journals.find(item => item.tripId === trip.id)
          const image = cover(trip.id)
          return <article className="memory-card" data-testid="past-trip" key={trip.id}>
            <div className={`memory-cover ${image ? '' : 'memory-cover-type'}`}>{image ? <img src={image.src} alt={`Couverture du carnet ${trip.destination} : ${image.name}`} /> : <div><span>Carnet de voyage</span><strong>{trip.destination}</strong><small>{trip.endDate ? dateLabel(trip.endDate) : ''}</small></div>}</div>
            <div className="memory-info"><span className="eyebrow">Souvenir · {journal?.chapters.length ?? 0} chapitre{journal?.chapters.length === 1 ? '' : 's'}</span><h3>{trip.destination}</h3><p>{dateLabel(trip.departure)}{trip.endDate ? ` — ${dateLabel(trip.endDate)}` : ''}</p><button className="text-button" onClick={() => openPlanner(trip.id)} aria-label={`Préparation ${trip.destination}`}>Préparation →</button><button className="text-button" onClick={() => openJournal(trip)}>Ouvrir le carnet →</button>{!consultation && <><button className="text-button" onClick={event => startEdit(trip, event.currentTarget)} disabled={saving || !!stored.error} aria-label={`Modifier ${trip.destination}`}>Modifier</button>{trip.completed && (!trip.endDate || trip.endDate >= today) && <button className="text-button" onClick={() => setCompleted(trip, false)} disabled={saving || !!stored.error} aria-label={`Reprendre ${trip.destination}`}>Reprendre</button>}</>}</div>
          </article>
        })}
        {orphanJournals.map(journal => {
          const trip: UpcomingTrip = { id: journal.tripId, destination: journal.destination, departure: journal.departure || '2000-01-01' }
          const image = cover(trip.id)
          return <article className="memory-card" data-testid="past-trip" key={journal.tripId}>
            <div className={`memory-cover ${image ? '' : 'memory-cover-type'}`}>{image ? <img src={image.src} alt={`Couverture du carnet ${journal.destination} : ${image.name}`} /> : <div><span>Carnet de voyage</span><strong>{journal.destination}</strong></div>}</div>
            <div className="memory-info"><span className="eyebrow">Carnet conservé · {journal.chapters.length} chapitre{journal.chapters.length === 1 ? '' : 's'}</span><h3>{journal.destination}</h3><button className="text-button" onClick={() => openJournal(trip)}>Ouvrir le carnet →</button></div>
          </article>
        })}
      </div>}
    </section>
    <p className="local-note library-note">Voyages, dates et carnets restent sur cet appareil. {consultation ? 'Cette bibliothèque affiche les programmes historiques sans les modifier.' : 'La date de fin est facultative : après le départ, vous pouvez aussi terminer un voyage manuellement.'}</p>
    {!consultation && open && <dialog ref={dialogRef} className="trip-dialog" aria-labelledby="upcoming-form-title" onCancel={event => { event.preventDefault(); closeForm('Préparation du voyage annulée.') }}>
      <form className="upcoming-form" aria-labelledby="upcoming-form-title" onSubmit={submit}>
      <div><p className="eyebrow">Votre prochaine escale</p><h3 id="upcoming-form-title">{editing ? 'Changer le cap' : 'Faire place à l’attente'}</h3></div>
      <label>Destination<input ref={destinationRef} name="destination" disabled={saving} value={destination} onChange={event => setDestination(event.target.value)} maxLength={80} required /></label>
      <label>Date de départ<input name="departure" type="date" disabled={saving} value={departure} min={editing && editing.departure < today ? editing.departure : today} onChange={event => setDeparture(event.target.value)} required /></label>
      <label>Date de fin (facultative)<input name="endDate" type="date" disabled={saving} value={endDate} min={departure || today} onChange={event => setEndDate(event.target.value)} aria-describedby="end-date-help" /></label><p id="end-date-help" className="date-help">Sans date de fin, vous pourrez classer ce voyage parmi les souvenirs avec « Terminer » après le départ.</p>
      {(message || stored.error) && <p role="alert" className="error-message">{message || stored.error}</p>}
      <div className="upcoming-form-actions"><button className="button" type="submit" disabled={saving || !!stored.error}>{editing ? 'Enregistrer les modifications' : 'Ajouter au décompte'}</button><button className="text-button" type="button" disabled={saving} onClick={() => closeForm('Modifications annulées.')}>Annuler</button></div>
    </form></dialog>}
  </section>
}
