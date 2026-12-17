import request from 'supertest'
import type { Sequelize } from 'sequelize'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { freshDatabase } from './helpers.js'

let sequelize: Sequelize
let app: ReturnType<typeof createApp>

beforeAll(async () => {
  sequelize = await freshDatabase()
  app = createApp(sequelize, {})
})
afterAll(() => sequelize.close())

describe('OpenAPI description', () => {
  it('lists every API route with who may call it', async () => {
    const res = await request(app).get('/api/v2/openapi.json').set('Host', 'books.example').expect(200)
    const spec = res.body
    expect(spec.openapi).toBe('3.1.0')
    expect(spec.servers).toEqual([{ url: 'http://books.example' }])
    const paths = spec.paths as Record<string, Record<string, { description: string; security?: unknown[]; parameters?: { name: string }[]; responses: Record<string, unknown> }>>
    expect(Object.keys(paths).length).toBeGreaterThan(200)
    expect(Object.keys(paths).every((p) => p.startsWith('/api/v2/') && !p.includes(':'))).toBe(true)

    expect(paths['/api/v2/login'].post.security).toEqual([])
    expect(paths['/api/v2/admin/libraries/{id}'].patch).toMatchObject({ description: 'Admins only.', parameters: [{ name: 'id' }] })
    expect(paths['/api/v2/admin/libraries/{id}'].patch.responses).toHaveProperty('403')
    expect(paths['/api/v2/physical/copies'].post.description).toBe('Members and admins (not guests).')
    expect(paths['/api/v2/journal/works/{workId}'].get.description).toBe('Anyone signed in.')
    expect(paths['/api/v2/admin/doctor'].get).toBeDefined()

    const ids = Object.values(paths).flatMap((ops) => Object.values(ops).map((o) => (o as { operationId: string }).operationId))
    expect(new Set(ids).size).toBe(ids.length)
  })
})
