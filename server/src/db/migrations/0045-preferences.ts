import { DataTypes, type QueryInterface } from 'sequelize'

// Each person's preferences that follow them between devices: interface language and reader
// settings (layout, keys, read-aloud voice), as JSON.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('user_preferences', {
    userId: {
      type: DataTypes.UUID,
      primaryKey: true,
      allowNull: false,
      references: { model: 'users', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    locale: { type: DataTypes.STRING(35), allowNull: true },
    reader: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('user_preferences')
}
