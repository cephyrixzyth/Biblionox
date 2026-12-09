import { describe, expect, it } from 'vitest'
import { validateManifest } from '../src/index.js'

describe('validateManifest', () => {
  it('accepts a valid manifest', () => {
    expect(validateManifest({ id: 'sample.notifier', name: 'Sample', version: '1.0.0', sdk: 1, provides: ['notifier'], permissions: ['network'] })).toEqual([])
  })
  it('flags unknown extension points and permissions', () => {
    const problems = validateManifest({ id: 'x', name: 'X', version: '1.0.0', sdk: 1, provides: ['nope' as never], permissions: ['root' as never] })
    expect(problems).toContain('unknown extension point: nope')
    expect(problems).toContain('unknown permission: root')
  })
})

describe('acquisition manifests', () => {
  it('needs protocols for indexers and download clients', () => {
    const base = { id: 'sample.indexer', name: 'Sample', version: '1.0.0', sdk: 1, permissions: ['network' as const] }
    expect(validateManifest({ ...base, provides: ['indexer'] })).toContain('indexers and download clients must list their protocols')
    expect(validateManifest({ ...base, provides: ['indexer'], protocols: ['torrent'] })).toEqual([])
    expect(validateManifest({ ...base, provides: ['download-client'], protocols: ['carrier-pigeon' as never] })).toContain('unknown protocol: carrier-pigeon')
  })
})
