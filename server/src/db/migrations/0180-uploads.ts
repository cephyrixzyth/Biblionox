import { DataTypes, type QueryInterface } from 'sequelize'

// Books on their way in from someone's browser, one row a file. The parts received so far are on
// disk beside the inbox; the row says whose they are and how big the whole file will be.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('uploads', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    name: { type: DataTypes.STRING(255), allowNull: false },
    folder: { type: DataTypes.STRING(255), allowNull: true },
    size: { type: DataTypes.BIGINT, allowNull: false },
    // When the file was last changed on the person's computer: tells two files of one name and size apart.
    modified: { type: DataTypes.BIGINT, allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    // Set once it is in the inbox.
    doneAt: { type: DataTypes.DATE(3), allowNull: true }
  })
  await qi.addIndex('uploads', ['userId'], { name: 'uploads_user' })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('uploads')
}
