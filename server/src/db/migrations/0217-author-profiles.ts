import { DataTypes, type QueryInterface } from 'sequelize'

// Who an author was: their life, dates, prizes and where their picture is. A row with no source
// says they were looked for and not found, or taken off, so they aren't looked for again.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('author_profiles', {
    contributorId: { type: DataTypes.UUID, primaryKey: true, allowNull: false, references: { model: 'contributors', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    source: { type: DataTypes.STRING(200), allowNull: true },
    life: { type: DataTypes.TEXT, allowNull: true },
    born: { type: DataTypes.STRING(60), allowNull: true },
    died: { type: DataTypes.STRING(60), allowNull: true },
    awards: { type: DataTypes.TEXT, allowNull: true },
    pictureUrl: { type: DataTypes.STRING(300), allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('author_profiles')
}
