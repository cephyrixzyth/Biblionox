import { DataTypes, type QueryInterface } from 'sequelize'

// Files taken out of the library on purpose (such as a removed duplicate) that stay on disk.
// Library scans skip them, so they don't come back on the next scan.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('library_exclusions', {
    pathHash: { type: DataTypes.STRING(64), primaryKey: true, allowNull: false },
    path: { type: DataTypes.TEXT, allowNull: false },
    reason: { type: DataTypes.STRING(40), allowNull: false, defaultValue: 'duplicate' },
    createdAt: { type: DataTypes.DATE, allowNull: false }
  })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('library_exclusions')
}
