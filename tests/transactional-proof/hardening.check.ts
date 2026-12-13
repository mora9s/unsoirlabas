import { test, expect } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'

const host='http://127.0.0.1:18941'
const dist=process.env.WORKSPACE_DIST!
let server:Server
let bad=false
let code=200
let swapRoot=false
let updateWorker=false
let invalidStatus=false
test.beforeEach(async()=>{
 bad=false;code=200;swapRoot=false;updateWorker=false;invalidStatus=false
 server=createServer(async(req,res)=>{
  const path=new URL(req.url!,host).pathname
  if(invalidStatus && path==='/offline-worker.js'){res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store'}).end("self.addEventListener('install',e=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));self.addEventListener('message',e=>e.ports[0].postMessage({ready:true,version:'incorrect'}))");return}
  if(updateWorker && path==='/espace-local/offline-worker.js'){const source=await readFile(join(dist,path),'utf8');res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store'}).end(source.replace(/(const NAME='unsoirlabas-workspace-offline-)[a-f0-9]{16}/,'$1fedcba9876543210'));return}
  if(path==='/evil.js'){res.writeHead(200,{'Content-Type':'text/javascript','Service-Worker-Allowed':'/'}).end("self.addEventListener('install',e=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));self.addEventListener('message',e=>e.ports[0].postMessage({ready:true,version:'unsoirlabas-offline-0123456789abcdef'}))");return}
  let file=path==='/'?'/index.html':path==='/espace-local/'?'/espace-local/index.html':path
  if(bad && file==='/espace-local/index.html'){if(code!==200){res.writeHead(code).end();return}file='/index.html'}
  if(swapRoot && file==='/index.html')file='/espace-local/index.html'
  try{const bytes=await readFile(join(dist,file));const types:Record<string,string>={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.webm':'video/webm','.webmanifest':'application/manifest+json'};res.writeHead(200,{'Content-Type':types[extname(file)]||'application/octet-stream','Cache-Control':'no-store'}).end(bytes)}catch{res.writeHead(404).end()}
 });await new Promise<void>(r=>server.listen(18941,'127.0.0.1',r))
})
test.afterEach(async()=>{await new Promise<void>(r=>server.close(()=>r()))})
test('refuse un worker étranger prêt au même scope',async({page})=>{
 await page.goto(host+'/#tools')
 await page.evaluate(async()=>{const r=await navigator.serviceWorker.register('/evil.js',{scope:'/'});await new Promise<void>(resolve=>{if(r.active)return resolve();(r.installing||r.waiting)!.addEventListener('statechange',function(){if(this.state==='activated')resolve()})})})
 await page.reload();await expect(page.getByText('Application non préparée',{exact:false})).toBeVisible()
})
test('refuse un index racine à la navigation enfant',async({page})=>{
 await page.goto(host+'/espace-local/#tools')
 await page.evaluate(async()=>{const r=await navigator.serviceWorker.register('/espace-local/offline-worker.js',{scope:'/espace-local/'});await new Promise<void>((resolve,reject)=>{if(r.active)return resolve();const w=r.installing!;const check=()=>{if(w.state==='activated')resolve();if(w.state==='redundant')reject(Error('install failed'))};w.addEventListener('statechange',check);check()})})
 const expected=await readFile(join(dist,'espace-local/index.html'),'utf8')
 bad=true
 const response=await page.reload()
 expect(await response!.text()).toBe(expected)
})

test('erreurs réseau et racine de mauvaise famille conservent les documents certifiés',async({page})=>{
 await page.goto(host+'/#tools')
 await page.getByRole('button',{name:/Télécharger pour le hors connexion|Actualiser la copie/}).click()
 await expect(page.getByText('Application disponible hors connexion.',{exact:false})).toBeVisible({timeout:65000})
 const expected=await readFile(join(dist,'index.html'),'utf8')
 swapRoot=true
 expect(await (await page.reload())!.text()).toBe(expected)
})
test('un nouveau précache erroné ne remplace pas le worker enfant actif',async({page,context})=>{
 await page.goto(host+'/espace-local/')
 await page.evaluate(async()=>{const r=await navigator.serviceWorker.register('/espace-local/offline-worker.js',{scope:'/espace-local/'});await new Promise<void>((resolve,reject)=>{if(r.active)return resolve();const w=r.installing!;const check=()=>{if(w.state==='activated')resolve();if(w.state==='redundant')reject(Error('install failed'))};w.addEventListener('statechange',check);check()})})
 const before=await page.evaluate(async()=>({names:await caches.keys(),script:(await navigator.serviceWorker.getRegistration('/espace-local/'))?.active?.scriptURL}))
 updateWorker=true;bad=true
 await page.evaluate(async()=>{const r=(await navigator.serviceWorker.getRegistration('/espace-local/'))!;await r.update();const w=r.installing;if(w)await new Promise<void>(resolve=>{const check=()=>{if(w.state==='redundant')resolve()};w.addEventListener('statechange',check);check()})})
 expect(await page.evaluate(()=>caches.keys())).toEqual(before.names)
 expect(await page.evaluate(async()=>(await navigator.serviceWorker.getRegistration('/espace-local/'))?.active?.scriptURL)).toBe(before.script)
 const expected=await readFile(join(dist,'espace-local/index.html'),'utf8')
 for(const value of [200,404,500]){code=value;expect(await (await page.reload())!.text()).toBe(expected)}
 await context.setOffline(true);expect(await (await page.reload())!.text()).toBe(expected)
})

test('configuration effective visible dans le navigateur',async({page})=>{
 await page.goto(host+'/#tools')
 if(process.env.EXPECT_PORTAL!=='0'){
  await expect(page.getByRole('link',{name:'Ouvrir l’espace local'})).toBeVisible()
  await page.getByRole('link',{name:'Ouvrir l’espace local'}).click()
  await expect(page.getByRole('heading',{name:'Importer mes voyages'})).toBeVisible()
 } else await expect(page.getByRole('link',{name:'Ouvrir l’espace local'})).toHaveCount(0)
})

test('refuse un STATUS mal formé même au bon script',async({page})=>{
 invalidStatus=true
 await page.goto(host+'/#tools')
 await page.evaluate(async()=>{const r=await navigator.serviceWorker.register('/offline-worker.js',{scope:'/'});await new Promise<void>(resolve=>{if(r.active)return resolve();const w=r.installing!;const check=()=>{if(w.state==='activated')resolve()};w.addEventListener('statechange',check);check()})})
 await page.reload();await expect(page.getByText('Application non préparée',{exact:false})).toBeVisible()
})
