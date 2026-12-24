import { DataTypes, type QueryInterface } from 'sequelize'

// Sign-in for AI assistants that can't be given an API key: the person approves the assistant in
// their browser, and it gets a short-lived key of its own that only works at the assistants'
// address. `oauth_clients` holds assistants that registered themselves, `oauth_grants` what each
// person has approved.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.addColumn('api_keys', 'audience', { type: DataTypes.STRING(20), allowNull: true })
  await qi.addColumn('api_keys', 'grantId', { type: DataTypes.UUID, allowNull: true })
  await qi.addIndex('api_keys', ['grantId'])
  await qi.createTable('oauth_clients', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    name: { type: DataTypes.STRING(200), allowNull: false },
    redirectUris: { type: DataTypes.TEXT, allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    lastUsedAt: { type: DataTypes.DATE(3), allowNull: true }
  })
  await qi.createTable('oauth_grants', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false },
    clientId: { type: DataTypes.STRING(500), allowNull: false },
    clientName: { type: DataTypes.STRING(200), allowNull: false },
    readOnly: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    refreshHash: { type: DataTypes.STRING(64), allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    lastUsedAt: { type: DataTypes.DATE(3), allowNull: false },
    revokedAt: { type: DataTypes.DATE(3), allowNull: true }
  })
  await qi.addIndex('oauth_grants', ['userId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('oauth_grants')
  await qi.dropTable('oauth_clients')
  await qi.removeIndex('api_keys', ['grantId'])
  await qi.removeColumn('api_keys', 'grantId')
  await qi.removeColumn('api_keys', 'audience')
}
