import { DataTypes, type QueryInterface } from 'sequelize'

// When a comment was last changed by its writer, so others can see that it was.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('social_comments', 'editedAt', { type: DataTypes.DATE(3), allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeColumn('social_comments', 'editedAt')
}
