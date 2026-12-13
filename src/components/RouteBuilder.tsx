import { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import './route-builder.css'
import { familyGuide, guideDates } from '../family-guide'
import type { FamilyState } from '../family-store'
import { mergeStopUpdate } from '../plan-updates'
import { createId } from '../id'
import { transportModes } from '../upcoming-trips'
import type { PlanStop, TransportMode } from '../upcoming-trips'
import type { Draft } from '../journal'
import { nearLongitude, routeLongitudeOrigin } from '../route-geography'

type Point = { lat: number; lon: number }
type Found = Point & { name: string; context: string }
const blank = () => ({ name: '', date: '', transport: '' as TransportMode | '', chapterId: '' })

const dayFormat = new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', day: 'numeric', month: 'short' })
function dayLabel(departure: string, date: string) {
  const offset = (Date.parse(date) - Date.parse(departure)) / 86400000
  if (!Number.isInteger(offset) || offset < 0) return date
  return `J${offset + 1} · ${dayFormat.format(new Date(date))}`
}

type Props = { family?: FamilyState; departure: string; canTellDay?: boolean; readOnly?: boolean; tripId?: string; stops: PlanStop[]; chapters: Draft[];
  save: (update: (stops: PlanStop[]) => PlanStop[], onError: (message: string) => void) => Promise<boolean>;
  removeStop?: (opening: PlanStop, shown: PlanStop[]) => Promise<() => Promise<void>>;
}

export default function RouteBuilder({ family, departure, canTellDay, stops, chapters, save, tripId, removeStop, readOnly = false }: Props) {
  const target = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map | null>(null)
  const layer = useRef<L.LayerGroup | null>(null)
  const tiles = useRef<L.TileLayer | null>(null)
  const selectRef = useRef<(id: string) => void>(() => {})
  const [day, setDay] = useState('*')
  const guide = familyGuide(day, family)
  const guideStage = guide?.stage
  const dates = [...new Set([...(family ? guideDates : []), ...stops.flatMap(s=>s.date?[s.date]:[])])].sort()
  const visible = stops.filter(stop => day === '*' || (stop.date ?? '') === day)
  const [selected, setSelected] = useState<string | null>(null)
  const openingStop = useRef<PlanStop | null>(null)
  const [point, setPoint] = useState<Point | null>(null)
  const [fields, setFields] = useState(blank)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<Found[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [tileError, setTileError] = useState(false)
  const request = useRef<AbortController | null>(null)
  const [undo, setUndo] = useState<(() => Promise<boolean>) | null>(null)
  const [pending, setPending] = useState(false)
  const inFlight = useRef(false)
  const [error, setError] = useState('')
  const initialStops = useRef(stops)
  const chosenIndex = stops.findIndex(s => s.id === selected)
  const first = selected ? chosenIndex === 0 : stops.length === 0
  const longitudeOrigin = routeLongitudeOrigin(visible.flatMap(stop => stop.point ? [stop.point.lon] : []))
  function fit(points = visible, context = guide) {
    if (context && !points.some(stop => stop.point)) {
      map.current?.setView([context.stage.lat, context.stage.lon], 12, { animate: false })
      return
    }
    const located = points.filter(s => s.point)
    if (!located.length) { map.current?.setView([25, 20], 2, { animate: false }); return }
    const origin = routeLongitudeOrigin(located.map(stop => stop.point!.lon))
    const bounds = L.latLngBounds(located.map(s => [s.point!.lat, nearLongitude(s.point!.lon, origin)] as L.LatLngTuple))
    map.current?.fitBounds(bounds, { padding: [35, 35], maxZoom: 12, animate: false })
  }
  function select(id: string) {
    if (inFlight.current) return
    const stop = stops.find(s => s.id === id)
    if (!stop) return
    openingStop.current = stop
    setSelected(id); setPoint(stop.point ?? null); setFields({ name: stop.place, date: stop.date ?? '', transport: stop.transport ?? '', chapterId: stop.chapterId ?? '' }); setMessage(''); setError('')
    if (stop.point) map.current?.setView([stop.point.lat, nearLongitude(stop.point.lon, longitudeOrigin)], Math.max(map.current.getZoom(), 9), { animate: false })
  }
  useEffect(() => { selectRef.current = select })
  useEffect(() => {
    if (!target.current) return
    const instance = L.map(target.current, { scrollWheelZoom: false, worldCopyJump: true, minZoom: 1, maxZoom: 19, zoomAnimation: false, fadeAnimation: false }).setView([25,20], 2)
    map.current = instance; layer.current = L.layerGroup().addTo(instance)
    const tileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' })
    let timeout: ReturnType<typeof setTimeout>
    tileLayer.on('loading', () => { clearTimeout(timeout); timeout = setTimeout(() => setTileError(true),12000) })
    tileLayer.on('tileerror', () => setTileError(true))
    tileLayer.on('load', () => {
      clearTimeout(timeout)
      const images = Array.from(tileLayer.getContainer()?.querySelectorAll<HTMLImageElement>('img.leaflet-tile') ?? [])
      setTileError(!images.length || images.some(image => !image.complete || !image.naturalWidth))
    })
    tiles.current = tileLayer.addTo(instance)
    instance.on('click', (event: L.LeafletMouseEvent) => { if (inFlight.current || readOnly) return; const p = event.latlng.wrap(); setPoint({ lat: Number(p.lat.toFixed(6)), lon: Number(p.lng.toFixed(6)) }); setMessage('Position choisie. Nommez le lieu puis enregistrez l’étape.') })
    fit(initialStops.current)
    const observer = new ResizeObserver(() => instance.invalidateSize()); observer.observe(target.current)
    return () => { clearTimeout(timeout); observer.disconnect(); instance.remove(); map.current = null; tiles.current = null; request.current?.abort() }
  }, [readOnly])
  useEffect(() => {
    const group = layer.current
    if (!group) return
    group.clearLayers()
    const marker = (p: Point, text: string, name: string, id?: string) => {
      const node = L.marker([p.lat, nearLongitude(p.lon, longitudeOrigin)], { draggable: !pending && !readOnly, title: name, alt: name, icon: L.divIcon({ className: `route-pin ${id === selected || !id ? 'chosen' : ''}`, html: `<span>${text}</span>`, iconSize: [32,32], iconAnchor: [16,16] }) }).addTo(group)
      const tooltip = document.createElement('span'); tooltip.textContent = name; node.bindTooltip(tooltip)
      node.on('click', () => { if (id) selectRef.current(id) })
      node.on('dragend', () => { if (inFlight.current) return; if (id) selectRef.current(id); const next = node.getLatLng().wrap(); setPoint({ lat: Number(next.lat.toFixed(6)), lon: Number(next.lng.toFixed(6)) }); setMessage('Position déplacée. Enregistrez pour conserver ce changement.') })
    }
    stops.forEach((stop, index) => {
      if (day !== '*' && (stop.date ?? '') !== day) return
      const p = stop.id === selected && point ? point : stop.point
      if (p) marker(p, String(index + 1), `Étape ${index + 1} : ${stop.place}`, stop.id)
      const previous = stops[index - 1]?.point
      if (previous && stop.point && (day === '*' || (stops[index - 1]?.date ?? '') === day)) {
        const start = nearLongitude(previous.lon, longitudeOrigin)
        const lon = nearLongitude(stop.point.lon, start)
        L.polyline([[previous.lat, start], [stop.point.lat, lon]], { color: '#26666a', weight: 2, dashArray: '5 8', interactive: false }).addTo(group)
      }
    })
    if (guideStage && !stops.some(stop => stop.date === day && stop.point)) {
      const { lat, lon, name } = guideStage
      const label = `Zone indicative · ${name}`
      const pin = L.marker([lat, lon], { title: label, alt: label, icon: L.divIcon({ className: 'route-pin guide-pin', html: '<span>≈</span>', iconSize: [32,32] }) })
      const tooltip = document.createElement('span'); tooltip.textContent = label
      pin.addTo(group).bindTooltip(tooltip)
    }
    if (!selected && point) marker(point, '+', 'Nouvelle position')
  }, [stops, selected, point, longitudeOrigin, day, pending, readOnly, guideStage])
  async function search() {
    if (inFlight.current) return
    request.current?.abort(); const controller = new AbortController(); request.current = controller
    setBusy(true); setFound([]); setMessage('')
    const timeout = setTimeout(() => controller.abort(), 12000)
    try {
      const response = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(query.trim())}&limit=5&lang=fr`, { signal: controller.signal })
      if (!response.ok) throw new Error('service')
      const body = await response.json()
      const results: Found[] = body.features.filter((f: { geometry?: { type: string } }) => f.geometry?.type === 'Point').map((f: { geometry: { coordinates: number[] }; properties: Record<string,string> }) => ({ lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], name: f.properties.name || f.properties.city || query, context: [f.properties.city, f.properties.state, f.properties.country].filter(Boolean).join(' · ') })).filter((p: Found) => Number.isFinite(p.lat) && Math.abs(p.lat) <= 90 && Number.isFinite(p.lon) && Math.abs(p.lon) <= 180)
      if (request.current !== controller || controller.signal.aborted) return
      setFound(results); if (!results.length) setMessage('Aucun résultat. Précisez le pays, ou choisissez directement sur la carte.')
    } catch { if (request.current === controller) setMessage('Recherche indisponible. Vous pouvez choisir un point sur la carte ou utiliser les coordonnées dans la liste des étapes.') }
    finally { clearTimeout(timeout); if (request.current === controller) setBusy(false) }
  }
  function reset() { openingStop.current = null; setSelected(null); setPoint(null); setFields({...blank(),date:day==='*'?'':day}); setMessage(''); setError(''); setFound([]) }
  async function write(action: () => Promise<void>) {
    if (inFlight.current) return
    inFlight.current = true
    setPending(true); setError(''); setMessage('')
    request.current?.abort(); request.current = null; setBusy(false)
    try { await action() }
    catch (error) { setError(error instanceof Error ? error.message : 'La modification du parcours n’a pas été enregistrée.') }
    finally { inFlight.current = false; setPending(false) }
  }
  async function persist() {
    if (inFlight.current) return
    if (!point || !fields.name.trim() || (!first && !fields.transport)) { setError('Choisissez une position, un nom et le transport pour y arriver.'); return }
    const before = openingStop.current
    if (selected && (before?.id !== selected || chosenIndex < 0)) { setError('Cette étape a été retirée. Choisissez une autre étape.'); return }
    const stop: PlanStop = { ...before, id: selected ?? createId(), place: fields.name.trim(), point }
    delete stop.date; delete stop.transport; delete stop.chapterId
    if (fields.date) stop.date = fields.date
    if (fields.transport) stop.transport = fields.transport
    if (fields.chapterId) stop.chapterId = fields.chapterId
    await write(async () => {
      if (await save(current => before ? mergeStopUpdate(current, before, stop) : [...current, stop], setError)) {
        reset(); setMessage(selected ? 'Étape mise à jour.' : 'Étape ajoutée. Choisissez la prochaine escale.'); setUndo(null)
      }
    })
  }
  async function remove() {
    const opening = openingStop.current
    if (!selected || opening?.id !== selected) return
    await write(async () => {
      let restore: () => Promise<boolean>
      if (removeStop) {
        const inverse = await removeStop(opening, stops)
        restore = async () => { await inverse(); return true }
      } else {
        const after = stops.filter(s => s.id !== selected)
        if (!await save(current => {
          if (JSON.stringify(current) !== JSON.stringify(stops) || JSON.stringify(current.find(s => s.id === selected)) !== JSON.stringify(opening)) {
            throw new Error('Le parcours a changé dans un autre onglet. Rouvrez l’étape avant de la retirer.')
          }
          return after
        }, setError)) return
        restore = () => save(current => { if (JSON.stringify(current) !== JSON.stringify(after)) throw new Error('Le parcours a changé dans un autre onglet. Annulation indisponible.'); return stops }, setError)
      }
      setUndo(() => restore); reset(); setMessage('Étape retirée. Vous pouvez annuler ce retrait.')
    })
  }
  return <section className="route-builder" aria-label="Construire le parcours sur la carte">
    <div className="route-builder-heading"><div><p className="eyebrow">Le parcours</p><h2>Une escale, puis la suivante.</h2></div><button className="text-button" onClick={() => fit()}>{day==='*'?'Tout voir sur la carte':'Cadrer cette journée'}</button></div>
    <label className="route-day-filter">Journée sur la carte<select value={day} disabled={pending} onChange={event => { if (inFlight.current) return; const value=event.target.value;setDay(value);reset();setFields({...blank(),date:value==='*'?'':value});fit(stops.filter(s=>value==='*'||(s.date??'')===value), familyGuide(value, family)) }}><option value="*">Tout le voyage</option>{dates.map(date=><option key={date} value={date}>{dayLabel(departure, date)}</option>)}<option value="">À programmer</option></select></label>
    {guide && <aside className="family-day-card">
      <p className="eyebrow">{guide.stage.name} · {guide.planB ? 'Plan B' : 'Programme proposé'}</p>
      <strong>{guide.planB ? guide.day.alternative : guide.day.title}</strong>
      {guide.note && <p>{guide.note}</p>}
      {!visible.some(stop => stop.point) && <small>≈ Zone indicative de la base, pas une étape ajoutée au parcours.</small>}
      <a className="text-button" href="#stay-title" onClick={event => { event.preventDefault(); document.getElementById('stay-title')?.scrollIntoView() }}>Explorer les environs ↓</a>
    </aside>}
    {canTellDay && tripId && !pending && !readOnly && day && day !== '*' && (visible.length > 0 || guide) &&
      <a className="text-button" href={`#today/${encodeURIComponent(tripId)}/${day}`}>Raconter cette journée</a>}
    <p className="route-map-note">{visible.length} étape(s) affichée(s). Les numéros et l’ordre du voyage sont conservés.</p>
    <div className="route-builder-grid"><div className="route-map-column">
      {!readOnly && <form className="route-search" onSubmit={event => { event.preventDefault(); void search() }}><label>Chercher une ville ou un lieu<input value={query} readOnly={pending} maxLength={160} onChange={event => { request.current?.abort(); request.current = null; setBusy(false); setFound([]); setQuery(event.target.value) }} placeholder="Un aéroport, une ville, un hôtel…" /></label><button className="button" disabled={pending || busy || !query.trim()}>{busy ? 'Recherche…' : 'Rechercher'}</button></form>}
      {found.length > 0 && <ul className="route-results">{found.map((p, i) => <li key={i}><button disabled={pending} onClick={() => { if (inFlight.current) return; setPoint({ lat: p.lat, lon: p.lon }); setFields(f => ({ ...f, name: p.name.slice(0,160) })); setFound([]); map.current?.setView([p.lat,nearLongitude(p.lon, longitudeOrigin)], 12, { animate: false }) }}>{p.name}<small>{p.context}</small></button></li>)}</ul>}
      <div ref={target} className="route-map" aria-label="Carte interactive des étapes" />
      <p className="route-map-note">{readOnly ? 'Sélectionnez une étape pour lire sa fiche.' : 'Cliquez sur la carte pour choisir un lieu ; déplacez un repère pour ajuster sa position.'} Pointillés : liaisons illustrées, sans calcul d’itinéraire.</p>
      {tileError && <div className="route-map-error"><p role="status">Le fond de carte ne se charge pas complètement. Vérifiez la connexion ; vos étapes sont conservées.</p><button className="text-button" onClick={() => { setTileError(false); tiles.current?.redraw() }}>Réessayer le fond de carte</button></div>}
    </div><div className="route-editor">
      {!readOnly && <><div className="route-editor-heading"><h3>{selected ? 'Modifier cette escale' : stops.length ? 'La prochaine escale' : 'Le point de départ'}</h3>{selected && <button className="text-button" disabled={pending} onClick={() => { if (!inFlight.current) reset() }}>Nouvelle escale</button>}</div>
      <form aria-busy={pending} onSubmit={event => { event.preventDefault(); void persist() }}>
        <label>Nom du lieu<input maxLength={160} required value={fields.name} readOnly={pending} onChange={event => setFields(f => ({ ...f, name: event.target.value }))} /></label>
        <p className="route-position">{point ? `${point.lat.toFixed(4)}, ${point.lon.toFixed(4)}` : 'Recherchez un lieu ou cliquez sur la carte.'}</p>
        {!first && <label>Comment y arrivez-vous ?<select required value={fields.transport} disabled={pending} onChange={event => setFields(f => ({ ...f, transport: event.target.value as TransportMode }))}><option value="">Choisir le transport</option>{Object.entries(transportModes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>}
        <label>Date de passage (facultative)<input type="date" value={fields.date} readOnly={pending} onChange={event => setFields(f => ({ ...f, date: event.target.value }))} /></label>
        <label>Chapitre à l’arrivée<select value={fields.chapterId} disabled={pending} onChange={event => setFields(f => ({ ...f, chapterId: event.target.value }))}><option value="">Associer plus tard</option>{fields.chapterId && !chapters.some(c => c.id === fields.chapterId) && <option value={fields.chapterId}>Chapitre indisponible</option>}{chapters.map(c => <option value={c.id} key={c.id}>{c.title}</option>)}</select></label>
        <button className="button" disabled={pending || !point || (!selected && stops.length >= 30)}>{pending ? 'Enregistrement…' : selected ? 'Enregistrer cette escale' : 'Ajouter cette escale'}</button>
      </form>
      </>}
      {selected && (() => {const stop=stops.find(s=>s.id===selected);const chapter=chapters.find(c=>c.id===stop?.chapterId) ?? chapters.find(c=>c.plannedStep?.tripId===tripId && c.plannedStep?.stepId===stop?.id);return <aside className="route-practical" aria-label="Fiche de l’escale">{stop?.time && <p>{stop.time}</p>}{stop?.address && <p>{stop.address}</p>}{stop?.booking && <p>Réservation : {stop.booking}</p>}{stop?.notes && <p>{stop.notes}</p>}{chapter && <><div className="route-memory-photos">{chapter.media.slice(0,3).map(photo=><img key={photo.id} src={photo.src} alt={photo.name}/>)}</div>{tripId && <a href={`#journey/${encodeURIComponent(tripId)}/${encodeURIComponent(chapter.id)}`}>Lire les souvenirs de cette escale →</a>}</>}</aside>})()}
      {!readOnly && selected && <button className="text-button" disabled={pending} onClick={remove}>Retirer cette escale</button>}
      {message && <p role="status" className="route-message">{message}</p>}
      {error && <p role="alert" className="error-message">{error}</p>}
      {undo && <button className="text-button" disabled={pending} onClick={() => void write(async () => { if (await undo()) { setUndo(null); setMessage('Étape rétablie.') } })}>Annuler le retrait</button>}
    </div></div>
    <ol className="route-stop-strip">{stops.map((stop, index) => (day === '*' || (stop.date ?? '') === day) && <li key={stop.id}><button aria-pressed={selected === stop.id} disabled={pending} onClick={() => select(stop.id)}><span>{index + 1}</span><strong>{stop.place}</strong><small>{!stop.point ? 'À situer' : index === 0 ? 'Départ' : stop.transport ? transportModes[stop.transport] : 'Transport à choisir'}</small></button></li>)}</ol>
    <p className="route-map-note">La recherche de lieux utilise Photon / OpenStreetMap. Après avoir changé l’ordre des étapes, vérifiez le transport vers chacune.</p>
  </section>
}