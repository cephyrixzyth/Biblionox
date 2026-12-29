import { DataTypes, Model, type Sequelize } from 'sequelize'
import { jsonColumn, uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class AuthSession extends Model<any, any> {}
/** A browser or app someone has signed in from before (see auth/devices.ts). */
export class KnownDevice extends Model<any, any> {}
/** A one-time link to choose a new password or take up an invitation (see auth/links.ts). */
export class AccountLink extends Model<any, any> {}
export class ApiKey extends Model<any, any> {}
/** An assistant that registered itself to ask people for access. */
export class OAuthClient extends Model<any, any> {}
/** An assistant a person has let into their library. */
export class OAuthGrant extends Model<any, any> {}
export class Passkey extends Model<any, any> {}
export class UserIdentity extends Model<any, any> {}
export class UserLibraryGrant extends Model<any, any> {}
export class WorkTag extends Model<any, any> {}
export class WorkGenre extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

export const SIGN_IN_METHODS = ['password', 'two-factor', 'sso', 'proxy', 'setup', 'qr', 'passkey', 'invite', 'directory'] as const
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
  KnownDevice.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      markHash: { type: DataTypes.STRING(64), allowNull: false },
      client: DataTypes.STRING(200),
      ip: DataTypes.STRING(64),
      createdAt: DataTypes.DATE(3),
      lastSeenAt: { type: DataTypes.DATE(3), allowNull: false }
    },
    { sequelize, tableName: 'known_devices', timestamps: false }
  )
  AccountLink.init(
    {
      id: uuidKey,
      kind: { type: DataTypes.STRING(20), allowNull: false },
      tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
      userId: DataTypes.UUID,
      createdBy: DataTypes.UUID,
      note: DataTypes.STRING(200),
      role: DataTypes.STRING(20),
      access: jsonColumn('access', null),
      createdAt: DataTypes.DATE(3),
      expiresAt: { type: DataTypes.DATE(3), allowNull: false },
      usedAt: DataTypes.DATE(3),
      usedBy: DataTypes.STRING(100)
    },
    { sequelize, tableName: 'account_links', updatedAt: false }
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
      // Set on keys given to an assistant the person approved: where the key works, and which approval it came from.
      audience: DataTypes.STRING(20),
      grantId: DataTypes.UUID,
      createdAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'api_keys', updatedAt: false }
  )
  OAuthClient.init(
    {
      id: uuidKey,
      name: { type: DataTypes.STRING(200), allowNull: false },
      redirectUris: jsonColumn('redirectUris', []),
      createdAt: DataTypes.DATE(3),
      lastUsedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'oauth_clients', updatedAt: false }
  )
  OAuthGrant.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      clientId: { type: DataTypes.STRING(500), allowNull: false },
      clientName: { type: DataTypes.STRING(200), allowNull: false },
      readOnly: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      refreshHash: DataTypes.STRING(64),
      createdAt: DataTypes.DATE(3),
      lastUsedAt: { type: DataTypes.DATE(3), allowNull: false },
      revokedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'oauth_grants', updatedAt: false }
  )
  Passkey.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      name: { type: DataTypes.STRING(120), allowNull: false },
      credentialHash: { type: DataTypes.STRING(64), allowNull: false },
      credentialId: { type: DataTypes.TEXT, allowNull: false },
      publicKey: { type: DataTypes.TEXT, allowNull: false },
      site: { type: DataTypes.STRING(255), allowNull: false },
      counter: { type: DataTypes.BIGINT, allowNull: false, defaultValue: 0 },
      transports: { type: DataTypes.STRING(200), allowNull: false, defaultValue: '' },
      createdAt: DataTypes.DATE(3),
      lastUsedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'passkeys', updatedAt: false }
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
  WorkGenre.init(
    { id: uuidKey, workId: { type: DataTypes.UUID, allowNull: false }, genre: { type: DataTypes.STRING(120), allowNull: false }, name: { type: DataTypes.STRING(120), allowNull: false }, createdAt: DataTypes.DATE(3) },
    { sequelize, tableName: 'work_genres', updatedAt: false }
  )
}
