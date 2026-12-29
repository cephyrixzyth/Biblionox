import { DataTypes, type QueryInterface } from 'sequelize'

// Recordings and pictures people keep with a book: a voice note, a photo of a page, or a whole book read aloud for someone.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('work_media', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    workId: { type: DataTypes.UUID, allowNull: false, references: { model: 'works', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    kind: { type: DataTypes.STRING(10), allowNull: false },
    title: { type: DataTypes.STRING(200), allowNull: true },
    // Where in the book it belongs, in the person's own words: "Chapter 3" or "page 40".
    place: { type: DataTypes.STRING(100), allowNull: true },
    shared: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // The file's name in the media folder.
    file: { type: DataTypes.STRING(60), allowNull: false },
    size: { type: DataTypes.INTEGER, allowNull: false },
    seconds: { type: DataTypes.INTEGER, allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('work_media', ['workId'])
  await qi.addIndex('work_media', ['userId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('work_media')
}
