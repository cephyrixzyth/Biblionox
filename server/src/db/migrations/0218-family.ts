import { DataTypes, type QueryInterface } from 'sequelize'

const user = () => ({ model: 'users', key: 'id' })
const stamps = () => ({ createdAt: { type: DataTypes.DATE(3), allowNull: false }, updatedAt: { type: DataTypes.DATE(3), allowNull: false } })

// For children's accounts: how long and until when they may read, and stickers for them.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('family_limits', {
    userId: { type: DataTypes.UUID, primaryKey: true, allowNull: false, references: user(), onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    dailyMinutes: { type: DataTypes.INTEGER, allowNull: true },
    quietFrom: { type: DataTypes.STRING(5), allowNull: true },
    quietTo: { type: DataTypes.STRING(5), allowNull: true },
    tz: { type: DataTypes.STRING(64), allowNull: false },
    ...stamps()
  })
  await qi.createTable('stickers', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false, references: user(), onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    // The giver's name rather than their account, so a sticker outlasts it.
    givenBy: { type: DataTypes.STRING(100), allowNull: false },
    picture: { type: DataTypes.STRING(16), allowNull: false },
    note: { type: DataTypes.STRING(200), allowNull: true },
    seen: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    ...stamps()
  })
  await qi.addIndex('stickers', ['userId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('stickers')
  await qi.dropTable('family_limits')
}
