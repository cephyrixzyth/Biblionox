import { DataTypes, type QueryInterface } from 'sequelize'

// Player settings that follow a person between devices: their defaults (workId null) and
// per-book overrides such as speed. settings is JSON in a TEXT column.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('listening_settings', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'users', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    workId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: { model: 'works', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    settings: { type: DataTypes.TEXT, allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('listening_settings', ['userId', 'workId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('listening_settings')
}
