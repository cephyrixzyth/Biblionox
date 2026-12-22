import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSequelize } from '../src/db/index.js'
import { migrator } from '../src/db/migrate.js'
import { matchBook } from '../src/library/match.js'
import { initModels, PluginRecord } from '../src/model/index.js'
import { toCandidate as googleCandidate } from '../src/plugins/builtin/google-books.js'
import { BUILTIN_PLUGINS } from '../src/plugins/builtin/index.js'
import { toCandidate as openLibraryCandidate } from '../src/plugins/builtin/open-library.js'
import { PluginHost } from '../src/plugins/host.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const TEMPLATE = path.resolve(here, '../../packages/sdk/template')
const sequelize = createSequelize()
initModels(sequelize)
const folder = mkdtempSync(path.join(tmpdir(), 'plugins-'))
const logs: string[] = []
const host = new PluginHost({ folder, builtins: BUILTIN_PLUGINS, timeoutMs: 1500, log: (id, _l, m) => logs.push(`${id}: ${m}`) })

function writePlugin(id: string, provides: string[], permissions: string[], code: string, version = '1.0.0') {
  const dir = path.join(folder, id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id, name: id, version, sdk: 1, provides, permissions }))
  writeFileSync(path.join(dir, 'index.js'), code)
}

const provider = (candidates: unknown[]) =>
  `export default { register(api) { api.register('metadata-provider', { async search() { return ${JSON.stringify(candidates)} } }) } }`

beforeAll(async () => {
  const umzug = migrator(sequelize)
  await umzug.down({ to: 0 })
  await umzug.up()
  cpSync(TEMPLATE, path.join(folder, 'hello'), { recursive: true })
  writePlugin('test.crash', ['notifier'], [], `export default { register() { throw new Error('broken on purpose') } }`)
  writePlugin('test.hang', ['notifier'], [], `export default { register(api) { api.register('notifier', { notify() { return new Promise(() => {}) } }) } }`)
  writePlugin('test.offline', ['notifier'], [], `export default { register(api) { api.register('notifier', { async notify() { await fetch('https://example.com'); } }) } }`)
  writePlugin('test.env', ['notifier'], [], `export default { register(api) { api.register('notifier', { async notify() { return Object.keys(process.env).length } }) } }`)
  writePlugin('test.thread', ['notifier'], [], `import { threadId } from 'node:worker_threads'\nexport default { register(api) { api.register('notifier', { async notify() { return threadId } }) } }`)
  writePlugin('test.quit', ['notifier'], [], `export default { register(api) { api.register('notifier', { notify() { process.exit(1) } }) } }`)
  writePlugin('test.primary', ['metadata-provider'], [], provider([{ title: 'Harbor Signal', authors: ['Ada Example'], confidence: 0.95 }]))
  writePlugin('test.enricher', ['metadata-provider'], [], provider([{ title: 'Harbor Signal', description: 'Long text', confidence: 0.95 }]))
  writePlugin('test.down', ['metadata-provider'], [], `export default { register(api) { api.register('metadata-provider', { async search() { throw new Error('service unavailable') } }) } }`)
})
afterAll(async () => {
  await host.close()
  await sequelize.close()
})

describe('plugin host', () => {
  it('discovers built-in and folder plugins; folder plugins start disabled', async () => {
    const found = await host.discover()
    expect(found.find((f) => f.id === 'example.hello-notifier')?.problems).toEqual([])
    expect((await PluginRecord.findByPk('builtin.open-library'))!.get('enabled')).toBe(true)
    expect((await PluginRecord.findByPk('example.hello-notifier'))!.get('enabled')).toBe(false)
    await expect(host.invoke('example.hello-notifier', 'notifier', 'notify', [{ title: 'x', body: 'y' }])).rejects.toThrow(/not enabled/)
  })

  it('runs the SDK template once enabled, with its settings', async () => {
    await host.enable('example.hello-notifier', [])
    const result = await host.invoke<{ text: string }>('example.hello-notifier', 'notifier', 'notify', [{ title: 'New book', body: 'Added' }])
    expect(result.text).toBe('[hello] New book')
    expect(logs.some((l) => l.includes('[hello] New book: Added'))).toBe(true)
    await host.setScope('example.hello-notifier', 'global', true, { prefix: '[hi]' })
    expect((await host.invoke<{ text: string }>('example.hello-notifier', 'notifier', 'notify', [{ title: 'Again', body: '' }])).text).toBe('[hi] Again')
  })

  it('only calls methods the extension point defines', async () => {
    await expect(host.invoke('example.hello-notifier', 'notifier', 'exec', [])).rejects.toThrow(/no method/)
  })

  it('can be switched off for one library', async () => {
    await host.setScope('example.hello-notifier', 'library:lib-1', false)
    expect(await host.isEnabledFor('example.hello-notifier', { libraryId: 'lib-1' })).toBe(false)
    expect(await host.isEnabledFor('example.hello-notifier', { libraryId: 'lib-2' })).toBe(true)
  })

  it('contains crashes, hangs and missing permissions', async () => {
    for (const id of ['test.crash', 'test.hang', 'test.offline', 'test.env']) await host.enable(id, [])
    await expect(host.invoke('test.crash', 'notifier', 'notify', [{}])).rejects.toThrow(/broken on purpose/)
    await expect(host.invoke('test.hang', 'notifier', 'notify', [{}])).rejects.toThrow(/timed out/)
    await expect(host.invoke('test.offline', 'notifier', 'notify', [{}])).rejects.toThrow(/network permission/)
    expect(await host.invoke('test.env', 'notifier', 'notify', [{}])).toBe(0)
    // The host still works after all of that.
    expect((await host.invoke<{ text: string }>('example.hello-notifier', 'notifier', 'notify', [{ title: 'Still', body: 'fine' }])).text).toContain('Still')
  })

  it('starts one worker when two calls arrive before a plugin has loaded, and answers at once when it quits', async () => {
    for (const id of ['test.thread', 'test.quit']) await host.enable(id, [])
    const [x, y] = await Promise.all([host.invoke('test.thread', 'notifier', 'notify', [{}]), host.invoke('test.thread', 'notifier', 'notify', [{}])])
    expect(x).toBe(y)
    const began = Date.now()
    await expect(host.invoke('test.quit', 'notifier', 'notify', [{}])).rejects.toThrow(/stopped/)
    expect(Date.now() - began).toBeLessThan(1400)
  })

  it('refuses to enable without the requested permissions, and turns off an upgrade that asks for more', async () => {
    writePlugin('test.netty', ['notifier'], ['network'], provider([]))
    await host.discover()
    await expect(host.enable('test.netty', [])).rejects.toThrow(/network/)
    await host.enable('test.netty', ['network'])
    writePlugin('test.netty', ['notifier'], ['network', 'files:read'], provider([]), '1.1.0')
    await host.discover()
    expect((await PluginRecord.findByPk('test.netty'))!.get('enabled')).toBe(false)
  })

  it('installs from a URL and checks the sha256', async () => {
    const code = readFileSync(path.join(TEMPLATE, 'index.js'))
    const manifest = { ...JSON.parse(readFileSync(path.join(TEMPLATE, 'manifest.json'), 'utf8')), id: 'example.remote' }
    const server: Server = createServer((req, res) => {
      if (req.url?.endsWith('/manifest.json')) res.end(JSON.stringify(manifest))
      else if (req.url?.endsWith('/index.js')) res.end(code)
      else res.writeHead(404).end()
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/p/manifest.json`
    try {
      await expect(host.installFromUrl(url, 'a'.repeat(64))).rejects.toThrow(/sha256/)
      const sha = createHash('sha256').update(code).digest('hex')
      const installed = await host.installFromUrl(url, sha)
      expect(installed.id).toBe('example.remote')
      const rec = (await PluginRecord.findByPk('example.remote'))!
      expect(rec.get('origin')).toBe('url')
      expect(rec.get('enabled')).toBe(false)
      await host.enable('example.remote', [])
      expect((await host.invoke<{ text: string }>('example.remote', 'notifier', 'notify', [{ title: 'Remote', body: '' }])).text).toContain('Remote')
    } finally {
      server.close()
    }
  })
})

describe('metadata matching', () => {
  it('asks providers in order, skips one that is down, and flags low confidence for review', async () => {
    for (const id of ['test.primary', 'test.enricher', 'test.down']) await host.enable(id, [])
    // Keep the built-in providers out of this test: they need the internet.
    for (const b of BUILTIN_PLUGINS) await host.disable(b.manifest.id)
    const result = await matchBook(host, { title: 'Harbor Signal' }, ['test.down', 'test.primary', 'test.enricher'])
    expect(result.errors).toEqual([{ provider: 'test.down', error: 'service unavailable' }])
    expect(result.best?.provider).toBe('test.primary')
    expect(result.needsReview).toBe(false)
    expect(result.candidates).toHaveLength(2)

    writePlugin('test.unsure', ['metadata-provider'], [], provider([{ title: 'Maybe', confidence: 0.4 }]))
    await host.discover()
    await host.enable('test.unsure', [])
    for (const id of ['test.primary', 'test.enricher']) await host.disable(id)
    expect((await matchBook(host, { title: 'Maybe' }, ['test.unsure'])).needsReview).toBe(true)
  })

  it('maps provider responses', () => {
    const ol = openLibraryCandidate({ key: '/works/OL1W', title: 'Harbor Signal', author_name: ['Ada Example'], isbn: ['9780000000002'], cover_i: 7 }, { title: 'harbor signal', author: 'Ada Example' })
    expect(ol).toMatchObject({ title: 'Harbor Signal', externalIds: { openlibrary: 'OL1W' }, confidence: 1, coverUrl: 'https://covers.openlibrary.org/b/id/7-L.jpg' })
    const gb = googleCandidate(
      { id: 'abc', volumeInfo: { title: 'Orbit Notes', industryIdentifiers: [{ type: 'ISBN_13', identifier: '9780000000002' }], imageLinks: { thumbnail: 'http://books.example/x.jpg' } } },
      { isbn: '9780000000002' }
    )
    expect(gb).toMatchObject({ isbn: '9780000000002', confidence: 1, coverUrl: 'https://books.example/x.jpg' })
  })
})
