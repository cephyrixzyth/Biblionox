import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.js'
import { createSequelize } from './db/index.js'

const sequelize = createSequelize()
await sequelize.authenticate()
const port = Number(process.env.PORT ?? 3333)
const webDir = process.env.WEB_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist')
createApp(sequelize, { webDir }).listen(port, () => {
  console.log(`Biblionox listening on port ${port} (${sequelize.getDialect()})`)
})
