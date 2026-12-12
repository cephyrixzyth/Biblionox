import { DataTypes, type QueryInterface } from 'sequelize'

// Playlists: each person's named, ordered lists of audiobooks, played one after another.
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('playlists', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'users', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    name: { type: DataTypes.STRING(120), allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE(3), allowNull: false },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('playlists', ['userId'])

  await qi.createTable('playlist_items', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    playlistId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'playlists', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    workId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'works', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION'
    },
    position: { type: DataTypes.INTEGER, allowNull: false },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('playlist_items', ['playlistId', 'workId'], { unique: true, name: 'playlist_items_playlist_work' })
  await qi.addIndex('playlist_items', ['workId'])
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('playlist_items')
  await qi.dropTable('playlists')
}
