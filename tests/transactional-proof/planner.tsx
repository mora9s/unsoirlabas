import { createRoot } from 'react-dom/client'
import { StrictMode, useState } from 'react'
import TripPlanner from '../../src/components/TripPlanner'
import TransactionalChapter from '../../src/components/TransactionalChapter'
import { openProofStore } from '../../src/transactional-plan-store'
import { validateTransferDocument } from '../../src/transactional-transfer'
import type { TransferDocument } from '../../src/transactional-transfer'

const store = await openProofStore('isolated-real-planner-proof')
const channel = new BroadcastChannel('planner-proof-release')
let release = false
channel.onmessage = () => { release = true }
const params = new URL(location.href).searchParams
const mode = params.get('mode')
const staged = mode ? (objectStore: IDBObjectStore, tx: IDBTransaction) => {
  if (mode === 'abort') { tx.abort(); return }
  if (mode === 'hold') {
    document.body.dataset.held = 'true'
    const keepAlive = () => { if (!release) objectStore.get('plan').onsuccess = keepAlive }
    keepAlive()
  }
} : undefined
const authority: typeof store = { ...store, updatePlan: (id, operation, expected, compare) => store.updatePlan(id, operation, expected, compare, staged) }
Object.assign(window, { plannerProof: store })
const blocked = () => { throw new Error('Navigation interdite dans la qualification') }
const root = createRoot(document.getElementById('root')!)
const chapterRoute = params.get('chapter')
if (chapterRoute) {
  const initial = await store.read()
  if (!validateTransferDocument(initial)) throw new Error('Document v3 requis')
  root.render(<StrictMode><ChapterRoute initial={initial} chapterRoute={chapterRoute} /></StrictMode>)
} else root.render(<TripPlanner id="trip-1" authority={authority} back={blocked} openJournal={blocked} openMotion={blocked} openPlannedStep={blocked} />)

// oxlint-disable-next-line react/only-export-components -- standalone Playwright entry, not a Fast Refresh boundary
function ChapterRoute({ initial, chapterRoute }: { initial: TransferDocument; chapterRoute: string }) {
  const [document, setDocument] = useState(initial)
  const [chapterId, setChapterId] = useState(chapterRoute === 'new' ? undefined : chapterRoute)
  const [editing, setEditing] = useState(chapterRoute === 'new' || params.has('edit'))
  return <TransactionalChapter key={`${editing}:${chapterId}`} document={document} tripId="trip-1" chapterId={chapterId} editing={editing} openRecovery={store.openChapterRecovery}
    plannedStep={{ tripId: 'trip-1', stepId: 'cebu', place: 'Cebu' }} home={blocked} share={blocked} edit={() => setEditing(true)}
    saveChapter={async (tripId, draft, expected, recovery, openingHadTrip) => {
      const updated = await store.saveChapter(tripId, draft, expected, staged, recovery, openingHadTrip)
      setDocument(updated)
      setChapterId(draft.id)
      setEditing(false)
    }} />
}
