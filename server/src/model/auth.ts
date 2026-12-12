import { DataTypes, Model, type Sequelize } from 'sequelize'
import { uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class AuthSession extends Model<any, any> {}
export class ApiKey extends Model<any, any> {}
export class UserIdentity extends Model<any, any> {}
export class UserLibraryGrant extends Model<any, any> {}
export class WorkTag extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

export const SIGN_IN_METHODS = ['password', 'two-factor', 'sso', 'proxy', 'setup', 'qr'] as const
export type SignInMethod = (typeof SIGN_IN_METHODS)[number]

/** Called from initModels. */
export function initAuthModels(sequelize: Sequelize) {
  AuthSession.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      method: { type: DataTypes.STRING(20), allowNull: false },
      client: DataTypes.STRING(200),
      ip: DataTypes.STRING(64),
      createdAt: DataTypes.DATE(3),
      lastSeenAt: { type: DataTypes.DATE(3), allowNull: false },
      expiresAt: { type: DataTypes.DATE(3), allowNull: false },
      revokedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'auth_sessions', updatedAt: false }
  )
  ApiKey.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      name: { type: DataTypes.STRING(120), allowNull: false },
      prefix: { type: DataTypes.STRING(16), allowNull: false, unique: true },
      keyHash: { type: DataTypes.STRING(64), allowNull: false },
      readOnly: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      expiresAt: DataTypes.DATE(3),
      lastUsedAt: DataTypes.DATE(3),
      revokedAt: DataTypes.DATE(3),
      createdAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'api_keys', updatedAt: false }
  )
  UserIdentity.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      provider: { type: DataTypes.STRING(40), allowNull: false },
      subject: { type: DataTypes.STRING(255), allowNull: false },
      email: DataTypes.STRING(255),
      createdAt: DataTypes.DATE(3),
      lastLoginAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'user_identities', updatedAt: false }
  )
  UserLibraryGrant.init(
    { id: uuidKey, userId: { type: DataTypes.UUID, allowNull: false }, libraryId: { type: DataTypes.UUID, allowNull: false }, createdAt: DataTypes.DATE },
    { sequelize, tableName: 'user_library_grants', updatedAt: false }
  )
  WorkTag.init(
    { id: uuidKey, workId: { type: DataTypes.UUID, allowNull: false }, tag: { type: DataTypes.STRING(120), allowNull: false }, createdAt: DataTypes.DATE },
    { sequelize, tableName: 'work_tags', updatedAt: false }
  )
}
