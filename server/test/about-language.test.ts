import type { Request } from 'express'
import request from 'supertest'
import { expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { aboutInLanguage } from '../src/i18n/about.js'
import { esAbout } from '../src/i18n/es-about.js'
import { LIBRARY_RULES } from '../src/library/library-types.js'
import { BUILTIN_PLUGINS } from '../src/plugins/builtin/index.js'
import { NOTICE } from '../src/stores/accounts.js'
import { freshDatabase, userWithToken } from './helpers.js'

const sequelize = await freshDatabase()

it('has the Spanish of everything the built-in plugins and library types say, and nothing left over', () => {
  const said = new Set<string>([...NOTICE, ...Object.values(LIBRARY_RULES).map((r) => r.description)])
  for (const { manifest } of BUILTIN_PLUGINS) {
    if (manifest.description) said.add(manifest.description)
    for (const schema of [manifest.settings, manifest.connectionSettings]) for (const p of Object.values(schema?.properties ?? {})) for (const text of [p.title, (p as { description?: string }).description]) if (text) said.add(text)
  }
  expect([...said].filter((t) => !(t in esAbout))).toEqual([])
  expect(Object.keys(esAbout).filter((t) => !said.has(t))).toEqual([])
})

it('changes what is read, never a saved value or a plugin somebody else wrote', () => {
  const req = { headers: { 'accept-language': 'es-MX' } } as unknown as Request
  const at = new Date()
  expect(aboutInLanguage(req, { at, settingsSchema: { properties: { key: { title: 'API key' }, other: { title: 'Made up elsewhere' } } }, settings: { note: 'API key' } })).toEqual({
    at,
    settingsSchema: { properties: { key: { title: 'Clave de API' }, other: { title: 'Made up elsewhere' } } },
    settings: { note: 'API key' }
  })
})

it('answers in the language of the app', async () => {
  const admin = await userWithToken('admin')
  const app = createApp(sequelize)
  const types = async (language: string) => {
    const res = await request(app).get('/api/v2/admin/libraries').set(admin.auth).set('Accept-Language', language).expect(200)
    return (res.body.types as { type: string; description: string }[]).find((t) => t.type === 'podcasts')!.description
  }
  expect(await types('es')).toContain('un episodio')
  expect(await types('en')).toContain('an episode')
})
