// Regenerate both private-format fixtures through the historical product UI.
// No existing browser profile, credential or personal data is read.
import { chromium, expect } from '@playwright/test'
import { unzipSync } from 'fflate'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { extname, isAbsolute, join, resolve, sep } from 'node:path'

const [root, output] = process.argv.slice(2)
assert(root && output && isAbsolute(root) && isAbsolute(output), 'Pass absolute legacy dist and output directory paths')
const revision = '23eb079b83d44342cd2bf71b0997048905383d4e'
assert.equal(JSON.parse(await readFile(join(root, 'deployment.json'), 'utf8')).commitSha, revision)
await mkdir(output, { recursive: true, mode: 0o700 })
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.png': 'image/png' }
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname
  const file = resolve(root, '.' + (path === '/' ? '/index.html' : path))
  if (!file.startsWith(resolve(root) + sep)) return response.writeHead(403).end()
  try {
    const bytes = await readFile(file)
    response.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }).end(bytes)
  } catch { response.writeHead(404).end() }
})
await new Promise((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${server.address().port}`
let browser
try {
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH, headless: true })
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  const page = await context.newPage()
  await page.goto(origin + '/#tools')
  const photo = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 48
    canvas.height = 36
    const brush = canvas.getContext('2d')
    brush.fillStyle = '#297986'
    brush.fillRect(0, 0, 48, 36)
    brush.fillStyle = '#ee8b52'
    brush.fillRect(4, 5, 21, 18)
    return canvas.toDataURL('image/jpeg', 0.9)
  })
  const chapter = id => ({ id, title: `Souvenir ${id}`, memories: 'Souvenir synthétique', tone: 'Aventure', story: 'Texte synthétique', media: [{ id: `photo-${id}`, name: `${id}.jpg`, src: photo }], coverId: `photo-${id}`, status: 'draft' })
  const trips = ['alpha', 'beta'].map((id, i) => ({ id, destination: id, departure: i ? '2027-05-12' : '2027-04-12', plan: { ideas: [{ id: `idea-${id}`, text: `idée ${id}` }], stops: [], notes: `notes ${id}` } }))
  const trip = { version: 1, drafts: [chapter('principal')] }
  const journals = { version: 1, journals: trips.map(item => ({ tripId: item.id, destination: item.destination, departure: item.departure, chapters: [chapter(item.id)] })) }
  const marker = 'SECRET-SYNTHETIQUE'
  const family = { version: 1, choices: {}, custom: [], checks: [], budget: 10000, expenses: [], dayNotes: {}, flights: { format: 'family-flights-v1', source: marker, outbound: 'A vers B', inbound: 'B vers A', baggage: 'Bagages', seats: 'Sièges', followUp: 'À vérifier', total: 123, paid: 123 } }
  await page.evaluate(({ trip, trips, journals, family }) => {
    localStorage.setItem('philippines-trip', JSON.stringify(trip))
    localStorage.setItem('un-soir-la-bas-upcoming-v1', JSON.stringify(trips))
    localStorage.setItem('un-soir-la-bas-journals-v1', JSON.stringify(journals))
    localStorage.setItem('unsoirlabas-family-planner-v1', JSON.stringify(family))
  }, { trip, trips, journals, family })
  await page.reload()
  async function download(button) {
    const [file] = await Promise.all([page.waitForEvent('download'), button.click()])
    return readFile(await file.path())
  }
  const zip = await download(page.getByRole('button', { name: 'Sauvegarder dans Drive' }))
  const files = unzipSync(zip)
  const json = name => JSON.parse(Buffer.from(files[name]).toString('utf8'))
  const manifest = json('manifest.json')
  const exportedJournals = json('personal-journals.json')
  assert.deepEqual(manifest.upcoming.trips, trips)
  assert.deepEqual(exportedJournals.journals.map(item => item.tripId).sort(), [...trips.map(item => item.id), 'legacy-philippines-journal'].sort())
  const photoBytes = Buffer.from(photo.slice(photo.indexOf(',') + 1), 'base64')
  for (const exported of [manifest.journal.drafts[0], ...exportedJournals.journals.map(item => item.chapters[0])]) {
    assert.equal(exported.story, 'Texte synthétique')
    assert.deepEqual(Buffer.from(files[exported.media[0].path]), photoBytes)
  }
  assert(Object.values(files).every(value => !Buffer.from(value).includes(marker)), 'Family-only marker must be absent from every ZIP member')
  await page.goto(origin + '/#philippines')
  const familyFile = await download(page.getByRole('button', { name: 'Exporter', exact: true }))
  expect(JSON.parse(familyFile).data.flights.source).toBe(marker)
  await Promise.all([
    writeFile(join(output, 'old-export.zip'), zip, { mode: 0o600, flag: 'wx' }),
    writeFile(join(output, 'old-family.json'), familyFile, { mode: 0o600, flag: 'wx' }),
  ])
  console.log(`Verified both synthetic UI exports from ${revision}: ${trips.length} trips, exact generated photo bytes, family-only marker excluded from ZIP.`)
} finally {
  try { await browser?.close() } finally { await new Promise(done => server.close(done)) }
}
