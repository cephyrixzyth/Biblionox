import { DataTypes, Model, type Sequelize } from 'sequelize'
import { uuidKey } from './columns.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class SocialProfile extends Model<any, any> {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class Recommendation extends Model<any, any> {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class ReadingGroup extends Model<any, any> {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class ReadingGroupMember extends Model<any, any> {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class ReadingGroupNote extends Model<any, any> {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class Achievement extends Model<any, any> {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class SocialFollow extends Model<any, any> {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class SocialLike extends Model<any, any> {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class SocialComment extends Model<any, any> {}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class ReadingGroupPick extends Model<any, any> {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class ReadingGroupVote extends Model<any, any> {}

/** Called from initModels. */
export function initSocialModels(sequelize: Sequelize) {
  // A new object each time: Sequelize writes the column's name into the one it is given.
  const person = () => ({ type: DataTypes.UUID, allowNull: false })
  SocialProfile.init(
    {
      userId: { type: DataTypes.UUID, primaryKey: true },
      share: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      shareHighlights: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      timeZone: { type: DataTypes.STRING(64), allowNull: true },
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'social_profiles' }
  )
  Recommendation.init(
    {
      id: uuidKey,
      fromUserId: person(),
      toUserId: person(),
      workId: { type: DataTypes.UUID, allowNull: false },
      note: { type: DataTypes.TEXT, allowNull: true },
      dismissedAt: { type: DataTypes.DATE(3), allowNull: true },
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'recommendations' }
  )
  ReadingGroup.init(
    {
      id: uuidKey,
      workId: { type: DataTypes.UUID, allowNull: false },
      name: { type: DataTypes.STRING(120), allowNull: true },
      createdBy: person(),
      meetAt: { type: DataTypes.DATE(3), allowNull: true },
      meetPlace: { type: DataTypes.STRING(200), allowNull: true },
      readTo: { type: DataTypes.DOUBLE, allowNull: true },
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'reading_groups' }
  )
  ReadingGroupMember.init(
    {
      id: uuidKey,
      groupId: { type: DataTypes.UUID, allowNull: false },
      userId: person(),
      invitedBy: { type: DataTypes.UUID, allowNull: true },
      joinedAt: { type: DataTypes.DATE(3), allowNull: true },
      createdAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'reading_group_members', updatedAt: false }
  )
  ReadingGroupNote.init(
    {
      id: uuidKey,
      groupId: { type: DataTypes.UUID, allowNull: false },
      userId: person(),
      fraction: { type: DataTypes.DOUBLE, allowNull: false },
      text: { type: DataTypes.TEXT, allowNull: false },
      createdAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'reading_group_notes', updatedAt: false }
  )
  ReadingGroupPick.init(
    { id: uuidKey, groupId: { type: DataTypes.UUID, allowNull: false }, workId: { type: DataTypes.UUID, allowNull: false }, addedBy: person(), createdAt: DataTypes.DATE(3) },
    { sequelize, tableName: 'reading_group_picks', updatedAt: false }
  )
  ReadingGroupVote.init(
    { id: uuidKey, pickId: { type: DataTypes.UUID, allowNull: false }, userId: person(), createdAt: DataTypes.DATE(3) },
    { sequelize, tableName: 'reading_group_votes', updatedAt: false }
  )
  Achievement.init(
    {
      id: uuidKey,
      userId: person(),
      key: { type: DataTypes.STRING(60), allowNull: false },
      earnedAt: { type: DataTypes.DATE(3), allowNull: false }
    },
    { sequelize, tableName: 'achievements', timestamps: false }
  )
  SocialFollow.init(
    { id: uuidKey, followerId: person(), followeeId: person(), createdAt: DataTypes.DATE(3) },
    { sequelize, tableName: 'social_follows', updatedAt: false }
  )
  SocialLike.init(
    { id: uuidKey, itemKey: { type: DataTypes.STRING(120), allowNull: false }, ownerId: person(), userId: person(), createdAt: DataTypes.DATE(3) },
    { sequelize, tableName: 'social_likes', updatedAt: false }
  )
  SocialComment.init(
    {
      id: uuidKey,
      itemKey: { type: DataTypes.STRING(120), allowNull: false },
      ownerId: person(),
      userId: person(),
      text: { type: DataTypes.TEXT, allowNull: false },
      editedAt: { type: DataTypes.DATE(3), allowNull: true },
      parentId: { type: DataTypes.UUID, allowNull: true },
      createdAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'social_comments', updatedAt: false }
  )
}
