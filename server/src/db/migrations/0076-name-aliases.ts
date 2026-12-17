import { DataTypes, type QueryInterface } from 'sequelize'

// Other spellings of a person or series that were merged into one, so a later scan or metadata
// match that uses the old spelling finds the kept one instead of making it again.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('name_aliases', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    kind: { type: DataTypes.STRING(20), allowNull: false },
    // The name as compared (case, accents, punctuation and word order folded), cut to fit an index.
    nameKey: { type: DataTypes.STRING(190), allowNull: false },
    name: { type: DataTypes.STRING(500), allowNull: false },
    targetId: { type: DataTypes.UUID, allowNull: false },
    createdAt: { type: DataTypes.DATE, allowNull: false }
  })
  await qi.addIndex('name_aliases', ['kind', 'nameKey'], { unique: true, name: 'name_aliases_kind_key' })
  await qi.addIndex('name_aliases', ['targetId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('name_aliases')
}
