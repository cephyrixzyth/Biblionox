import type { ChildReading } from '@biblionox/api-client'
import { useEffect, useState, type FormEvent } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { ev } from '../lib/eveningText'
import { fa } from '../lib/familyText'
import { href } from '../router'
import './family.css'

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

function LimitsForm({ child }: { child: ChildReading }) {
  const { client } = useApp()
  const [minutes, setMinutes] = useState(child.limits.dailyMinutes?.toString() ?? '')
  const [bedtime, setBedtime] = useState(!!child.limits.quietFrom)
  const [from, setFrom] = useState(child.limits.quietFrom ?? '20:00')
  const [to, setTo] = useState(child.limits.quietTo ?? '07:00')
  const [said, setSaid] = useState<{ text: string; wrong?: boolean } | null>(null)
  async function save(e: FormEvent) {
    e.preventDefault()
    setSaid(null)
    try {
      await client.saveFamilyLimits(child.id, { dailyMinutes: minutes ? Number(minutes) : null, quietFrom: bedtime ? from : null, quietTo: bedtime ? to : null, tz: zone() })
      setSaid({ text: fa('saved') })
    } catch (err) {
      setSaid({ text: (err as Error).message, wrong: true })
    }
  }
  return (
    <form className="family-form" onSubmit={save}>
      <h3>{fa('limits')}</h3>
      <label>
        {fa('minutes')}
        <input type="number" min={5} max={1440} value={minutes} placeholder={fa('minutes.none')} onChange={(e) => setMinutes(e.target.value)} />
      </label>
      <label className="checkbox">
        <input type="checkbox" checked={bedtime} onChange={(e) => setBedtime(e.target.checked)} /> {fa('bedtime')}
      </label>
      {bedtime && (
        <div className="family-hours">
          <label>
            {ev('from')}
            <input type="time" required value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label>
            {ev('to')}
            <input type="time" required value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
      )}
      <button type="submit">{t('common.save')}</button>
      {said && <span role={said.wrong ? 'alert' : 'status'}>{said.text}</span>}
    </form>
  )
}

function StickerForm({ child, pictures }: { child: ChildReading; pictures: string[] }) {
  const { client } = useApp()
  const [given, setGiven] = useState(child.stickers)
  const [picture, setPicture] = useState(pictures[0])
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const attempt = async (what: () => Promise<void>) => {
    setError(null)
    try {
      await what()
    } catch (err) {
      setError((err as Error).message)
    }
  }
  return (
    <form
      className="family-form"
      onSubmit={(e) => {
        e.preventDefault()
        void attempt(async () => {
          const made = await client.giveSticker(child.id, { picture, note })
          setGiven((list) => [made, ...list])
          setNote('')
        })
      }}
    >
      <h3>{fa('stickers')}</h3>
      <div className="sticker-choice" role="radiogroup" aria-label={fa('choose')}>
        {pictures.map((p) => (
          <label key={p}>
            <input type="radio" name={`sticker-${child.id}`} checked={p === picture} onChange={() => setPicture(p)} aria-label={p} />
            <span aria-hidden="true">{p}</span>
          </label>
        ))}
      </div>
      <label>
        {fa('note')}
        <input maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <button type="submit">{fa('give')}</button>
      {error && <p role="alert">{error}</p>}
      {given.length > 0 && (
        <ul className="plain family-given">
          {given.slice(0, 10).map((s) => (
            <li key={s.id}>
              <span>
                {s.picture} {s.note}
              </span>
              <button
                type="button"
                className="link"
                aria-label={fa('takeNamed', { picture: s.picture })}
                onClick={() =>
                  void attempt(async () => {
                    await client.takeSticker(child.id, s.id)
                    setGiven((list) => list.filter((x) => x.id !== s.id))
                  })
                }
              >
                {fa('take')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  )
}

/** For admins: what each child reads, how long they may, and stickers for them. */
export function FamilyPage() {
  const { client } = useApp()
  const [family, setFamily] = useState<{ children: ChildReading[]; pictures: string[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => void client.family().then(setFamily, (e: Error) => setError(e.message)), [client])
  return (
    <>
      <p className="muted">{fa('intro')}</p>
      {error && <p role="alert">{error}</p>}
      {!family && !error && <p className="muted">{t('common.loading')}</p>}
      {family?.children.length === 0 && (
        <p>
          {fa('none')} <a href={href.page('admin')}>{t('nav.admin')}</a>
        </p>
      )}
      {family?.children.map((c) => (
        <section key={c.id} className="family-child" aria-label={c.username}>
          <h2>{c.username}</h2>
          <p>
            {fa('today', { count: c.minutesToday })} · {fa('week', { count: c.minutesWeek })} · {fa('finished', { count: c.finishedWeek })}
          </p>
          {c.reading.length > 0 && (
            <ul className="plain">
              {c.reading.map((b) => (
                <li key={b.workId}>
                  <a href={href.work(b.workId)}>{b.title}</a> <span className="muted">{Math.round(b.fraction * 100)}%</span>
                </li>
              ))}
            </ul>
          )}
          <div className="family-forms">
            <LimitsForm child={c} />
            <StickerForm child={c} pictures={family.pictures} />
          </div>
        </section>
      ))}
    </>
  )
}
