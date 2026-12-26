// Times the busiest read paths on a generated 50,000-book library.
// PERF_WORKS changes the size; PERF_REPORT writes the timings as JSON.
import { writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Sequelize } from 'sequelize'
import { createApp } from '../src/app.js'
import { forgetManagerCatalogues } from '../src/outside/book-manager.js'
import { forgetComicIndexes } from '../src/outside/comic-server.js'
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

async function time(name: string, budgetMs: number, url: () => string, headers: () => Record<string, string> = () => auth, before?: () => void) {
  const samples: number[] = []
  // One warm-up request, then the measured ones.
  for (let i = 0; i <= RUNS; i++) {
    before?.()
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
  it('similar books', () => time('book page, more like this', PAGE, () => `/api/v2/works/${someWork()}/similar`))
  it('continue', () => time('home, continue', PAGE, () => '/api/v2/continue'))
  it('legacy app library', () => time('legacy app, library page 100', DEVICE, () => `/api/libraries/${scale.libraries.audio}/items?limit=50&page=100`))
  it('opds library', () => time('OPDS, library feed page 50', DEVICE, () => `/opds/t/${opds}/v1.2/library/${scale.libraries.books}?page=50`))
  it('opds search', () => time('OPDS, search', DEVICE, () => `/opds/t/${opds}/v1.2/search?q=harbor`))
  it('kobo book', () => time('Kobo, one book\'s details', DEVICE, () => `/kobo/${kobo}/v1/library/${scale.ebookHoldingIds[100]}/metadata`))
  it('kobo sync', () => time('Kobo, library sync (one batch)', 2 * DEVICE, () => `/kobo/${kobo}/v1/library/sync`))
  it('kobo whole library', async () => {
    // A new Kobo takes the whole library, batch after batch; the last batches must cost what the first did.
    const second = (await createDevice((await userWithToken('perf-kobo-owner')).id, 'kobo', 'Perf Kobo 2', { storeProxy: false })).token
    let token = ''
    let books = 0
    const times: number[] = []
    for (let i = 0; i < WORKS; i++) {
      const t = performance.now()
      const res = await fetch(`${base}/kobo/${second}/v1/library/sync`, { headers: token ? { 'x-kobo-synctoken': token } : {} })
      books += ((await res.json()) as unknown[]).length
      times.push(performance.now() - t)
      token = res.headers.get('x-kobo-synctoken') ?? ''
      if (res.headers.get('x-kobo-sync') !== 'continue') break
    }
    expect(books).toBe(scale.ebookHoldingIds.length)
    const lastTen = times.slice(-10).sort((a, b) => a - b)
    const medianMs = Math.round(lastTen[Math.floor(lastTen.length / 2)])
    results.push({ name: `Kobo, last batches of a first sync (${times.length} batches)`, medianMs, maxMs: Math.round(lastTen.at(-1)!), budgetMs: DEVICE })
    expect(medianMs).toBeLessThanOrEqual(DEVICE)
    // Then the everyday sync: nothing new to send.
    await time('Kobo, sync with nothing new', DEVICE, () => `/kobo/${second}/v1/library/sync`, () => ({ 'x-kobo-synctoken': token }))
  })
  // Apps made for other servers. Their lists are kept for half a minute; "first" is without that.
  it('comic app first list', () => time('Comic app, series list (first)', 2 * DEVICE, () => '/komga/api/v1/series?size=20', undefined, forgetComicIndexes)) // leak-scan:allow
  it('comic app list', () => time('Comic app, series list', PAGE, () => '/komga/api/v1/series?size=20&page=40')) // leak-scan:allow
  it('comic app search', () => time('Comic app, search', PAGE, () => '/komga/api/v1/series?search=lantern')) // leak-scan:allow
  it('book manager first list', () => time('Book manager tool, every book (first)', 5 * DEVICE, () => '/arr/api/v1/book', undefined, forgetManagerCatalogues))
  it('book manager wanted', () => time('Book manager tool, wanted list', DEVICE, () => '/arr/api/v1/wanted/missing'))
  it('metrics', () => time('Metrics for a monitoring tool', DEVICE, () => '/metrics'))
  it('health', () => time('Health report (admin)', ADMIN, () => '/api/v2/health'))
})
