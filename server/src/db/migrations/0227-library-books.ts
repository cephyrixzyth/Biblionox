import { DataTypes, type QueryInterface } from 'sequelize'

// Books someone has out from a public library, or from a friend, and when each is due back.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('library_books', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    title: { type: DataTypes.STRING(300), allowNull: false },
    author: { type: DataTypes.STRING(300), allowNull: true },
    place: { type: DataTypes.STRING(200), allowNull: true },
    note: { type: DataTypes.STRING(500), allowNull: true },
    // A day, as YYYY-MM-DD: a due date is the same day wherever the server is.
    dueOn: { type: DataTypes.STRING(10), allowNull: true },
    renewals: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    returnedAt: { type: DataTypes.DATE(3), allowNull: true },
    // The due date the last reminder was about, and whether it said it was late.
    reminded: { type: DataTypes.STRING(20), allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('library_books', ['userId', 'returnedAt'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('library_books')
}
