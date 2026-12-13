import { useEffect, useRef, useState } from 'react'
import { archiveFilename, createArchive, previewArchive } from '../archive'
import { storageKey, validateTrip } from '../journal'
import { upcomingKey, validateUpcomingTrips } from '../upcoming-trips'
import { assertLegacyProgramWritable, isLegacyConsultation } from '../legacy-consultation'
import { journalsKey, legacyId, validateJournals } from '../trip-journals'
import type { Trip } from '../journal'
import { importArchiveMediaUnlocked, withMediaDurabilityLock } from '../media-store'
import Icon from './Icon'
import OfflineAccess from './OfflineAccess'
import { backupFingerprint, backupStatus, recordBackup } from '../backup-status'
import { readFamily } from '../family-store'
import { createTransferPair } from '../transfer-pair'

type Notice = { kind: 'success' | 'error' | 'info'; text: string }

function size(bytes: number) { return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} Ko` : `${(bytes / (1024 * 1024)).toFixed(1)} Mo` }
function storageSize(bytes: number) { return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Go` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Mo` : `${Math.max(1, Math.round(bytes / 1024))} Ko` }
function date(value: string) { return new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeStyle: 'short' }).format(new Date(value)) }
function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}
function storedValue<T>(key: string, fallback: T, valid: (value: unknown) => value is T): T {
  const raw = localStorage.getItem(key)
  if (raw === null) return fallback
  const value: unknown = JSON.parse(raw)
  if (!valid(value)) throw new Error('Le stockage local est invalide ; la copie de sécurité ne peut pas être préparée sans risque.')
  return value
}

// A v1 ZIP contains only the historical journal. Its replacement is safe in
// consultation only when neither direction of any existing link changes.
function assertConsultationArchive(preview: Awaited<ReturnType<typeof previewArchive>>, fallback: Trip) {
  if (!isLegacyConsultation()) return
  if (preview.upcomingTrips !== undefined || preview.personalJournals !== undefined) assertLegacyProgramWritable()
  const current = storedValue(storageKey, fallback, validateTrip)
  const journals = storedValue(journalsKey, { version: 1, journals: [] }, validateJournals)
  const upcoming = storedValue(upcomingKey, [], validateUpcomingTrips)
  const mirror = journals.journals.find(item => item.tripId === legacyId)
  const links = (drafts: Trip['drafts']) => JSON.stringify(drafts.filter(d => d.plannedStep).map(d => [d.id, d.plannedStep!.tripId, d.plannedStep!.stepId, d.plannedStep!.place]).sort((a, b) => a[0].localeCompare(b[0])))
  const nextIds = new Set(preview.trip.drafts.map(d => d.id))
  const currentIds = new Set(current.drafts.map(d => d.id))
  const mirrorIds = mirror && new Set(mirror.chapters.map(d => d.id))
  const reverseLinks = upcoming.flatMap(trip => trip.plan?.stops.flatMap(stop => stop.chapterId ? [stop.chapterId] : []) ?? [])
  if (links(current.drafts) !== links(preview.trip.drafts) || (mirror && links(mirror.chapters) !== links(preview.trip.drafts)) || reverseLinks.some(id => currentIds.has(id) !== nextIds.has(id) || (mirrorIds && mirrorIds.has(id) !== nextIds.has(id)))) {
    throw new Error('Cette archive modifierait ou rendrait ambigu un lien du programme en consultation. Aucune donnée n’a été modifiée. Conservez cette archive séparément : ce ZIP ancien ne constitue pas un transfert complet. Pour transférer les données actuelles, préparez les deux fichiers ZIP et JSON depuis les outils.')
  }
}

export default function Backup({ trip, onRestore }: { trip: Trip; onRestore: (trip: Trip) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const previewTitle = useRef<HTMLHeadingElement>(null)
  const [busy, setBusy] = useState(false)
  const [history, setHistory] = useState('')
  const [notice, setNotice] = useState<Notice>()
  const [staged, setStaged] = useState<Awaited<ReturnType<typeof previewArchive>>>()
  const [safetyDownloadRequested, setSafetyDownloadRequested] = useState(false)
  const [safetyConfirmed, setSafetyConfirmed] = useState(false)
  const [storageEstimate, setStorageEstimate] = useState<{ usage?: number; quota?: number }>()
  const [transfer, setTransfer] = useState<Awaited<ReturnType<typeof createTransferPair>> & { capturedAt: string }>()
  const preparingTransfer = useRef(false)
  const safetySnapshot = useRef<[string | null, string | null, string | null] | null>(null)

  useEffect(() => {
    function refresh() {
      try {
        setHistory(backupStatus(backupFingerprint({
          trip: storedValue(storageKey, trip, validateTrip),
          upcomingTrips: storedValue(upcomingKey, [], validateUpcomingTrips),
          personalJournals: storedValue(journalsKey, {version:1,journals:[]}, validateJournals),
        })))
      } catch { setHistory('Impossible de vérifier le suivi : les données locales doivent être contrôlées avant la sauvegarde.') }
    }
    refresh()
    const events = ['storage','focus','backup-updated','upcoming-trips-updated','trip-journals-updated']
    events.forEach(event => window.addEventListener(event,refresh))
    return () => events.forEach(event => window.removeEventListener(event,refresh))
  }, [trip])

  useEffect(() => {
    let active = true
    void navigator.storage?.estimate().then(estimate => {
      if (active) setStorageEstimate({ usage: estimate.usage, quota: estimate.quota })
    }).catch(() => undefined)
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (staged) window.requestAnimationFrame(() => previewTitle.current?.focus())
  }, [staged])

  async function backup(preferShare: boolean) {
    setBusy(true); setNotice(undefined)
    try {
      const { fingerprint, archive } = await withMediaDurabilityLock(async () => {
        const snapshot = {
          trip: storedValue(storageKey, trip, validateTrip),
          upcomingTrips: storedValue(upcomingKey, [], validateUpcomingTrips),
          personalJournals: storedValue(journalsKey, {version:1,journals:[]}, validateJournals),
        }
        return {
          fingerprint: backupFingerprint(snapshot),
          archive: await createArchive(snapshot.trip, new Date().toISOString(), snapshot),
        }
      })
      const filename = archiveFilename()
      const shareFile = new File([archive], filename, { type: 'application/zip' })
      const supported = preferShare && typeof navigator.share === 'function' && typeof navigator.canShare === 'function' && navigator.canShare({ files: [shareFile] })
      if (supported) {
        try {
          await navigator.share({ title: 'Sauvegarde des voyages', text: 'Archive personnelle du carnet Un soir là-bas.', files: [shareFile] })
          recordBackup(fingerprint)
          setNotice({ kind: 'info', text: 'La feuille de partage a été ouverte. Choisissez Drive pour y déposer cette archive ; le carnet local reste la source de référence.' })
        } catch (error) {
          if ((error as DOMException).name === 'AbortError') setNotice({ kind: 'info', text: 'Partage annulé. Votre carnet local n’a pas été modifié.' })
          else { download(archive, filename); recordBackup(fingerprint); setNotice({ kind: 'info', text: 'Le partage n’a pas abouti : l’archive a été téléchargée. Placez-la dans Drive si vous le souhaitez.' }) }
        }
      } else {
        download(archive, filename)
        recordBackup(fingerprint)
        setNotice({ kind: 'info', text: 'Archive téléchargée. Déposez-la dans Drive si vous le souhaitez.' })
      }
    } catch (error) { setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'La sauvegarde n’a pas pu être préparée.' }) }
    finally { setBusy(false) }
  }

  async function prepareTransfer() {
    if (busy || preparingTransfer.current) return
    preparingTransfer.current = true
    setBusy(true); setNotice(undefined); setTransfer(undefined)
    try {
      const pair = await withMediaDurabilityLock(async () => {
        // Capture only saved data, together in this callback; retain the read
        // boundary through the ZIP media reads. This does not fence legacy tabs.
        const currentTrip = storedValue(storageKey, trip, validateTrip)
        const upcomingTrips = storedValue(upcomingKey, [], validateUpcomingTrips)
        const personalJournals = storedValue(journalsKey, { version: 1, journals: [] }, validateJournals)
        const family = readFamily()
        if (family.error) throw new Error(family.error)
        const createdAt = new Date().toISOString()
        return { ...await createTransferPair(currentTrip, family.data, { upcomingTrips, personalJournals }, createdAt), capturedAt: createdAt }
      })
      setTransfer(pair)
    } catch (error) { setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Le transfert n’a pas pu être préparé.' }) }
    finally { preparingTransfer.current = false; setBusy(false) }
  }

  async function stage(file?: File) {
    if (!file) return
    setBusy(true); setNotice(undefined); setStaged(undefined); setSafetyDownloadRequested(false); setSafetyConfirmed(false); safetySnapshot.current = null
    try {
      const preview = await previewArchive(file)
      if (preview.upcomingTrips !== undefined) assertLegacyProgramWritable()
      assertConsultationArchive(preview, trip)
      setStaged(preview)
    }
    catch (error) { setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Cette archive ne peut pas être restaurée.' }) }
    finally { setBusy(false); if (input.current) input.current.value = '' }
  }

  async function downloadSafetyCopy() {
    if (!staged) return
    setBusy(true); setNotice(undefined); setSafetyDownloadRequested(false); setSafetyConfirmed(false)
    try {
      const { archive, snapshot } = await withMediaDurabilityLock(async () => {
        const currentTrip = storedValue(storageKey, trip, validateTrip)
        const upcomingTrips = storedValue(upcomingKey, [], validateUpcomingTrips)
        const personalJournals = storedValue(journalsKey, { version: 1, journals: [] }, validateJournals)
        const rawSnapshot: [string | null, string | null, string | null] = [localStorage.getItem(storageKey), localStorage.getItem(upcomingKey), localStorage.getItem(journalsKey)]
        const archive = await createArchive(currentTrip, new Date().toISOString(), { upcomingTrips, personalJournals })
        return { archive, snapshot: rawSnapshot }
      })
      download(archive, `copie-securite-${archiveFilename()}`)
      safetySnapshot.current = snapshot
      setSafetyDownloadRequested(true)
      setNotice({ kind: 'info', text: 'Le navigateur a lancé le téléchargement de la copie de sécurité. Vérifiez le fichier avant de confirmer.' })
    } catch (error) { setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'La copie de sécurité n’a pas pu être préparée.' }) }
    finally { setBusy(false) }
  }

  async function restore() {
    if (!staged || !safetyDownloadRequested || !safetyConfirmed) return
    setBusy(true)
    try {
      await withMediaDurabilityLock(async () => {
        assertConsultationArchive(staged, trip)
        if (!safetySnapshot.current || [storageKey, upcomingKey, journalsKey].some((key, index) => localStorage.getItem(key) !== safetySnapshot.current?.[index])) {
          setSafetyDownloadRequested(false); setSafetyConfirmed(false); safetySnapshot.current = null
          setNotice({ kind: 'error', text: 'Les données locales ont changé depuis la copie de sécurité. Téléchargez une nouvelle copie avant de restaurer.' })
          return
        }
        const previous = new Map<string, string | null>()
        const written: string[] = []
        try {
          previous.set(storageKey, localStorage.getItem(storageKey))
          previous.set(upcomingKey, localStorage.getItem(upcomingKey))
          previous.set(journalsKey, localStorage.getItem(journalsKey))
          const allDrafts = [...staged.trip.drafts, ...(staged.personalJournals?.journals.flatMap(journal => journal.chapters) ?? [])]
          // Consultation restores portable inline bytes, avoiding any IDB writes
          // that would otherwise need a second, non-atomic rollback.
          const photos = isLegacyConsultation() ? allDrafts.flatMap(draft => draft.media) : await importArchiveMediaUnlocked(allDrafts.flatMap(draft => draft.media))
          let photoIndex = 0
          const durable = (draft: typeof allDrafts[number]) => ({ ...draft, media: draft.media.map(() => photos[photoIndex++]) })
          const restoredTrip = { ...staged.trip, drafts: staged.trip.drafts.map(durable) }
          const restoredJournals = staged.personalJournals && { ...staged.personalJournals, journals: staged.personalJournals.journals.map(journal => ({ ...journal, chapters: journal.chapters.map(durable) })) }
          if ([storageKey, upcomingKey, journalsKey].some((key, index) => localStorage.getItem(key) !== safetySnapshot.current?.[index])) throw new Error('Les données locales ont changé pendant la préparation. Téléchargez une nouvelle copie de sécurité.')
          const next = JSON.stringify(restoredTrip)
          const nextUpcoming = staged.upcomingTrips === undefined ? undefined : JSON.stringify(staged.upcomingTrips)
          // Legacy ZIPs replace the main carnet, including its mirror, not the other personal journals.
          const currentJournals = restoredJournals === undefined ? storedValue(journalsKey, { version: 1, journals: [] }, validateJournals) : undefined
          const nextJournals = restoredJournals !== undefined ? JSON.stringify(restoredJournals) : currentJournals?.journals.some(journal => journal.tripId === legacyId)
            ? JSON.stringify({ ...currentJournals, journals: currentJournals.journals.map(journal => journal.tripId === legacyId ? { ...journal, chapters: restoredTrip.drafts } : journal) })
            : undefined
          localStorage.setItem(storageKey, next); written.push(storageKey)
          if (nextUpcoming !== undefined) { localStorage.setItem(upcomingKey, nextUpcoming); written.push(upcomingKey) }
          if (nextJournals !== undefined) { localStorage.setItem(journalsKey, nextJournals); written.push(journalsKey) }
          if (localStorage.getItem(storageKey) !== next || (nextUpcoming !== undefined && localStorage.getItem(upcomingKey) !== nextUpcoming) || (nextJournals !== undefined && localStorage.getItem(journalsKey) !== nextJournals)) throw new Error('La vérification de restauration a échoué.')

          if (nextUpcoming !== undefined) window.dispatchEvent(new Event('upcoming-trips-updated'))
          if (nextJournals !== undefined) window.dispatchEvent(new Event('trip-journals-updated'))
          onRestore(restoredTrip)
          setStaged(undefined)
          setNotice({ kind: 'success', text: 'Les collections présentes dans l’archive ont été restaurées sur cet appareil. Les voyages et carnets absents de l’archive ont été conservés.' })
        } catch (error) {
          for (const key of written.reverse()) {
            try { const value = previous.get(key); if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, value) }
            catch { /* Restore each prior key independently if storage is constrained. */ }
          }
          const rolledBack = written.every(key => localStorage.getItem(key) === previous.get(key))
          setNotice({ kind: 'error', text: rolledBack ? `La restauration n’a pas abouti. Les collections écrites ont été vérifiées et rétablies. ${error instanceof Error ? error.message : 'Vérifiez le stockage.'}` : 'La restauration et le rétablissement automatique sont incomplets. Ne poursuivez pas ; vérifiez les données et utilisez la copie de sécurité téléchargée.' })
        }
      })
    } catch (error) { setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'La restauration ne peut pas obtenir un verrouillage sûr.' }) }
    finally { setBusy(false) }
  }

  return <section className="backup page-width" aria-labelledby="backup-title">
    <p className="local-note">La préparation familiale Philippines 2027 possède son propre export (choix, budget et checklist). <a href="#philippines">Ouvrir la préparation pour l’exporter</a>. Le ZIP ci-dessous sauvegarde les carnets et les voyages classiques.</p>
    <div className="backup-copy"><p className="eyebrow">Conserver le carnet</p><h2 id="backup-title">Une copie pour la route.</h2><p>Déposez l’archive dans Drive, dans le dossier de votre choix. Gardez-y vos originaux ; cette copie contient les photos sélectionnées et redimensionnées des carnets, vos récits et les préparatifs de vos voyages.</p></div>
    <div className="backup-actions">
      <OfflineAccess />
      <p className="local-note backup-history">{history}</p>
      <button className="button" onClick={() => backup(true)} disabled={busy}>Sauvegarder dans Drive <Icon name="arrow" /></button>
      <button className="text-button" onClick={() => input.current?.click()} disabled={busy}>Importer depuis Drive <Icon name="book" /></button>
      <input ref={input} className="visually-hidden" type="file" accept="application/zip,.zip" aria-label="Choisir une sauvegarde ZIP" onChange={event => stage(event.target.files?.[0])} />
      <p className="local-note">Drive s’ouvre via la feuille de partage quand elle est disponible. Sinon, le téléchargement reste possible, même hors ligne ou sur un réseau local.</p>
      <p className="local-note" data-testid="storage-estimate">{storageEstimate?.usage !== undefined ? `Utilisation estimée : ${storageSize(storageEstimate.usage)} utilisés${storageEstimate.quota !== undefined ? ` sur ${storageSize(storageEstimate.quota)} estimés` : ''}.` : 'Estimation du stockage indisponible.'} Ce stockage peut être supprimé par le navigateur ; gardez une archive séparée.</p>
    </div>
    <section className="safety-copy" aria-labelledby="transfer-export-title">
      <h3 id="transfer-export-title">Préparer les deux fichiers d’un transfert</h3>
      <p>Enregistrez d’abord vos modifications. Le ZIP contient les voyages et carnets ; le JSON, la préparation familiale. Les brouillons non enregistrés, l’audio et les préférences ne sont pas inclus. Gardez les deux fichiers ensemble et en lieu sûr : ils peuvent contenir des informations personnelles.</p>
      <button className="text-button" type="button" onClick={() => void prepareTransfer()} disabled={busy}>Préparer un transfert (ZIP et JSON)</button>
      {transfer && <>
        <p role="status">Copie prise le <time dateTime={transfer.capturedAt}>{date(transfer.capturedAt)}</time>. Pour inclure des modifications enregistrées depuis, préparez un nouveau transfert et téléchargez à nouveau les deux fichiers.</p>
        <div className="personal-actions">
          <button className="text-button" type="button" onClick={() => download(transfer.archive, `voyages-et-carnets-${transfer.capturedAt.replace(/[:.]/g, '-')}.zip`)} disabled={busy}>Télécharger les voyages et carnets (ZIP)</button>
          <button className="text-button" type="button" onClick={() => download(new Blob([transfer.familyJson], { type: 'application/json' }), `preparation-familiale-${transfer.capturedAt.replace(/[:.]/g, '-')}.json`)} disabled={busy}>Télécharger la préparation familiale (JSON)</button>
        </div>
      </>}
    </section>
    {notice && <p role={notice.kind === 'error' ? 'alert' : 'status'} aria-live="polite" className={notice.kind === 'error' ? 'error-message backup-message' : notice.kind === 'success' ? 'success-message backup-message' : 'backup-message'}>{notice.text}</p>}
    {staged && <section className="restore-preview" aria-labelledby="restore-title" aria-live="polite">
      <p className="eyebrow">Archive prête à relire</p><h3 id="restore-title" ref={previewTitle} tabIndex={-1}>Restaurer ce carnet ?</h3>
      <p>Créée le {date(staged.createdAt)} · {staged.records} chapitre{staged.records > 1 ? 's' : ''} · {staged.trip.drafts.reduce((sum, item) => sum + item.media.length, 0)} photo{staged.trip.drafts.reduce((sum, item) => sum + item.media.length, 0) > 1 ? 's' : ''} du carnet principal · {staged.personalJournals ? `${staged.personalJournals.journals.length} carnet${staged.personalJournals.journals.length > 1 ? 's' : ''}, ${staged.personalJournals.journals.reduce((sum, item) => sum + item.chapters.length, 0)} chapitre${staged.personalJournals.journals.reduce((sum, item) => sum + item.chapters.length, 0) > 1 ? 's' : ''}, ${staged.personalJournals.journals.reduce((sum, item) => sum + item.chapters.reduce((photos, chapter) => photos + chapter.media.length, 0), 0)} photo${staged.personalJournals.journals.reduce((sum, item) => sum + item.chapters.reduce((photos, chapter) => photos + chapter.media.length, 0), 0) > 1 ? 's' : ''} personnelle${staged.personalJournals.journals.reduce((sum, item) => sum + item.chapters.reduce((photos, chapter) => photos + chapter.media.length, 0), 0) > 1 ? 's' : ''}` : 'ancienne archive : aucun carnet multi-voyage inclus'} · {size(staged.bytes)}</p>
      <p><strong>Remplacement uniquement pour les collections présentes dans l’archive ; aucune fusion automatique.</strong> {staged.personalJournals === undefined ? 'Cette ancienne archive ne contient pas de carnets multi-voyage : ceux de cet appareil seront conservés.' : 'Les carnets personnels de cet appareil seront remplacés par ceux de l’archive.'} {staged.upcomingTrips === undefined ? 'Les voyages à venir de cet appareil seront conservés.' : 'Les voyages à venir de cet appareil seront remplacés.'} Le carnet historique principal sera remplacé, y compris sa copie dans les carnets personnels.</p>
      <div className="restore-differences">
        <h4>Différences avec les données actuelles</h4>
        {(() => {
          try {
            const currentUpcoming = storedValue(upcomingKey, [], validateUpcomingTrips)
            const currentJournals = storedValue(journalsKey, { version: 1, journals: [] }, validateJournals)
            const incomingUpcoming = staged.upcomingTrips ?? currentUpcoming
            const incomingJournals = staged.personalJournals ?? currentJournals
            const chapterIds = new Set(trip.drafts.map(item => item.id))
            const chapterCollisions = staged.trip.drafts.map(item => item.id).filter(id => chapterIds.has(id))
            const currentTripIds = new Set(currentUpcoming.map(item => item.id))
            const tripCollisions = (staged.upcomingTrips ?? []).map(item => item.id).filter(id => currentTripIds.has(id))
            const journalIds = new Set(currentJournals.journals.map(item => item.tripId))
            const journalCollisions = (staged.personalJournals?.journals ?? []).map(item => item.tripId).filter(id => journalIds.has(id))
            return <>
              <ul>
                <li>Carnet principal : {trip.drafts.length} chapitre{trip.drafts.length === 1 ? '' : 's'} actuels ({trip.drafts.map(item => item.title || item.id).join(', ') || 'vide'}) → {staged.trip.drafts.length} dans l’archive ({staged.trip.drafts.map(item => item.title || item.id).join(', ') || 'vide'}), {staged.trip.drafts.reduce((sum, item) => sum + item.media.length, 0)} photo{staged.trip.drafts.reduce((sum, item) => sum + item.media.length, 0) === 1 ? '' : 's'} entrante{staged.trip.drafts.reduce((sum, item) => sum + item.media.length, 0) === 1 ? '' : 's'}.</li>
                <li>Décomptes : {currentUpcoming.length} actuels ({currentUpcoming.map(item => item.destination).join(', ') || 'vide'}) → {incomingUpcoming.length} après restauration ({incomingUpcoming.map(item => item.destination).join(', ') || 'vide'}){staged.upcomingTrips === undefined ? ' — conservés par cette ancienne archive' : ''}.</li>
                <li>Carnets personnels : {currentJournals.journals.length} actuels ({currentJournals.journals.map(item => item.destination).join(', ') || 'vide'}) → {incomingJournals.journals.length} après restauration ({incomingJournals.journals.map(item => item.destination).join(', ') || 'vide'}){staged.personalJournals === undefined ? ' — conservés par cette ancienne archive' : ''}.</li>
              </ul>
              {chapterCollisions.length + tripCollisions.length + journalCollisions.length > 0 && <p role="alert"><strong>Identifiants en collision, remplacement uniquement :</strong> {chapterCollisions.length > 0 && <>chapitres {chapterCollisions.join(', ')}. </>}{tripCollisions.length > 0 && <>voyages {tripCollisions.join(', ')}. </>}{journalCollisions.length > 0 && <>carnets {journalCollisions.join(', ')}. </>}Aucun élément ne sera fusionné.</p>}
            </>
          } catch { return <p role="alert">Les données locales ne peuvent pas être comparées. Annulez et vérifiez le stockage avant de continuer.</p> }
        })()}
      </div>
      <div className="safety-copy">
        <p>Avant tout remplacement, téléchargez une copie ZIP de sécurité comprenant le carnet principal, les décomptes et les carnets personnels locaux. L’application ne peut pas vérifier l’enregistrement final du fichier : confirmez uniquement après l’avoir vérifié dans vos téléchargements.</p>
        <button className="text-button" onClick={downloadSafetyCopy} disabled={busy}>Télécharger la copie de sécurité <Icon name="arrow" /></button>
        {safetyDownloadRequested && <label><input type="checkbox" checked={safetyConfirmed} onChange={event => setSafetyConfirmed(event.target.checked)} /> Je confirme que la copie de sécurité est téléchargée et vérifiée.</label>}
      </div>
      <div className="personal-actions"><button className="button" onClick={restore} disabled={!safetyDownloadRequested || !safetyConfirmed || busy}>Restaurer ce carnet <Icon name="check" /></button><button className="text-button" onClick={() => { setStaged(undefined); setSafetyDownloadRequested(false); setSafetyConfirmed(false); safetySnapshot.current = null; setNotice({ kind: 'info', text: 'Restauration annulée. Le carnet local n’a pas été modifié.' }) }}>Annuler</button></div>
    </section>}
  </section>
}

