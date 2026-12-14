/// <reference types="vitest/jsdom" />

// Use the test window's storage when the Node runtime also defines localStorage.
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  writable: true,
  value: jsdom.window.localStorage
})
