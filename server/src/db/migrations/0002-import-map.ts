import { DataTypes, type QueryInterface } from 'sequelize'

// Remembers which source record became which new record, so an import can be re-run safely
// and old ids keep resolving for apps that still use them.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('import_map', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    source: { type: DataTypes.STRING(40), allowNull: false },
    sourceType: { type: DataTypes.STRING(40), allowNull: false },
    sourceId: { type: DataTypes.STRING(64), allowNull: false },
    targetType: { type: DataTypes.STRING(20), allowNull: false },
    targetId: { type: DataTypes.UUID, allowNull: false },
    createdAt: { type: DataTypes.DATE, allowNull: false }
  })
  await qi.addIndex('import_map', ['source', 'sourceType', 'sourceId'], { unique: true, name: 'import_map_source' })
  await qi.addIndex('import_map', ['targetType', 'targetId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('import_map')
}
