import { useState, type FormEvent } from 'react'
import { confirmStep } from '../components/ask'
import { when } from '../comics/strings'
import { ways } from '../lib/waysText'
import { api } from '../tools/api'
import { Notice, Section, useAction, useLoad } from '../tools/ui'

interface Account {
  id: string
  kind: 'gpodder' | 'nextcloud'
  server: string
  username: string
  lastSyncedAt: string | null
  lastError: string | null
  report?: { followed: number; unfollowed: number; placesIn: number; placesOut: number } | null
}

/** Accounts elsewhere that this person's shows and places are kept in step with. */
export function PodcastSync({ onChanged }: { onChanged: () => void }) {
  const { data, reload } = useLoad(() => api<{ accounts: Account[] }>('/podcasts/sync/accounts'))
  const [kind, setKind] = useState<Account['kind']>('gpodder')
  const action = useAction()
  const told = (a: Account) => {
    reload()
    onChanged()
    const r = a.report
    return a.lastError ?? (r ? ways('podsync.done', { shows: r.followed + r.unfollowed, places: r.placesIn, sent: r.placesOut }) : ways('podsync.added'))
  }
  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = e.currentTarget
    const fields = new FormData(form)
    void action.run(async () => {
      const a = await api<Account>('/podcasts/sync/accounts', 'POST', { kind, server: fields.get('server'), username: fields.get('username'), password: fields.get('password') })
      form.reset()
      return told(a)
    })
  }
  const remove = async (a: Account) => {
    if (!(await confirmStep(ways('podsync.stopSure', { server: new URL(a.server).host }), ways('podsync.stop')))) return
    void action.run(async () => {
      await api(`/podcasts/sync/accounts/${a.id}`, 'DELETE')
      reload()
    })
  }
  return (
    <Section title={ways('podsync.title')}>
      <p className="muted">{ways('podsync.help')}</p>
      {!!data?.accounts.length && (
        <ul className="session-list">
          {data.accounts.map((a) => (
            <li key={a.id}>
              <span>
                {ways('podsync.at', { name: a.username, server: new URL(a.server).host })}{' '}
                <span className="muted">{a.lastSyncedAt ? ways('podsync.last', { when: when(a.lastSyncedAt) }) : ways('podsync.never')}</span>
                {a.lastError && <span className="error"> {a.lastError}</span>}
              </span>
              <button disabled={action.busy} onClick={() => void action.run(async () => told(await api<Account>(`/podcasts/sync/accounts/${a.id}/sync`, 'POST')))}>
                {ways('podsync.now')}
              </button>
              <button disabled={action.busy} onClick={() => void remove(a)}>
                {ways('podsync.stop')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="admin-form" onSubmit={add}>
        <label>
          {ways('podsync.kind')}
          <select value={kind} onChange={(e) => setKind(e.target.value as Account['kind'])}>
            <option value="gpodder">{ways('podsync.gpodder')}</option>
            <option value="nextcloud">{ways('podsync.nextcloud')}</option>
          </select>
        </label>
        <label>
          {ways('podsync.server')}
          <input name="server" required={kind === 'nextcloud'} placeholder={kind === 'gpodder' ? 'https://gpodder.net' : 'https://cloud.example.com'} autoComplete="off" />
        </label>
        <label>
          {ways('podsync.username')}
          <input name="username" required autoComplete="off" />
        </label>
        <label>
          {ways(kind === 'nextcloud' ? 'podsync.appPassword' : 'podsync.password')}
          <input name="password" type="password" required autoComplete="off" />
        </label>
        <button disabled={action.busy}>{ways('podsync.connect')}</button>
      </form>
      <Notice message={action.message} />
    </Section>
  )
}
