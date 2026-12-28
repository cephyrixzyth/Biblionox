import { DataTypes, type QueryInterface } from 'sequelize'

// Lines of a reading list a person has already added to the wanted list, so pasting the list
// again doesn't bring back a book they have since stopped wanting.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('reading_list_lines', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE' },
    // The format and the line's ISBN, or title and author.
    key: { type: DataTypes.STRING(191), allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('reading_list_lines', ['userId', 'key'], { unique: true, name: 'reading_list_lines_once' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('reading_list_lines')
}
