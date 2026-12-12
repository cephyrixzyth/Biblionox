import { DataTypes, type QueryInterface } from 'sequelize'

// Signed-in sessions: one row per sign-in, so people can see where they are signed in and sign
// any of them out. Each token names its session.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('auth_sessions', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    // password, two-factor, sso, proxy, setup or qr
    method: { type: DataTypes.STRING(20), allowNull: false },
    client: { type: DataTypes.STRING(200), allowNull: true },
    ip: { type: DataTypes.STRING(64), allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    lastSeenAt: { type: DataTypes.DATE(3), allowNull: false },
    expiresAt: { type: DataTypes.DATE(3), allowNull: false },
    revokedAt: { type: DataTypes.DATE(3), allowNull: true }
  })
  await qi.addIndex('auth_sessions', ['userId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('auth_sessions')
}
