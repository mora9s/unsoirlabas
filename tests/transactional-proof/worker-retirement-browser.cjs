const { createRequire } = require('node:module');
const { chromium, expect } = createRequire(process.env.APP_PACKAGE)('@playwright/test');
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const { join, extname } = require('node:path');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');

const builds = process.env.BUILDS;
const scenario = process.argv[2];
assert(builds && ['interleave', 'republish'].includes(scenario));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const log = (event, payload) => console.log(JSON.stringify({ event, ...payload }));
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.webm': 'video/webm' };

async function run(browser, scope) {
  const child = scope !== '/';
  const identity = child ? 'workspace' : 'legacy';
  const document = child ? `${scope}index.html` : '/';
  const documentFile = `${scope}index.html`;
  const worker = `${scope}offline-worker.js`;
  const versions = await Promise.all([1, 2, 3, 4, 5].map(async i => JSON.parse(await readFile(join(builds, String(i), scope, 'offline-version.json'))).version));
  assert.equal(new Set(versions).size, versions.length);
  const [a, , c, d, e] = versions;
  const metaName = a.slice(0, -16) + 'lineage-v1-' + identity;
  const barrierUrl = '/__test_retirement_barrier__';
  const verifyUrl = '/__test_retirement_observation__';
  let selected = 1;
  let barrier, observation, injected = 0;
  const requests = [];

  function instrument(bytes) {
    const source = bytes.toString();
    const original = '    if(self.registration.installing || self.registration.waiting)return;\n    if(await caches.delete(name)){';
    assert.equal(source.split(original).length, 2);
    if (scenario === 'interleave') {
      return Buffer.from(source.replace(original, `    if(name===${JSON.stringify(a)}) {\n      await fetch(${JSON.stringify(barrierUrl)});\n      await fetch(${JSON.stringify(verifyUrl)}+'?installing='+Boolean(self.registration.installing)+'&waiting='+Boolean(self.registration.waiting));\n    }\n${original}`));
    }
    const deleted = '    if(await caches.delete(name)){';
    return Buffer.from(source.replace(original, original.replace(deleted, `${deleted}\n      if(name===${JSON.stringify(a)}) {\n        await fetch(${JSON.stringify(verifyUrl)});\n        throw new DOMException('Synthetic interruption after the real CacheStorage delete', 'QuotaExceededError');\n      }`)));
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const generation = selected;
    try {
      if (url.pathname === barrierUrl) {
        assert.equal(barrier, undefined);
        barrier = res;
        log('activation-held-before-delete', { scope });
        return;
      }
      if (url.pathname === verifyUrl) {
        injected++;
        observation = Object.fromEntries(url.searchParams);
        log('instrumentation-observed', { scope, injected, observation });
        res.writeHead(204).end();
        return;
      }
      const file = url.pathname === scope ? documentFile : url.pathname === '/' ? '/index.html' : url.pathname;
      const base = await readFile(join(builds, String(generation), file));
      const body = file === worker && generation === 3 ? instrument(base) : base;
      requests.push({ file, generation });
      if (file === worker) log('worker-served', { scope, generation, originalSha: hash(base), servedSha: hash(body) });
      res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
    } catch (error) {
      if (extname(url.pathname) !== '.map') log('http-read-failure', { scope, path: url.pathname, code: error.code || error.message });
      res.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const context = await browser.newContext();
  const observer = await context.newPage();
  const cdp = await context.newCDPSession(observer);
  const workerVersions = new Map();
  cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
    for (const v of versions) if (v.scriptURL === origin + worker) workerVersions.set(v.versionId, v.status);
  });
  await cdp.send('ServiceWorker.enable');
  const poll = (fn, message) => expect.poll(fn, { timeout: 14000, intervals: [50, 100, 250], message });

  async function status(page) {
    return page.evaluate(async scope => {
      const r = await navigator.serviceWorker.getRegistration(scope);
      const query = w => !w ? null : new Promise(resolve => {
        const channel = new MessageChannel();
        const finish = value => { clearTimeout(timer); channel.port1.close(); resolve(value); };
        const timer = setTimeout(() => finish(null), 1000);
        channel.port1.onmessage = event => finish(event.data);
        w.postMessage('STATUS', [channel.port2]);
      });
      return { active: r?.active?.state === 'activated' ? await query(r.active) : null, waiting: await query(r?.waiting) };
    }, scope);
  }

  async function open(version, offline = false) {
    const page = await context.newPage();
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const response = await page.goto(origin + scope, { waitUntil: 'domcontentloaded' });
    assert.equal(response.status(), 200);
    if (offline) {
      assert(response.fromServiceWorker());
      assert.equal(hash(await response.body()), hash(await readFile(join(builds, String(version), documentFile))));
    }
    return page;
  }

  async function registered(page, version) {
    await poll(() => status(page), `active exact build ${version} ${scope}`).toMatchObject({ active: { version: versions[version - 1], ready: true } });
    await poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL), 'controlled by exact script').toBe(origin + worker);
  }

  async function advance(page, from, to, reopen = true) {
    selected = to;
    await cdp.send('ServiceWorker.updateRegistration', { scopeURL: origin + scope });
    await poll(() => status(page), `waiting for build ${to} ${scope}`).toMatchObject({ active: { version: versions[from - 1], ready: true }, waiting: { version: versions[to - 1], ready: true } });
    const ids = [...workerVersions].filter(([, state]) => state === 'installed').map(([id]) => id);
    assert.equal(ids.length, 1);
    await page.close();
    if (!reopen) return ids[0];
    await poll(() => workerVersions.get(ids[0]), 'natural activation after last tab closes').toBe('activated');
    page = await open(to);
    await registered(page, to);
    return page;
  }

  function inspect(page) {
    return page.evaluate(async ({ a, scope, metaName, document }) => {
      const names = await caches.keys();
      const read = async (cache, key) => cache ? (await (await cache.match(key))?.json()) ?? null : null;
      const meta = names.includes(metaName) ? await caches.open(metaName) : null;
      const aCache = names.includes(a) ? await caches.open(a) : null;
      const data = await read(aCache, scope + '__offline_receipt__');
      const bytes = aCache && await (await aCache.match(document))?.arrayBuffer();
      const digest = bytes && [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('');
      const sentinel = await (await caches.open('unsoirlabas-offline-unmanaged-browser-fixture')).match('/sentinel');
      return { names, proof: await read(meta, scope + '__offline_activation__/' + a), ledger: await read(meta, scope + '__offline_lineage__'), receipt: data, digest, sentinel: await sentinel?.text() };
    }, { a, scope, metaName, document });
  }

  try {
    let page = await open(1);
    await page.evaluate(async ({ scope, worker }) => { await navigator.serviceWorker.register(worker, { scope, updateViaCache: 'none' }); }, { scope, worker });
    await registered(page, 1);
    await page.evaluate(async () => {
      await (await caches.open('unsoirlabas-offline-unmanaged-browser-fixture')).put('/sentinel', new Response('unmanaged-preserved'));
      localStorage.setItem('test-offline-only', 'local-synthetic');
    });
    const p1 = await inspect(page);
    assert(p1.receipt.publication && p1.proof.publication === p1.receipt.publication);
    assert.equal(p1.digest, hash(await readFile(join(builds, '1', documentFile))));
    page = await advance(page, 1, 2);
    const aReadsBefore = requests.filter(r => r.generation === 1 && r.file === documentFile).length;

    if (scenario === 'interleave') {
      const cId = await advance(page, 2, 3, false);
      await poll(() => Boolean(barrier), 'C activation has published retirement and reached delete barrier').toBe(true);
      const previousIds = new Set(workerVersions.keys());
      selected = 1;
      await cdp.send('ServiceWorker.updateRegistration', { scopeURL: origin + scope });
      const newWorkers = () => [...workerVersions].filter(([id]) => !previousIds.has(id));
      await poll(() => newWorkers().map(([, state]) => state), 'rollback installs while C still holds the GC lock').toContain('installing');
      assert.equal(workerVersions.get(cId), 'activating');
      assert.equal(injected, 0);
      barrier.writeHead(204).end();
      await poll(() => observation, 'worker pre-delete check observed competing install').toEqual({ installing: 'true', waiting: 'false' });
      await poll(() => newWorkers().map(([, state]) => state), 'rollback activation').toContain('activated');
      assert.equal(requests.filter(r => r.generation === 1 && r.file === documentFile).length, aReadsBefore, 'rollback must reuse cache without any document refetch');
      await context.setOffline(true);
      page = await open(1, true);
      await registered(page, 1);
      const after = await inspect(page);
      assert.equal(after.receipt.publication, p1.receipt.publication);
      assert.equal(after.proof.publication, p1.receipt.publication);
      assert.equal(after.proof.retired, undefined);
      assert.equal(after.ledger.current, a);
      assert.equal(after.ledger.previous, c);
      assert.equal(after.digest, p1.digest);
      assert.equal(after.sentinel, 'unmanaged-preserved');
      assert.equal(await page.evaluate(() => localStorage.getItem('test-offline-only')), 'local-synthetic');
      log('PASS', { scope, scenario, versions, overlapObserved: true, unchangedPublication: after.receipt.publication, documentSha: after.digest });
    } else {
      page = await advance(page, 2, 3);
      const interrupted = await inspect(page);
      assert.equal(injected, 1);
      assert.equal(interrupted.names.includes(a), false);
      assert.deepEqual(interrupted.ledger.retiring, { name: a, publication: p1.receipt.publication });
      assert.equal(interrupted.proof.retired, true);
      log('exact-p1-retired-then-interrupted', { scope, publication: interrupted.proof.publication, current: interrupted.ledger.current, previous: interrupted.ledger.previous });
      page = await advance(page, 3, 1);
      const republished = await inspect(page);
      assert.equal(republished.receipt.name, a);
      assert.notEqual(republished.receipt.publication, p1.receipt.publication);
      assert.equal(republished.digest, p1.digest);
      const aId = [...workerVersions].find(([, value]) => value === 'activated')[0];
      await page.close();
      await context.setOffline(true);
      page = await open(1, true);
      await registered(page, 1);
      assert.equal(workerVersions.get(aId), 'activated');
      assert.equal(await page.evaluate(() => localStorage.getItem('test-offline-only')), 'local-synthetic');
      await context.setOffline(false);
      page = await advance(page, 1, 4);
      const preceding = await inspect(page);
      page = await advance(page, 4, 5);
      const end = await inspect(page);
      assert.equal(end.sentinel, 'unmanaged-preserved');
      const retained = versions.filter(v => end.names.includes(v));
      log('republication-readback', { scope, p1: p1.receipt.publication, p2: republished.receipt.publication, proofAfterRollback: republished.proof, retirementAfterRollback: republished.ledger.retiring ?? null, priorAtD: preceding.ledger.previous, retained, endLedger: end.ledger });
      assert.equal(republished.ledger.retiring, undefined, 'P1 intent must be resolved, not carried into later activations');
      assert.equal(republished.ledger.current, a);
      assert.equal(republished.proof.publication, republished.receipt.publication);
      assert.equal(republished.proof.retired, undefined);
      assert.equal(preceding.ledger.previous, a);
      assert.equal(preceding.receipt.publication, republished.receipt.publication);
      assert.equal(preceding.proof.publication, republished.receipt.publication);
      assert.deepEqual(retained, [d, e]);
      assert.deepEqual(end.ledger.managed, [d, e]);
      log('PASS', { scope, scenario, versions, republished: republished.receipt.publication, documentSha: republished.digest, retained });
    }
  } finally {
    if (barrier && !barrier.writableEnded) barrier.writeHead(204).end();
    await context.close();
    await new Promise(resolve => server.close(resolve));
  }
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH, headless: true });
  try {
    for (const scope of ['/', '/espace-local/']) {
      try { await run(browser, scope); }
      catch (error) { log('FAIL', { scope, scenario, error: error.stack }); process.exitCode = 1; }
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
