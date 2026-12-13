/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { unzipSync, zipSync } from 'fflate'

const fixtureDir = process.env.LEGACY_TRANSFER_FIXTURES
const entry = '/tests/transactional-proof/planner.html'
const zipName = 'old-export.zip'
const familyName = 'old-family.json'

function files() {
  if (!fixtureDir) throw new Error('Set LEGACY_TRANSFER_FIXTURES to the pinned synthetic exports of the old UI')
  const archive = readFileSync(join(fixtureDir, zipName))
  const family = readFileSync(join(fixtureDir, familyName)).toString('utf8')
  return { archive, family }
}

async function stage(page: Page, archive: Buffer, family: string, publish = false, abort = false) {
  return page.evaluate(async ({ bytes, family, zipName, familyName, publish, abort }) => {
    const transferPath = '/src/transactional-transfer.ts'
    const { prepareLegacyTransfer } = await import(/* @vite-ignore */ transferPath)
    const oldZip = new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], zipName)
    const oldFamily = new File([family], familyName)
    const store = (window as any).plannerProof
    const document = await prepareLegacyTransfer(oldZip, oldFamily)
    if (publish) await store.publishTransfer(document, abort ? (_: unknown, tx: IDBTransaction) => tx.abort() : undefined)
    return { chapters: document.trip.drafts.length, trips: document.trips.length, media: document.media.size }
  }, { bytes: archive.toString('base64'), family, zipName, familyName, publish, abort })
}

async function open(page: Page) {
  await page.goto(entry)
  await page.waitForFunction(() => !!(window as any).plannerProof)
}

async function read(page: Page) {
  return page.evaluate(async () => {
    const record = await (window as any).plannerProof.read()
    const drafts = [record.trip.drafts, ...record.journals.journals.map((j: any) => j.chapters)].flat()
    const pictures = []
    for (const draft of drafts) for (const item of draft.media) {
      const blob = record.media.get(item.storageRef) as Blob
      const src = URL.createObjectURL(blob)
      try {
        const image = new Image()
        image.src = src
        await image.decode()
        const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
        pictures.push({ chapter: draft.id, id: item.id, name: item.name, size: blob.size, width: image.naturalWidth, hash: Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('') })
      } finally { URL.revokeObjectURL(src) }
    }
    return { titles: drafts.map(d => d.title), trips: record.trips, family: record.family, pictures, mapSize: record.media.size }
  })
}

test('exports réels de la version historique : relire, publier, rouvrir et refuser le rejeu', async ({ page, context }) => {
  const { archive, family } = files()
  const zip = unzipSync(archive)
  const manifest = JSON.parse(Buffer.from(zip['manifest.json']).toString())
  const personal = JSON.parse(Buffer.from(zip['personal-journals.json']).toString())
  const expectedChapters = [...manifest.journal.drafts, ...personal.journals.flatMap((j: any) => j.chapters)]
  await open(page)
  expect(await stage(page, archive, family)).toEqual({ chapters: 1, trips: 2, media: 1 })
  await expect(page.evaluate(() => (window as any).plannerProof.read())).rejects.toThrow(/Missing/)
  await stage(page, archive, family, true)
  const fresh = await context.newPage()
  await page.close()
  await open(fresh)
  const saved = await read(fresh)
  expect(saved.titles).toEqual(expectedChapters.map(chapter => chapter.title))
  expect(saved.trips).toEqual(manifest.upcoming.trips)
  expect(saved.family).toEqual(JSON.parse(family).data)
  expect(saved.mapSize).toBe(1)
  expect(saved.pictures).toEqual(expectedChapters.flatMap(chapter => chapter.media.map((item: any) => ({
    chapter: chapter.id, id: item.id, name: item.name, size: item.bytes, hash: item.sha256, width: expect.any(Number),
  }))))
  expect(saved.pictures.every(photo => photo.width > 0)).toBeTruthy()
  await expect(stage(fresh, archive, family, true)).rejects.toThrow(/déjà/)
  expect(await read(fresh)).toEqual(saved)
})

test('archive partielle, JSON invalide et import interrompu ne publient rien', async ({ page }) => {
  const { archive, family } = files()
  const incomplete = unzipSync(archive)
  delete incomplete['personal-journals.json']
  await open(page)
  await expect(stage(page, Buffer.from(zipSync(incomplete)), family, true)).rejects.toThrow(/archive|carnets/)
  await expect(stage(page, archive, '{"format":"unsoirlabas-family","data":{}}', true)).rejects.toThrow(/préparation familiale/)
  await expect(stage(page, archive, family, true, true)).rejects.toThrow(/abort/i)
  await expect(page.evaluate(() => (window as any).plannerProof.read())).rejects.toThrow(/Missing/)
  await stage(page, archive, family, true)
  expect((await read(page)).pictures).toHaveLength(4)
})

test('la sauvegarde IDB restitue les octets portables sans exporter le vol dans le ZIP', async ({ page, browser, baseURL }) => {
  const source = files()
  await open(page)
  await stage(page, source.archive, source.family, true)
  const expected = await read(page)
  const output = await page.evaluate(async () => {
    const transferPath = '/src/transactional-transfer.ts'
    const { backupTransactionalDocument } = await import(/* @vite-ignore */ transferPath)
    const store = (window as any).plannerProof
    const document = await store.read()
    const backup = await backupTransactionalDocument(document)
    const bytes = new Uint8Array(await backup.archive.arrayBuffer())
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return { archive: btoa(binary), family: backup.familyJson }
  })
  const buffer = Buffer.from(output.archive, 'base64')
  expect(Object.values(unzipSync(buffer)).every(entry => !Buffer.from(entry).includes('SECRET-SYNTHETIQUE'))).toBeTruthy()
  expect(JSON.parse(output.family).data).toEqual(expected.family)
  const receiver = await browser.newContext({ baseURL })
  try {
    const fresh = await receiver.newPage()
    await open(fresh)
    await stage(fresh, buffer, output.family, true)
    expect(await read(fresh)).toEqual(expected)
  } finally { await receiver.close() }
})