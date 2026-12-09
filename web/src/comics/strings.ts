/** Visible text for the comics and manga source pages. */
const en = {
  'common.save': 'Save',
  'common.cancel': 'Cancel',
  'common.remove': 'Remove',
  'common.test': 'Test',
  'common.edit': 'Edit',
  'common.loading': 'Loading…',
  'common.none': 'Nothing here yet.',
  'common.more': 'More',

  'sources.title': 'Comic and manga sources',
  'sources.empty': 'No sources yet. An admin can add one below.',
  'sources.add': 'Add a source',
  'sources.type': 'Kind of source',
  'sources.name': 'Name',
  'sources.priority': 'Priority (lower first)',
  'sources.enabled': 'Switched on',
  'sources.nsfw': 'Show catalogues marked as adult content',
  'sources.saved': 'Source saved.',
  'sources.removeConfirm': 'Remove {name}? Series followed through it stop being checked. Chapters already downloaded stay in your library.',
  'sources.removed': 'Removed {name}.',
  'sources.error': 'Last problem: {error}',
  'sources.noTypes': 'No source plugins are installed. Source plugins go in the plugins folder; see the comics sources guide in the docs.',
  'sources.extensions': 'Extensions',
  'sources.extensionsHelp':
    'Extensions add catalogues to this source. They come from the repositories set up in the extension host. Biblionox ships no extensions and suggests no repositories: only add ones you have the right to use.',
  'sources.extensionsEmpty': 'No extensions listed. Add a repository to the extension host first.',
  'sources.install': 'Install',
  'sources.update': 'Update',
  'sources.uninstall': 'Uninstall',
  'sources.installed': 'Installed',
  'sources.obsolete': 'No longer offered',
  'sources.adult': 'Adult',

  'browse.source': 'Source',
  'browse.catalogue': 'Catalogue',
  'browse.mode.popular': 'Popular',
  'browse.mode.latest': 'Latest',
  'browse.search': 'Search',
  'browse.searchPlaceholder': 'Series name',
  'browse.noSources': 'Add a source first.',
  'browse.noCatalogues': 'This source has no catalogues yet. If it hosts extensions, install one.',
  'browse.empty': 'No series found.',
  'browse.followed': 'Following',
  'browse.loadMore': 'Load more',
  'browse.chapters': '{count} chapters',
  'browse.by': 'by {names}',

  'series.back': 'Back to results',
  'series.follow': 'Follow this series',
  'series.following': 'You follow this series.',
  'series.open': 'Open',
  'series.status.ongoing': 'Ongoing',
  'series.status.completed': 'Finished',
  'series.status.hiatus': 'On hiatus',
  'series.status.cancelled': 'Cancelled',
  'series.status.unknown': '',
  'series.followed': 'Following {title}. Chapters are checked now; wanted ones download by themselves.',

  'follow.monitor': 'Download',
  'follow.monitor.all': 'Every chapter',
  'follow.monitor.new': 'Only chapters that come out from now on',
  'follow.monitor.none': 'Nothing (just keep track)',
  'follow.library': 'Library',
  'follow.libraryAuto': 'First manga or comics library',
  'follow.smart': 'Check quiet series less often',
  'follow.prefer': 'Preferred groups (comma-separated, best first)',
  'follow.block': 'Never take releases from (comma-separated)',
  'follow.patience': 'Days to wait for a preferred group',

  'following.empty': 'You follow no series yet. Find one on the Browse page.',
  'following.counts': '{downloaded} downloaded · {wanted} to download · {total} chapters',
  'following.checked': 'Checked {when}',
  'following.neverChecked': 'Not checked yet',
  'following.next': 'Next check {when}',
  'following.check': 'Check now',
  'following.checkQueued': 'Checking {title} for new chapters.',
  'following.unfollow': 'Unfollow',
  'following.unfollowConfirm': 'Stop following {title}? Downloaded chapters stay in your library.',
  'following.unfollowed': 'Stopped following {title}.',
  'following.settings': 'Settings',
  'following.saved': 'Saved.',
  'following.download': 'Download selected',
  'following.queued': '{count} chapters queued.',
  'following.ignore': 'Ignore selected',
  'following.unignore': 'Stop ignoring selected',
  'following.selectAll': 'Select all',
  'following.read': 'Read',
  'following.error': 'Last check failed: {error}',
  'following.globalGroups': 'Groups for every series',
  'following.globalHelp': 'These apply to every followed series, after the series’ own preferences.',

  'chapter.status.new': 'Not wanted',
  'chapter.status.wanted': 'Wanted',
  'chapter.status.waiting': 'Waiting',
  'chapter.status.queued': 'Queued',
  'chapter.status.downloading': 'Downloading',
  'chapter.status.downloaded': 'Downloaded',
  'chapter.status.failed': 'Failed',
  'chapter.status.skipped': 'Skipped',
  'chapter.status.ignored': 'Ignored',

  'radar.expected': 'Next chapter ~{day}',
  'radar.usually': 'usually {weekday}s',
  'radar.every': 'about every {days} days',
  'radar.due': 'Due any day',
  'radar.late': 'Running late',
  'radar.stopped': 'No new chapters for a while',
  'radar.unknown': '',

  'pull.title': 'Week of {date}',
  'pull.previous': 'Previous week',
  'pull.next': 'Next week',
  'pull.thisWeek': 'This week',
  'pull.out': 'Out this week',
  'pull.expected': 'Expected this week',
  'pull.issues': 'Wanted issues out this week',
  'pull.empty': 'Nothing this week.',

  'arcs.title': 'Story arcs',
  'arcs.empty': 'No story arcs yet.',
  'arcs.new': 'New story arc',
  'arcs.name': 'Name',
  'arcs.description': 'Description',
  'arcs.create': 'Create',
  'arcs.created': 'Created {name}.',
  'arcs.issues': '{count} issues',
  'arcs.add': 'Add issues',
  'arcs.find': 'Find an issue by title',
  'arcs.up': 'Move up',
  'arcs.down': 'Move down',
  'arcs.saveOrder': 'Save reading order',
  'arcs.saved': 'Reading order saved.',
  'arcs.remove': 'Delete arc',
  'arcs.removeConfirm': 'Delete the story arc {name}? The issues stay in your library.',
  'arcs.notHere': 'Not in the library'
} as const

export type ComicsKey = keyof typeof en

export function c(key: ComicsKey, vars: Record<string, string | number> = {}): string {
  return en[key].replace(/\{(\w+)\}/g, (_, name: string) => (vars[name] !== undefined ? String(vars[name]) : `{${name}}`))
}

export const when = (d: string | null) => (d ? new Date(d).toLocaleString() : '')
export const day = (d: string | null) => (d ? new Date(d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : '')
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export interface RadarJson {
  state: 'expected' | 'due' | 'late' | 'stopped' | 'unknown'
  expectedAt: string | null
  intervalDays: number | null
  usualWeekday: number | null
}

/** "Next chapter ~Fri, Dec 11 · usually Fridays", or the radar's state in words. */
export function radarText(r: RadarJson | null | undefined): string {
  if (!r) return ''
  if (r.state === 'due') return c('radar.due')
  if (r.state === 'late') return c('radar.late')
  if (r.state === 'stopped') return c('radar.stopped')
  if (r.state !== 'expected' || !r.expectedAt) return ''
  const extra = r.usualWeekday !== null ? c('radar.usually', { weekday: WEEKDAYS[r.usualWeekday] }) : r.intervalDays ? c('radar.every', { days: r.intervalDays }) : ''
  return `${c('radar.expected', { day: day(r.expectedAt) })}${extra ? ` · ${extra}` : ''}`
}

export const splitList = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
