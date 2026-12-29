import { useEffect, useRef, useState } from 'react'
import { useApp } from '../context'
import { forgetIncoming, incoming, onIncoming } from '../lib/incoming'
import { href } from '../router'
import { api } from './api'
import { s } from './strings'
import { Notice, Section, useAction, useLoad } from './ui'
import { readDrop, sendUnit, sortPicked, type Picked, type Rules, type Unit } from './uploads'
import './add-books.css'

interface Offer extends Rules {
  allowed: boolean
  ready: boolean
  unfinished: { id: string; name: string; folder: string | null; size: number; received: number }[]
}
type State = { status: 'waiting' | 'sending' | 'done' | 'stopped' | 'failed'; sent: number; error?: string }

const sizeText = (bytes: number) => (bytes >= 1024 ** 3 ? `${+(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`)

/** Drop or choose book files; they are sent one book at a time and wait in the inbox. */
export function AddBooks({ onAdded, reviewed }: { onAdded?: () => void; reviewed?: boolean }) {
  const offer = useLoad(() => api<Offer>('/uploads'))
  const action = useAction()
  const [units, setUnits] = useState<Unit[]>([])
  const [states, setStates] = useState<Record<string, State>>({})
  const [skipped, setSkipped] = useState<string[]>([])
  const [over, setOver] = useState(false)
  const [busy, setBusy] = useState(false)
  const [handed, setHanded] = useState<File[]>([])
  const stop = useRef<AbortController | null>(null)
  const files = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)

  useEffect(() => () => stop.current?.abort(), [])
  useEffect(() => {
    const look = () => void incoming().then(setHanded, () => undefined)
    look()
    return onIncoming(look)
  }, [])
  useEffect(() => {
    if (!busy) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [busy])

  const rules = offer.data
  if (offer.error) return <Notice message={{ text: offer.error, error: true }} />
  if (!rules) return null
  if (!rules.allowed) return <p>{s('add.notAllowed')}</p>
  if (!rules.ready) return <p>{s('add.noInbox')}</p>

  const send = async (list: Unit[]) => {
    const control = new AbortController()
    stop.current = control
    setBusy(true)
    const set = (key: string, state: State) => setStates((all) => ({ ...all, [key]: state }))
    for (const u of list) set(u.key, { status: 'waiting', sent: 0 })
    for (const u of list) {
      if (control.signal.aborted) {
        set(u.key, { status: 'stopped', sent: 0 })
        continue
      }
      try {
        await sendUnit(u, rules, (sent) => set(u.key, { status: 'sending', sent }), control.signal)
        set(u.key, { status: 'done', sent: u.size })
        onAdded?.()
      } catch (err) {
        set(u.key, control.signal.aborted ? { status: 'stopped', sent: 0 } : { status: 'failed', sent: 0, error: (err as Error).message })
      }
    }
    setBusy(false)
    offer.reload()
  }
  const add = (picked: Picked[]) => {
    if (busy || !picked.length) return
    const sorted = sortPicked(picked, rules)
    setSkipped(sorted.skipped)
    setUnits(sorted.units)
    setStates({})
    void send(sorted.units)
  }
  const chosen = (input: HTMLInputElement) => {
    add([...(input.files ?? [])].map((file) => ({ file, folder: (file.webkitRelativePath ?? '').split('/').slice(0, -1).join('/') })))
    // So the same files can be chosen again after a stop.
    input.value = ''
  }
  const done = units.filter((u) => states[u.key]?.status === 'done').length
  const rest = units.filter((u) => ['failed', 'stopped'].includes(states[u.key]?.status))
  const says = (u: Unit) => {
    const state = states[u.key]
    if (state?.status === 'failed') return state.error
    if (state?.status === 'sending') return s('add.sending', { percent: Math.floor((state.sent / u.size) * 100) })
    return s(`add.${state?.status === 'done' ? 'done' : state?.status === 'stopped' ? 'stopped' : 'waiting'}`)
  }

  return (
    <div className="add-books">
      {handed.length > 0 && !busy && (
        <div className="add-handed" role="status">
          <p>{s('add.handed', { names: handed.map((f) => f.name).join(', ') })}</p>
          <div className="tools-actions">
            <button
              className="tools-primary"
              onClick={() => {
                add(handed.map((file) => ({ file, folder: '' })))
                setHanded([])
                void forgetIncoming()
              }}
            >
              {s('add.handedAdd')}
            </button>
            <button
              onClick={() => {
                setHanded([])
                void forgetIncoming()
              }}
            >
              {s('add.handedNo')}
            </button>
          </div>
        </div>
      )}
      <div
        className={over ? 'add-drop over' : 'add-drop'}
        onDragOver={(e) => {
          e.preventDefault()
          setOver(!busy)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          if (!busy) void action.run(async () => add(await readDrop(e.dataTransfer.items)))
        }}
      >
        <p>{s('add.help')}</p>
        {reviewed && <p>{s('add.members')}</p>}
        <div className="tools-actions">
          <button className="tools-primary" disabled={busy} onClick={() => files.current?.click()}>
            {s('add.files')}
          </button>
          <button disabled={busy} onClick={() => folder.current?.click()}>
            {s('add.folder')}
          </button>
        </div>
        <input ref={files} type="file" multiple hidden accept={rules.types.join(',')} aria-label={s('add.files')} onChange={(e) => chosen(e.target)} />
        <input
          ref={(el) => {
            folder.current = el
            // Not a property React knows.
            el?.setAttribute('webkitdirectory', '')
          }}
          type="file"
          multiple
          hidden
          aria-label={s('add.folder')}
          onChange={(e) => chosen(e.target)}
        />
        <p className="tools-muted">{s('add.types', { types: rules.types.map((x) => x.slice(1)).join(', '), size: sizeText(rules.maxSize) })}</p>
      </div>
      <Notice message={action.message} />
      {skipped.length > 0 && <p role="status">{s('add.skipped', { names: `${skipped.slice(0, 10).join(', ')}${skipped.length > 10 ? ` (+${skipped.length - 10})` : ''}` })}</p>}
      {units.length > 0 && (
        <>
          <p role="status">{s('add.progress', { done, total: units.length })}</p>
          {busy && (
            <p className="tools-muted">
              {s('add.keepOpen')} <button onClick={() => stop.current?.abort()}>{s('add.stop')}</button>
            </p>
          )}
          {!busy && rest.length > 0 && <button onClick={() => void send(rest)}>{s('add.retry')}</button>}
          <ul className="add-list">
            {units.map((u) => (
              <li key={u.key}>
                <span className="add-name">{u.label}</span>
                <span className={states[u.key]?.status === 'failed' ? 'tools-error' : 'tools-muted'}>{says(u)}</span>
                {states[u.key]?.status === 'sending' && <progress max={u.size} value={states[u.key].sent} aria-label={u.label} />}
              </li>
            ))}
          </ul>
        </>
      )}
      {!busy && rules.unfinished.length > 0 && (
        <>
          <p>{s('add.unfinished')}</p>
          <ul className="add-list">
            {rules.unfinished.map((u) => (
              <li key={u.id}>
                <span className="add-name">{u.folder ? `${u.folder} / ${u.name}` : u.name}</span>
                <span className="tools-muted">{s('add.sending', { percent: Math.floor((u.received / u.size) * 100) })}</span>
                <button
                  aria-label={s('add.removeOf', { name: u.name })}
                  disabled={action.busy}
                  onClick={() =>
                    void action.run(async () => {
                      await api(`/uploads/${u.id}`, 'DELETE')
                      offer.reload()
                    })
                  }
                >
                  {s('add.remove')}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

/** The page members add books on; admins have the same box on the Inbox page. */
export function AddBooksPage() {
  const { user } = useApp()
  return (
    <>
      <h1>{s('add.title')}</h1>
      <AddBooks reviewed={user.role !== 'admin'} />
    </>
  )
}

/** Shown on the Library page to people who may add books. */
export function AddBooksLink() {
  const { user } = useApp()
  const may = ['admin', 'user'].includes(user.role) && !user.kidsMode
  const { data } = useLoad(() => (may ? api<{ allowed: boolean; ready?: boolean }>('/uploads') : Promise.resolve({ allowed: false, ready: false })), [may])
  if (!data?.allowed || !data.ready) return null
  return (
    <a className="button add-books-link" href={href.page('add-books')}>
      {s('add.title')}
    </a>
  )
}

export function AddBooksSection({ onAdded }: { onAdded: () => void }) {
  return (
    <Section title={s('add.title')}>
      <AddBooks onAdded={onAdded} />
    </Section>
  )
}
