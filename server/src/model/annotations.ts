import { DataTypes, Model, type Sequelize } from 'sequelize'
import { uuidKey } from './columns.js'

export const ANNOTATION_KINDS = ['highlight', 'note', 'bookmark', 'drawing'] as const
export type AnnotationKind = (typeof ANNOTATION_KINDS)[number]

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class Annotation extends Model<any, any> {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class AnnotationTopic extends Model<any, any> {}

export function initAnnotationModel(sequelize: Sequelize) {
  Annotation.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      workId: DataTypes.UUID,
      holdingId: DataTypes.UUID,
      kind: { type: DataTypes.STRING(20), allowNull: false, validate: { isIn: [ANNOTATION_KINDS as unknown as string[]] } },
      text: DataTypes.TEXT,
      note: DataTypes.TEXT,
      locator: DataTypes.TEXT,
      data: DataTypes.TEXT('long'),
      chapter: DataTypes.STRING(500),
      color: DataTypes.STRING(30),
      source: { type: DataTypes.STRING(40), allowNull: false },
      externalKey: { type: DataTypes.STRING(128), allowNull: false },
      bookTitle: DataTypes.STRING(500),
      bookAuthor: DataTypes.STRING(255),
      /** Left out of the highlight of the day. */
      skipDaily: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      deletedAt: DataTypes.DATE(3),
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'annotations' }
  )
  AnnotationTopic.init(
    {
      id: uuidKey,
      annotationId: { type: DataTypes.UUID, allowNull: false },
      userId: { type: DataTypes.UUID, allowNull: false },
      name: { type: DataTypes.STRING(60), allowNull: false },
      norm: { type: DataTypes.STRING(60), allowNull: false }
    },
    { sequelize, tableName: 'annotation_topics', timestamps: false }
  )
  // Said here so a database copy fills annotations first.
  AnnotationTopic.belongsTo(Annotation, { foreignKey: 'annotationId', onDelete: 'CASCADE' })
}
