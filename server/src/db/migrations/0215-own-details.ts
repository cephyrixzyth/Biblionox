import { DataTypes, type QueryInterface } from 'sequelize'

const ref = (model: string) => ({ type: DataTypes.UUID, allowNull: false, references: { model, key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' })
const stamps = () => ({ createdAt: { type: DataTypes.DATE(3), allowNull: false }, updatedAt: { type: DataTypes.DATE(3), allowNull: false } })

// What each person notes about a book for themselves, and when they like to read.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('book_details', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: ref('users'),
    workId: ref('works'),
    source: { type: DataTypes.STRING(120), allowNull: true },
    status: { type: DataTypes.STRING(60), allowNull: true },
    heat: { type: DataTypes.INTEGER, allowNull: true },
    tropes: { type: DataTypes.TEXT, allowNull: true },
    fields: { type: DataTypes.TEXT, allowNull: true },
    thoughts: { type: DataTypes.TEXT, allowNull: true },
    ...stamps()
  })
  await qi.addIndex('book_details', ['userId', 'workId'], { unique: true, name: 'book_details_user_work' })
  await qi.addIndex('book_details', ['workId'])
  await qi.createTable('reading_habits', {
    userId: { ...ref('users'), primaryKey: true },
    remindAt: { type: DataTypes.STRING(5), allowNull: true },
    remindDays: { type: DataTypes.TEXT, allowNull: true },
    restDays: { type: DataTypes.TEXT, allowNull: true },
    tz: { type: DataTypes.STRING(64), allowNull: false },
    remindedOn: { type: DataTypes.STRING(10), allowNull: true },
    ...stamps()
  })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('reading_habits')
  await qi.dropTable('book_details')
}
