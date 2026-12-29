import { DataTypes, Model, type Sequelize } from 'sequelize'
import { jsonColumn, uuidKey } from './columns.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class ReadingShelf extends Model<any, any> {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class ReadingShelfItem extends Model<any, any> {}

export const SHELF_KINDS = ['manual', 'smart'] as const
export type ShelfKind = (typeof SHELF_KINDS)[number]

/** Called from initModels. */
export function initShelfModels(sequelize: Sequelize) {
  ReadingShelf.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      name: { type: DataTypes.STRING(120), allowNull: false },
      kind: { type: DataTypes.STRING(10), allowNull: false, validate: { isIn: [SHELF_KINDS as unknown as string[]] } },
      rules: jsonColumn('rules', null),
      parentId: DataTypes.UUID,
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'reading_shelves' }
  )
  ReadingShelfItem.init(
    {
      id: uuidKey,
      shelfId: { type: DataTypes.UUID, allowNull: false },
      workId: { type: DataTypes.UUID, allowNull: false },
      /** Where it stands in the order the shelf was given; null for one put on since. */
      position: DataTypes.INTEGER,
      createdAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'reading_shelf_items', updatedAt: false }
  )
}
