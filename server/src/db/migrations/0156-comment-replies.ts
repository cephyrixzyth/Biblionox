import { DataTypes, type QueryInterface } from 'sequelize'

// The comment that a comment answers. No foreign key, because SQL Server refuses one from a table
// to itself beside the cascade from users; a comment whose answered one is gone stands on its own.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('social_comments', 'parentId', { type: DataTypes.UUID, allowNull: true })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.removeColumn('social_comments', 'parentId')
}
