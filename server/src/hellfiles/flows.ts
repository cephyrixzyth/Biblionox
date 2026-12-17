import { randomUUID } from 'node:crypto'
import { ACTIONS, type ActionId } from './actions.js'
import type { FlowSummary, HellfilesClient } from './client.js'
import { storeSettings, type HellfilesSettings } from './config.js'
import { UNPACK_VARIABLE } from './runs.js'

type Part = Record<string, unknown> & { Uid: string; FlowElementUid: string; Model?: Record<string, unknown>; OutputConnections?: { Input: number; Output: number; InputNode: string }[] | null }
type Flow = Record<string, unknown> & { Uid: string; Name: string; Parts: Part[] }

export interface InstallReport {
  action: ActionId
  flowName: string
  flowUid: string | null
  /** found: Hellfiles had it; built: Biblionox made it; missing: not available. */
  outcome: 'found' | 'built' | 'missing'
  note?: string
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const BASE_COMIC_FLOW = 'Convert Comic to CBZ'

/** Hellfiles' flow export is the flow itself, or a list holding it. */
function asFlow(exported: unknown): Flow {
  const f = (Array.isArray(exported) ? exported[0] : exported) as Flow | undefined
  if (!f || !Array.isArray(f.Parts)) throw new Error('Hellfiles exported a flow Biblionox could not read')
  return f
}

/**
 * The element names of a Hellfiles install start with its product name; it is read from the
 * book input of the bundled comic flow instead of being written into Biblionox.
 */
export function elementPrefix(flow: Flow): string {
  const book = flow.Parts.find((p) => /\.Book\.BookFile$/.test(p.FlowElementUid))
  if (!book) throw new Error(`"${flow.Name}" has no book input to learn element names from`)
  return book.FlowElementUid.replace(/\.Book\.BookFile$/, '')
}

/**
 * "Biblionox: Shrink comic pages": the bundled comic flow without its "already CBZ?" check, with
 * the page codec, quality and height set, so CBZ files are rewritten too.
 */
export function shrinkFlow(base: Flow, s: Pick<HellfilesSettings, 'comicMaxHeight' | 'comicQuality'>): Flow {
  const flow = JSON.parse(JSON.stringify(base)) as Flow
  const book = flow.Parts.find((p) => /\.Book\.BookFile$/.test(p.FlowElementUid))
  const converter = flow.Parts.find((p) => /\.Book\.Comics\.ComicConverter$/.test(p.FlowElementUid))
  if (!book || !converter) throw new Error(`"${base.Name}" doesn't have the parts Biblionox expects`)
  const check = flow.Parts.find((p) => /\.BasicNodes\.File\.FileExtension$/.test(p.FlowElementUid))
  if (check) flow.Parts = flow.Parts.filter((p) => p !== check)
  book.OutputConnections = [{ Input: 1, Output: 1, InputNode: converter.Uid }]
  converter.Model = { Format: 'CBZ', EnsureTopDirectory: false, DeleteNonPageImages: false, Codec: 'webp', Quality: s.comicQuality, MaxWidth: 0, MaxHeight: s.comicMaxHeight }
  return {
    ...flow,
    Uid: randomUUID(),
    Name: ACTIONS['comic-shrink'].flowName!,
    Description: `Made by Biblionox: rewrites comic pages as WebP at quality ${s.comicQuality}, no taller than ${s.comicMaxHeight || 'the original'} pixels.`,
    Enabled: true,
    Default: false,
    Revision: 1
  }
}

/** "Biblionox: Unpack archive": any file in, unpacked into the folder Biblionox names for each run. */
export function unpackFlow(base: Flow): Flow {
  const prefix = elementPrefix(base)
  const input = randomUUID()
  const unpack = randomUUID()
  const part = (uid: string, element: string, extra: Record<string, unknown>) => ({ Uid: uid, Name: '', Color: null, ReadOnly: false, FlowElementUid: element, Icon: null, CustomColor: null, ErrorConnection: null, ...extra })
  return {
    Uid: randomUUID(),
    Name: ACTIONS.unpack.flowName!,
    DateCreated: new Date().toISOString(),
    DateModified: new Date().toISOString(),
    Enabled: true,
    Revision: 1,
    Type: 0,
    Tags: null,
    ReadOnly: false,
    Default: false,
    Description: `Made by Biblionox: unpacks a zip, 7z or RAR into the folder in the {${UNPACK_VARIABLE}} variable.`,
    Icon: 'fas fa-file-archive',
    Properties: { Outputs: null, Fields: [], Variables: {} },
    Fields: null,
    FileDropOptions: null,
    Parts: [
      part(input, `${prefix}.BasicNodes.File.InputFile`, { Label: 'Archive', xPos: 420, yPos: 70, Inputs: 0, Outputs: 1, Type: 0, Model: {}, OutputConnections: [{ Input: 1, Output: 1, InputNode: unpack }] }),
      part(unpack, 'BasicNodes.Tools.Unpack', { Label: 'Unpack', xPos: 420, yPos: 260, Inputs: 1, Outputs: 1, Type: 2, Model: { DestinationPath: `{${UNPACK_VARIABLE}}`, File: null }, OutputConnections: null })
    ]
  }
}

/**
 * Makes the flows Biblionox's actions use ready in Hellfiles: adds Hellfiles' bundled flows if they
 * are missing, turns on the ones Biblionox uses, builds the two Biblionox flows, and picks each
 * action's flow in settings (an action whose flow was picked by hand keeps it).
 */
export async function installFlows(client: HellfilesClient, s: HellfilesSettings, options: { rebuild?: boolean } = {}): Promise<InstallReport[]> {
  await client.restoreDefaults()
  let flows: FlowSummary[] = await client.flows()
  const byName = (name: string) => flows.find((f) => same(f.name, name))
  const report: InstallReport[] = []
  const pick = (action: ActionId, f: FlowSummary) => {
    const current = s.actions[action]
    if (!current?.flowUid || options.rebuild) s.actions[action] = { ...current, flowUid: f.uid, flowName: f.name }
  }

  for (const action of ['ebook-epub', 'comic-cbz'] as const) {
    const name = ACTIONS[action].flowName!
    const f = byName(name)
    if (!f) {
      report.push({ action, flowName: name, flowUid: null, outcome: 'missing', note: 'Hellfiles has no bundled flow by this name' })
      continue
    }
    if (f.enabled === false) await client.setFlowEnabled(f.uid, true)
    pick(action, f)
    report.push({ action, flowName: f.name, flowUid: f.uid, outcome: 'found' })
  }

  const base = byName(BASE_COMIC_FLOW)
  for (const action of ['comic-shrink', 'unpack'] as const) {
    const name = ACTIONS[action].flowName!
    const existing = byName(name)
    if (existing && !options.rebuild) {
      pick(action, existing)
      report.push({ action, flowName: name, flowUid: existing.uid, outcome: 'found' })
      continue
    }
    if (existing) {
      await client.deleteFlows([existing.uid])
      flows = await client.flows()
    }
    if (!base) {
      report.push({ action, flowName: name, flowUid: null, outcome: 'missing', note: `Needs Hellfiles' "${BASE_COMIC_FLOW}" flow to build from` })
      continue
    }
    try {
      const template = asFlow(await client.exportFlow(base.uid))
      const built = action === 'comic-shrink' ? shrinkFlow(template, s) : unpackFlow(template)
      await client.importFlow(built)
      flows = await client.flows()
      const made = byName(name)
      if (!made) throw new Error('Hellfiles accepted the flow but does not list it')
      if (made.enabled === false) await client.setFlowEnabled(made.uid, true)
      s.actions[action] = { ...s.actions[action], flowUid: made.uid, flowName: made.name }
      report.push({ action, flowName: name, flowUid: made.uid, outcome: 'built' })
    } catch (err) {
      report.push({ action, flowName: name, flowUid: null, outcome: 'missing', note: (err as Error).message })
    }
  }
  await storeSettings(s)
  return report
}
