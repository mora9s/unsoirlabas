import { useEffect, useState } from 'react'

type ShellIdentity = 'legacy' | 'dedicated' | 'workspace'

async function status(worker?: ServiceWorker | null) {
  if(!worker)return {ready:false,version:'',identity:undefined}
  return new Promise<{ready:boolean,version:string,identity?:string}>(resolve=>{
    const channel=new MessageChannel()
    const timer=setTimeout(()=>{channel.port1.close();resolve({ready:false,version:''})},4000)
    channel.port1.onmessage=event=>{clearTimeout(timer);channel.port1.close();resolve({ready:event.data?.ready===true,version:event.data?.version,identity:event.data?.identity})}
    worker.postMessage('STATUS',[channel.port2])
  })
}

async function exactStatus(scope: string, identity: ShellIdentity, registration?: ServiceWorkerRegistration, slot: 'active' | 'waiting' = 'active') {
  const prefix = scope === '/' ? 'unsoirlabas-offline-' : 'unsoirlabas-workspace-offline-'
  const active = registration?.[slot]
  if (registration?.scope !== new URL(scope, location.origin).href || active?.scriptURL !== new URL(`${scope}offline-worker.js`, location.origin).href) return {ready:false,version:''}
  const value = await status(active)
  if (registration[slot] !== active || value.identity !== identity || typeof value.version !== 'string' || !value.version.startsWith(prefix) || !/^[a-f0-9]{16}$/.test(value.version.slice(prefix.length))) return {ready:false,version:''}
  return value
}

export default function OfflineAccess({ scope = import.meta.env.VITE_TRANSACTIONAL_PORTAL === '1' && (location.pathname === '/espace-local/' || location.pathname === '/espace-local/index.html') ? '/espace-local/' : '/' }: { scope?: '/' | '/espace-local/' }) {
  const prefix = scope === '/' ? 'unsoirlabas-offline-' : 'unsoirlabas-workspace-offline-'
  const identity: ShellIdentity = scope !== '/' ? 'workspace' : import.meta.env.VITE_TRANSACTIONAL_WORKSPACE_ORIGIN ? 'dedicated' : 'legacy'
  const waitingMessage = 'Mise à jour prête. Terminez votre saisie, puis fermez les onglets de cet espace et rouvrez-le.'
  const [online,setOnline]=useState(navigator.onLine)
  const [ready,setReady]=useState(false)
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  const supported='serviceWorker' in navigator && window.isSecureContext
  useEffect(()=>{
    let alive=true
    const connection=()=>setOnline(navigator.onLine)
    if(supported) void navigator.serviceWorker.getRegistration(scope).then(async registration => {
      const active = await exactStatus(scope, identity, registration)
      const waiting = await exactStatus(scope, identity, registration, 'waiting')
      if(alive)setReady(active.ready)
      if(waiting.ready){
        const response=await fetch(`${scope}offline-version.json`,{cache:'no-store'})
        if(response.ok && (await response.json()).version===waiting.version && alive)setMessage(waitingMessage)
      }
    }).catch(()=>{})
    window.addEventListener('online',connection);window.addEventListener('offline',connection)
    return ()=>{alive=false;window.removeEventListener('online',connection);window.removeEventListener('offline',connection)}
  },[supported, scope, identity])
  async function prepare() {
    setBusy(true);setMessage('')
    try {
      const response=await fetch(`${scope}offline-version.json`,{cache:'no-store'})
      if(!response.ok)throw new Error('version')
      const expected=(await response.json()).version
      if(typeof expected!=='string'||!expected.startsWith(prefix) || !/^[a-f0-9]{16}$/.test(expected.slice(prefix.length)))throw new Error('version')
      const registration=await navigator.serviceWorker.register(`${scope}offline-worker.js`,{scope,updateViaCache:'none'})
      await registration.update()
      const worker=registration.installing || registration.waiting
      if(worker && worker.state!=='activated')await new Promise<void>((resolve,reject)=>{
        const finish=()=>{clearTimeout(timer);worker.removeEventListener('statechange',check)}
        const check=()=>{if(worker.state==='activated'||(worker.state==='installed' && registration.active)){finish();resolve()}else if(worker.state==='redundant'){finish();reject(new Error('download'))}}
        const timer=setTimeout(()=>{finish();reject(new Error('timeout'))},60000)
        worker.addEventListener('statechange',check);check()
      })
      const available=await exactStatus(scope, identity, registration)
      setReady(available.ready)
      if(!available.ready || available.version!==expected){
        const waiting=await exactStatus(scope, identity, registration, 'waiting')
        if(waiting.ready && waiting.version===expected){setMessage(waitingMessage);return}
        throw new Error('incomplete')
      }
      setMessage('Application disponible hors connexion. Vos données déjà enregistrées sur cet appareil seront accessibles.')
    }catch{
      const existing=await navigator.serviceWorker.getRegistration(scope).then(registration => exactStatus(scope, identity, registration)).catch(()=>({ready:false,version:''}))
      setReady(existing.ready)
      setMessage(existing.ready ? 'Actualisation incomplète. La copie précédente reste disponible hors connexion. Vos carnets sont conservés.' : 'Téléchargement incomplet. Vérifiez votre connexion puis réessayez. Vos carnets sont conservés.')
    }
    finally{setBusy(false)}
  }
  return <aside className="offline-access" aria-label="Disponibilité hors connexion">
    <details open><summary>{online ? 'Connexion disponible' : 'Vous êtes hors connexion'} · {ready ? 'Application téléchargée' : 'Application non préparée'}</summary>
    <p>Emportez le programme, les adresses, les notes et les photos déjà enregistrées dans vos carnets. Le guide des Visayas est inclus. Les fonds de carte, la recherche par nom, les lieux hors du guide et Google Photos nécessitent une connexion.</p>
    {supported ? <button className="text-button" disabled={busy || !online} onClick={prepare}>{busy ? 'Téléchargement en cours…' : ready ? 'Actualiser la copie hors connexion' : 'Télécharger pour le hors connexion'}</button> : <p>Le téléchargement nécessite HTTPS ou localhost dans un navigateur compatible.</p>}
    {message && <p role="status">{message}</p>}
    <small>Le navigateur peut libérer ce stockage. Vérifiez l’accès avant le départ et conservez une sauvegarde JSON de la préparation familiale et ZIP des carnets.</small>
  </details></aside>
}
