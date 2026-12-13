import { fileURLToPath } from 'node:url'
import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: '.', testMatch: ['proof.check.ts', 'planner.check.ts', 'transfer.check.ts', 'chapter.check.ts'], timeout: 30000, retries: 0,
  outputDir: '../../test-results/transactional-proof',
  use: { baseURL: 'http://127.0.0.1:16839', headless: true, launchOptions: { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || '/usr/bin/google-chrome' } },
  webServer: { cwd: fileURLToPath(new URL('../..', import.meta.url)), command: 'npx vite --host 127.0.0.1 --port 16839 --strictPort', url: 'http://127.0.0.1:16839/tests/transactional-proof/', reuseExistingServer: false, timeout: 30000 },
})
