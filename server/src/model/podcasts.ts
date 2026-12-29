import { DataTypes, Model, type Sequelize } from 'sequelize'
import { jsonColumn, uuidKey } from './columns.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
export class Podcast extends Model<any, any> {}
export class PodcastEpisode extends Model<any, any> {}
export class PodcastSubscription extends Model<any, any> {}
export class PodcastProgress extends Model<any, any> {}
export class PodcastPreference extends Model<any, any> {}
export class PodcastUnfollow extends Model<any, any> {}
export class PodcastWaitingPlace extends Model<any, any> {}
export class PodcastApp extends Model<any, any> {}
export class PodcastSyncAccount extends Model<any, any> {}
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * new: in the feed, not downloaded. queued and downloading: on the way. downloaded: the file is in
 * the library. removed: downloaded once, then tidied away by the show's keep rules or by hand, so
 * it is not downloaded again by itself. ignored: never to be downloaded automatically.
 */
export const EPISODE_STATUSES = ['new', 'queued', 'downloading', 'downloaded', 'failed', 'removed', 'ignored'] as const
export type EpisodeStatus = (typeof EPISODE_STATUSES)[number]

/** The kinds of account a person's podcasts can be kept in step with. */
export const PODCAST_SYNC_KINDS = ['gpodder', 'nextcloud'] as const
export type PodcastSyncKind = (typeof PODCAST_SYNC_KINDS)[number]

const oneOf = (values: readonly string[]) => ({ isIn: [values as string[]] })
const stamps = { createdAt: DataTypes.DATE(3), updatedAt: DataTypes.DATE(3) }

/** Called from initModels. */
export function initPodcastModels(sequelize: Sequelize) {
  Podcast.init(
    {
      id: uuidKey,
      feedUrl: { type: DataTypes.TEXT, allowNull: false },
      feedHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
      title: { type: DataTypes.STRING(500), allowNull: false },
      author: DataTypes.STRING(500),
      description: DataTypes.TEXT,
      imageUrl: DataTypes.TEXT,
      siteUrl: DataTypes.TEXT,
      language: DataTypes.STRING(35),
      explicit: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      categories: jsonColumn('categories', []),
      people: jsonColumn('people', []),
      funding: jsonColumn('funding', []),
      libraryId: DataTypes.UUID,
      folder: DataTypes.TEXT,
      autoDownload: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      keepEpisodes: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      keepDays: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      removePlayed: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      checkEveryMinutes: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 60 },
      etag: DataTypes.STRING(255),
      lastModified: DataTypes.STRING(100),
      lastCheckedAt: DataTypes.DATE(3),
      nextCheckAt: DataTypes.DATE(3),
      lastEpisodeAt: DataTypes.DATE(3),
      lastError: DataTypes.TEXT,
      rules: jsonColumn('rules'),
      // Set on a private feed: only this person sees the show.
      ownerId: DataTypes.UUID,
      login: DataTypes.TEXT,
      failures: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      ...stamps
    },
    { sequelize, tableName: 'podcasts' }
  )

  PodcastEpisode.init(
    {
      id: uuidKey,
      podcastId: { type: DataTypes.UUID, allowNull: false },
      guid: { type: DataTypes.TEXT, allowNull: false },
      guidHash: { type: DataTypes.STRING(64), allowNull: false },
      title: { type: DataTypes.STRING(500), allowNull: false },
      description: DataTypes.TEXT,
      publishedAt: DataTypes.DATE(3),
      durationSec: DataTypes.DOUBLE,
      season: DataTypes.INTEGER,
      episode: DataTypes.INTEGER,
      episodeType: DataTypes.STRING(20),
      enclosureUrl: DataTypes.TEXT,
      enclosureType: DataTypes.STRING(100),
      enclosureSize: DataTypes.BIGINT,
      imageUrl: DataTypes.TEXT,
      link: DataTypes.TEXT,
      chaptersUrl: DataTypes.TEXT,
      transcriptUrl: DataTypes.TEXT,
      people: jsonColumn('people', []),
      explicit: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'new', validate: oneOf(EPISODE_STATUSES) },
      filePath: DataTypes.TEXT,
      fileSize: DataTypes.BIGINT,
      downloadedAt: DataTypes.DATE(3),
      error: DataTypes.TEXT,
      ...stamps
    },
    { sequelize, tableName: 'podcast_episodes' }
  )

  PodcastSubscription.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      podcastId: { type: DataTypes.UUID, allowNull: false },
      skipStart: DataTypes.INTEGER,
      skipEnd: DataTypes.INTEGER,
      folder: DataTypes.STRING(80),
      priority: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      oldestFirst: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      createdAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'podcast_subscriptions', updatedAt: false }
  )

  PodcastProgress.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      episodeId: { type: DataTypes.UUID, allowNull: false },
      positionSec: { type: DataTypes.DOUBLE, allowNull: false, defaultValue: 0 },
      durationSec: DataTypes.DOUBLE,
      finished: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      device: DataTypes.STRING(120),
      updatedAt: DataTypes.DATE(3),
      // When it was saved here; an app that was offline sends places it reached much earlier.
      storedAt: DataTypes.DATE(3)
    },
    {
      sequelize,
      tableName: 'podcast_progress',
      createdAt: false,
      hooks: {
        beforeSave: (row) => void row.set('storedAt', new Date()),
        beforeBulkCreate: (rows) => rows.forEach((row) => row.set('storedAt', new Date())),
        beforeBulkUpdate: (options) => {
          ;(options as unknown as { attributes: Record<string, unknown> }).attributes.storedAt = new Date()
          options.fields?.push('storedAt')
        }
      }
    }
  )

  const plain = { sequelize, timestamps: false }
  PodcastUnfollow.init(
    { id: uuidKey, userId: { type: DataTypes.UUID, allowNull: false }, feedUrl: { type: DataTypes.TEXT, allowNull: false }, feedHash: { type: DataTypes.STRING(64), allowNull: false }, at: { type: DataTypes.DATE(3), allowNull: false } },
    { ...plain, tableName: 'podcast_unfollows' }
  )
  PodcastWaitingPlace.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      podcastId: { type: DataTypes.UUID, allowNull: false },
      episodeHash: { type: DataTypes.STRING(64), allowNull: false },
      action: jsonColumn('action', {}),
      at: { type: DataTypes.DATE(3), allowNull: false },
      createdAt: { type: DataTypes.DATE(3), allowNull: false }
    },
    { ...plain, tableName: 'podcast_waiting_places' }
  )
  PodcastApp.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      deviceId: { type: DataTypes.STRING(100), allowNull: false },
      caption: { type: DataTypes.STRING(200), allowNull: false },
      type: { type: DataTypes.STRING(20), allowNull: false },
      lastSeenAt: { type: DataTypes.DATE(3), allowNull: false }
    },
    { ...plain, tableName: 'podcast_apps' }
  )
  PodcastSyncAccount.init(
    {
      id: uuidKey,
      userId: { type: DataTypes.UUID, allowNull: false },
      kind: { type: DataTypes.STRING(20), allowNull: false, validate: oneOf(PODCAST_SYNC_KINDS) },
      server: { type: DataTypes.STRING(500), allowNull: false },
      username: { type: DataTypes.STRING(200), allowNull: false },
      password: { type: DataTypes.TEXT, allowNull: false },
      deviceId: { type: DataTypes.STRING(100), allowNull: false },
      subscriptionsSince: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      episodesSince: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      sentAt: DataTypes.DATE(3),
      lastSyncedAt: DataTypes.DATE(3),
      lastError: DataTypes.TEXT,
      createdAt: { type: DataTypes.DATE(3), allowNull: false }
    },
    { ...plain, tableName: 'podcast_sync_accounts' }
  )

  PodcastPreference.init(
    {
      userId: { type: DataTypes.UUID, primaryKey: true },
      enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      updatedAt: DataTypes.DATE(3)
    },
    { sequelize, tableName: 'podcast_preferences', createdAt: false }
  )
}
