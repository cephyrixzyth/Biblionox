import { ArrowLeft, ArrowRight, ChevronDown, ExternalLink, EyeOff, GripVertical, MoveHorizontal } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { ArrangeBar } from './ArrangeBar'
import { cleanLayout, mergeOrder, place, toggled, WIDTHS, type Layout, type NamedLayout, type Screen, type Width } from './layout'
import { openPanelWindow, PanelWindow } from './PanelWindow'
import { setLayouts, setPanelCommands, useLayouts } from './store'
import { p } from './text'

export interface PanelDef {
  id: string
  title: string
  /** Null when there is nothing to show now; it is still in the list of panels. */
  content: ReactNode
  width?: Width
  /** Starts out hidden. */
  hidden?: boolean
}

interface Props {
  screen: Screen
  /** In their usual order. */
  panels: PanelDef[]
  /** Layouts that come with the app, after the default. */
  presets: NamedLayout[]
  arranging: boolean
  onArrange: (on: boolean) => void
  /** Order and hidden panels kept somewhere else as well: Home's rows, which the phone apps share. */
  shared?: { order: string[]; hidden: string[]; save: (order: string[], hidden: string[]) => void }
}

type Focus = { id: string; action: string } | null

export function Board({ screen, panels, presets, arranging, onArrange, shared }: Props) {
  const store = useLayouts(screen)
  const board = useRef<HTMLDivElement>(null)
  const [undo, setUndo] = useState<{ layout: Layout; name: string | null } | null>(null)
  const [said, setSaid] = useState('')
  const [windows, setWindows] = useState<Map<string, Window>>(new Map())
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null)
  const [held, setHeld] = useState<string | null>(null)
  const focus = useRef<Focus>(null)

  const usual: Layout = { order: panels.map((x) => x.id), hidden: panels.filter((x) => x.hidden).map((x) => x.id), folded: [], width: {} }
  const saved = store.now
  const layout: Layout = {
    order: mergeOrder(shared?.order ?? saved?.order ?? [], usual.order),
    hidden: shared?.hidden ?? (saved ? [...saved.hidden, ...usual.hidden.filter((id) => !saved.order.includes(id))] : usual.hidden),
    folded: saved?.folded ?? [],
    width: saved?.width ?? {}
  }
  const byId = new Map(panels.map((x) => [x.id, x]))
  const title = (id: string) => byId.get(id)?.title ?? id
  const shown = layout.order.filter((id) => byId.get(id)?.content != null && !layout.hidden.includes(id))
  const widthOf = (id: string): Width => layout.width[id] ?? byId.get(id)?.width ?? 6

  const write = (next: Layout, name: string | null, list = store.saved) => {
    setLayouts(screen, { now: next, name, saved: list })
    if (shared && (next.order.join('\n') !== layout.order.join('\n') || next.hidden.join('\n') !== layout.hidden.join('\n'))) shared.save(next.order, next.hidden)
  }
  const change = (patch: Partial<Layout>, message: string, name: string | null = store.name) => {
    setUndo({ layout, name: store.name })
    write({ ...layout, ...patch }, name)
    setSaid(message)
  }
  const apply = (named: NamedLayout | null) => {
    const l = named ? { ...usual, ...named.layout } : usual
    change({ ...l, order: mergeOrder(l.order, usual.order) }, p('applied', { name: named?.name ?? p('default') }), named?.name ?? null)
  }
  const takeBack = () => {
    if (!undo) return
    write(undo.layout, undo.name)
    setUndo(null)
    setSaid(p('undone'))
  }

  // Moving goes past the panel seen next to it: some have nothing to show and take no room.
  const step = (id: string, by: 1 | -1) => {
    const seen = [...(board.current?.querySelectorAll<HTMLElement>(':scope > [data-panel]') ?? [])].filter((el) => el.offsetHeight > 0).map((el) => el.dataset.panel!)
    const row = seen.length ? seen : shown
    const target = row[row.indexOf(id) + by]
    if (!target) return
    const order = place(layout.order, id, target, by > 0)
    change({ order }, p('moved', { panel: title(id), n: row.indexOf(target) + 1, total: row.length }))
  }
  const widen = (id: string, width: Width) => width !== widthOf(id) && change({ width: { ...layout.width, [id]: width } }, p('sized', { panel: title(id), width: p(`width.${width}`) }))
  const fold = (id: string) => {
    const on = !layout.folded.includes(id)
    change({ folded: toggled(layout.folded, id, on) }, p(on ? 'foldedNow' : 'unfoldedNow', { panel: title(id) }))
  }
  const show = (id: string, on: boolean) => change({ hidden: toggled(layout.hidden, id, !on) }, p(on ? 'shownNow' : 'hiddenNow', { panel: title(id) }))

  const back = useCallback((id: string) => {
    setWindows((m) => {
      m.get(id)?.close()
      const next = new Map(m)
      next.delete(id)
      return next
    })
  }, [])
  const detach = (id: string) => {
    const win = openPanelWindow(`${screen}-${id}`)
    if (!win) return setSaid(p('blocked'))
    setWindows((m) => new Map(m).set(id, win))
    setSaid(p('opened', { panel: title(id) }))
  }
  // Leaving the page brings every window's panel home.
  const open = useRef(windows)
  open.current = windows
  useEffect(() => () => open.current.forEach((w) => w.close()), [])

  // A moved panel's button keeps the focus, so it can be pressed again.
  useLayoutEffect(() => {
    const f = focus.current
    if (!f) return
    focus.current = null
    const el = board.current?.querySelector<HTMLElement>(`[data-panel="${CSS.escape(f.id)}"] [data-action="${f.action}"]`)
    if (el && !(el as HTMLButtonElement).disabled) el.focus()
  })

  const latest = useRef({ apply, onArrange })
  latest.current = { apply, onArrange }
  useEffect(() => {
    setPanelCommands([
      { id: 'panels:arrange', label: p('command.arrange'), run: () => latest.current.onArrange(true) },
      ...[null, ...presets, ...store.saved].map((n, i) => ({ id: `panels:${i}`, label: p('command.layout', { name: n?.name ?? p('default') }), run: () => latest.current.apply(n) }))
    ])
    return () => setPanelCommands([])
  }, [screen, store.saved, presets])

  // Dragging by the grip, for a mouse, pen or finger. The buttons do the same by keyboard.
  const drag = (id: string) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button) return
    e.preventDefault()
    const grip = e.currentTarget
    grip.setPointerCapture(e.pointerId)
    setHeld(id)
    let at: { id: string; after: boolean } | null = null
    const over = (m: PointerEvent) => {
      const scroller = document.getElementById('main')
      if (scroller) {
        const box = scroller.getBoundingClientRect()
        if (m.clientY < box.top + 60) scroller.scrollBy(0, -14)
        else if (m.clientY > box.bottom - 60) scroller.scrollBy(0, 14)
      }
      const el = document.elementFromPoint(m.clientX, m.clientY)?.closest<HTMLElement>('[data-panel]')
      if (!el || el.parentElement !== board.current) return
      const box = el.getBoundingClientRect()
      const beside = box.width < board.current!.getBoundingClientRect().width * 0.9
      const after = beside ? m.clientX > box.left + box.width / 2 : m.clientY > box.top + box.height / 2
      at = el.dataset.panel === id ? null : { id: el.dataset.panel!, after }
      setDrop(at)
    }
    const end = (cancel: boolean) => {
      grip.removeEventListener('pointermove', over)
      grip.removeEventListener('pointerup', up)
      grip.removeEventListener('pointercancel', stop)
      document.removeEventListener('keydown', esc, true)
      setHeld(null)
      setDrop(null)
      if (!cancel && at) {
        const order = place(layout.order, id, at.id, at.after)
        const row = order.filter((x) => shown.includes(x))
        if (order.join('\n') !== layout.order.join('\n')) change({ order }, p('moved', { panel: title(id), n: row.indexOf(id) + 1, total: row.length }))
      }
    }
    const up = () => end(false)
    const stop = () => end(true)
    const esc = (k: KeyboardEvent) => {
      if (k.key !== 'Escape') return
      k.stopPropagation()
      end(true)
    }
    grip.addEventListener('pointermove', over)
    grip.addEventListener('pointerup', up)
    grip.addEventListener('pointercancel', stop)
    document.addEventListener('keydown', esc, true)
  }
  const [stretch, setStretch] = useState<{ id: string; width: Width } | null>(null)
  const resize = (id: string) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button) return
    e.preventDefault()
    const edge = e.currentTarget
    const left = edge.parentElement!.getBoundingClientRect().left
    const full = board.current!.getBoundingClientRect().width
    edge.setPointerCapture(e.pointerId)
    let width = widthOf(id)
    const over = (m: PointerEvent) => {
      const want = ((m.clientX - left) / full) * 6
      width = WIDTHS.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a))
      setStretch({ id, width })
    }
    const done = (m: PointerEvent) => {
      edge.removeEventListener('pointermove', over)
      edge.removeEventListener('pointerup', done)
      edge.removeEventListener('pointercancel', done)
      setStretch(null)
      if (m.type === 'pointerup') widen(id, width)
    }
    edge.addEventListener('pointermove', over)
    edge.addEventListener('pointerup', done)
    edge.addEventListener('pointercancel', done)
  }

  return (
    <>
      {arranging && (
        <ArrangeBar
          screen={screen}
          panels={layout.order.filter((id) => byId.has(id)).map((id) => ({ id, title: title(id), shown: !layout.hidden.includes(id) }))}
          presets={presets}
          saved={store.saved}
          name={store.name}
          layout={layout}
          canUndo={!!undo}
          onUndo={takeBack}
          onApply={apply}
          onShow={show}
          onSave={(list, name, message) => {
            write(layout, name, list)
            setSaid(message)
          }}
          onImport={(named, list) => {
            setUndo({ layout, name: store.name })
            const l = cleanLayout(named.layout)
            write({ ...l, order: mergeOrder(l.order, usual.order) }, named.name, list)
            setSaid(p('applied', { name: named.name }))
          }}
          onDone={() => onArrange(false)}
        />
      )}
      <p className="sr" role="status">
        {said}
      </p>
      <div ref={board} className={`board board-${screen}${arranging ? ' arranging' : ''}`}>
        {shown.map((id, i) => {
          const def = byId.get(id)!
          const folded = layout.folded.includes(id)
          const win = windows.get(id)
          const width = stretch?.id === id ? stretch.width : widthOf(id)
          const act = (action: string, run: () => void) => () => {
            focus.current = { id, action }
            run()
          }
          const next = WIDTHS[(WIDTHS.indexOf(widthOf(id)) + 1) % WIDTHS.length]
          const tools: [string, string, typeof ArrowLeft, () => void, boolean?][] = [
            ['back', p('moveBack', { panel: def.title }), ArrowLeft, () => step(id, -1), i === 0],
            ['on', p('moveOn', { panel: def.title }), ArrowRight, () => step(id, 1), i === shown.length - 1],
            ['width', p('setWidth', { panel: def.title, width: p(`width.${next}`) }), MoveHorizontal, () => widen(id, next)],
            ['fold', p(folded ? 'unfold' : 'fold', { panel: def.title }), ChevronDown, () => fold(id)],
            ['window', p(win ? 'bringBack' : 'ownWindow', { panel: def.title }), ExternalLink, () => (win ? back(id) : detach(id))],
            ['hide', p('hide', { panel: def.title }), EyeOff, () => show(id, false)]
          ]
          return (
            <div key={id} data-panel={id} className={`panel${folded ? ' folded' : ''}${held === id ? ' held' : ''}${drop?.id === id ? (drop.after ? ' drop-after' : ' drop-before') : ''}`} style={{ ['--span' as string]: width }}>
              {arranging ? (
                <div className="panel-bar">
                  <span className="panel-grip" aria-hidden="true" title={p('drag')} onPointerDown={drag(id)}>
                    <GripVertical size={16} />
                  </span>
                  <strong>{def.title}</strong>
                  <span className="panel-tools" role="group" aria-label={def.title}>
                    {tools.map(([action, label, Icon, run, off]) => (
                      <button key={action} type="button" className="icon-button" data-action={action} title={label} aria-label={label} disabled={off} onClick={act(action, run)}>
                        <Icon size={15} aria-hidden="true" />
                      </button>
                    ))}
                  </span>
                </div>
              ) : (
                (folded || win) && (
                  <button type="button" className="panel-fold" aria-expanded={!folded && !win} onClick={() => (win ? back(id) : fold(id))}>
                    <ChevronDown size={16} aria-hidden="true" /> {def.title}
                    {win && <span className="muted">{p('inWindow')}</span>}
                  </button>
                )
              )}
              {win ? (
                <PanelWindow win={win} title={def.title} onClosed={() => back(id)}>
                  {def.content}
                </PanelWindow>
              ) : (
                <div className="panel-body" hidden={folded}>
                  {def.content}
                </div>
              )}
              {arranging && <span className="panel-edge" aria-hidden="true" title={p('dragEdge')} onPointerDown={resize(id)} />}
            </div>
          )
        })}
      </div>
    </>
  )
}
