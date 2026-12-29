import { createHash, createHmac, randomBytes } from 'node:crypto'
import { BiblionoxClient } from '@biblionox/api-client'
import { addNetworkStateListener, getNetworkStateAsync } from 'expo-network'
import { followAddress, forgetHomeAddress, homeAddress, isOurs, keepHomeAddressFor, saveHomeAddress } from '../src/homeAddress'
import { hmacSha256, sha256 } from '../src/hmac'

let network: (() => void) | undefined
jest.mock('expo-network', () => ({
  NetworkStateType: { CELLULAR: 'CELLULAR', WIFI: 'WIFI' },
  getNetworkStateAsync: jest.fn(async () => ({ type: 'WIFI' })),
  addNetworkStateListener: jest.fn()
}))

const OUT = 'https://books.example.org'
const HOME = 'http://nas.local:3333'
const proof = { user: 'u1', key: 'c0'.repeat(32) }
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })

/** Every request the app makes, and which machine is at the home address. */
let asked: { url: string; signIn: boolean }[]
let atHome: 'ours' | 'stranger' | 'nobody'
const net = jest.fn(async (input: unknown, init?: RequestInit) => {
  const url = String(input)
  asked.push({ url, signIn: !!(init?.headers as Record<string, string>)?.Authorization })
  if (url.startsWith(HOME) && atHome === 'nobody') throw new TypeError('Network request failed')
  if (url.endsWith('/address/key')) return json(proof)
  if (url.endsWith('/address/answer')) {
    const { question } = JSON.parse(String(init?.body)) as { question: string }
    const key = atHome === 'ours' ? proof.key : 'ff'.repeat(32)
    return json({ answer: createHmac('sha256', key).update(`address|${question}`).digest('hex') })
  }
  return json({ name: 'Biblionox' })
})

let client: BiblionoxClient
const moved = jest.fn()
beforeEach(async () => {
  asked = []
  atHome = 'ours'
  moved.mockClear()
  global.fetch = net as unknown as typeof fetch
  jest.mocked(addNetworkStateListener).mockImplementation(((f: () => void) => ((network = f), { remove: () => undefined })) as never)
  jest.mocked(getNetworkStateAsync).mockResolvedValue({ type: 'WIFI' } as never)
  await forgetHomeAddress()
  client = new BiblionoxClient(OUT, 'secret')
})
const lastHost = async () => {
  await client.about()
  return new URL(asked[asked.length - 1].url).origin
}

describe('hmac', () => {
  it('gives what every other maker of them gives', () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000]) {
      const b = randomBytes(n)
      expect(Buffer.from(sha256([...b])).toString('hex')).toBe(createHash('sha256').update(b).digest('hex'))
    }
    for (const key of ['', 'k', 'a'.repeat(64), 'b'.repeat(65)]) expect(hmacSha256(key, 'address|x')).toBe(createHmac('sha256', key).update('address|x').digest('hex'))
  })
})

describe('address at home', () => {
  it('is used on Wi-Fi, and left when the network changes', async () => {
    await saveHomeAddress(client, HOME)
    const stop = followAddress(client, OUT, moved)
    expect(await lastHost()).toBe(HOME)
    expect(moved).toHaveBeenCalledTimes(1)
    atHome = 'nobody'
    network!()
    expect(await lastHost()).toBe(OUT)
    expect(moved).toHaveBeenCalledTimes(2)
    stop()
  })

  it('never gets the sign-in when another machine answers there', async () => {
    await saveHomeAddress(client, HOME)
    asked = []
    atHome = 'stranger'
    const stop = followAddress(client, OUT, moved)
    expect(await lastHost()).toBe(OUT)
    expect(asked.some((a) => a.url.startsWith(HOME))).toBe(true)
    expect(asked.filter((a) => a.url.startsWith(HOME) && a.signIn)).toEqual([])
    expect(moved).not.toHaveBeenCalled()
    stop()
  })

  it('is not tried on mobile data', async () => {
    await saveHomeAddress(client, HOME)
    asked = []
    jest.mocked(getNetworkStateAsync).mockResolvedValue({ type: 'CELLULAR' } as never)
    const stop = followAddress(client, OUT, moved)
    expect(await lastHost()).toBe(OUT)
    expect(asked).toHaveLength(1)
    stop()
  })

  it('is only kept when this server is there', async () => {
    atHome = 'stranger'
    await expect(saveHomeAddress(client, HOME)).rejects.toThrow("didn't answer")
    expect(homeAddress()).toBeNull()
  })

  it('goes to use as soon as it is saved, and stops when it is taken away', async () => {
    const stop = followAddress(client, OUT, moved)
    expect(await lastHost()).toBe(OUT)
    await saveHomeAddress(client, HOME)
    expect(await lastHost()).toBe(HOME)
    await forgetHomeAddress()
    expect(await lastHost()).toBe(OUT)
    stop()
  })

  it('stays for the same account and goes with another', async () => {
    await saveHomeAddress(client, HOME)
    await keepHomeAddressFor('u1')
    expect(homeAddress()).toBe(HOME)
    await keepHomeAddressFor('u2')
    expect(homeAddress()).toBeNull()
  })

  it('gives up on an address that never answers', async () => {
    const hang = ((_: unknown, init: RequestInit) => new Promise((_ok, no) => init.signal!.addEventListener('abort', () => no(new Error('stopped'))))) as unknown as typeof fetch
    expect(await isOurs(HOME, proof, hang, 20)).toBe(false)
  })
})
