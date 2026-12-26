import { scanStep, type AddCopyInput, type CodeLookup, type ScanStep } from '@biblionox/api-client'
import { useRef, useState } from 'react'
import { api } from './api'
import { Scanner } from './Scanner'
import { s } from './strings'
import './scan-many.css'

interface Row {
  key: number
  text: string
  /** The copy this row added, which can be undone. */
  holdingId?: string
  /** Set when a copy is only added if asked. */
  again?: { title: string; input: AddCopyInput }
  /** A code that needs typing in by hand. */
  byHand?: string
  problem?: boolean
}

/**
 * Scanning a pile of books: the camera stays open and each one goes to the chosen shelf. The list
 * says what happened to each, newest first, and the last one added can be undone.
 */
export function ScanMany({ shelfId, onChanged, onByHand }: { shelfId: string; onChanged: () => void; onByHand: (code: string) => void }) {
  const [rows, setRows] = useState<Row[]>([])
  const next = useRef(0)
  // One at a time, in the order scanned: two quick scans of one book must not both find it missing.
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  // Goes up after an undo, so the undone book can be scanned again.
  const [round, setRound] = useState(0)
  const shelf = useRef(shelfId)
  shelf.current = shelfId
  const then = (work: () => Promise<void>) => (queue.current = queue.current.then(work, work))
  const put = (row: Omit<Row, 'key'>) => setRows((list) => [{ key: ++next.current, ...row }, ...list])

  async function add(title: string, input: AddCopyInput) {
    const added = await api<{ holdingId: string }>('/physical/copies', 'POST', { ...input, shelfId: shelf.current || null })
    put({ text: s('scanMany.added', { title }), holdingId: added.holdingId })
    onChanged()
  }

  const tell = (step: ScanStep) => {
    if (step.kind === 'owned') put({ text: s('scanMany.owned', { title: step.title }), again: step })
    else if (step.kind === 'label') put({ text: s('scanMany.owned', { title: step.title }) })
    else if (step.kind === 'unknown') put({ text: s('scanMany.unknown', { code: step.code }), byHand: step.code, problem: true })
    else if (step.kind === 'other') put({ text: s('scanMany.other', { code: step.code }), problem: true })
  }

  const scanned = (code: string) =>
    void then(async () => {
      try {
        const step = scanStep(await api<CodeLookup>('/physical/lookup', 'POST', { code }))
        if (step.kind === 'add') await add(step.title, step.input)
        else tell(step)
      } catch (e) {
        put({ text: (e as Error).message, problem: true })
      }
    })

  const lastAdded = rows.find((r) => r.holdingId)

  const undo = () =>
    void then(async () => {
      if (!lastAdded) return
      try {
        await api(`/physical/copies/${lastAdded.holdingId}?undo=true`, 'DELETE')
        setRows((list) => list.filter((r) => r.key !== lastAdded.key))
        setRound((n) => n + 1)
        onChanged()
      } catch (e) {
        put({ text: (e as Error).message, problem: true })
      }
    })

  return (
    <div className="scan-many">
      <Scanner continuous forget={round} onCode={scanned} />
      <p role="status" className={rows[0]?.problem ? 'tools-error' : undefined}>
        {rows[0]?.text ?? s('scanMany.ready')}
      </p>
      <button type="button" disabled={!lastAdded} onClick={undo}>
        {s('scanMany.undo')}
      </button>
      <ol className="tools-list" aria-label={s('scanMany.list')}>
        {rows.map((row) => (
          <li key={row.key}>
            <span>{row.text}</span>
            {row.again && (
              <button type="button" onClick={() => (setRows((l) => l.map((r) => (r.key === row.key ? { ...r, again: undefined } : r))), void then(() => add(row.again!.title, row.again!.input).catch((e) => put({ text: (e as Error).message, problem: true }))))}>
                {s('scanMany.another')}
              </button>
            )}
            {row.byHand && (
              <button type="button" onClick={() => onByHand(row.byHand!)}>
                {s('scanMany.byHand')}
              </button>
            )}
          </li>
        ))}
      </ol>
    </div>
  )
}
