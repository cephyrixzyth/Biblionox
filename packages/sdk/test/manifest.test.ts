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
