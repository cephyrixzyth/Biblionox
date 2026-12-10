import { defineConfig } from 'vitest/config'

// Large-library timings: `npm run perf -w @biblionox/server`. Not part of `npm test`.
export default defineConfig({ test: { include: ['perf/**/*.perf.ts'], fileParallelism: false, testTimeout: 600_000, hookTimeout: 1_800_000 } })
