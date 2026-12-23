import { DataTypes, type QueryInterface } from 'sequelize'

// Achievements a person has earned from their reading journal. Once earned, kept.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('achievements', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    key: { type: DataTypes.STRING(60), allowNull: false },
    earnedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('achievements', ['userId', 'key'], { unique: true, name: 'achievements_user_key' })
  await qi.addIndex('achievements', ['earnedAt'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('achievements')
}
