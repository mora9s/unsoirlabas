import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import ProposalForm from '../../src/components/ProposalForm'
import type { SourcedOption, UpcomingTrip } from '../../src/upcoming-trips'
import { openProofStore } from './store'

const store = await openProofStore('isolated-transactional-proof')
const channel = new BroadcastChannel('proof-release')
let release = false
channel.onmessage = () => { release = true }
export function App() {
  const [status, setStatus] = useState('Prêt')
  const [options, setOptions] = useState<SourcedOption[]>([])
  const [trip, setTrip] = useState<UpcomingTrip | null>(null)
  async function render() { try { const doc = await store.read(); const trip = doc.version === 1 ? doc.trip : doc.trips.find(item => item.id === 'trip-1'); setTrip(trip ?? null); setOptions(trip?.plan?.options ?? []) } catch { /* requires explicit import */ } }
  // The effect synchronizes the test view with IndexedDB and explicit imports.
  // oxlint-disable-next-line react/set-state-in-effect
  useEffect(() => { void render(); const refresh = () => { void render() }; window.addEventListener('proof-import', refresh); return () => window.removeEventListener('proof-import', refresh) }, [])
  async function save(option: SourcedOption) {
    try {
      setStatus('Enregistrement en cours')
      const mode = new URL(location.href).searchParams.get('mode')
      await store.addOption('trip-1', option, mode ? (objectStore, tx) => {
        if (mode === 'abort') { tx.abort(); return }
        if (mode === 'hold') {
          setStatus('Écriture préparée')
          const keepAlive = () => { if (!release) objectStore.get('plan').onsuccess = keepAlive }
          keepAlive()
        }
      } : undefined)
      setStatus('Enregistré'); await render(); return true
    } catch (error) { setStatus(`Échec : ${error instanceof Error ? error.message : String(error)}`); return false }
  }
  return <>{trip && <ProposalForm trip={trip} disabled={(trip.plan?.options?.length ?? 0) >= 30} onError={setStatus} onSave={save} />}<p role="status" id="status">{status}</p><ol id="options">{options.map(option => <li key={option.id}>{option.title}</li>)}</ol></>
}
const exposed = { ...store, importV1: async (input: unknown) => { const result = await store.importV1(input); window.dispatchEvent(new Event('proof-import')); return result }, importV2: async (input: unknown) => { const result = await store.importV2(input); window.dispatchEvent(new Event('proof-import')); return result } }
Object.assign(window, { proof: { store: exposed, openProofStore } })
createRoot(document.getElementById('root')!).render(<App />)
