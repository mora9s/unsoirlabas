import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { Draft } from '../journal'
import { transportModes } from '../upcoming-trips'
import type { PlanStop, TransportMode } from '../upcoming-trips'

type Props = {
  stop: PlanStop
  first: boolean
  chapters: Draft[]
  save: (updated: PlanStop, onError: (message: string) => void) => Promise<boolean>
  close: () => void
}

export default function TransactionalStopDetails({ stop, first, chapters, save, close }: Props) {
  const [place, setPlace] = useState(stop.place)
  const [gps, setGps] = useState(stop.point ? `${stop.point.lat}, ${stop.point.lon}` : '')
  const [transport, setTransport] = useState<TransportMode | ''>(stop.transport ?? '')
  const [chapterId, setChapterId] = useState(stop.chapterId ?? '')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const inFlight = useRef(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (inFlight.current || !place.trim()) return
    const next = { ...stop, place: place.trim() }
    const coordinates = gps.trim()
    if (coordinates) {
      const match = /^\s*([+-]?\d+(?:\.\d+)?)\s*[,;]\s*([+-]?\d+(?:\.\d+)?)\s*$/.exec(coordinates)
      const lat = Number(match?.[1]), lon = Number(match?.[2])
      if (!match || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
        setError('Utilisez latitude, longitude : par exemple 43.7031, 7.2661.')
        return
      }
      next.point = { lat, lon }
    } else delete next.point
    if (!first) {
      if (transport) next.transport = transport
      else delete next.transport
    }
    if (chapterId) next.chapterId = chapterId
    else delete next.chapterId
    inFlight.current = true; setPending(true); setError('')
    try { if (await save(next, setError)) close() }
    finally { inFlight.current = false; setPending(false) }
  }

  return <form className="stop-fields" aria-label={`Détail de ${stop.place}`} onSubmit={submit}>
    <label>Nom de l’étape<input value={place} onChange={event => setPlace(event.currentTarget.value)} readOnly={pending} required maxLength={160} /></label>
    <label>Coordonnées GPS de {stop.place}<input value={gps} onChange={event => setGps(event.currentTarget.value)} readOnly={pending} placeholder="43.7031, 7.2661" /></label>
    {!first && <label>Transport vers {stop.place}<select value={transport} disabled={pending} onChange={event => setTransport(event.currentTarget.value as TransportMode | '')}><option value="">Choisir le transport</option>{Object.entries(transportModes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>}
    <label>Souvenirs à {stop.place}<select value={chapterId} disabled={pending} onChange={event => setChapterId(event.currentTarget.value)}><option value="">Sans chapitre associé</option>{chapterId && !chapters.some(chapter => chapter.id === chapterId) && <option value={chapterId}>Chapitre indisponible</option>}{chapters.map(chapter => <option key={chapter.id} value={chapter.id}>{chapter.title}</option>)}</select></label>
    <button className="button" disabled={pending}>{pending ? 'Enregistrement…' : 'Enregistrer le détail'}</button>
    <button className="text-button" type="button" disabled={pending} onClick={() => { if (!inFlight.current) close() }}>Annuler la modification</button>
    {error && <p role="alert" className="error-message">{error}</p>}
  </form>
}
