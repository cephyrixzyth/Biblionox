import { defineConfig } from 'vitest/config'

// Test files share one database per CI job, so they run one at a time.
export default defineConfig({ test: { fileParallelism: false, testTimeout: 30_000, hookTimeout: 60_000 } })
