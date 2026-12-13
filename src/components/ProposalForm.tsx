import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { createId } from '../id'
import type { SourcedOption, UpcomingTrip } from '../upcoming-trips'

export default function ProposalForm({ trip, disabled, onError, onSave }: { trip: UpcomingTrip; disabled: boolean; onError: (message: string) => void; onSave: (option: SourcedOption) => Promise<boolean> }) {
  const [optionTitle, setOptionTitle] = useState('')
  const [optionPlace, setOptionPlace] = useState('')
  const [sourceUrl, setSourceUrl] = useState('')
  const [verifiedAt, setVerifiedAt] = useState('')
  const [status, setStatus] = useState<SourcedOption['status']>('to-check')
  const [conflict, setConflict] = useState(false)
  const [optionDate, setOptionDate] = useState('')
  const [transferMinutes, setTransferMinutes] = useState('')
  const [pending, setPending] = useState(false)
  const inFlight = useRef(false)
  async function addOption(event: FormEvent) {
    event.preventDefault()
    if (disabled || inFlight.current) return
    const title = optionTitle.trim(), stopPlace = optionPlace.trim()
    let parsed: URL
    try { parsed = new URL(sourceUrl.trim()) } catch { onError('Ajoutez une URL de source valide en http ou https.'); return }
    if (!['http:', 'https:'].includes(parsed.protocol)) { onError('Seules les sources http et https sont autorisées.'); return }
    if (parsed.username || parsed.password) { onError('Retirez le nom d’utilisateur et le mot de passe de cette URL : ces informations privées ne sont pas enregistrées.'); return }
    if (!verifiedAt || !/^\d{4}-\d{2}-\d{2}$/.test(verifiedAt) || new Date(`${verifiedAt}T12:00:00Z`).toISOString().slice(0, 10) !== verifiedAt) { onError('Indiquez une vraie date de vérification.'); return }
    if (optionDate && (optionDate < trip.departure || (trip.endDate && optionDate > trip.endDate))) { onError('La date de la proposition doit être comprise entre le départ et la fin du voyage.'); return }
    const minutes = transferMinutes ? Number(transferMinutes) : undefined
    if (minutes !== undefined && (!Number.isSafeInteger(minutes) || minutes < 0 || minutes > 1440)) { onError('Le transfert estimé doit être compris entre 0 et 1 440 minutes.'); return }
    const option: SourcedOption = { id: createId(), title, place: stopPlace, sourceUrl: parsed.href, verifiedAt, status, conflict, ...(optionDate ? { date: optionDate } : {}), ...(minutes !== undefined ? { transferMinutes: minutes } : {}) }
    inFlight.current = true; setPending(true)
    try {
      if (await onSave(option)) {
        setOptionTitle(''); setOptionPlace(''); setSourceUrl(''); setVerifiedAt(''); setStatus('to-check'); setConflict(false); setOptionDate(''); setTransferMinutes('')
      }
    } finally { inFlight.current = false; setPending(false) }
  }
  return <form onSubmit={addOption}>
    <label>Nom de la proposition<input disabled={pending} value={optionTitle} onChange={event => setOptionTitle(event.target.value)} maxLength={160} required /></label>
    <label>Lieu de la proposition<input disabled={pending} value={optionPlace} onChange={event => setOptionPlace(event.target.value)} maxLength={160} required /></label>
    <label>URL de la source<input disabled={pending} type="text" inputMode="url" value={sourceUrl} onChange={event => setSourceUrl(event.target.value)} maxLength={2000} required placeholder="https://…" /></label>
    <label>Vérifiée le<input disabled={pending} type="date" value={verifiedAt} onChange={event => setVerifiedAt(event.target.value)} required /></label>
    <label>État factuel<select disabled={pending} value={status} onChange={event => setStatus(event.target.value as SourcedOption['status'])}><option value="confirmed">Confirmé par moi dans cette source</option><option value="estimated">Estimé</option><option value="to-check">À vérifier</option></select></label>
    <label>Date prévue (facultative)<input disabled={pending} type="date" value={optionDate} onChange={event => setOptionDate(event.target.value)} /></label>
    <label>Temps de transfert estimé (minutes)<input disabled={pending} type="number" min="0" max="1440" step="1" value={transferMinutes} onChange={event => setTransferMinutes(event.target.value)} placeholder="Facultatif" /></label>
    <label className="planner-conflict"><input disabled={pending} type="checkbox" checked={conflict} onChange={event => setConflict(event.target.checked)} /> Sources contradictoires ou état incertain</label>
    <button className="button" disabled={disabled || pending}>Ajouter à mes propositions</button>
  </form>
}
