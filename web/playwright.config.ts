import { defineConfig, devices } from '@playwright/test'

const port = Number(process.env.E2E_PORT ?? 4319)
// Locally a preinstalled Chromium can be used instead of a downloaded one.
const executablePath = process.env.PW_CHROMIUM_PATH

export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: { baseURL: `http://localhost:${port}`, trace: 'off' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: executablePath ? { executablePath } : {} } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } }
  ],
  webServer: {
    command: 'node e2e/serve.mjs',
    // Store import is on so its pages can be tried; nothing in the tests reaches a real store.
    env: { PORT: String(port), STORE_IMPORT: 'on' },
    url: `http://localhost:${port}/healthz`,
    reuseExistingServer: false,
    timeout: 60_000
  }
})
