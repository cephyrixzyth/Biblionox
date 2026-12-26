import { DataTypes, type QueryInterface } from 'sequelize'

// The browsers and apps each person has signed in from, so a sign-in from a new one can be told
// about. Kept apart from the sessions, which are cleared away some time after they end.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('known_devices', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    // A hash of the random mark the browser keeps in a cookie.
    markHash: { type: DataTypes.STRING(64), allowNull: false },
    client: { type: DataTypes.STRING(200), allowNull: true },
    ip: { type: DataTypes.STRING(64), allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    lastSeenAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('known_devices', ['userId', 'markHash'], { unique: true, name: 'known_devices_user_mark' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('known_devices')
}
