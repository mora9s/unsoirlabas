import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'


function offlineShell(child = false, dedicated = false): Plugin {
  const documentPath = child ? '/espace-local/index.html' : '/'
  const prefix = child ? 'unsoirlabas-workspace-offline-' : 'unsoirlabas-offline-'
  const dir = child ? 'espace-local/' : ''
  const identity = child ? 'workspace' : dedicated ? 'dedicated' : 'legacy'
  return {
    name: 'offline-shell',
    generateBundle: { order: 'post', handler(_, bundle) {
      const bundled = Object.keys(bundle).filter(name => /\.(js|css)$/.test(name)).sort()
      const media = ['bacuit-island.jpg','chocolate-hills.jpg','el-nido-bay.jpg','el-nido-big-lagoon.jpg','el-nido-lagoon.jpg','limestone-island.jpg','manila-jeepney.jpg','manila-sunset.jpg','nakabuang-beach.webm','port-barton.jpg'].map(name => `/assets/${name}`)
      const visayas = ['apo','moalboal','siquijor','turtle','bohol','cebu'].map(photo => `/assets/visayas/${photo}.jpg`)
      const files = [documentPath,'/favicon.svg','/icons.svg','/manifest.webmanifest','/icons/icon-192.png','/icons/icon-512.png', ...media, ...visayas, '/assets/visayas/places.json', ...bundled.map(name => `/${name}`)]
      const hash = createHash('sha256')
      // Include worker logic as well as shell bytes so code-only updates invalidate it.
      hash.update(offlineShell.toString())
      for (const file of files) {
        hash.update(file)
        const output = bundle[file === '/' ? 'index.html' : file.slice(1)]
        if (output) hash.update(output.type === 'asset' ? output.source : output.code)
        else if (file !== documentPath) hash.update(readFileSync(resolve('public', file.slice(1))))
        else this.error('Missing built index.html for offline shell')
      }
      const revision = hash.digest('hex').slice(0,16)
      this.emitFile({type:'asset',fileName:`${dir}offline-version.json`,source:JSON.stringify({version:`${prefix}${revision}`})})
      this.emitFile({type:'asset',fileName:`${dir}offline-worker.js`,source:`
const NAME='${prefix}${revision}';
const PREFIX='${prefix}';
const DOCUMENT='${documentPath}';
const CHILD=${child};
const IDENTITY='${identity}';
async function validDocument(response){
  if(!response.ok || (response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase()!=='text/html')return false;
  const text=await response.clone().text();
  return text.startsWith('<!doctype html><!--unsoirlabas-shell:'+IDENTITY+'-->');
}
const FILES=${JSON.stringify(files)};
const RECEIPT=new URL('__offline_receipt__',self.registration.scope).href;
const PREDECESSOR=new URL('__offline_predecessor__',self.registration.scope).href;
const LINEAGE=new URL('__offline_lineage__',self.registration.scope).href;
const META=PREFIX+'lineage-v1-'+IDENTITY;
const HINT=new URL('__offline_install__/'+NAME+'/__offline_predecessor__',self.registration.scope).href;
const proofKey=name=>new URL('__offline_activation__/'+name,self.registration.scope).href;
const locks=self.navigator.locks;
function cacheMutation(callback){
  return locks ? locks.request(META,callback) : callback();
}
function generation(name){return typeof name==='string' && name.startsWith(PREFIX) && /^[a-f0-9]{16}$/.test(name.slice(PREFIX.length));}
function jsonResponse(value){return new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}});}
async function complete(cache,name){
  try{
    const receipt=await cache.match(RECEIPT);
    if(!receipt)return false;
    const data=await receipt.json();
    if(data.name!==name || data.document!==DOCUMENT || data.identity!==IDENTITY || !Array.isArray(data.files) || !data.files.includes(DOCUMENT))return false;
    // Only the current worker can authenticate its own expected inventory.
    if(name===NAME && (data.files.length!==FILES.length || FILES.some(file=>!data.files.includes(file))))return false;
    const responses=await Promise.all(data.files.map(file=>cache.match(file)));
    const document=responses[data.files.indexOf(DOCUMENT)];
    return responses.every(Boolean) && await validDocument(document);
  }catch{return false}
}
async function activeStatus(){
  const active=self.registration.active;
  if(!active)return null;
  return await new Promise(resolve=>{
    const channel=new MessageChannel();
    const timer=setTimeout(()=>{channel.port1.close();resolve(undefined)},3000);
    channel.port1.onmessage=event=>{clearTimeout(timer);channel.port1.close();resolve(typeof event.data?.version==='string'?event.data:undefined)};
    active.postMessage('STATUS',[channel.port2]);
  });
}
self.addEventListener('install',event=>event.waitUntil(cacheMutation(async()=>{
  const names=await caches.keys();
  const exists=names.includes(NAME);
  // Never mutate a cache that might belong to the active worker.
  const status=await activeStatus();
  if(status===undefined)throw new Error('Cannot identify active shell');
  const cache=await caches.open(NAME);
  const previous=generation(status?.version) && status.version!==NAME ? status.version : null;
  if(exists && await complete(cache,NAME)){
    if(locks && status?.version!==NAME){
      const meta=await caches.open(META);
      await meta.delete(HINT); // Never reuse a previous installation's hint.
      try{await meta.put(HINT,jsonResponse(previous))}catch(error){
        if(error?.name!=='QuotaExceededError')throw error;
      }
    }
    return;
  }
  if(status?.version===NAME)throw new Error('Cannot safely repair active shell');
  let certificates=[];
  if(status && status.ready===true && status.version.startsWith(PREFIX)){
    const prior=await caches.open(status.version);
    const priorReceipt=await prior.match(RECEIPT);
    if(priorReceipt && await complete(prior,status.version)){
      const data=await priorReceipt.json();
      if(Array.isArray(data.certificates))certificates=data.certificates;
    }else if(!priorReceipt){
      // The active legacy worker has checked its own complete FILES list.
      // Snapshot its actual inventory without modifying the active cache.
      const doc=await prior.match(DOCUMENT);
      const historical=status.version==='unsoirlabas-offline-17d120896db940b1' && !CHILD && IDENTITY==='legacy';
      const text=doc ? await doc.clone().text() : '';
      if(doc && (await validDocument(doc) || (historical && doc.ok && (doc.headers.get('content-type')||'').toLowerCase().startsWith('text/html') && /^<!doctype html>/i.test(text) && !text.includes('<!--unsoirlabas-shell:')))){
        const files=(await prior.keys()).map(request=>request.url);
        certificates=certificates.filter(item=>item.name!==status.version);
        certificates.push({name:status.version,files,historical});
      }
    }
  }
  try {
  await cache.delete(RECEIPT);
  if(locks){const meta=await caches.open(META);await meta.delete(HINT);await meta.put(HINT,jsonResponse(previous));}
  for(const url of FILES){
    const response=await fetch(new Request(url,{cache:'reload'}));
    if(!response.ok || (url===DOCUMENT && !await validDocument(response)))throw new Error('Invalid shell');
    await cache.put(url,response);
  }
  if(!(await Promise.all(FILES.map(url=>cache.match(url)))).every(Boolean) || !await validDocument(await cache.match(DOCUMENT)))throw new Error('Incomplete shell');
  // Receipt is the final write: an interrupted cache is never certified.
  await cache.put(RECEIPT,jsonResponse({name:NAME,document:DOCUMENT,identity:IDENTITY,files:FILES,certificates,publication:crypto.randomUUID()}));
  if(!await complete(cache,NAME))throw new Error('Invalid receipt');
  } catch(error){if(!exists)await caches.delete(NAME);throw error}
})));
async function recordActivation(){
  if(!locks)return;
  const current=await caches.open(NAME);
  if(!await complete(current,NAME))return;
  const meta=await caches.open(META);
  const hint=await meta.match(HINT);
  if(!hint)return;
  await meta.delete(HINT);
  const previous=await hint.json();
  if(previous!==null && (!generation(previous) || previous===NAME))return;
  const entry=await meta.match(LINEAGE);
  let prior=entry ? await entry.json() : null;
  if(prior && (prior.identity!==IDENTITY || prior.scope!==self.registration.scope || !generation(prior.current) || !Array.isArray(prior.managed) || !prior.managed.every(generation) || new Set(prior.managed).size!==prior.managed.length || !prior.managed.includes(prior.current) || (prior.previous!==null && (!generation(prior.previous) || prior.previous===prior.current))))return;
  const proofMatches=(data,name,publication)=>data && data.name===name && data.scope===self.registration.scope && data.identity===IDENTITY && data.publication===publication;
  if(prior)for(const name of prior.managed){
    const names=await caches.keys();if(!names.includes(name))return;
    const cache=await caches.open(name);
    if(!await complete(cache,name))return;
    const receipt=await (await cache.match(RECEIPT)).json();
    const proof=await meta.match(proofKey(name));
    const data=proof && await proof.json();
    if(!receipt.publication || !proofMatches(data,name,receipt.publication) || data.retired!==undefined)return;
  }
  // A pending retirement is part of the same atomic ledger publication that
  // removed its member. Never infer permission from an arbitrary missing cache.
  if(prior && Object.hasOwn(prior,'retiring') && (!prior.retiring || typeof prior.retiring!=='object' || Array.isArray(prior.retiring)))return;
  if(prior?.retiring){
    const retiring=prior.retiring;
    const name=retiring.name, publication=retiring.publication;
    if(!generation(name) || typeof publication!=='string' || !publication || prior.managed.includes(name) || name===prior.current || name===prior.previous)return;
    const proofResponse=await meta.match(proofKey(name));
    const proof=proofResponse && await proofResponse.json();
    if(!proofMatches(proof,name,publication) || (proof.retired!==true && proof.retired!==undefined))return;
    const exists=(await caches.keys()).includes(name);
    if(!exists && proof.retired!==true)return;
    let superseded=false;
    if(exists){
      const cache=await caches.open(name);
      if(!await complete(cache,name))return;
      const oldReceipt=await (await cache.match(RECEIPT)).json();
      if(oldReceipt.publication!==publication){
        if(proof.retired!==true || typeof oldReceipt.publication!=='string' || !oldReceipt.publication)return;
        superseded=true;
      }
    }
    // A rollback or its predecessor wins over a pending retirement.
    if(superseded){
      // This intention belongs to a revoked publication, not to the complete
      // cache now at the same name. Clear only P1's metadata. P2 stays intact
      // and gains an activation proof only through its own activation.
      const done={...prior};delete done.retiring;
      await meta.put(LINEAGE,jsonResponse(done));
      prior=done;
      await meta.delete(proofKey(name));
    }else if(name===NAME || name===previous){
      if(!exists)return;
      await meta.put(proofKey(name),jsonResponse({name,scope:self.registration.scope,identity:IDENTITY,publication}));
      prior={...prior,managed:[...prior.managed,name]};delete prior.retiring;
      await meta.put(LINEAGE,jsonResponse(prior));
    }else{
      if(proof.retired!==true)await meta.put(proofKey(name),jsonResponse({name,scope:self.registration.scope,identity:IDENTITY,publication,retired:true}));
      if(self.registration.installing || self.registration.waiting)return;
      if(exists){
        if(self.registration.installing || self.registration.waiting)return;
        await caches.delete(name);
      }
      const done={...prior};delete done.retiring;
      await meta.put(LINEAGE,jsonResponse(done));
      prior=done;
      // If this cleanup fails, a harmless revoked proof remains.
      await meta.delete(proofKey(name));
    }
  }
  const receipt=await (await current.match(RECEIPT)).json();
  if(typeof receipt.publication!=='string')return;
  await meta.put(proofKey(NAME),jsonResponse({name:NAME,scope:self.registration.scope,identity:IDENTITY,publication:receipt.publication}));
  let next={identity:IDENTITY,scope:self.registration.scope,current:NAME,previous,managed:[...new Set([...(prior?.managed||[]),NAME])]};
  await meta.put(LINEAGE,jsonResponse(next));
  if(!prior || prior.current!==previous || self.registration.installing || self.registration.waiting)return;
  for(const name of next.managed){
    if(name===NAME || name===previous)continue;
    if(self.registration.installing || self.registration.waiting)return;
    if(!(await caches.keys()).includes(name))return;
    const cache=await caches.open(name);
    if(!await complete(cache,name))return;
    const oldReceipt=await (await cache.match(RECEIPT)).json();
    const proofResponse=await meta.match(proofKey(name));
    const proof=proofResponse && await proofResponse.json();
    if(!oldReceipt.publication || !proofMatches(proof,name,oldReceipt.publication) || proof.retired!==undefined)return;
    const retiring={name,publication:oldReceipt.publication};
    next={...next,managed:next.managed.filter(member=>member!==name),retiring};
    await meta.put(LINEAGE,jsonResponse(next));
    await meta.put(proofKey(name),jsonResponse({...proof,retired:true}));
    if(self.registration.installing || self.registration.waiting)return;
    if(await caches.delete(name)){
      const done={...next};delete done.retiring;
      await meta.put(LINEAGE,jsonResponse(done));
      next=done;
      await meta.delete(proofKey(name));
    }else return;
  }
}
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  // Quota, absent Web Locks and uncertain ownership never trigger a purge.
  try{await cacheMutation(recordActivation)}catch{}
  await self.clients.claim();
})()));
self.addEventListener('message',event=>{
  if(event.data==='STATUS')event.waitUntil((async()=>{
    const cache=await caches.open(NAME);
    const ready=await complete(cache,NAME);
    event.ports[0]?.postMessage({ready,version:NAME,identity:IDENTITY});
  })());
});
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(event.request.method!=='GET'||url.origin!==self.location.origin)return;
  if(event.request.mode==='navigate' && (CHILD ? (url.pathname==='/espace-local/' || url.pathname===DOCUMENT) : (url.pathname==='/' || url.pathname==='/index.html'))) {
    event.respondWith((async()=>{try{const response=await fetch(event.request);if(await validDocument(response))return response}catch{}return (await (await caches.open(NAME)).match(DOCUMENT))||Response.error()})());return;
  }
  const versionedAsset=/^\\/assets\\/[^/]+-[A-Za-z0-9_-]{8,}\\.(?:js|css)$/.test(url.pathname);
  if((FILES.includes(url.pathname)&&url.pathname!==DOCUMENT)||versionedAsset)event.respondWith((async()=>{
    const cached=await (await caches.open(NAME)).match(url.pathname);
    if(!cached && versionedAsset){
      const old=(await caches.keys()).filter(key=>key.startsWith(PREFIX)&&key!==NAME).reverse();
      for(const previous of old){
        const prior=await caches.open(previous);
        const receipt=await prior.match(RECEIPT);
        if(receipt && !await complete(prior,previous))continue;
        if(!receipt){
          // A pre-receipt generation is usable only if its own active worker
          // previously reported ready and its actual inventory was recorded.
          const current=await (await caches.open(NAME)).match(RECEIPT);
          let certificate;
          try{certificate=(await current.json()).certificates?.find(item=>item.name===previous)}catch{}
          if(!certificate || !Array.isArray(certificate.files) || !certificate.files.includes(url.href) || !(await Promise.all(certificate.files.map(file=>prior.match(file)))).every(Boolean))continue;
          const doc=await prior.match(DOCUMENT);
          if(!doc)continue;
          if(!await validDocument(doc)){
            if(!certificate.historical || CHILD || IDENTITY!=='legacy' || previous!=='unsoirlabas-offline-17d120896db940b1')continue;
            const text=await doc.clone().text();
            if(!doc.ok || !(doc.headers.get('content-type')||'').toLowerCase().startsWith('text/html') || !/^<!doctype html>/i.test(text) || text.includes('<!--unsoirlabas-shell:'))continue;
          }
        }
        const retained=await prior.match(url.href);if(retained)return retained;
      }
    }
    if(!cached)return fetch(event.request);
    if(event.request.headers.has('range') && url.pathname.endsWith('.webm')) {
      const bytes=await cached.arrayBuffer();
      const match=/^bytes=(\\d*)-(\\d*)$/.exec(event.request.headers.get('range')||'');
      if(!match||(!match[1]&&!match[2]))return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+bytes.byteLength,'Accept-Ranges':'bytes'}});
      const start=match[1]?Number(match[1]):Math.max(0,bytes.byteLength-Number(match[2]));
      const end=match[1]&&match[2]?Math.min(Number(match[2]),bytes.byteLength-1):bytes.byteLength-1;
      if(start>=bytes.byteLength||start>end||(!match[1]&&Number(match[2])===0))return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+bytes.byteLength,'Accept-Ranges':'bytes'}});
      const headers=new Headers(cached.headers);
      headers.set('Accept-Ranges','bytes');headers.set('Content-Range','bytes '+start+'-'+end+'/'+bytes.byteLength);headers.set('Content-Length',String(end-start+1));
      return new Response(bytes.slice(start,end+1),{status:206,headers});
    }
    return cached;
  })());
});`})
    }},
  }
}

function deploymentMetadata(): Plugin {
  const commitSha = process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.GITHUB_SHA ?? 'unknown'
  return {
    name: 'deployment-metadata',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'deployment.json',
        source: `${JSON.stringify({ commitSha })}\n`,
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig(({mode}) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const destination = env.VITE_TRANSACTIONAL_WORKSPACE_ORIGIN || ''
  const portalFlag = env.VITE_TRANSACTIONAL_PORTAL
  if (portalFlag !== undefined && portalFlag !== '0' && portalFlag !== '1') throw new Error('VITE_TRANSACTIONAL_PORTAL must be 0 or 1')
  const portal = portalFlag === '1' || (portalFlag === undefined && process.env.VERCEL === '1')
  if (portal && destination) throw new Error('Portal and dedicated workspace builds are mutually exclusive')
  const markers: Plugin = {name:'shell-markers', transformIndexHtml(html, context) {
    const identity = context.path === '/espace-local/index.html' ? 'workspace' : destination ? 'dedicated' : 'legacy'
    return html.replace(/^<!doctype html>/i, `<!doctype html><!--unsoirlabas-shell:${identity}-->`)
  }}
  return {
  plugins: [react(), markers, deploymentMetadata(), offlineShell(false, Boolean(destination)), ...(portal ? [offlineShell(true)] : [])],
  build: portal ? { rollupOptions: { input: { main: resolve('index.html'), workspace: resolve('espace-local/index.html') } } } : undefined,
  // Vercel serves only the static frontend; the private FastAPI host keeps voice.
  define: {
    __LEGACY_CONSULTATION_BUILD__: JSON.stringify(process.env.VERCEL === '1' && !destination),
    'import.meta.env.VITE_TRANSACTIONAL_PORTAL': JSON.stringify(portal ? '1' : ''),
    'import.meta.env.VITE_TRANSACTIONAL_WORKSPACE_ORIGIN': JSON.stringify(destination),
    __VOICE_PRIVATE_BUILD__: JSON.stringify(process.env.VERCEL !== '1'),
    __GOOGLE_PHOTOS_PUBLIC_BUILD__: JSON.stringify(process.env.VERCEL === '1'),
  },
  preview: {
    allowedHosts: ['smora-precision-3550.taildf8f08.ts.net'],
  },
  }
})