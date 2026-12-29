import { DataTypes, type QueryInterface } from 'sequelize'

// Folders on another computer (WebDAV or SFTP) whose books are copied into a library.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('remote_folders', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    libraryId: { type: DataTypes.UUID, allowNull: false, references: { model: 'libraries', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    kind: { type: DataTypes.STRING(10), allowNull: false },
    url: { type: DataTypes.TEXT, allowNull: false },
    username: { type: DataTypes.STRING(200), allowNull: true },
    // Kept encrypted.
    password: { type: DataTypes.TEXT, allowNull: true },
    privateKey: { type: DataTypes.TEXT, allowNull: true },
    // The SFTP server's own key when it was added: another one there later isn't the same server.
    hostKey: { type: DataTypes.STRING(100), allowNull: true },
    // Where the copies are kept.
    folder: { type: DataTypes.TEXT, allowNull: false },
    // Whether copies go when their file has gone from the other computer.
    removeGone: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    checkedAt: { type: DataTypes.DATE(3), allowNull: true },
    lastError: { type: DataTypes.TEXT, allowNull: true },
    report: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('remote_folders')
}
