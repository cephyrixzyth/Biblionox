import { DataTypes, type QueryInterface } from 'sequelize'

// Each person's choice to share their reading with the other people on this server.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('social_profiles', {
    userId: { type: DataTypes.UUID, primaryKey: true, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    share: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // The time zone their days are counted in, for streaks worked out while they are away.
    timeZone: { type: DataTypes.STRING(64), allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('social_profiles')
}
