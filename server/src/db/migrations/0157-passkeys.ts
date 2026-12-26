import { DataTypes, type QueryInterface } from 'sequelize'

// Passkeys people sign in with. The key's own id can be over a thousand characters, more than some
// databases will index, so it is found by its hash.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('passkeys', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    name: { type: DataTypes.STRING(120), allowNull: false },
    credentialHash: { type: DataTypes.STRING(64), allowNull: false },
    credentialId: { type: DataTypes.TEXT, allowNull: false },
    publicKey: { type: DataTypes.TEXT, allowNull: false },
    // The site the key was made for; a browser only offers it there.
    site: { type: DataTypes.STRING(255), allowNull: false },
    counter: { type: DataTypes.BIGINT, allowNull: false, defaultValue: 0 },
    transports: { type: DataTypes.STRING(200), allowNull: false, defaultValue: '' },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    lastUsedAt: { type: DataTypes.DATE(3), allowNull: true }
  })
  await qi.addIndex('passkeys', ['credentialHash'], { unique: true })
  await qi.addIndex('passkeys', ['userId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('passkeys')
}
