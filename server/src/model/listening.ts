import { DataTypes, Model, type Sequelize } from 'sequelize'
import { jsonColumn, uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class PlayQueueItem extends Model<any, any> {}
export class Playlist extends Model<any, any> {}
export class PlaylistItem extends Model<any, any> {}
export class ListeningSetting extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Called from initModels. */
export function initListeningModels(sequelize: Sequelize) {
  PlayQueueItem.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      workId: { type: DataTypes.UUID, allowNull: false },
      holdingId: { type: DataTypes.UUID, allowNull: true },
      position: { type: DataTypes.INTEGER, allowNull: false },
      createdAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'play_queue_items', updatedAt: false }
  )
  Playlist.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      name: { type: DataTypes.STRING(120), allowNull: false },
      description: { type: DataTypes.TEXT, allowNull: true },
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'playlists' }
  )
  PlaylistItem.init(
    {
      id: uuidKey,
      playlistId: { type: DataTypes.UUID, allowNull: false },
      workId: { type: DataTypes.UUID, allowNull: false },
      position: { type: DataTypes.INTEGER, allowNull: false },
      createdAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'playlist_items', updatedAt: false }
  )
  ListeningSetting.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      workId: { type: DataTypes.UUID, allowNull: true },
      settings: { ...jsonColumn('settings', {}), allowNull: false },
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'listening_settings' }
  )
}
