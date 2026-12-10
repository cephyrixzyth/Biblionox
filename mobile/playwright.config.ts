import { defineConfig, devices } from '@playwright/test'

// The reader page runs in Android's WebView (Chromium) and iOS's WKWebView (WebKit),
// so its tests run on both engines at phone sizes.
const executablePath = process.env.PW_CHROMIUM_PATH

export default defineConfig({
  testDir: 'e2e-reader',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: { trace: 'off' },
  projects: [
    { name: 'chromium', use: { ...devices['Pixel 7'], launchOptions: executablePath ? { executablePath } : {} } },
    { name: 'webkit', use: { ...devices['iPhone 15'] } }
  ]
})
