import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { calendarDate, readUpcoming, transportModes } from '../upcoming-trips'
import type { PlanStop, UpcomingTrip } from '../upcoming-trips'
import { importImage } from '../journal'
import type { Media } from '../journal'
import { saveQuickMemory } from '../quick-memory'
import { hydrateDraft } from '../media-store'
import { readUnsavedChapter, writeUnsavedChapter, discardUnsavedChapter } from '../unsaved-chapters'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import './daily-plan.css'
import './family-guide.css'
import { familyGuide } from '../family-guide'
import type { FamilyState } from '../family-store'
import OfflineAccess from './OfflineAccess'

function QuickMemory({tripId,date,stopId,open}: {tripId:string;date:string;stopId:string;open:(id:string)=>void}) {
  const scope = `quick:${bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([tripId,date,stopId]))))}`
  const [recovery] = useState(() => readUnsavedChapter(scope))
  const [text,setText] = useState(recovery.draft?.story ?? '')
  const [media,setMedia] = useState<Media[]>(recovery.draft?.media ?? [])
  const [busy,setBusy] = useState(Boolean(recovery.draft))
  const [error,setError] = useState('')
  const [saved,setSaved] = useState('')
  useEffect(() => {
    let active = true
    if (recovery.draft) {
      void hydrateDraft(recovery.draft).then(draft => { if (active) setMedia(draft.media) })
        .catch(error => { if (active) setError(error instanceof Error ? error.message : 'Photo indisponible.') })
        .finally(() => { if (active) setBusy(false) })
    }
    return () => { active = false }
  }, [recovery.draft])
  function change(nextText:string,photos:Media[]) {
    setText(nextText);setMedia(photos);setSaved('')
    const problem=nextText || photos.length
      ? writeUnsavedChapter(scope,{id:'quick',title:date,story:nextText,memories:'',tone:'',media:photos,coverId:photos[0]?.id ?? '',status:'draft'})
      : discardUnsavedChapter(scope)
    void problem.then(setError)
  }
  return <form className="daily-stop quick-memory" onSubmit={async event => {
    event.preventDefault(); if (busy) return; setError(''); setBusy(true)
    try { const id=await saveQuickMemory(tripId,date,stopId,text,media); const cleanup=await discardUnsavedChapter(scope); setError(cleanup); setText('');setMedia([]);setSaved(id) }
    catch(error) {setError(error instanceof DOMException ? 'Stockage indisponible ou plein. Votre saisie reste ouverte ; libérez de l’espace puis réessayez.' : error instanceof Error ? error.message : 'Enregistrement impossible. Votre saisie est conservée.')}
    finally { setBusy(false) }
  }}>
    <h2>Un souvenir, pendant qu’il est frais.</h2>
    <p>Quelques mots ou une photo suffisent. Le souvenir rejoint le chapitre de l’escale, ou une nouvelle page datée.</p>
    {recovery.error && <p role="alert">{recovery.error}</p>}
    <label>Quelques mots<textarea rows={4} maxLength={4000} value={text} disabled={busy} onChange={e=>change(e.target.value,media)} placeholder="Ce qui vous a marqué aujourd’hui…" /></label>
    <label>Ajouter une photo<input type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" disabled={busy || media.length>=3} onChange={async event=>{
      const file=event.target.files?.[0];event.target.value='';if(!file)return
      setBusy(true);setError('');setSaved('')
      try {
        const image=await importImage(file)
        change(text,[...media,image])
      } catch(error){setError(error instanceof Error ? error.message : 'Photo illisible.')}
      finally {setBusy(false)}
    }} /></label>
    <p className="local-note">3 photos par ajout · 12 Mo par photo · préparation sur cet appareil.</p>
    <div className="quick-photos">{media.map(image=><div key={image.id}><img src={image.src} alt={image.name}/><button type="button" className="text-button" disabled={busy} onClick={()=>change(text,media.filter(m=>m.id!==image.id))}>Retirer {image.name}</button></div>)}</div>
    {busy && <p role="status">Préparation de la photo…</p>}
    {error && <p role="alert">{error}</p>}
    <button className="button" disabled={busy || (!text.trim() && !media.length)}>Garder ce souvenir</button>
    {saved && <p role="status">Souvenir enregistré. <button type="button" className="text-button" onClick={()=>open(saved)}>Lire le chapitre</button></p>}
  </form>
}

export default function Today({id,plan,open, readOnly = false}: {id:string;plan:()=>void;open:(id:string)=>void;readOnly?:boolean}) {
  const [stored,setStored] = useState(readUpcoming)
  useEffect(()=>{
    const refresh=()=>setStored(readUpcoming())
    window.addEventListener('storage',refresh);window.addEventListener('upcoming-trips-updated',refresh)
    return ()=>{window.removeEventListener('storage',refresh);window.removeEventListener('upcoming-trips-updated',refresh)}
  },[])
  return <TodayPanel trip={stored.trips.find(t=>t.id===id)} error={stored.error} plan={plan} open={open} id={id} readOnly={readOnly} />
}

export function TodayPanel({ id, family, trip, plan, open, error, capture, initialDate = '', readOnly = false }: {
  initialDate?: string; family?: FamilyState;
  id: string; trip?: UpcomingTrip; plan: () => void; open: (chapterId: string) => void; error?: string;
  capture?: (date: string, stops: PlanStop[]) => ReactNode; readOnly?: boolean;
}) {
  const [now,setNow] = useState(()=>new Date())
  const [chosenDate,setChosenDate] = useState(initialDate)
  const [stopId,setStopId] = useState('')

  const today = family ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Manila' }).format(now) : calendarDate(now)
  const date=chosenDate || today
  const guide = familyGuide(date, family)
  const stops=(trip?.plan?.stops ?? []).filter(s=>s.date===date).sort((a,b)=>(a.time || '99:99').localeCompare(b.time || '99:99'))
  const selected=stops.find(s=>s.id===stopId)?.id ?? stops[0]?.id ?? ''
  const clock=family ? new Intl.DateTimeFormat('fr-FR', { timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit' }).format(now) : `${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`
  const next=stops.find(s=>s.time && (date!==today || s.time>=clock))
  useEffect(()=>{
    const timer=setInterval(()=>setNow(new Date()),30000)
    return ()=>clearInterval(timer)
  },[])
  return <section className="today-page page-width daily-plan">
    <button className="text-button" onClick={plan}>← Préparer le voyage</button>
    <p className="eyebrow">Votre compagnon de route</p><h1>{date===today ? 'Aujourd’hui' : 'Votre journée'}{trip ? ` · ${trip.destination}` : ''}</h1>
    {error && <p role="alert">{error}</p>}
    {!trip && <p>Ce voyage est introuvable sur cet appareil.</p>}
    {(trip || capture) && <>
      {trip && <><OfflineAccess />{!readOnly && <a className="button today-capture" href="#quick-memory" onClick={e=>{e.preventDefault();document.getElementById('quick-memory')?.scrollIntoView({behavior:'instant'});document.querySelector<HTMLTextAreaElement>('.quick-memory textarea')?.focus({preventScroll:true})}}>＋ Ajouter un souvenir</a>}</>}
      <label className="today-date">Journée affichée<input type="date" value={date} onChange={event=>{setChosenDate(event.target.value);setStopId('')}} /></label>
      {chosenDate && <button className="text-button" onClick={()=>{setChosenDate('');setStopId('')}}>Revenir à aujourd’hui</button>}
      <p className="local-note">{family ? 'Journée aux Philippines (heure de Manille).' : 'Dates et heures selon l’horloge de votre appareil.'} Les horaires sont ceux que vous avez saisis.</p>
      {next && <p className="today-next">{date===today ? 'À venir' : 'Premier rendez-vous'} : <strong>{next.time} · {next.place}</strong></p>}
      {guide && <section className="family-day-card">
        <p className="eyebrow">{guide.stage.name} · {guide.planB ? 'Plan B retenu' : 'Programme proposé'}</p>
        <strong>{guide.planB ? guide.day.alternative : guide.day.title}</strong>
        {!guide.planB && <details><summary>Matin, après-midi et soirée</summary>
          <p>{guide.day.morning}</p><p>{guide.day.afternoon}</p><p>{guide.day.evening}</p>
          <p><b>Plan B · </b>{guide.day.alternative}</p></details>}
        {guide.note && <p>{guide.note}</p>}
        <a className="text-button" href="#philippines">Adapter le programme familial →</a>
      </section>}
      {!stops.length && !guide && <p>{readOnly ? 'Aucune étape prévue ce jour.' : 'Aucune étape prévue ce jour. Vous pouvez garder un souvenir ou compléter le programme.'}</p>}
      <div className="daily-columns">{stops.map(stop=><article className="daily-stop" key={stop.id}>
        <p className="eyebrow">{stop.time || 'Horaire libre'}{stop.kind==='stay' ? (guide && stop.id === `base-${guide.stage.id}` ? ' · Base envisagée' : ' · Hébergement') : ''}</p><h2>{stop.place}</h2>
        {stop.transport && <p>Arrivée : {transportModes[stop.transport]}</p>}
        {stop.address && <p>{stop.address}</p>}{stop.booking && <p>Réservation : {stop.booking}</p>}{stop.notes && <p style={{whiteSpace:'pre-wrap'}}>{stop.notes}</p>}
        {(stop.point || stop.address?.trim()) && <a className="text-button" target="_blank" rel="noopener noreferrer" href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(stop.address?.trim() || `${stop.point!.lat},${stop.point!.lon}`)}`}>Ouvrir l’itinéraire ↗</a>}
      </article>)}</div>
      {!readOnly && <><div id="quick-memory" />{capture ? capture(date, stops) : <>
        <label className="today-date">Associer le souvenir à<select value={selected} onChange={e=>setStopId(e.target.value)}>{stops.length ? stops.map(s=><option key={s.id} value={s.id}>{s.place}</option>) : <option value="">La journée du {date}</option>}</select></label>
        <QuickMemory key={`${date}:${selected}`} tripId={id} date={date} stopId={selected} open={open}/>
      </>}</>}
      <p className="local-note">Vos souvenirs restent sur cet appareil. Pensez à télécharger une sauvegarde depuis les outils du carnet. Les liens d’itinéraire nécessitent une connexion et transmettent la destination à Google Maps.</p>
    </>}
  </section>
}