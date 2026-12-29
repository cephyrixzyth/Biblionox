import { DataTypes, Model, type ModelAttributes, type Sequelize } from 'sequelize'
import {
  CONTRIBUTOR_ROLES,
  FORMATS,
  HOLDING_KINDS,
  LIBRARY_TYPES,
  LINK_TYPES,
  METADATA_ENTITIES,
  MONITOR_STATUSES,
  SERIES_KINDS
} from './types.js'
import { initAcquisitionModels } from './acquisition.js'
import { initOutsideModels } from './outside.js'
import { initAuthModels } from './auth.js'
import { initStoreModels } from './stores.js'
import { initComicModels } from './comics.js'
import { initAnnotationModel } from './annotations.js'
import { initShelfModels } from './shelves.js'
import { initAuthorModels } from './authors.js'
import { initFamilyModels } from './family.js'
import { initWorkChangeModel } from './work-changes.js'
import { initWorkPartModels } from './work-parts.js'
import { initLibraryBookModels } from './library-books.js'
import { initWorkMediaModels } from './work-media.js'
import { initSocialModels } from './social.js'
import { initImpressionModels } from './impressions.js'
import { initDiscoveryModels } from './discovery.js'
import { initNoctifluxModels } from './noctiflux.js'
import { initListeningModels } from './listening.js'
import { initPodcastModels } from './podcasts.js'
import { initWebModels } from './web.js'
import { initTrackerModels } from './trackers.js'
import { Read, ReadingSession, WorkUserState, initJournalModels } from './journal.js'
import { initReadingModels } from './reading.js'
import { initNotifyModels } from './notify.js'
import { initSearchModels } from './search.js'
import { initPeriodicalIssue } from './periodicals.js'
import { initHousekeepingModels } from './housekeeping.js'
import { initReadAlongModel } from './readalong.js'
import { initSyncModels } from './sync.js'

/** A TEXT column holding JSON, so every database stores it the same way. */
function json(field: string, fallback: unknown = null) {
  return {
    type: DataTypes.TEXT,
    allowNull: true,
    get(this: Model) {
      const raw = this.getDataValue(field) as string | null
      return raw == null ? fallback : JSON.parse(raw)
    },
    set(this: Model, value: unknown) {
      this.setDataValue(field, value == null ? null : JSON.stringify(value))
    }
  }
}

const oneOf = (values: readonly string[]) => ({ isIn: [values as string[]] })
const uuid = { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 }
const monitoring: ModelAttributes = {
  status: { type: DataTypes.STRING(20), allowNull: true, validate: oneOf(MONITOR_STATUSES) },
  monitored: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  excluded: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export class User extends Model<any, any> {}
export class Library extends Model<any, any> {}
export class Work extends Model<any, any> {}
export class Contributor extends Model<any, any> {}
export class Series extends Model<any, any> {}
export class ComicListSource extends Model {}
export class WorkContributor extends Model<any, any> {}
export class WorkSeries extends Model<any, any> {}
export class Edition extends Model<any, any> {}
export class EditionContributor extends Model<any, any> {}
export class Holding extends Model<any, any> {}
export class File extends Model<any, any> {}
export class ProgressEvent extends Model<any, any> {}
export class Loan extends Model<any, any> {}
export class MetadataValue extends Model<any, any> {}
export class ImportMap extends Model<any, any> {}
export class Setting extends Model<any, any> {}
export class Job extends Model<any, any> {}
export class PluginRecord extends Model<any, any> {}
export class PluginScope extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

export function initModels(sequelize: Sequelize) {
  const opts = (tableName: string, timestamps = true) => ({ sequelize, tableName, timestamps })

  User.init(
    {
      id: uuid,
      username: { type: DataTypes.STRING(100), allowNull: false, unique: true },
      passwordHash: DataTypes.STRING(255),
      // Where a link to choose a new password is sent. Never shown to other people.
      email: DataTypes.STRING(255),
      role: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'user', validate: oneOf(['admin', 'user', 'requester', 'guest']) },
      // What this person may see and do (see auth/access.ts).
      allLibraries: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      canDownload: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      maxAgeRating: { type: DataTypes.INTEGER, allowNull: true, validate: { min: 0, max: 21 } },
      includeUnrated: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      hiddenTags: json('hiddenTags', []),
      kidsMode: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      kidsPinHash: DataTypes.STRING(255),
      disabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      tokensValidAfter: DataTypes.DATE(3),
      // Two-step sign-in (see auth/totp.ts).
      totpSecret: DataTypes.TEXT,
      totpEnabledAt: DataTypes.DATE(3),
      totpLastStep: DataTypes.INTEGER,
      recoveryCodes: json('recoveryCodes', [])
    },
    opts('users')
  )

  Library.init(
    {
      id: uuid,
      name: { type: DataTypes.STRING(255), allowNull: false },
      type: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(LIBRARY_TYPES) },
      folders: json('folders', []),
      settings: json('settings', {})
    },
    opts('libraries')
  )

  Work.init(
    {
      id: uuid,
      title: { type: DataTypes.STRING(500), allowNull: false },
      sortTitle: DataTypes.STRING(500),
      subtitle: DataTypes.STRING(500),
      description: DataTypes.TEXT,
      language: DataTypes.STRING(35),
      externalIds: json('externalIds', {}),
      // Dewey and Library of Congress (see library/classification.ts).
      ddc: DataTypes.STRING(24),
      lcc: DataTypes.STRING(60),
      lccSort: DataTypes.STRING(80),
      ageRating: { type: DataTypes.INTEGER, allowNull: true, validate: { min: 0, max: 21 } },
      missingSince: DataTypes.DATE,
      missingChecks: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      ...monitoring,
      // Milliseconds, as covers are asked for by change time (see migration 0061).
      updatedAt: DataTypes.DATE(3)
    },
    opts('works')
  )

  Contributor.init(
    { id: uuid, name: { type: DataTypes.STRING(255), allowNull: false }, sortName: DataTypes.STRING(255), externalIds: json('externalIds', {}) },
    opts('contributors')
  )

  Series.init(
    {
      id: uuid,
      name: { type: DataTypes.STRING(500), allowNull: false },
      kind: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'series', validate: oneOf(SERIES_KINDS) },
      description: DataTypes.TEXT,
      parentId: DataTypes.UUID,
      parentPlace: DataTypes.STRING(20),
      externalIds: json('externalIds', {}),
      ...monitoring
    },
    opts('series')
  )

  const role = { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(CONTRIBUTOR_ROLES) }
  WorkContributor.init({ id: uuid, role, position: { type: DataTypes.INTEGER, defaultValue: 0 } }, opts('work_contributors', false))
  EditionContributor.init({ id: uuid, role, position: { type: DataTypes.INTEGER, defaultValue: 0 } }, opts('edition_contributors', false))
  WorkSeries.init({ id: uuid, position: DataTypes.STRING(20) }, opts('work_series', false))

  Edition.init(
    {
      id: uuid,
      format: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(FORMATS) },
      language: DataTypes.STRING(35),
      publisher: DataTypes.STRING(255),
      releaseDate: DataTypes.STRING(10),
      isbn: DataTypes.STRING(17),
      asin: DataTypes.STRING(20),
      abridged: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      durationSec: DataTypes.DOUBLE,
      pageCount: DataTypes.INTEGER,
      linkType: { type: DataTypes.STRING(20), validate: oneOf(LINK_TYPES) },
      ...monitoring
    },
    opts('editions')
  )

  Holding.init(
    {
      id: uuid,
      kind: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(HOLDING_KINDS) },
      store: DataTypes.STRING(40),
      storeRef: DataTypes.STRING(255),
      room: DataTypes.STRING(120),
      shelf: DataTypes.STRING(120),
      condition: DataTypes.STRING(40),
      boughtOn: DataTypes.STRING(10),
      price: DataTypes.DOUBLE,
      currency: DataTypes.STRING(3),
      signed: DataTypes.BOOLEAN,
      firstEdition: DataTypes.BOOLEAN,
      note: DataTypes.STRING(1000),
      folder: DataTypes.TEXT,
      shelfId: DataTypes.UUID
    },
    opts('holdings')
  )

  File.init(
    {
      id: uuid,
      path: { type: DataTypes.TEXT, allowNull: false },
      pathHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
      size: DataTypes.BIGINT,
      contentHash: DataTypes.STRING(64),
      mtime: DataTypes.DATE,
      mime: DataTypes.STRING(100),
      trackIndex: DataTypes.INTEGER,
      durationSec: DataTypes.DOUBLE,
      chapters: json('chapters', []),
      tags: json('tags', {}),
      // What the scan read from inside the file, and the file's change time when it did.
      detailsMtime: DataTypes.DATE(3),
      details: json('details', null),
      // Size and a hash of both ends (see library/moved.ts), and the change time when it was taken.
      fingerprint: DataTypes.STRING(64),
      fingerprintMtime: DataTypes.DATE(3)
    },
    opts('files')
  )

  ProgressEvent.init(
    {
      id: uuid,
      fraction: { type: DataTypes.DOUBLE, allowNull: false, defaultValue: 0, validate: { min: 0, max: 1 } },
      positionSec: DataTypes.DOUBLE,
      locator: DataTypes.TEXT,
      finished: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      device: DataTypes.STRING(120),
      at: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW }
    },
    opts('progress_events', false)
  )

  Loan.init(
    {
      id: uuid,
      borrower: { type: DataTypes.STRING(255), allowNull: false },
      outAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
      dueAt: DataTypes.DATE,
      returnedAt: DataTypes.DATE,
      note: DataTypes.TEXT,
      contact: DataTypes.STRING(255),
      remindedAt: DataTypes.DATE
    },
    opts('loans')
  )

  MetadataValue.init(
    {
      id: uuid,
      entityType: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(METADATA_ENTITIES) },
      entityId: { type: DataTypes.UUID, allowNull: false },
      field: { type: DataTypes.STRING(60), allowNull: false },
      source: { type: DataTypes.STRING(80), allowNull: false },
      value: json('value')
    },
    opts('metadata_values')
  )

  ImportMap.init(
    {
      id: uuid,
      source: { type: DataTypes.STRING(40), allowNull: false },
      sourceType: { type: DataTypes.STRING(40), allowNull: false },
      sourceId: { type: DataTypes.STRING(64), allowNull: false },
      targetType: { type: DataTypes.STRING(20), allowNull: false },
      targetId: { type: DataTypes.UUID, allowNull: false }
    },
    { sequelize, tableName: 'import_map', updatedAt: false }
  )

  Setting.init(
    { key: { type: DataTypes.STRING(100), primaryKey: true }, value: DataTypes.TEXT },
    { sequelize, tableName: 'settings', createdAt: false }
  )

  Job.init(
    {
      id: uuid,
      type: { type: DataTypes.STRING(80), allowNull: false },
      status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'queued', validate: oneOf(['queued', 'running', 'paused', 'done', 'failed', 'cancelled']) },
      stage: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      payload: json('payload', {}),
      state: json('state', {}),
      progress: { type: DataTypes.DOUBLE, allowNull: false, defaultValue: 0 },
      attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      maxAttempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 3 },
      error: DataTypes.TEXT,
      runAfter: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW },
      lockedBy: DataTypes.STRING(64),
      lockedAt: DataTypes.DATE(3),
      finishedAt: DataTypes.DATE(3),
      createdAt: DataTypes.DATE(3),
      updatedAt: DataTypes.DATE(3)
    },
    opts('jobs')
  )

  PluginRecord.init(
    {
      id: { type: DataTypes.STRING(120), primaryKey: true },
      version: { type: DataTypes.STRING(40), allowNull: false },
      origin: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(['builtin', 'folder', 'url']) },
      sourceUrl: DataTypes.TEXT,
      manifest: json('manifest', {}),
      grantedPermissions: json('grantedPermissions', []),
      enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }
    },
    opts('plugins')
  )

  PluginScope.init(
    {
      id: uuid,
      pluginId: { type: DataTypes.STRING(120), allowNull: false },
      scope: { type: DataTypes.STRING(60), allowNull: false },
      enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      settings: json('settings', {})
    },
    opts('plugin_scopes')
  )

  // Associations. Foreign keys and delete rules live in the migrations.
  const fk = (name: string) => ({ foreignKey: { name, allowNull: false } })
  Work.hasMany(Edition, { ...fk('workId'), as: 'editions' })
  Edition.belongsTo(Work, { ...fk('workId'), as: 'work' })
  Edition.belongsTo(Edition, { foreignKey: 'linkedEditionId', as: 'linkedEdition' })
  Edition.hasMany(Holding, { ...fk('editionId'), as: 'holdings' })
  Holding.belongsTo(Edition, { ...fk('editionId'), as: 'edition' })
  Library.hasMany(Holding, { foreignKey: 'libraryId', as: 'holdings' })
  Holding.belongsTo(Library, { foreignKey: 'libraryId', as: 'library' })
  Holding.hasMany(File, { ...fk('holdingId'), as: 'files' })
  File.belongsTo(Holding, { ...fk('holdingId'), as: 'holding' })
  Holding.hasMany(ProgressEvent, { ...fk('holdingId'), as: 'progressEvents' })
  ProgressEvent.belongsTo(Holding, { ...fk('holdingId'), as: 'holding' })
  User.hasMany(ProgressEvent, { ...fk('userId'), as: 'progressEvents' })
  ProgressEvent.belongsTo(User, { ...fk('userId'), as: 'user' })
  Holding.hasMany(Loan, { ...fk('holdingId'), as: 'loans' })
  Loan.belongsTo(Holding, { ...fk('holdingId'), as: 'holding' })

  Work.hasMany(WorkContributor, { ...fk('workId'), as: 'credits' })
  WorkContributor.belongsTo(Work, { ...fk('workId'), as: 'work' })
  WorkContributor.belongsTo(Contributor, { ...fk('contributorId'), as: 'contributor' })
  Contributor.hasMany(WorkContributor, { ...fk('contributorId'), as: 'workCredits' })
  Edition.hasMany(EditionContributor, { ...fk('editionId'), as: 'credits' })
  EditionContributor.belongsTo(Edition, { ...fk('editionId'), as: 'edition' })
  EditionContributor.belongsTo(Contributor, { ...fk('contributorId'), as: 'contributor' })
  Contributor.hasMany(EditionContributor, { ...fk('contributorId'), as: 'editionCredits' })
  Work.hasMany(WorkSeries, { ...fk('workId'), as: 'seriesLinks' })
  WorkSeries.belongsTo(Work, { ...fk('workId'), as: 'work' })
  WorkSeries.belongsTo(Series, { ...fk('seriesId'), as: 'series' })
  Series.hasMany(WorkSeries, { ...fk('seriesId'), as: 'workLinks' })

  initAnnotationModel(sequelize)
  initHousekeepingModels(sequelize)
  initSyncModels(sequelize)
  initReadAlongModel(sequelize)
  initAcquisitionModels(sequelize)
  initOutsideModels(sequelize)
  initStoreModels(sequelize)
  initComicModels(sequelize)
  initShelfModels(sequelize)
  initAuthorModels(sequelize)
  initFamilyModels(sequelize)
  initWorkChangeModel(sequelize)
  initWorkPartModels(sequelize)
  initLibraryBookModels(sequelize)
  initWorkMediaModels(sequelize)
  initDiscoveryModels(sequelize)
  initNoctifluxModels(sequelize)
  initListeningModels(sequelize)
  initAuthModels(sequelize)
  initPodcastModels(sequelize)
  initWebModels(sequelize)
  initTrackerModels(sequelize)
  initJournalModels(sequelize)
  WorkUserState.belongsTo(User, { foreignKey: 'userId', as: 'user' })
  WorkUserState.belongsTo(Work, { foreignKey: 'workId', as: 'work' })
  Read.belongsTo(Work, { foreignKey: 'workId', as: 'work' })
  ReadingSession.belongsTo(Holding, { foreignKey: 'holdingId', as: 'holding' })
  initImpressionModels(sequelize)
  initSocialModels(sequelize)
  initReadingModels(sequelize)
  initNotifyModels(sequelize)
  initSearchModels(sequelize)
  initPeriodicalIssue(sequelize, Work, Series)
  ComicListSource.init({
    arcId: { type: DataTypes.UUID, primaryKey: true },
    userId: { type: DataTypes.UUID, primaryKey: true },
    xml: { type: DataTypes.TEXT('long'), allowNull: false }
  }, { sequelize, tableName: 'comic_list_sources', timestamps: false })

  return { User, Library, Work, Contributor, Series, WorkContributor, WorkSeries, Edition, EditionContributor, Holding, File, ProgressEvent, Loan, MetadataValue, ImportMap, Setting, Job, PluginRecord, PluginScope }
}

export * from './types.js'
export * from './annotations.js'
export * from './housekeeping.js'
export * from './sync.js'
export * from './readalong.js'
export * from './acquisition.js'
export * from './stores.js'
export * from './comics.js'
export * from './shelves.js'
export * from './authors.js'
export * from './family.js'
export * from './work-changes.js'
export * from './work-parts.js'
export * from './library-books.js'
export * from './work-media.js'
export * from './discovery.js'
export * from './noctiflux.js'
export * from './listening.js'
export * from './auth.js'
export * from './podcasts.js'
export * from './web.js'
export * from './trackers.js'
export * from './journal.js'
export * from './impressions.js'
export * from './social.js'
export * from './reading.js'
export * from './notify.js'
export * from './search.js'
export * from './outside.js'
