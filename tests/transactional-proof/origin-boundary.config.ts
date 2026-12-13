import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.', testMatch: 'origin-boundary.check.ts', workers: 1, retries: 0, timeout: 90_000,
  use: { baseURL: 'http://127.0.0.1:18940', launchOptions: { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH }, trace: 'retain-on-failure' },
})
