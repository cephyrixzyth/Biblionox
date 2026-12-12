import { DataTypes, type QueryInterface } from 'sequelize'

// Podcasts: shows (one row per feed, shared by everyone on the server), their episodes, who
// subscribes to which show, each person's place in each episode, and each person's choice to show
// or hide podcasts. The library id is a plain column, as in 0021 and 0023, so SQL Server never sees
// a second cascade path; code clears it when a library goes.
// Each column gets its own definition object: some dialects write into it while creating the table.
const col = {
  get id() {
    return { type: DataTypes.UUID, primaryKey: true, allowNull: false }
  },
  get text() {
    return { type: DataTypes.TEXT, allowNull: true }
  },
  get when() {
    return { type: DataTypes.DATE(3), allowNull: true }
  },
  get stamps() {
    return { createdAt: { type: DataTypes.DATE(3), allowNull: false }, updatedAt: { type: DataTypes.DATE(3), allowNull: false } }
  },
  int(defaultValue: number) {
    return { type: DataTypes.INTEGER, allowNull: false, defaultValue }
  },
  flag(defaultValue: boolean) {
    return { type: DataTypes.BOOLEAN, allowNull: false, defaultValue }
  }
}

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.createTable('podcasts', {
    id: col.id,
    feedUrl: { type: DataTypes.TEXT, allowNull: false },
    // sha256 of the feed address, so the same feed is only added once.
    feedHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    title: { type: DataTypes.STRING(500), allowNull: false },
    author: { type: DataTypes.STRING(500), allowNull: true },
    description: col.text,
    imageUrl: col.text,
    siteUrl: col.text,
    language: { type: DataTypes.STRING(35), allowNull: true },
    explicit: col.flag(false),
    // JSON list of category names.
    categories: col.text,
    libraryId: { type: DataTypes.UUID, allowNull: true },
    // Where downloaded episodes go; set on the first download.
    folder: col.text,
    // Download each new episode as the feed lists it.
    autoDownload: col.flag(false),
    // Keep at most this many downloaded episodes (0 keeps them all).
    keepEpisodes: col.int(0),
    // Remove downloads published more than this many days ago (0 keeps them all).
    keepDays: col.int(0),
    // Remove a download once every subscriber has finished it.
    removePlayed: col.flag(false),
    checkEveryMinutes: col.int(60),
    etag: { type: DataTypes.STRING(255), allowNull: true },
    lastModified: { type: DataTypes.STRING(100), allowNull: true },
    lastCheckedAt: col.when,
    nextCheckAt: col.when,
    lastEpisodeAt: col.when,
    lastError: col.text,
    failures: col.int(0),
    ...col.stamps
  })
  await qi.addIndex('podcasts', ['nextCheckAt'])

  await qi.createTable('podcast_episodes', {
    id: col.id,
    podcastId: { type: DataTypes.UUID, allowNull: false, references: { model: 'podcasts', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    guid: { type: DataTypes.TEXT, allowNull: false },
    guidHash: { type: DataTypes.STRING(64), allowNull: false },
    title: { type: DataTypes.STRING(500), allowNull: false },
    description: col.text,
    publishedAt: col.when,
    durationSec: { type: DataTypes.DOUBLE, allowNull: true },
    season: { type: DataTypes.INTEGER, allowNull: true },
    episode: { type: DataTypes.INTEGER, allowNull: true },
    // full, trailer or bonus
    episodeType: { type: DataTypes.STRING(20), allowNull: true },
    enclosureUrl: col.text,
    enclosureType: { type: DataTypes.STRING(100), allowNull: true },
    enclosureSize: { type: DataTypes.BIGINT, allowNull: true },
    imageUrl: col.text,
    link: col.text,
    chaptersUrl: col.text,
    transcriptUrl: col.text,
    explicit: col.flag(false),
    // new, queued, downloading, downloaded, failed, removed or ignored
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'new' },
    filePath: col.text,
    fileSize: { type: DataTypes.BIGINT, allowNull: true },
    downloadedAt: col.when,
    error: col.text,
    ...col.stamps
  })
  await qi.addIndex('podcast_episodes', ['podcastId', 'guidHash'], { unique: true, name: 'podcast_episodes_podcast_guid' })
  await qi.addIndex('podcast_episodes', ['podcastId', 'publishedAt'], { name: 'podcast_episodes_podcast_published' })
  await qi.addIndex('podcast_episodes', ['status'])

  await qi.createTable('podcast_subscriptions', {
    id: col.id,
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    podcastId: { type: DataTypes.UUID, allowNull: false, references: { model: 'podcasts', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    createdAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('podcast_subscriptions', ['userId', 'podcastId'], { unique: true, name: 'podcast_subscriptions_user_podcast' })
  await qi.addIndex('podcast_subscriptions', ['podcastId'])

  await qi.createTable('podcast_progress', {
    id: col.id,
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    episodeId: { type: DataTypes.UUID, allowNull: false, references: { model: 'podcast_episodes', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    positionSec: { type: DataTypes.DOUBLE, allowNull: false, defaultValue: 0 },
    durationSec: { type: DataTypes.DOUBLE, allowNull: true },
    finished: col.flag(false),
    device: { type: DataTypes.STRING(120), allowNull: true },
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
  await qi.addIndex('podcast_progress', ['userId', 'episodeId'], { unique: true, name: 'podcast_progress_user_episode' })
  await qi.addIndex('podcast_progress', ['episodeId'])

  await qi.createTable('podcast_preferences', {
    userId: { type: DataTypes.UUID, primaryKey: true, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
    // Shows podcasts in this person's menus and home page.
    enabled: col.flag(true),
    updatedAt: { type: DataTypes.DATE(3), allowNull: false }
  })
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.dropTable('podcast_preferences')
  await qi.dropTable('podcast_progress')
  await qi.dropTable('podcast_subscriptions')
  await qi.dropTable('podcast_episodes')
  await qi.dropTable('podcasts')
}
