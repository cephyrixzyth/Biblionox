import express from 'express'
import type { Sequelize } from 'sequelize'
import { requireUser } from '../auth/index.js'
import { applyAudiobookshelf, previewAudiobookshelf } from '../importers/audiobookshelf.js'
import { adminOnly, wrap } from './util.js'

export function audiobookshelfRouter(sequelize: Sequelize) {
  const router = express.Router()
  const guard = [requireUser, adminOnly, express.json({ limit: '4mb' })]
  router.post('/admin/import/audiobookshelf/preview', ...guard, wrap(async (req, res) => {
    res.json(await previewAudiobookshelf(req.body))
  }))
  router.post('/admin/import/audiobookshelf/apply', ...guard, wrap(async (req, res) => {
    res.json(await applyAudiobookshelf(sequelize, req.body))
  }))
  return router
}
