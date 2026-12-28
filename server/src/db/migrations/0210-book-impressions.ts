import { DataTypes, type QueryInterface } from 'sequelize'

const ref = (model: string) => ({ type: DataTypes.UUID, allowNull: false, references: { model, key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' })

// What each person found a book like: stars for its parts, moods, pace and content notes, as JSON.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('book_impressions', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: ref('users'),
    workId: ref('works'),
    aspects: { type: DataTypes.TEXT, allowNull: true },
    moods: { type: DataTypes.TEXT, allowNull: true },
    pace: { type: DataTypes.STRING(12), allowNull: true },
    contentNotes: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('book_impressions', ['userId', 'workId'], { unique: true, name: 'book_impressions_user_work' })
  await qi.addIndex('book_impressions', ['workId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('book_impressions')
}
