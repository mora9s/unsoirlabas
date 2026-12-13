import { useEffect, useMemo, useState } from 'react'
import type { Draft, PlannedStepLink } from '../journal'
import { bytesFromDataUrl } from '../media-store'
import type { TransferDocument } from '../transactional-transfer'
import { chapterRecoveryScope, type ChapterRecovery, type LegacyChapterSide, type RecoveryKey } from '../transactional-recovery'
import Creator from './Creator'
import CustomChapter from './CustomChapter'
import ChapterShareStudio from './ChapterShareStudio'

type Props = {
  document: TransferDocument
  tripId: string
  chapterId?: string
  historical?: boolean
  mirrorOnly?: boolean
  editing?: boolean
  shareReturn?: string
  allowEditing?: boolean
  plannedStep?: PlannedStepLink
  openRecovery: (scope: string, media: ReadonlyMap<string, Blob>, signal: AbortSignal, side?: LegacyChapterSide) => Promise<ChapterRecovery>
  saveChapter: (id: string, draft: Draft, expected: Draft | null, recovery: RecoveryKey, openingHadTrip: boolean, side?: LegacyChapterSide) => Promise<void>
  home: () => void
  edit?: () => void
  share?: () => void
}

type Display = { source: Draft; draft: Draft } | { source: Draft; error: string }

export default function TransactionalChapter({ document, tripId, chapterId, historical, mirrorOnly, editing, shareReturn, allowEditing = true, plannedStep, openRecovery, saveChapter, home, edit, share }: Props) {
  const journal = document.journals.journals.find(item => item.tripId === tripId)
  const trip = document.trips.find(item => item.id === tripId)
  // Capture once when opening the editor. A later refresh may update the read
  // page, but must not replace the opening snapshot (or unmount a dirty editor).
  const current = (historical ? document.trip.drafts : journal?.chapters)?.find(item => item.id === chapterId)
  const side: LegacyChapterSide | undefined = !current ? undefined : mirrorOnly ? 'mirror' : historical
    ? journal?.chapters.some(item => item.id === chapterId) ? 'paired' : 'historical' : undefined
  const [opening] = useState(() => ({
    chapter: current, media: document.media, allowEditing, hadTrip: Boolean(trip),
    side,
    destination: journal?.destination ?? trip?.destination ?? (historical ? 'Philippines' : undefined),
    departure: journal?.departure ?? trip?.departure ?? '',
    firstChapter: !historical && Boolean(trip) && !chapterId && !journal?.chapters.length,
  }))
  // Keep the exact photos/chapter the user is reviewing for this local
  // export. A refresh in another tab must not change its accepted contents.
  const frozen = editing || Boolean(shareReturn)
  const chapter = frozen ? opening.chapter : current
  const blobs = frozen ? opening.media : document.media
  const [display, setDisplay] = useState<Display>()
  const scope = chapterRecoveryScope(tripId, chapterId, plannedStep?.stepId, mirrorOnly)
  const [recovery, setRecovery] = useState<{ scope: string; session: ChapterRecovery } | { scope: string; error: string }>()
  useEffect(() => {
    if (!editing || !opening.allowEditing) return
    const controller = new AbortController()
    let session: ChapterRecovery | undefined
    void openRecovery(scope, opening.media, controller.signal, opening.side).then(opened => {
      if (controller.signal.aborted) { opened.close(); return }
      session = opened
      setRecovery({ scope, session: opened })
    }, cause => {
      if (!controller.signal.aborted) setRecovery({ scope, error: cause instanceof Error ? cause.message : 'Impossible d’ouvrir la copie de reprise.' })
    })
    return () => { controller.abort(); session?.close() }
  }, [editing, scope, opening, openRecovery])
  const session = recovery?.scope === scope && 'session' in recovery ? recovery.session : undefined
  const recoveryStore = useMemo(() => session && { read: session.read, write: session.write, discard: session.discard, atomicWithSave: true }, [session])

  useEffect(() => {
    if (!chapter) return
    const urls: string[] = []
    try {
      const media = chapter.media.map(photo => {
        const blob = blobs.get(photo.storageRef ?? '')
        if (!blob) throw new Error('Une photo est absente du carnet transactionnel.')
        const src = URL.createObjectURL(blob)
        urls.push(src)
        return { ...photo, src }
      })
      // oxlint-disable-next-line react/set-state-in-effect -- object URLs are allocated and released after commit
      setDisplay({ source: chapter, draft: { ...chapter, media } })
    } catch (cause) {
      setDisplay({ source: chapter, error: cause instanceof Error ? cause.message : 'Impossible d’ouvrir les photos de cette journée.' })
    }
    return () => urls.forEach(url => URL.revokeObjectURL(url))
  }, [chapter, blobs])

  if (editing && !opening.allowEditing) return <p role="alert" className="error-message page-width">Ce voyage n’est pas disponible pour écrire un nouveau chapitre.</p>
  if (!editing && chapterId && !chapter) return <p role="alert">Cette journée n’est plus disponible.</p>
  if (chapter && display?.source !== chapter) return <p role="status">Ouverture des photos…</p>
  if (chapter && display && 'error' in display) return <p role="alert">{display.error}</p>
  const draft = chapter && display && 'draft' in display ? display.draft : undefined
  if (editing && recovery?.scope === scope && 'error' in recovery) return <p role="alert">{recovery.error}</p>
  if (editing && (!session || !recoveryStore)) return <p role="status">Ouverture du brouillon…</p>
  if (editing && session && recoveryStore) return <Creator
    key={scope}
    initialDraft={draft}
    localStore={false}
    missingChapter={Boolean(chapterId && !chapter)}
    recoveryStore={recoveryStore}
    recoveryScope={scope}
    personalDestination={opening.destination}
    firstChapter={opening.firstChapter}
    plannedStep={chapterId ? undefined : plannedStep}
    readMedia={async photo => {
      if (!photo.storageRef) return bytesFromDataUrl(photo.src)
      const blob = blobs.get(photo.storageRef)
      if (!blob) throw new Error('Cette photo est absente du carnet transactionnel.')
      return { mime: blob.type, bytes: new Uint8Array(await blob.arrayBuffer()) }
    }}
    onSave={(_trip, saved, expected) => session.commit((key, side) => saveChapter(tripId, saved, expected, key, opening.hadTrip, side))}
  />
  if (!draft) return null
  if (shareReturn) return <ChapterShareStudio draft={draft} destination={opening.destination ?? ''} departure={opening.departure} returnHref={shareReturn} />
  const link = draft.plannedStep
  const stop = link?.tripId === tripId ? trip?.plan?.stops.find(item => item.id === link.stepId) : undefined
  return <CustomChapter destination={opening.destination} draft={draft} home={home} edit={edit} share={share}
    plannedStepLabel={link ? stop ? `Étape prévue · ${stop.place}` : `Étape prévue retirée du plan · ${link.place}` : undefined} />
}