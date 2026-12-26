/** How a screen's panels are arranged. */
export interface Layout {
  order: string[]
  hidden: string[]
  folded: string[]
  /** Sixths of the screen's width; a panel not named here has its own usual width. */
  width: Record<string, Width>
}
export type Width = 2 | 3 | 4 | 6
export const WIDTHS: Width[] = [2, 3, 4, 6]
export type Screen = 'home' | 'book' | 'player'

/** A layout as the app ships it or a person saves it. Missing parts mean "as usual". */
export interface NamedLayout {
  name: string
  layout: Partial<Layout>
}

const texts = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length <= 200))].slice(0, 200) : [])

/** Reads a stored or imported layout, leaving out anything that isn't one. */
export function cleanLayout(input: unknown): Layout {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const width: Record<string, Width> = {}
  if (raw.width && typeof raw.width === 'object') for (const [id, w] of Object.entries(raw.width).slice(0, 200)) if (WIDTHS.includes(w as Width)) width[id] = w as Width
  return { order: texts(raw.order), hidden: texts(raw.hidden), folded: texts(raw.folded), width }
}

/**
 * The saved order with panels it doesn't know, such as ones added by an update, beside the panel they
 * usually follow. Ids that aren't on the screen now are kept: a book may have them.
 */
export function mergeOrder(saved: string[], usual: string[]): string[] {
  const order = saved.slice()
  usual.forEach((id, i) => {
    if (order.includes(id)) return
    let at = 0
    for (let j = i - 1; j >= 0; j--) {
      const k = order.indexOf(usual[j])
      if (k >= 0) {
        at = k + 1
        break
      }
    }
    order.splice(at, 0, id)
  })
  return order
}

/** Puts one panel just before or after another. */
export function place(order: string[], id: string, target: string, after: boolean): string[] {
  if (id === target) return order
  const next = order.filter((x) => x !== id)
  const at = next.indexOf(target)
  if (at < 0) return order
  next.splice(at + (after ? 1 : 0), 0, id)
  return next
}

export const toggled = (list: string[], id: string, on: boolean) => (on ? [...list.filter((x) => x !== id), id] : list.filter((x) => x !== id))

const KIND = 'biblionox-layout'

export function layoutFile(screen: Screen, name: string, layout: Layout): string {
  return JSON.stringify({ kind: KIND, version: 1, screen, name, layout }, null, 2)
}

/** Reads a layout file, or says what is wrong with it. */
export function readLayoutFile(text: string, screen: Screen): NamedLayout | 'damaged' | 'other-screen' {
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(text) as Record<string, unknown>
  } catch {
    return 'damaged'
  }
  const inside = raw?.layout as Record<string, unknown> | undefined
  if (raw?.kind !== KIND || raw.version !== 1 || typeof raw.name !== 'string' || !raw.name.trim() || !inside || !Array.isArray(inside.order) || !Array.isArray(inside.hidden)) return 'damaged'
  if (raw.screen !== screen) return 'other-screen'
  return { name: raw.name.trim().slice(0, 60), layout: cleanLayout(inside) }
}
