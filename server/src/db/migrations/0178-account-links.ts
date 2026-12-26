import { DataTypes, type QueryInterface } from 'sequelize'

// Links that let someone in once: to choose a new password, or to make an account they were invited
// to. Only a hash of each link's code is kept. And an address to send a person's reset link to.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('users', 'email', { type: DataTypes.STRING(255), allowNull: true })
  await qi.createTable('account_links', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    // reset or invite
    kind: { type: DataTypes.STRING(20), allowNull: false },
    tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    // Whose password a reset link is for; empty on an invite.
    userId: { type: DataTypes.UUID, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    // The admin who made it; empty when the person asked by mail. No reference: a second one to users.
    createdBy: { type: DataTypes.UUID, allowNull: true },
    note: { type: DataTypes.STRING(200), allowNull: true },
    role: { type: DataTypes.STRING(20), allowNull: true },
    access: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    expiresAt: { type: DataTypes.DATE(3), allowNull: false },
    usedAt: { type: DataTypes.DATE(3), allowNull: true },
    // The name of the account an invite became.
    usedBy: { type: DataTypes.STRING(100), allowNull: true }
  })
  await qi.addIndex('account_links', ['userId'], { name: 'account_links_user' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('account_links')
  // On SQLite, removeColumn rebuilds the table (see 0145).
  if (qi.sequelize.getDialect() === 'sqlite') await qi.sequelize.query('ALTER TABLE `users` DROP COLUMN `email`')
  else await qi.removeColumn('users', 'email')
}
