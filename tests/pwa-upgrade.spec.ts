/// <reference types="node" />
import { expect, test } from '@playwright/test'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'

const download = /^(Télécharger pour le hors connexion|Actualiser la copie hors connexion)$/

test('un onglet ouvert charge son ancien module pendant la mise à jour, puis le module précédent reste disponible', async ({ browser }) => {
  const root = join(process.cwd(), 'dist')
  const original = await readFile(join(root, 'offline-worker.js'), 'utf8')
  const activeVersion = JSON.parse(await readFile(join(root, 'offline-version.json'), 'utf8')).version as string
  const sourcePath = original.match(/\/assets\/route-geography-[^"/]+\.js/)?.[0]
  if (!sourcePath) throw new Error('module de géographie absent du précache produit')
  const moduleBytes = await readFile(join(root, sourcePath))
  const moduleHash = createHash('sha256').update(moduleBytes).digest('hex')
  const oldPath = `/assets/route-geography-prev${moduleHash.slice(0, 12)}.js`
  const oldVersion = `unsoirlabas-offline-${createHash('sha256').update(original).update(oldPath).digest('hex').slice(0, 16)}`
  const thirdVersion = `unsoirlabas-offline-${createHash('sha256').update(original).update('test-third-generation').digest('hex').slice(0, 16)}`
  const unknownCache = 'unsoirlabas-offline-abcdef0123456789'
  expect(oldVersion).not.toBe(activeVersion)
  expect(new Set([oldVersion, activeVersion, thirdVersion, unknownCache]).size).toBe(4)
  const previousWorker = original.replace(activeVersion, oldVersion).replace('const FILES=[', `const FILES=[${JSON.stringify(oldPath)},`)
  expect(previousWorker).toContain(oldPath)
  const types: Record<string, string> = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.json':'application/json', '.svg':'image/svg+xml', '.png':'image/png', '.jpg':'image/jpeg', '.webm':'video/webm', '.webmanifest':'application/manifest+json' }
  let selectedVersion = oldVersion
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    const path = url.pathname
    const send = (bytes: Buffer | string, type: string) => res.writeHead(200, {'Content-Type':type, 'Cache-Control':'no-store'}).end(bytes)
    if (path === '/offline-worker.js') return send(selectedVersion === oldVersion ? previousWorker : original.replace(activeVersion, selectedVersion), types['.js'])
    if (path === '/offline-version.json') return send(JSON.stringify({ version: selectedVersion }), types['.json'])
    if (path === oldPath) return selectedVersion === oldVersion && !url.search ? send(moduleBytes, types['.js']) : res.writeHead(404).end()
    try { return send(await readFile(join(root, path==='/'?'/index.html':path)), types[extname(path)] || (path==='/'?types['.html']:'application/octet-stream')) }
    catch { return res.writeHead(404).end() }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('server address')
  const context = await browser.newContext({baseURL:`http://127.0.0.1:${address.port}`})
  try {
    let page = await context.newPage()
    await page.goto('/#tools')
    await page.getByRole('button',{name:download}).click()
    await expect(page.getByRole('status')).toContainText('Application disponible hors connexion',{timeout:30000})
    await expect.poll(()=>page.evaluate(()=>!!navigator.serviceWorker.controller)).toBe(true)
    await page.evaluate(async ({version, unknownCache})=>{
      if(!(await caches.keys()).includes(version))throw new Error('première copie absente')
      const previous=await caches.open(version)
      await previous.put('/api/private-previous1.js',new Response('test-only private marker'))
      await previous.put('/assets/notversioned.js',new Response('test-only unversioned marker'))
      await (await caches.open(unknownCache)).put('/sentinel',new Response('untouched'))
    },{version:oldVersion, unknownCache})
    selectedVersion = activeVersion
    await page.getByRole('button',{name:'Actualiser la copie hors connexion'}).click()
    await expect(page.getByRole('status')).toContainText('Mise à jour prête.',{timeout:30000})
    const workerStatus = (which: 'active' | 'waiting') => page.evaluate(async which=>{
      const registration=await navigator.serviceWorker.getRegistration('/')
      const worker=registration?.[which]
      if(worker?.state!==(which==='active'?'activated':'installed'))return null
      return new Promise(resolve=>{
        const channel=new MessageChannel()
        const timer=setTimeout(()=>{channel.port1.close();resolve(null)},1500)
        channel.port1.onmessage=e=>{clearTimeout(timer);channel.port1.close();resolve(e.data)}
        worker.postMessage('STATUS',[channel.port2])
      })
    },which)
    const readOfflineModule = () => page.evaluate(async path => {
      const module = await import(/* @vite-ignore */ path)
      const bytes = await (await fetch(path)).arrayBuffer()
      const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)), x=>x.toString(16).padStart(2,'0')).join('')
      const blocked = async (url: string) => { try { await fetch(url); return false } catch { return true } }
      return { exports: Object.keys(module).length, sha, queryBlocked: await blocked(path + '?other=1'), apiBlocked: await blocked('/api/private-previous1.js'), unversionedBlocked: await blocked('/assets/notversioned.js') }
    },oldPath)
    const expectOfflineModule = async (fromPreviousCache: boolean) => {
      const result=await readOfflineModule()
      expect(result.exports).toBeGreaterThan(0)
      expect(result).toMatchObject({sha:moduleHash,apiBlocked:true,unversionedBlocked:true})
      // The active FILES cache uses paths; the previous-cache fallback must match the exact URL.
      if (fromPreviousCache) expect(result.queryBlocked).toBe(true)
    }
    await expect.poll(() => workerStatus('active')).toMatchObject({ready:true,version:oldVersion})
    await expect.poll(() => workerStatus('waiting')).toMatchObject({ready:true,version:activeVersion})
    await context.setOffline(true)
    await expectOfflineModule(false)
    await expect.poll(() => workerStatus('active')).toMatchObject({ready:true,version:oldVersion})
    await context.setOffline(false)
    await page.close()
    page = await context.newPage()
    await page.goto('/#tools')
    await expect.poll(() => workerStatus('active')).toMatchObject({ready:true,version:activeVersion})
    await context.setOffline(true)
    await expectOfflineModule(true)
    await context.setOffline(false)
    selectedVersion = thirdVersion
    await page.getByRole('button',{name:'Actualiser la copie hors connexion'}).click()
    await expect(page.getByRole('status')).toContainText('Mise à jour prête.',{timeout:30000})
    await page.close()
    page = await context.newPage()
    await page.goto('/#tools')
    await expect.poll(() => workerStatus('active')).toMatchObject({ready:true,version:thirdVersion})
    await expect.poll(() => page.evaluate(async () => (await caches.keys()).filter(name => /^unsoirlabas-offline-[a-f0-9]{16}$/.test(name)).sort()))
      .toEqual([activeVersion, thirdVersion, unknownCache].sort())
    expect(await page.evaluate(async name => await (await (await caches.open(name)).match('/sentinel'))?.text(), unknownCache)).toBe('untouched')
  } finally {
    await context.close()
    await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))
  }
})

test('une installation de mise à jour échouée conserve la copie précédente sans annoncer son succès', async ({ browser }) => {
  const root = join(process.cwd(), 'dist')
  const original = await readFile(join(root, 'offline-worker.js'), 'utf8')
  const currentVersion = JSON.parse(await readFile(join(root, 'offline-version.json'), 'utf8')).version as string
  const nextVersion = currentVersion === 'unsoirlabas-offline-0000000000000000' ? 'unsoirlabas-offline-1111111111111111' : 'unsoirlabas-offline-0000000000000000'
  const broken = original.replace(currentVersion, nextVersion).replace('const FILES=[', 'const FILES=["/missing-upgrade-fixture.js",')
  let upgrading = false, serveBroken = true, missingRequests = 0
  const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.jpg': 'image/jpeg', '.webm': 'video/webm', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }
  const server = createServer(async (req, res) => {
    const path = new URL(req.url!, 'http://localhost').pathname
    if (path === '/missing-upgrade-fixture.js') { missingRequests++; res.writeHead(404).end(); return }
    if (upgrading && path === '/offline-worker.js') { res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }).end(serveBroken ? broken : original); return }
    if (upgrading && path === '/offline-version.json') { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ version: nextVersion })); return }
    if (path.includes('..')) { res.writeHead(404).end(); return }
    try { const file = path === '/' ? '/index.html' : path; const data = await readFile(join(root, file)); res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(data) }
    catch { res.writeHead(404).end() }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('server address')
  const context = await browser.newContext({ baseURL: `http://127.0.0.1:${address.port}` })
  try {
    const page = await context.newPage()
    await page.goto('/#tools')
    await page.getByRole('button', { name: download }).click()
    await expect(page.getByRole('status')).toContainText('Application disponible hors connexion', { timeout: 30000 })
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    upgrading = true
    await page.getByRole('button', { name: 'Actualiser la copie hors connexion' }).click()
    await expect(page.getByRole('status')).toContainText('Actualisation incomplète', { timeout: 30000 })
    await expect(page.getByRole('status')).toContainText('copie précédente reste disponible')
    expect(missingRequests).toBeGreaterThan(0)
    expect(await page.evaluate(() => caches.keys())).toContain(currentVersion)
    expect(await page.evaluate(() => caches.keys())).not.toContain(nextVersion)
    // The installing worker can already be gone when update() returns. A stale
    // ready STATUS must still not be mistaken for the advertised new version.
    await expect.poll(() => page.evaluate(async () => !(await navigator.serviceWorker.getRegistration('/'))?.installing)).toBe(true)
    serveBroken = false
    await page.getByRole('button', { name: 'Actualiser la copie hors connexion' }).click()
    await expect(page.getByRole('status')).toContainText('Actualisation incomplète', { timeout: 30000 })
    await expect(page.getByRole('button', { name: 'Actualiser la copie hors connexion' })).toBeEnabled()
    await expect(page.getByRole('complementary', { name: 'Disponibilité hors connexion' })).toContainText('Application téléchargée')
    await context.setOffline(true)
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Pages personnelles' })).toBeVisible()
  } finally {
    await context.close()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})
