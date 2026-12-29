import { DataTypes, Model, type Sequelize } from 'sequelize'
import { uuidKey } from './columns.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class LibraryBook extends Model<any, any> {}

/** Called from initModels. */
export function initLibraryBookModels(sequelize: Sequelize) {
  LibraryBook.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      title: { type: DataTypes.STRING(300), allowNull: false },
      author: DataTypes.STRING(300),
      place: DataTypes.STRING(200),
      note: DataTypes.STRING(500),
      dueOn: DataTypes.STRING(10),
      renewals: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      returnedAt: DataTypes.DATE(3),
      reminded: DataTypes.STRING(20)
    },
    { sequelize, tableName: 'library_books' }
  )
}
