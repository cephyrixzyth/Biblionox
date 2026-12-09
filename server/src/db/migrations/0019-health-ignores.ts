import { DataTypes, type QueryInterface } from 'sequelize'

// Health issues someone chose to ignore, so they stop showing up.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('health_ignores', {
    issue: { type: DataTypes.STRING(200), primaryKey: true, allowNull: false },
    createdAt: { type: DataTypes.DATE, allowNull: false }
  })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('health_ignores')
}
