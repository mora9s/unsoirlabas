/// <reference types="node" />
import { defineConfig } from '@playwright/test'

const host = '127.0.0.1'
const urls = [16842, 16843, 16844, 16845].map(port => `http://${host}:${port}`)
const dist = process.env.WORKSPACE_DIST
const legacyDist = process.env.LEGACY_WORKSPACE_DIST
const normalDist = process.env.NORMAL_WORKSPACE_DIST
if (!dist || !legacyDist || !normalDist) throw new Error('Set WORKSPACE_DIST, LEGACY_WORKSPACE_DIST and NORMAL_WORKSPACE_DIST to the actual built outputs')
const outputs = [dist, dist, legacyDist, normalDist]

export default defineConfig({
  testDir: '.', testMatch: 'workspace.check.ts', workers: 1, retries: 0, timeout: 90_000,
  use: {
    baseURL: urls[0],
    launchOptions: { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH },
    trace: 'retain-on-failure',
  },
  webServer: urls.map((url, i) => ({
    command: `node node_modules/vite/bin/vite.js preview --outDir ${JSON.stringify(outputs[i])} --host ${host} --port ${new URL(url).port} --strictPort`,
    cwd: process.cwd(), url, reuseExistingServer: false,
  })),
})
