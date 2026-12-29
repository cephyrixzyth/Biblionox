import type { AuthorProfile } from '@biblionox/api-client'
import { useState } from 'react'
import { useApp } from '../context'
import { currentLocale } from '../i18n'
import { au, type AuthorKey } from '../lib/authorText'
import './author.css'

/** Runs an admin's request, saying how it went. */
function useAsk() {
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const ask = async (does: () => Promise<AuthorKey | null>) => {
    setBusy(true)
    setSaid(null)
    try {
      const key = await does()
      setSaid(key && au(key))
    } catch (err) {
      setSaid((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return { busy, said, ask }
}

/** On an author's page: their picture, dates, life and prizes. */
export function AuthorAbout({ id, name, found }: { id: string; name: string; found: AuthorProfile | null }) {
  const { client, user } = useApp()
  const [profile, setProfile] = useState(found)
  const [noPicture, setNoPicture] = useState(false)
  const { busy, said, ask } = useAsk()
  const admin = user.role === 'admin'
  const spanish = currentLocale().startsWith('es')
  if (!profile && !admin) return null
  return (
    <section className="author-about" aria-label={au('about')}>
      {profile && (
        <>
          {profile.picture && !noPicture && <img src={client.authorPictureUrl(id)} alt={name} onError={() => setNoPicture(true)} />}
          <div>
            {(profile.born || profile.died) && <p className="muted">{`${profile.born ?? '?'} – ${profile.died ?? ''}`.trim()}</p>}
            {profile.life?.split(/\n{2,}/).map((text, i) => <p key={i}>{text}</p>)}
            {profile.awards.length > 0 && (
              <details open={profile.awards.length <= 6}>
                <summary>{au('awards', { count: profile.awards.length })}</summary>
                <ul>
                  {profile.awards.map((a, i) => (
                    <li key={i}>
                      {(spanish ? (a.es ?? a.en) : (a.en ?? a.es))}
                      {a.year ? `, ${a.year}` : ''}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <p className="muted small">
              {au('source')}{' '}
              <a href={profile.source} target="_blank" rel="noreferrer">
                Open Library
              </a>
            </p>
          </div>
        </>
      )}
      {admin && (
        <div className="actions">
          {profile ? (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void ask(async () => {
                  await client.forgetAuthor(id)
                  setProfile(null)
                  return null
                })
              }
            >
              {au('wrong')}
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void ask(async () => {
                  const r = await client.lookUpAuthor(id)
                  setNoPicture(false)
                  setProfile(r.profile)
                  return r.profile ? null : 'none'
                })
              }
            >
              {au(busy ? 'finding' : 'find')}
            </button>
          )}
          {said && <span role="status">{said}</span>}
        </div>
      )}
    </section>
  )
}

/** On the list of authors, for an admin: looks up everyone who hasn't been yet. */
export function FindAuthors() {
  const { client, user } = useApp()
  const { busy, said, ask } = useAsk()
  if (user.role !== 'admin') return null
  return (
    <>
      <button type="button" disabled={busy} title={au('all.hint')} onClick={() => void ask(async () => (await client.lookUpAuthors(), 'all.started'))}>
        {au('all')}
      </button>
      {said && <span role="status">{said}</span>}
    </>
  )
}
