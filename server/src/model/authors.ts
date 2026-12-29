import { DataTypes, Model, type Sequelize } from 'sequelize'
import { jsonColumn } from './columns.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class AuthorProfile extends Model<any, any> {}

/** Called from initModels. */
export function initAuthorModels(sequelize: Sequelize) {
  AuthorProfile.init(
    {
      contributorId: { type: DataTypes.UUID, primaryKey: true },
      source: DataTypes.STRING(200),
      life: DataTypes.TEXT,
      born: DataTypes.STRING(60),
      died: DataTypes.STRING(60),
      awards: jsonColumn('awards', []),
      pictureUrl: DataTypes.STRING(300),
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'author_profiles' }
  )
}
