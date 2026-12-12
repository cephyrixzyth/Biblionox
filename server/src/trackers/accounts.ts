import type { PluginManifest, SignInStep, TrackerContext, TrackerCredentials, TrackerFeatures } from '@biblionox/sdk'
import { decrypt, encrypt, keyFingerprint, maskSettings, openSettings, sealSettings } from '../acquisition/secrets.js'
import { PluginRecord, TrackerAccount, type TrackerOptions } from '../model/index.js'
import type { PluginHost } from '../plugins/host.js'

// Endpoint overrides for tests against a stand-in service, by plugin id. Nothing else sets these.
const testEndpoints = new Map<string, Record<string, string>>()
export function setTrackerEndpoints(pluginId: string, endpoints: Record<string, string> | null) {
  if (endpoints) testEndpoints.set(pluginId, endpoints)
  else testEndpoints.delete(pluginId)
}

export async function trackerManifest(pluginId: string): Promise<PluginManifest | null> {
  const rec = await PluginRecord.findByPk(pluginId)
  const m = rec?.get('manifest') as PluginManifest | undefined
  return m?.provides.includes('tracker') ? m : null
}

export const featuresOf = (m: PluginManifest | null): TrackerFeatures => m?.tracker ?? { kinds: [] }

/** What an account syncs, filled in from what the service can do. */
export function optionsFor(m: PluginManifest | null, stored: TrackerOptions = {}): Required<TrackerOptions> {
  const f = featuresOf(m)
  return {
    push: !!f.push && stored.push !== false,
    pull: !!f.pull && stored.pull !== false,
    ratings: !!f.ratings && stored.ratings !== false,
    highlights: !!f.highlights && stored.highlights !== false
  }
}

/** Trackers the server has, for the "link an account" list. */
export async function trackerTypes() {
  const recs = await PluginRecord.findAll({ where: { enabled: true }, order: [['id', 'ASC']] })
  return recs
    .map((r) => r.get('manifest') as PluginManifest)
    .filter((m) => m.provides.includes('tracker'))
    .map((m) => ({ pluginId: m.id, name: m.name, description: m.description ?? '', homepage: m.homepage ?? null, features: featuresOf(m), settings: m.connectionSettings ?? { type: 'object' as const, properties: {} } }))
}

export async function accountJson(a: TrackerAccount) {
  const m = await trackerManifest(a.get('pluginId') as string)
  return {
    id: a.get('id'),
    pluginId: a.get('pluginId'),
    service: m?.name ?? a.get('pluginId'),
    name: a.get('name'),
    status: a.get('status'),
    features: featuresOf(m),
    options: optionsFor(m, a.get('options') as TrackerOptions),
    settings: maskSettings(m?.connectionSettings, (a.get('settings') as Record<string, unknown>) ?? {}),
    lastSyncAt: a.get('lastSyncAt'),
    lastResult: a.get('lastResult'),
    lastError: a.get('lastError')
  }
}

/** The context a tracker plugin gets for an account: its settings and sign-in opened. */
export async function contextFor(account: TrackerAccount): Promise<TrackerContext> {
  const m = await trackerManifest(account.get('pluginId') as string)
  const open = async (field: 'credentials' | 'pending') => {
    const stored = account.get(field) as string | null
    if (!stored) return undefined
    try {
      return JSON.parse(await decrypt(stored)) as Record<string, unknown>
    } catch {
      const now = await keyFingerprint()
      const was = account.get('keyFingerprint')
      throw new Error(`The saved sign-in can't be opened${was && was !== now ? ' because SECRETS_KEY has changed since it was saved' : ''}. Link the account again.`)
    }
  }
  return {
    settings: await openSettings(m?.connectionSettings, (account.get('settings') as Record<string, unknown>) ?? {}),
    credentials: await open('credentials'),
    state: await open('pending'),
    endpoints: testEndpoints.get(account.get('pluginId') as string)
  }
}

export async function saveCredentials(account: TrackerAccount, credentials: TrackerCredentials) {
  account.set({ credentials: await encrypt(JSON.stringify(credentials)), keyFingerprint: await keyFingerprint() })
  await account.save()
}

const signInProblem = (msg: string) => /sign-in|link the account|refused the token|unauthori[sz]ed|\b401\b/i.test(msg)

/**
 * Calls a tracker plugin for an account. New credentials the plugin hands back (a refreshed
 * token, a new session) are saved; a refused sign-in marks the account so the person sees it.
 */
export async function callTracker<T>(host: PluginHost, account: TrackerAccount, method: string, args: unknown[] = []): Promise<T> {
  const ctx = await contextFor(account)
  try {
    const result = await host.invoke<T>(account.get('pluginId') as string, 'tracker', method, [ctx, ...args])
    const fresh = (result as { credentials?: TrackerCredentials } | null)?.credentials
    if (fresh && method !== 'begin' && method !== 'finish') await saveCredentials(account, { ...(ctx.credentials ?? {}), ...fresh })
    return result
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (signInProblem(message)) {
      account.set({ status: 'sign-in', lastError: message })
      await account.save()
    }
    throw err
  }
}

/** Applies a sign-in step: stores what it returns, and finishes the account when it is done. */
async function applyStep(account: TrackerAccount, step: SignInStep) {
  if (step.kind === 'done') {
    await saveCredentials(account, step.credentials ?? {})
    account.set({ status: 'linked', pending: null, lastError: null, name: step.account?.name ?? account.get('name') ?? null })
  } else {
    account.set({ status: 'linking', pending: step.state ? await encrypt(JSON.stringify(step.state)) : null })
  }
  await account.save()
  return { kind: step.kind, url: step.url, code: step.code, message: step.message }
}

/** Creates an account (or updates one being relinked) and starts its sign-in. */
export async function beginLink(host: PluginHost, userId: string, pluginId: string, settings: Record<string, unknown>, accountId?: string, redirectUri?: string) {
  const m = await trackerManifest(pluginId)
  if (!m) throw new Error('Unknown tracker')
  let account = accountId ? await TrackerAccount.findOne({ where: { id: accountId, userId } }) : null
  if (accountId && !account) throw new Error('Account not found')
  const sealed = await sealSettings(m.connectionSettings, settings, (account?.get('settings') as Record<string, unknown>) ?? {})
  if (!account) account = await TrackerAccount.create({ userId, pluginId, status: 'linking', settings: sealed, options: {} })
  else {
    account.set({ settings: sealed, status: 'linking' })
    await account.save()
  }
  try {
    const step = await callTracker<SignInStep>(host, account, 'begin', [{ redirectUri }])
    return { account, step: await applyStep(account, step) }
  } catch (err) {
    // A first link that failed straight away leaves nothing behind.
    if (!accountId) await account.destroy()
    throw err
  }
}

export async function finishLink(host: PluginHost, account: TrackerAccount, input: { pastedUrl?: string; token?: string }) {
  const step = await callTracker<SignInStep>(host, account, 'finish', [input])
  return applyStep(account, step)
}
