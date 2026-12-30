import { Sequelize, type QueryInterface } from 'sequelize'
import { SequelizeStorage, Umzug } from 'umzug'
import * as m0001 from './migrations/0001-library-model.js'
import * as m0002 from './migrations/0002-import-map.js'
import * as m0003 from './migrations/0003-settings.js'
import * as m0004 from './migrations/0004-jobs-plugins.js'
import * as m0010 from './migrations/0010-device-sync.js'
import * as m0015 from './migrations/0015-inbox.js'
import * as m0016 from './migrations/0016-file-operations.js'
import * as m0017 from './migrations/0017-physical.js'
import * as m0018 from './migrations/0018-annotations.js'
import * as m0019 from './migrations/0019-health-ignores.js'
import * as m0020 from './migrations/0020-readalong.js'
import * as m0021 from './migrations/0021-acquisition.js'
import * as m0022 from './migrations/0022-store-import.js'
import * as m0023 from './migrations/0023-comic-sources.js'
import * as m0024 from './migrations/0024-shelves.js'
import * as m0025 from './migrations/0025-reading-journal.js'
import * as m0030 from './migrations/0030-podcasts.js'
import * as m0035 from './migrations/0035-user-access.js'
import * as m0036 from './migrations/0036-sessions.js'
import * as m0037 from './migrations/0037-api-keys.js'
import * as m0038 from './migrations/0038-two-factor.js'
import * as m0039 from './migrations/0039-identities.js'
import * as m0040 from './migrations/0040-play-queue.js'
import * as m0041 from './migrations/0041-playlists.js'
import * as m0042 from './migrations/0042-listening-settings.js'
import * as m0045 from './migrations/0045-preferences.js'
import * as m0046 from './migrations/0046-reader-fonts.js'
import * as m0047 from './migrations/0047-vocabulary.js'
import * as m0048 from './migrations/0048-narrations.js'
import * as m0050 from './migrations/0050-trackers.js'
import * as m0051 from './migrations/0051-history-import.js'
import * as m0055 from './migrations/0055-notifications.js'
import * as m0056 from './migrations/0056-book-text.js'
import * as m0057 from './migrations/0057-periodical-issues.js'
import * as m0058 from './migrations/0058-comic-list-sources.js'
import * as m0060 from './migrations/0060-discovery.js'
import * as m0061 from './migrations/0061-work-change-time.js'
import * as m0070 from './migrations/0070-noctiflux.js'
import * as m0075 from './migrations/0075-library-exclusions.js'
import * as m0076 from './migrations/0076-name-aliases.js'
import * as m0077 from './migrations/0077-audio-feeds.js'
import * as m0078 from './migrations/0078-activity-log.js'
import * as m0079 from './migrations/0079-print-wishlist.js'
import * as m0090 from './migrations/0090-outside-ids.js'
import * as m0095 from './migrations/0095-book-guides.js'
import * as m0100 from './migrations/0100-annotation-data.js'
import * as m0105 from './migrations/0105-social-profiles.js'
import * as m0106 from './migrations/0106-recommendations.js'
import * as m0107 from './migrations/0107-reading-groups.js'
import * as m0108 from './migrations/0108-achievements.js'
import * as m0125 from './migrations/0125-assistant-sign-in.js'
import * as m0130 from './migrations/0130-social-follows.js'
import * as m0131 from './migrations/0131-social-likes.js'
import * as m0132 from './migrations/0132-social-comments.js'
import * as m0140 from './migrations/0140-kosync-shared-entry.js'
import * as m0145 from './migrations/0145-file-details.js'
import * as m0150 from './migrations/0150-walkthrough.js'
import * as m0155 from './migrations/0155-comment-edits.js'
import * as m0156 from './migrations/0156-comment-replies.js'
import * as m0157 from './migrations/0157-passkeys.js'
import * as m0158 from './migrations/0158-library-books-index.js'
import * as m0170 from './migrations/0170-reading-views.js'
import * as m0172 from './migrations/0172-highlight-of-the-day.js'
import * as m0173 from './migrations/0173-annotation-topics.js'
import * as m0175 from './migrations/0175-work-genres.js'
import * as m0177 from './migrations/0177-file-fingerprints.js'
import * as m0178 from './migrations/0178-account-links.js'
import * as m0179 from './migrations/0179-known-devices.js'
import * as m0180 from './migrations/0180-uploads.js'
import * as m0181 from './migrations/0181-follow-others.js'
import * as m0182 from './migrations/0182-acquire-retries.js'
import * as m0183 from './migrations/0183-reading-list-lines.js'
import * as m0184 from './migrations/0184-narration-chapters.js'
import * as m0185 from './migrations/0185-pronunciations.js'
import * as m0186 from './migrations/0186-copy-details.js'
import * as m0190 from './migrations/0190-page-layouts.js'
import * as m0210 from './migrations/0210-book-impressions.js'
import * as m0211 from './migrations/0211-challenges.js'
import * as m0212 from './migrations/0212-podcast-skips.js'
import * as m0213 from './migrations/0213-reading-tracking.js'
import * as m0214 from './migrations/0214-podcast-shows.js'
import * as m0215 from './migrations/0215-own-details.js'
import * as m0216 from './migrations/0216-shelf-parent.js'
import * as m0217 from './migrations/0217-author-profiles.js'
import * as m0218 from './migrations/0218-family.js'
import * as m0219 from './migrations/0219-sitting-mood.js'
import * as m0220 from './migrations/0220-work-changes.js'
import * as m0221 from './migrations/0221-group-plans.js'
import * as m0222 from './migrations/0222-podcast-people.js'
import * as m0223 from './migrations/0223-share-highlights.js'
import * as m0224 from './migrations/0224-challenges-together.js'
import * as m0225 from './migrations/0225-work-parts.js'
import * as m0226 from './migrations/0226-series-parent.js'
import * as m0227 from './migrations/0227-library-books.js'
import * as m0228 from './migrations/0228-work-media.js'
import * as m0229 from './migrations/0229-shelf-order.js'
import * as m0230 from './migrations/0230-profile-links.js'
import * as m0231 from './migrations/0231-narration-cast.js'
import * as m0300 from './migrations/0300-classification.js'
import * as m0200 from './migrations/0200-share-links.js'
import * as m0201 from './migrations/0201-magazine-follows.js'
import * as m0301 from './migrations/0301-web-reading.js'
import * as m0302 from './migrations/0302-podcast-sync.js'
import * as m0303 from './migrations/0303-catalogues.js'
import * as m0304 from './migrations/0304-remote-folders.js'

// Listed explicitly so the built server needs no file globbing.
const MIGRATIONS = [
  { name: '0001-library-model', ...m0001 },
  { name: '0002-import-map', ...m0002 },
  { name: '0003-settings', ...m0003 },
  { name: '0004-jobs-plugins', ...m0004 },
  { name: '0010-device-sync', ...m0010 },
  { name: '0015-inbox', ...m0015 },
  { name: '0016-file-operations', ...m0016 },
  { name: '0017-physical', ...m0017 },
  { name: '0018-annotations', ...m0018 },
  { name: '0019-health-ignores', ...m0019 },
  { name: '0020-readalong', ...m0020 },
  { name: '0021-acquisition', ...m0021 },
  { name: '0022-store-import', ...m0022 },
  { name: '0023-comic-sources', ...m0023 },
  { name: '0024-shelves', ...m0024 },
  { name: '0025-reading-journal', ...m0025 },
  { name: '0030-podcasts', ...m0030 },
  { name: '0035-user-access', ...m0035 },
  { name: '0036-sessions', ...m0036 },
  { name: '0037-api-keys', ...m0037 },
  { name: '0038-two-factor', ...m0038 },
  { name: '0039-identities', ...m0039 },
  { name: '0040-play-queue', ...m0040 },
  { name: '0041-playlists', ...m0041 },
  { name: '0042-listening-settings', ...m0042 },
  { name: '0045-preferences', ...m0045 },
  { name: '0046-reader-fonts', ...m0046 },
  { name: '0047-vocabulary', ...m0047 },
  { name: '0048-narrations', ...m0048 },
  { name: '0050-trackers', ...m0050 },
  { name: '0051-history-import', ...m0051 },
  { name: '0055-notifications', ...m0055 },
  { name: '0056-book-text', ...m0056 },
  { name: '0057-periodical-issues', ...m0057 },
  { name: '0058-comic-list-sources', ...m0058 },
  { name: '0060-discovery', ...m0060 },
  { name: '0061-work-change-time', ...m0061 },
  { name: '0070-noctiflux', ...m0070 },
  { name: '0075-library-exclusions', ...m0075 },
  { name: '0076-name-aliases', ...m0076 },
  { name: '0077-audio-feeds', ...m0077 },
  { name: '0078-activity-log', ...m0078 },
  { name: '0079-print-wishlist', ...m0079 },
  { name: '0090-outside-ids', ...m0090 },
  { name: '0095-book-guides', ...m0095 },
  { name: '0100-annotation-data', ...m0100 },
  { name: '0105-social-profiles', ...m0105 },
  { name: '0106-recommendations', ...m0106 },
  { name: '0107-reading-groups', ...m0107 },
  { name: '0108-achievements', ...m0108 },
  { name: '0125-assistant-sign-in', ...m0125 },
  { name: '0130-social-follows', ...m0130 },
  { name: '0131-social-likes', ...m0131 },
  { name: '0132-social-comments', ...m0132 },
  { name: '0140-kosync-shared-entry', ...m0140 },
  { name: '0145-file-details', ...m0145 },
  { name: '0150-walkthrough', ...m0150 },
  { name: '0155-comment-edits', ...m0155 },
  { name: '0156-comment-replies', ...m0156 },
  { name: '0157-passkeys', ...m0157 },
  { name: '0158-library-books-index', ...m0158 },
  { name: '0170-reading-views', ...m0170 },
  { name: '0172-highlight-of-the-day', ...m0172 },
  { name: '0173-annotation-topics', ...m0173 },
  { name: '0175-work-genres', ...m0175 },
  { name: '0177-file-fingerprints', ...m0177 },
  { name: '0178-account-links', ...m0178 },
  { name: '0179-known-devices', ...m0179 },
  { name: '0180-uploads', ...m0180 },
  { name: '0181-follow-others', ...m0181 },
  { name: '0182-acquire-retries', ...m0182 },
  { name: '0183-reading-list-lines', ...m0183 },
  { name: '0184-narration-chapters', ...m0184 },
  { name: '0185-pronunciations', ...m0185 },
  { name: '0186-copy-details', ...m0186 },
  { name: '0190-page-layouts', ...m0190 },
  { name: '0200-share-links', ...m0200 },
  { name: '0201-magazine-follows', ...m0201 },
  { name: '0210-book-impressions', ...m0210 },
  { name: '0211-challenges', ...m0211 },
  { name: '0212-podcast-skips', ...m0212 },
  { name: '0213-reading-tracking', ...m0213 },
  { name: '0214-podcast-shows', ...m0214 },
  { name: '0215-own-details', ...m0215 },
  { name: '0216-shelf-parent', ...m0216 },
  { name: '0217-author-profiles', ...m0217 },
  { name: '0218-family', ...m0218 },
  { name: '0219-sitting-mood', ...m0219 },
  { name: '0220-work-changes', ...m0220 },
  { name: '0221-group-plans', ...m0221 },
  { name: '0222-podcast-people', ...m0222 },
  { name: '0223-share-highlights', ...m0223 },
  { name: '0224-challenges-together', ...m0224 },
  { name: '0225-work-parts', ...m0225 },
  { name: '0226-series-parent', ...m0226 },
  { name: '0227-library-books', ...m0227 },
  { name: '0228-work-media', ...m0228 },
  { name: '0229-shelf-order', ...m0229 },
  { name: '0230-profile-links', ...m0230 },
  { name: '0231-narration-cast', ...m0231 },
  { name: '0300-classification', ...m0300 },
  { name: '0301-web-reading', ...m0301 },
  { name: '0302-podcast-sync', ...m0302 },
  { name: '0303-catalogues', ...m0303 },
  { name: '0304-remote-folders', ...m0304 }
]

/**
 * A schema change is not undone when the server stops halfway through a migration, on any of
 * the databases. Started again as it is, that migration would stop at the first table or column
 * it had already made, every time. So on a database that already holds tables, each step first
 * looks whether its table, column or index is there, and leaves it alone if so.
 */
function resumable(qi: QueryInterface): QueryInterface {
  const steps: Partial<Record<keyof QueryInterface, (...args: never[]) => Promise<unknown>>> = {
    async createTable(name: string, ...rest: unknown[]) {
      if (await qi.tableExists(name)) return
      return (qi.createTable as (...a: unknown[]) => Promise<void>).call(qi, name, ...rest)
    },
    async addColumn(table: string, column: string, ...rest: unknown[]) {
      if (column in (await qi.describeTable(table))) return
      return (qi.addColumn as (...a: unknown[]) => Promise<void>).call(qi, table, column, ...rest)
    },
    async addIndex(table: string, fields: unknown, options?: { name?: string }) {
      const wanted = Array.isArray(fields) && fields.every((f) => typeof f === 'string') ? (fields as string[]).join('\0') : null
      const existing = (await qi.showIndex(table).catch(() => [])) as { name?: string; fields?: { attribute?: string }[] }[]
      const there = existing.some((i) => (options?.name ? i.name === options.name : wanted !== null && (i.fields ?? []).map((f) => f.attribute).join('\0') === wanted))
      if (there) return
      return (qi.addIndex as (...a: unknown[]) => Promise<void>).call(qi, table, fields, options)
    }
  }
  return new Proxy(qi, {
    get(target, prop) {
      const step = steps[prop as keyof QueryInterface]
      if (step) return step
      const value = Reflect.get(target, prop, target) as unknown
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
    }
  })
}

export function migrator(sequelize: Sequelize, options: { resume?: boolean } = {}) {
  const qi = sequelize.getQueryInterface()
  return new Umzug({
    migrations: MIGRATIONS,
    context: options.resume ? resumable(qi) : qi,
    storage: new SequelizeStorage({ sequelize, tableName: 'schema_migrations' }),
    logger: undefined
  })
}

export async function migrateUp(sequelize: Sequelize): Promise<string[]> {
  // A new, empty database has nothing half-made, and skips the extra looking.
  const empty = (await sequelize.getQueryInterface().showAllTables()).length === 0
  return (await migrator(sequelize, { resume: !empty }).up()).map((m) => m.name)
}
