import { DataTypes, type QueryInterface } from 'sequelize'

// Accounts at a single sign-on provider linked to a Biblionox account.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('user_identities', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    provider: { type: DataTypes.STRING(40), allowNull: false },
    subject: { type: DataTypes.STRING(255), allowNull: false },
    email: { type: DataTypes.STRING(255), allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    lastLoginAt: { type: DataTypes.DATE(3), allowNull: true }
  })
  await qi.addIndex('user_identities', ['provider', 'subject'], { unique: true, name: 'user_identities_provider_subject' })
  await qi.addIndex('user_identities', ['userId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('user_identities')
}
