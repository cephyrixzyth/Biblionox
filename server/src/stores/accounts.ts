import type { PluginManifest, SignInInput, SignInStep, StoreContext, StoreCredentials } from '@biblionox/sdk'
import { STORE_ERRORS } from '@biblionox/sdk'
import { Op } from 'sequelize'
import { decrypt, encrypt, keyFingerprint } from '../acquisition/secrets.js'
import { PluginRecord, Setting, StoreAccount, StoreTitle } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'

/**
 * Store import is off unless the server is started with STORE_IMPORT=on, and then only works
 * after an admin has read and accepted the notice. It stays off by default until the legal review
 * planned before it is offered publicly.
 */
export const STORE_IMPORT_ENV = 'STORE_IMPORT'
export const ACK_SETTING = 'stores.acknowledged'
export const NOTICE_VERSION = 1

export const storeImportEnabled = () => /^(on|1|true|yes)$/i.test(process.env[STORE_IMPORT_ENV] ?? '')

export const NOTICE = [
  'Store import is for backing up books you bought, for your own use. It does not buy, borrow or share anything.',
  'Removing copy protection, even from your own purchases, may be against the law where you live, and it is against the stores’ terms of use. A store can suspend an account it thinks breaks its terms.',
  'This server signs in as a device of yours. Your password goes only to the store; the server keeps the device sign-in encrypted and never shares it, the keys or the files.',
  'You are responsible for checking that this is allowed for you before you use it.'
]

export async function acknowledgement() {
  const row = await Setting.findByPk(ACK_SETTING)
  const v = row ? (JSON.parse(String(row.get('value'))) as { by: string; at: string; version: number }) : null
  return v && v.version >= NOTICE_VERSION ? v : null
}

export async function acknowledge(userId: string) {
  await Setting.upsert({ key: ACK_SETTING, value: JSON.stringify({ by: userId, at: new Date().toISOString(), version: NOTICE_VERSION }) })
}

/** Throws unless store import may be used right now. */
export async function assertReady() {
  if (!storeImportEnabled()) throw new Error('Store import is switched off on this server')
  if (!(await acknowledgement())) throw new Error('An admin needs to read and accept the store import notice first')
}

// Endpoint overrides for tests against a stand-in store, by plugin id. Nothing else sets these.
const testEndpoints = new Map<string, Record<string, string>>()
export function setStoreEndpoints(pluginId: string, endpoints: Record<string, string> | null) {
  if (endpoints) testEndpoints.set(pluginId, endpoints)
  else testEndpoints.delete(pluginId)
}

/** Plugins that provide the "store" extension point. */
export async function storeTypes() {
  const recs = await PluginRecord.findAll({ order: [['id', 'ASC']] })
  return recs
    .map((r) => ({ id: r.get('id') as string, manifest: r.get('manifest') as PluginManifest, enabled: r.get('enabled') as boolean }))
    .filter((r) => r.manifest.provides.includes('store'))
    .map((r) => ({ pluginId: r.id, name: r.manifest.name, description: r.manifest.description ?? '', enabled: r.enabled }))
}

const storeName = (pluginId: string) => pluginId.replace(/^builtin\./, '').replace(/-store$/, '')

/** The context a store plugin gets for an account, with its sign-in opened. */
export async function contextFor(account: StoreAccount): Promise<StoreContext> {
  const stored = account.get('credentials') as string | null
  let credentials: StoreCredentials | undefined
  if (stored) {
    try {
      credentials = JSON.parse(await decrypt(stored)) as StoreCredentials
    } catch {
      const now = await keyFingerprint()
      const was = account.get('keyFingerprint')
      throw new Error(
        `${STORE_ERRORS.signIn} The saved sign-in can't be opened${was && was !== now ? ' because SECRETS_KEY has changed since it was saved' : ''}. Link the account again.`
      )
    }
  }
  return {
    region: (account.get('region') as string) ?? undefined,
    regions: (account.get('regions') as string[]) ?? [],
    credentials,
    endpoints: testEndpoints.get(account.get('pluginId') as string)
  }
}

export async function saveCredentials(account: StoreAccount, credentials: StoreCredentials) {
  account.set({ credentials: await encrypt(JSON.stringify(credentials)), keyFingerprint: await keyFingerprint() })
  await account.save()
}

export class StoreError extends Error {
  constructor(
    message: string,
    readonly kind: 'throttled' | 'sign-in' | 'other'
  ) {
    super(message)
  }
}

/** Turns a plugin error into a StoreError, marking the account when its sign-in stopped working. */
export async function classify(account: StoreAccount, err: unknown): Promise<StoreError> {
  const message = err instanceof Error ? err.message : String(err)
  if (message.includes(STORE_ERRORS.signIn)) {
    account.set({ status: 'sign-in', lastError: message.replace(STORE_ERRORS.signIn, '').trim() })
    await account.save()
    return new StoreError(message.replace(STORE_ERRORS.signIn, '').trim(), 'sign-in')
  }
  if (message.includes(STORE_ERRORS.throttled)) return new StoreError(message.replace(STORE_ERRORS.throttled, '').trim(), 'throttled')
  return new StoreError(message, 'other')
}

/**
 * Calls a store plugin for an account. New credentials the plugin hands back (a refreshed token)
 * are saved; errors come back as StoreError.
 */
export async function callStore<T extends { credentials?: StoreCredentials }>(host: PluginHost, account: StoreAccount, method: string, args: unknown[] = []): Promise<T> {
  // One call per account at a time. A store hands back a new sign-in when the old one runs out,
  // and with two calls at once the later save could put back the one the store just retired.
  const id = account.get('id') as string
  const before = turns.get(id) ?? Promise.resolve()
  const mine = before.then(async () => {
    // Another call may have saved a newer sign-in while this one waited.
    await account.reload().catch(() => undefined)
    const ctx = await contextFor(account)
    let result: T
    try {
      // A store call can make several requests of 25 s each. If the wait ended first, a sign-in
      // the store renewed during the call would be lost and the account would need linking again.
      result = await host.invoke<T>(account.get('pluginId') as string, 'store', method, [ctx, ...args], 120_000)
    } catch (err) {
      throw await classify(account, err)
    }
    if (result?.credentials) await saveCredentials(account, result.credentials)
    return result
  })
  const settled = mine.then(
    () => undefined,
    () => undefined
  )
  turns.set(id, settled)
  void settled.then(() => {
    if (turns.get(id) === settled) turns.delete(id)
  })
  return mine
}

const turns = new Map<string, Promise<void>>()

/** The step as the API shows it: never the plugin's private state or credentials. */
export const stepJson = (s: SignInStep) => ({ kind: s.kind, url: s.url ?? null, code: s.code ?? null, message: s.message ?? null, pollAfter: s.pollAfter ?? null })

/** Starts linking a new account. */
export async function beginLink(host: PluginHost, userId: string, input: { pluginId?: string; region?: string; name?: string }) {
  await assertReady()
  const types = await storeTypes()
  const type = types.find((t) => t.pluginId === input.pluginId)
  if (!type) throw new Error('Pick a store')
  if (!type.enabled) throw new Error(`The ${type.name} plugin is switched off`)
  const account = await StoreAccount.create({
    userId,
    pluginId: type.pluginId,
    store: storeName(type.pluginId),
    name: input.name?.trim() || type.name,
    region: input.region || null,
    status: 'linking'
  })
  try {
    return { account, step: await advance(host, account, null) }
  } catch (err) {
    await account.destroy()
    throw err
  }
}

/** Starts again on an account whose sign-in stopped working, keeping its titles and settings. */
export async function relink(host: PluginHost, account: StoreAccount) {
  await assertReady()
  return advance(host, account, null)
}

/** Runs begin() (input null) or finish(), and stores whatever state the plugin needs next. */
async function advance(host: PluginHost, account: StoreAccount, input: SignInInput | null): Promise<SignInStep> {
  const ctx: StoreContext = { region: (account.get('region') as string) ?? undefined, endpoints: testEndpoints.get(account.get('pluginId') as string) }
  let step: SignInStep
  try {
    if (input === null) step = await host.invoke<SignInStep>(account.get('pluginId') as string, 'store', 'begin', [ctx])
    else {
      const pending = account.get('pending') as string | null
      if (!pending) throw new Error('Start linking the account again')
      const state = JSON.parse(await decrypt(pending)) as Record<string, unknown>
      step = await host.invoke<SignInStep>(account.get('pluginId') as string, 'store', 'finish', [ctx, state, input])
    }
  } catch (err) {
    throw new Error((err instanceof Error ? err.message : String(err)).replace(STORE_ERRORS.signIn, '').trim(), { cause: err })
  }
  if (step.kind === 'done') {
    if (!step.credentials) throw new Error('The store plugin finished without a sign-in')
    account.set({
      status: 'linked',
      pending: null,
      lastError: null,
      ...(step.account?.region ? { region: step.account.region } : {}),
      ...(step.account?.name && account.get('name') === (await storeTypes()).find((t) => t.pluginId === account.get('pluginId'))?.name ? { name: step.account.name } : {})
    })
    await saveCredentials(account, step.credentials)
  } else {
    account.set({ pending: step.state ? await encrypt(JSON.stringify(step.state)) : null })
    await account.save()
  }
  return step
}

export async function finishLink(host: PluginHost, account: StoreAccount, input: SignInInput) {
  await assertReady()
  return advance(host, account, input)
}

/** Removes an account: deregisters the device at the store (best effort), then forgets it. */
export async function unlink(host: PluginHost | undefined, account: StoreAccount, options: { keepTitles?: boolean } = {}) {
  let warning: string | null = null
  if (host && account.get('credentials')) {
    try {
      await callStore(host, account, 'signOut')
    } catch (err) {
      warning = `The store did not confirm the device was removed (${(err as Error).message}). You can remove it in the store's device list.`
    }
  }
  if (!options.keepTitles) await StoreTitle.destroy({ where: { accountId: account.get('id') } })
  await account.destroy()
  return { warning }
}

/** Accounts a person may see: their own, or all of them for an admin. */
export async function visibleAccounts(userId: string, admin: boolean) {
  return StoreAccount.findAll({ where: admin ? {} : { userId }, order: [['createdAt', 'ASC']] })
}

export async function accountFor(id: string, userId: string, admin: boolean) {
  const a = await StoreAccount.findByPk(id)
  if (!a || (!admin && a.get('userId') !== userId)) return null
  return a
}

export async function accountJson(a: StoreAccount) {
  const counts = await StoreTitle.count({ where: { accountId: a.get('id') }, group: ['status'] })
  const byStatus = Object.fromEntries((counts as unknown as { status: string; count: number }[]).map((c) => [c.status, Number(c.count)]))
  const paused = a.get('pausedUntil') as Date | null
  return {
    id: a.get('id'),
    userId: a.get('userId'),
    pluginId: a.get('pluginId'),
    store: a.get('store'),
    name: a.get('name'),
    region: a.get('region') ?? null,
    regions: a.get('regions'),
    status: a.get('status'),
    libraryId: a.get('libraryId') ?? null,
    scan: a.get('scan'),
    autoDownload: a.get('autoDownload'),
    pausedUntil: paused && paused > new Date() ? paused : null,
    lastSyncAt: a.get('lastSyncAt') ?? null,
    lastCheckAt: a.get('lastCheckAt') ?? null,
    lastCheck: a.get('lastCheck'),
    lastError: a.get('lastError') ?? null,
    titles: byStatus
  }
}

/** Accounts still half-linked after a day are dropped. */
export async function dropStaleLinks() {
  await StoreAccount.destroy({ where: { status: 'linking', createdAt: { [Op.lt]: new Date(Date.now() - 24 * 3_600_000) } } })
}
