import type { GuideEntryInfo } from '@biblionox/api-client'
import { useMemo, useState } from 'react'
import { rt } from '../lib/readingText'
import { ring, tiesIn } from './guideTies'
import './guide-map.css'

// Wider than tall: the names at the sides need the room.
const WIDE = 400
const TALL = 270
const R = 95
const short = (name: string) => (name.length > 16 ? `${name.slice(0, 15).trimEnd()}…` : name)

/** Who has to do with whom, drawn from the guide's own notes, so it shows nothing past the reader's place. */
export function GuideMap({ entries }: { entries: GuideEntryInfo[] }) {
  const ties = useMemo(() => tiesIn(entries), [entries])
  const names = useMemo(() => ring(ties), [ties])
  const [picked, setPicked] = useState<string | null>(null)
  const chosen = picked && names.includes(picked) ? picked : null
  if (!names.length) return <p className="muted">{rt('map.none')}</p>
  const at = new Map(names.map((n, i) => {
    const turn = (i / names.length) * Math.PI * 2 - Math.PI / 2
    return [n, { x: WIDE / 2 + Math.cos(turn) * R, y: TALL / 2 + Math.sin(turn) * R, turn }]
  }))
  const drawn = ties.filter((t) => at.has(t.a) && at.has(t.b))
  const of = (t: { a: string; b: string }) => !chosen || t.a === chosen || t.b === chosen
  const near = new Set(drawn.filter(of).flatMap((t) => [t.a, t.b]))
  return (
    <div className="guide-map">
      <p className="muted small">{rt('map.help')}</p>
      <svg viewBox={`0 0 ${WIDE} ${TALL}`} aria-hidden="true">
        {drawn.map((t) => {
          const [p, q] = [at.get(t.a)!, at.get(t.b)!]
          // Bent towards the middle, so lines don't run through the names between their ends.
          return <path key={`${t.a}\n${t.b}`} d={`M${p.x} ${p.y} Q${WIDE / 2} ${TALL / 2} ${q.x} ${q.y}`} className={chosen && of(t) ? 'on' : chosen ? 'off' : undefined} strokeWidth={Math.min(5, 1 + t.notes.length * 0.7)} />
        })}
        {names.map((n) => {
          const p = at.get(n)!
          const cos = Math.cos(p.turn)
          const side = Math.abs(cos) < 0.35 ? 'middle' : cos > 0 ? 'start' : 'end'
          return (
            <g key={n} className={chosen === n ? 'on' : near.has(n) ? undefined : 'off'} onClick={() => setPicked(chosen === n ? null : n)}>
              <circle cx={p.x} cy={p.y} r={6} />
              <text x={p.x + (side === 'middle' ? 0 : cos > 0 ? 10 : -10)} y={p.y + (side === 'middle' ? (Math.sin(p.turn) > 0 ? 20 : -12) : 4)} textAnchor={side}>
                {short(n)}
              </text>
            </g>
          )
        })}
      </svg>
      <div className="guide-map-names" role="group" aria-label={rt('map.names')}>
        {names.map((n) => (
          <button key={n} type="button" aria-pressed={chosen === n} onClick={() => setPicked(chosen === n ? null : n)}>
            {n}
          </button>
        ))}
      </div>
      <ul className="plain">
        {drawn.filter(of).map((t) => (
          <li key={`${t.a}\n${t.b}`}>
            <strong>{rt('map.pair', { a: t.a, b: t.b })}</strong>
            {(chosen ? t.notes : t.notes.slice(0, 1)).map((note, i) => (
              <p key={i}>{note}</p>
            ))}
          </li>
        ))}
      </ul>
    </div>
  )
}
