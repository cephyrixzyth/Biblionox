import type { GroupPick, TogetherDetail } from '@biblionox/api-client'
import { ThumbsUp } from 'lucide-react'
import { useEffect, useId, useState, type FormEvent } from 'react'
import { useApp } from '../context'
import { Notice, useAction } from '../tools/ui'
import { BookLine } from './BookLine'
import { c } from './clubText'
import './club.css'

/** A date and time as the picker writes it, in this person's own clock. */
function localTime(iso: string): string {
  const d = new Date(iso)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

export function MeetingLine({ plan }: { plan: NonNullable<TogetherDetail['plan']> }) {
  const parts = [plan.meetAt && new Date(plan.meetAt).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' }), plan.meetPlace, plan.readTo !== null && c('club.meet.by', { percent: Math.round(plan.readTo * 100) })]
  return (
    <p>
      <strong>{c('club.meet')}:</strong> {parts.filter(Boolean).join(' · ')}
    </p>
  )
}

function Meeting({ group, onChanged }: { group: TogetherDetail; onChanged: () => void }) {
  const { client } = useApp()
  const action = useAction()
  const id = useId()
  const { plan } = group
  const [form, setForm] = useState<{ when: string; where: string; readTo: string } | null>(null)
  const save = (values: Parameters<typeof client.planGroup>[1]) =>
    action.run(async () => {
      await client.planGroup(group.id, values)
      setForm(null)
      onChanged()
    })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (form) void save({ meetAt: form.when ? new Date(form.when).toISOString() : null, meetPlace: form.where.trim() || null, readTo: form.readTo ? Number(form.readTo) / 100 : null })
  }
  if (!form)
    return (
      <div className="club-meeting">
        {plan && <MeetingLine plan={plan} />}
        <button onClick={() => setForm({ when: plan?.meetAt ? localTime(plan.meetAt) : '', where: plan?.meetPlace ?? '', readTo: plan?.readTo ? String(Math.round(plan.readTo * 100)) : '' })}>{c(plan ? 'club.meet.change' : 'club.meet.plan')}</button>
      </div>
    )
  return (
    <form className="social-form" aria-label={c('club.meet')} onSubmit={submit}>
      <label htmlFor={`${id}when`}>{c('club.meet.when')}</label>
      <input id={`${id}when`} type="datetime-local" value={form.when} onChange={(e) => setForm({ ...form, when: e.target.value })} />
      <label htmlFor={`${id}where`}>{c('club.meet.where')}</label>
      <input id={`${id}where`} maxLength={200} value={form.where} onChange={(e) => setForm({ ...form, where: e.target.value })} />
      <label htmlFor={`${id}to`}>{c('club.meet.readTo')}</label>
      <input id={`${id}to`} type="number" min={1} max={100} value={form.readTo} onChange={(e) => setForm({ ...form, readTo: e.target.value })} />
      <div className="actions">
        <button className="primary" disabled={action.busy}>
          {c('club.meet.save')}
        </button>
        {plan && (
          <button type="button" disabled={action.busy} onClick={() => void save({ meetAt: null, meetPlace: null, readTo: null })}>
            {c('club.meet.clear')}
          </button>
        )}
        <button type="button" onClick={() => setForm(null)}>
          {c('club.cancel')}
        </button>
      </div>
      <Notice message={action.message} />
    </form>
  )
}

function Suggest({ group, onAdd }: { group: TogetherDetail; onAdd: (workId: string) => void }) {
  const { client } = useApp()
  const id = useId()
  const [q, setQ] = useState('')
  const [found, setFound] = useState<{ id: string; title: string }[]>([])
  useEffect(() => {
    if (q.trim().length < 2) return setFound([])
    let live = true
    const timer = setTimeout(() => client.works({ q: q.trim(), limit: 6 }).then((r) => live && setFound(r.works), () => undefined), 200)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [client, q])
  return (
    <div className="social-form">
      <label htmlFor={id}>{c('club.suggest')}</label>
      <input id={id} type="search" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="club-found">
        {found
          .filter((w) => !group.picks.some((p) => p.work.id === w.id))
          .map((w) => (
            <li key={w.id}>
              <button aria-label={c('club.suggest.one', { title: w.title })} onClick={() => (setQ(''), onAdd(w.id))}>
                {w.title}
              </button>
            </li>
          ))}
      </ul>
    </div>
  )
}

/** A reading group's next meeting and the vote on its next book. */
export function Club({ group, onChanged }: { group: TogetherDetail; onChanged: () => void }) {
  const { client, user } = useApp()
  const action = useAction()
  const [starting, setStarting] = useState<string | null>(null)
  const act = (fn: () => Promise<unknown>) => void action.run(async () => void (await fn(), setStarting(null), onChanged()))
  const mayStart = ['admin', 'user'].includes(user.role)

  const line = (p: GroupPick) => (
    <li key={p.id} className="club-pick">
      <BookLine work={p.work} />
      <p className="muted">
        {p.votes ? c('club.votes', { count: p.votes, names: p.voters.join(', ') }) : c('club.votes.zero')}
      </p>
      <div className="actions">
        <button aria-pressed={p.voted} aria-label={c('club.vote.for', { title: p.work.title })} disabled={action.busy} onClick={() => act(() => client.voteForPick(p.id, !p.voted))}>
          <ThumbsUp size={16} aria-hidden="true" fill={p.voted ? 'currentColor' : 'none'} /> {c('club.vote')}
        </button>
        {mayStart && (
          <button aria-label={c('club.next.one', { title: p.work.title })} aria-expanded={starting === p.id} onClick={() => setStarting(starting === p.id ? null : p.id)}>
            {c('club.next')}
          </button>
        )}
        {p.mine && (
          <button aria-label={c('club.remove.one', { title: p.work.title })} disabled={action.busy} onClick={() => act(() => client.removeGroupPick(p.id))}>
            {c('club.remove')}
          </button>
        )}
      </div>
      {starting === p.id && (
        <div>
          <p>{c('club.next.sure', { title: p.work.title })}</p>
          <div className="actions">
            <button className="primary" disabled={action.busy} onClick={() => act(() => client.startGroupPick(p.id))}>
              {c('club.next.go')}
            </button>
            <button onClick={() => setStarting(null)}>{c('club.cancel')}</button>
          </div>
        </div>
      )}
    </li>
  )

  return (
    <div className="club">
      <Meeting group={group} onChanged={onChanged} />
      <h3>{c('club.vote.title')}</h3>
      {group.picks.length === 0 && <p className="muted">{c('club.vote.none')}</p>}
      <ul className="club-picks">{group.picks.map(line)}</ul>
      <Suggest group={group} onAdd={(workId) => act(() => client.addGroupPick(group.id, workId))} />
      <Notice message={action.message} />
    </div>
  )
}
