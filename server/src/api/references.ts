import express from 'express'
import { requireUser } from '../auth/index.js'
import { importReferences, publicReference, referencePreview } from '../importers/references.js'
import { adminOnly, wrap } from './util.js'

export function referencesRouter() {
  const r = express.Router()
  const admin = [express.json({ limit: '1mb' }), requireUser, adminOnly]
  r.post('/references/preview', ...admin, wrap(async (req, res) => {
    const { libraryId, format, content } = req.body ?? {}
    const { rows } = await referencePreview(libraryId, format, content)
    res.json({ rows: rows.map(publicReference) })
  }))
  r.post('/references/import', ...admin, wrap(async (req, res) => {
    const { libraryId, format, content, selection } = req.body ?? {}
    res.json({ rows: await importReferences(libraryId, format, content, selection) })
  }))
  return r
}
