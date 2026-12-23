import { randomUUID } from 'node:crypto'
import { ACTIONS, type ActionId } from './actions.js'
import type { FlowSummary, NoctifluxClient } from './client.js'
import { storeSettings, type NoctifluxSettings } from './config.js'
import { UNPACK_VARIABLE } from './runs.js'

/** One step of a Noctiflux blueprint: an element, its settings, and where each named outcome leads. */
type Step = { id: string; element: string; title?: string; at?: [number, number]; settings?: Record<string, unknown>; routes?: Record<string, string> }
export type Blueprint = Record<string, unknown> & { name: string; steps: Step[] }

export interface InstallReport {
  action: ActionId
  flowName: string
  flowUid: string | null
  /** found: Noctiflux had it; built: Biblionox made it; missing: it could not be made. */
  outcome: 'found' | 'built' | 'missing'
  note?: string
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
export const BUILT_ACTIONS = ['ebook-epub', 'comic-cbz', 'comic-shrink', 'unpack'] as const
type BuiltAction = (typeof BUILT_ACTIONS)[number]

/** A two-step blueprint: a source, then the element that does the work. */
function blueprint(action: BuiltAction, summary: string, icon: string, source: string, element: string, settings: Record<string, unknown>): Blueprint {
  const first = randomUUID()
  const second = randomUUID()
  return {
    format: 'noctiflux.blueprint',
    name: ACTIONS[action].flowName!,
    kind: 'process',
    summary,
    icon,
    enabled: true,
    steps: [
      { id: first, element: source, at: [96, 96], routes: { Done: second } },
      { id: second, element, at: [360, 96], settings }
    ]
  }
}

const comic = (codec: string, quality: number, maxHeight: number) => ({ format: 'CBZ', ensure_top_directory: false, delete_non_page_images: false, codec, quality, max_width: 0, max_height: maxHeight })

/**
 * The blueprints Biblionox's actions run. None of them ends in a "deliver to library" step:
 * the result stays in Noctiflux' work folder, and Biblionox fetches it from there. (Noctiflux'
 * own starter blueprints deliver to a library folder, which a file sent by path doesn't have.)
 */
export function buildBlueprint(action: BuiltAction, s: Pick<NoctifluxSettings, 'comicMaxHeight' | 'comicQuality'>): Blueprint {
  switch (action) {
    case 'ebook-epub':
      return blueprint(action, 'Made by Biblionox: converts a book to EPUB.', 'fas fa-book', 'book.input', 'book.convert', { format: 'epub' })
    case 'comic-cbz':
      return blueprint(action, 'Made by Biblionox: repacks a comic as CBZ, pages untouched.', 'fas fa-book', 'book.input', 'comic.convert', comic('', 75, 0))
    case 'comic-shrink':
      return blueprint(
        action,
        `Made by Biblionox: rewrites comic pages as WebP at quality ${s.comicQuality}, no taller than ${s.comicMaxHeight || 'the original'} pixels.`,
        'fas fa-book',
        'book.input',
        'comic.convert',
        comic('webp', s.comicQuality, s.comicMaxHeight)
      )
    case 'unpack':
      return blueprint(action, `Made by Biblionox: unpacks a zip, 7z or RAR into the folder in the {${UNPACK_VARIABLE}} variable.`, 'fas fa-file-archive', 'file.input', 'archive.unpack', {
        destination_path: `{${UNPACK_VARIABLE}}`
      })
  }
}

/**
 * Makes the blueprints Biblionox's actions use ready in Noctiflux and picks each action's
 * blueprint in settings. One that is already there is kept, unless rebuild is set (after a
 * change to the comic page settings, or to replace blueprints from an older Biblionox).
 * Nothing else in Noctiflux is changed.
 */
export async function installFlows(client: NoctifluxClient, s: NoctifluxSettings, options: { rebuild?: boolean } = {}): Promise<InstallReport[]> {
  const flows: FlowSummary[] = await client.flows()
  const report: InstallReport[] = []
  for (const action of BUILT_ACTIONS) {
    const name = ACTIONS[action].flowName!
    const existing = flows.find((f) => f.type === 0 && same(f.name, name))
    try {
      if (existing && !options.rebuild) {
        if (existing.enabled === false) await client.setFlowEnabled(existing.uid, true)
        s.actions[action] = { ...s.actions[action], flowUid: existing.uid, flowName: existing.name }
        report.push({ action, flowName: name, flowUid: existing.uid, outcome: 'found' })
        continue
      }
      if (existing) await client.deleteFlows([existing.uid])
      const stored = await client.importFlow(buildBlueprint(action, s))
      const uid = typeof stored?.id === 'string' ? stored.id.toLowerCase() : null
      if (!uid) throw new Error('Noctiflux accepted the blueprint but gave it no id')
      if (stored?.enabled === false) await client.setFlowEnabled(uid, true)
      s.actions[action] = { ...s.actions[action], flowUid: uid, flowName: name }
      report.push({ action, flowName: name, flowUid: uid, outcome: 'built' })
    } catch (err) {
      report.push({ action, flowName: name, flowUid: null, outcome: 'missing', note: (err as Error).message })
    }
  }
  await storeSettings(s)
  return report
}
