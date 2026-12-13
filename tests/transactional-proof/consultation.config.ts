import { defineConfig } from '@playwright/test'
import { isAbsolute } from 'node:path'

const dist = process.env.WORKSPACE_DIST
const normal = process.env.NORMAL_WORKSPACE_DIST
if (!dist || !normal || !isAbsolute(dist) || !isAbsolute(normal)) throw new Error('Public and local builds required')
const url = (port: number) => `http://127.0.0.1:${port}`
const preview = (path: string, port: number) => ({
  command: `node node_modules/vite/bin/vite.js preview --outDir ${JSON.stringify(path)} --host 127.0.0.1 --port ${port} --strictPort`,
  url: url(port), cwd: process.cwd(), reuseExistingServer: false,
})
export default defineConfig({
  testDir: '..', workers: 1, retries: 0, timeout: 30_000,
  use: { launchOptions: { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH }, trace: 'retain-on-failure' },
  projects: [
    { name: 'consultation', testMatch: [
      'legacy-consultation-boundary.check.ts', 'legacy-consultation-chapter-ui.check.ts',
      'legacy-consultation-media.check.ts', 'consultation-zip.check.ts', 'consultation-ui-23a3.check.ts',
    ], use: { baseURL: url(19837) } },
    { name: 'legacy-write-failure', testMatch: 'legacy-consultation-chapter-dev.check.ts', use: { baseURL: url(19844) } },
    { name: 'local-editing', testMatch: 'consultation-editable-23a3.check.ts', use: { baseURL: url(19838) } },
  ],
  webServer: [preview(dist, 19837), preview(normal, 19838), {
    command: 'VERCEL=1 npm run dev -- --host 127.0.0.1 --port 19844 --strictPort',
    url: url(19844), cwd: process.cwd(), reuseExistingServer: false,
  }],
})
