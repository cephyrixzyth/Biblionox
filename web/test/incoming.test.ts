import { afterEach, expect, it, vi } from 'vitest'
import { forgetIncoming, incoming, listenForOpened, onIncoming } from '../src/lib/incoming'

afterEach(() => vi.unstubAllGlobals())

it('keeps files the computer opens with the app until they are dealt with, and goes to the page for them', async () => {
  let give: (launch: { files?: { getFile(): Promise<File> }[] }) => void = () => undefined
  listenForOpened({ setConsumer: (c) => (give = c) })
  const heard = vi.fn()
  const stop = onIncoming(heard)
  give({ files: [] })
  expect(await incoming()).toEqual([])
  give({ files: [{ getFile: async () => new File(['x'], 'bell.epub') }] })
  await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1))
  expect(window.location.hash).toBe('#/add-books')
  expect((await incoming()).map((f) => f.name)).toEqual(['bell.epub'])
  await forgetIncoming()
  expect(await incoming()).toEqual([])
  stop()
})

it('finds the books another app shared, by the names they had', async () => {
  const kept = new Map([['shared-books/0', new Response('x', { headers: { 'x-name': encodeURIComponent('Umi no Asa – 海.epub') } })]])
  const all = new Set(['biblionox-shared'])
  vi.stubGlobal('caches', {
    has: async (n: string) => all.has(n),
    open: async () => ({ keys: async () => [...kept.keys()], match: async (k: string) => kept.get(k) }),
    delete: async (n: string) => all.delete(n)
  })
  expect((await incoming()).map((f) => f.name)).toEqual(['Umi no Asa – 海.epub'])
  await forgetIncoming()
  expect(await incoming()).toEqual([])
})
