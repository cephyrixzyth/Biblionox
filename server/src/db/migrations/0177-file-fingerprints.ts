import { DataTypes, type QueryInterface } from 'sequelize'
import { dropColumn } from '../drop-column.js'

// A short mark of what is in a file (its size and a hash of its two ends), and the file's change
// time when it was taken. A file that turns up under a new name is known by it.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('files', 'fingerprint', { type: DataTypes.STRING(64), allowNull: true })
  await qi.addColumn('files', 'fingerprintMtime', { type: DataTypes.DATE(3), allowNull: true })
  await qi.addIndex('files', ['fingerprint'], { name: 'files_fingerprint' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeIndex('files', 'files_fingerprint')
  for (const column of ['fingerprintMtime', 'fingerprint']) {
    await dropColumn(qi, 'files', column)
  }
}
