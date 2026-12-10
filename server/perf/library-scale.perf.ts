// Times the busiest read paths on a generated 50,000-book library.
// PERF_WORKS changes the size; PERF_REPORT writes the timings as JSON.
import { writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Sequelize } from 'sequelize'
import { createApp } from '../src/app.js'
import { refreshPlannerStats } from '../src/db/stats.js'
import { createDevice } from '../src/sync/devices.js'
import { freshDatabase, userWithToken } from '../test/helpers.js'
import { seedLibrary, seedProgress, type Scale } from './seed.js'

const WORKS = Number(process.env.PERF_WORKS ?? 50_000)
const RUNS = 5
// Median budgets: pages people wait on, feeds a reading device waits on, and admin reports.
const PAGE = 500
const DEVICE = 1000
const ADMIN = 10_000

let sequelize: Sequelize
let server: Server
let base = ''
let scale: Scale
let auth: Record<string, string>
let opds = ''
let kobo = ''
const results: { name: string; medianMs: number; maxMs: number; budgetMs: number }[] = []

beforeAll(async () => {
  sequelize = await freshDatabase()
  const started = Date.now()
  scale = await seedLibrary(sequelize, { works: WORKS })
  const user = await userWithToken('perf-reader')
  auth = user.auth
  await seedProgress(sequelize, user.id, [...scale.audioHoldingIds, ...scale.ebookHoldingIds])
  opds = (await createDevice(user.id, 'opds', 'Perf reader')).token
  kobo = (await createDevice(user.id, 'kobo', 'Perf Kobo')).token
  // Imports end with this, and the server repeats it daily (see db/stats.ts).
  await refreshPlannerStats(sequelize)
  console.log(`Seeded ${JSON.stringify(scale.counts)} on ${sequelize.getDialect()} in ${((Date.now() - started) / 1000).toFixed(0)} s`)
  server = createApp(sequelize).listen(0)
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  server?.close()
  if (process.env.PERF_REPORT) writeFileSync(process.env.PERF_REPORT, JSON.stringify({ dialect: sequelize.getDialect(), works: WORKS, results }, null, 2))
  console.table(results)
  await sequelize?.close()
})

async function time(name: string, budgetMs: number, url: () => string, headers: () => Record<string, string> = () => auth) {
  const samples: number[] = []
  // One warm-up request, then the measured ones.
  for (let i = 0; i <= RUNS; i++) {
    const t = performance.now()
    const res = await fetch(base + url(), { headers: headers() })
    await res.arrayBuffer()
    expect(res.status, `${name}: ${url()}`).toBeLessThan(300)
    if (i) samples.push(performance.now() - t)
  }
  samples.sort((a, b) => a - b)
  const medianMs = Math.round(samples[Math.floor(samples.length / 2)])
  results.push({ name, medianMs, maxMs: Math.round(samples.at(-1)!), budgetMs })
  expect(medianMs, `${name} took ${medianMs} ms (budget ${budgetMs} ms)`).toBeLessThanOrEqual(budgetMs)
}

const lastPage = () => Math.max(0, WORKS - 60)
const someWork = () => scale.workIds[Math.floor(scale.workIds.length / 2)]

describe(`library with ${WORKS} books`, () => {
  it('first library page', () => time('library, first page', PAGE, () => '/api/v2/works?limit=60'))
  it('last library page', () => time('library, last page', PAGE, () => `/api/v2/works?limit=60&offset=${lastPage()}`))
  it('recently added', () => time('library, recently added', PAGE, () => '/api/v2/works?limit=60&sort=added'))
  it('one library', () => time('library, audiobooks only', PAGE, () => `/api/v2/works?limit=60&libraryId=${scale.libraries.audio}`))
  it('search', () => time('search for a title word', PAGE, () => '/api/v2/works?limit=60&q=lantern'))
  it('book page', () => time('book page', PAGE, () => `/api/v2/works/${someWork()}`))
  it('continue', () => time('home, continue', PAGE, () => '/api/v2/continue'))
  it('legacy app library', () => time('legacy app, library page 100', DEVICE, () => `/api/libraries/${scale.libraries.audio}/items?limit=50&page=100`))
  it('opds library', () => time('OPDS, library feed page 50', DEVICE, () => `/opds/t/${opds}/v1.2/library/${scale.libraries.books}?page=50`))
  it('opds search', () => time('OPDS, search', DEVICE, () => `/opds/t/${opds}/v1.2/search?q=harbor`))
  it('kobo book', () => time('Kobo, one book\'s details', DEVICE, () => `/kobo/${kobo}/v1/library/${scale.ebookHoldingIds[100]}/metadata`))
  it('kobo sync', () => time('Kobo, library sync (one batch)', 2 * DEVICE, () => `/kobo/${kobo}/v1/library/sync`))
  it('health', () => time('Health report (admin)', ADMIN, () => '/api/v2/health'))
})
