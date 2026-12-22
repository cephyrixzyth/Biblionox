import { defineConfig } from 'vitest/config'

// Test files share one database per CI job, so they run one at a time.
// Tests stand in for feeds and sites with servers on this machine, which the address guard would refuse.
export default defineConfig({ test: { fileParallelism: false, testTimeout: 30_000, hookTimeout: 60_000, env: { ALLOW_PRIVATE_FETCH: 'on' } } })
