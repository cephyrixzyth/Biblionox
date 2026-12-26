import { DataTypes, type QueryInterface } from 'sequelize'

// How a person wants words said by a synthetic voice: everywhere, or in one book or series.
// workId and seriesId are plain columns (no foreign key), to keep one cascade path for SQL Server.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('pronunciations', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'users', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    workId: { type: DataTypes.UUID, allowNull: true },
    seriesId: { type: DataTypes.UUID, allowNull: true },
    term: { type: DataTypes.STRING(100), allowNull: false },
    say: { type: DataTypes.STRING(200), allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('pronunciations', ['userId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('pronunciations')
}
