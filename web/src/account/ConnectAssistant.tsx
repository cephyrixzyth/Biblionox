import { useState } from 'react'
import { useApp } from '../context'
import { t } from '../i18n'
import { href, navigate } from '../router'
import { api } from '../tools/api'
import { Notice, useAction, useLoad } from '../tools/ui'

interface Asking {
  name: string
  /** The assistant's own web address, when it gave one as its name. */
  site: string | null
  sendsTo: { kind: 'computer' | 'site' | 'app'; name: string }
  readOnly: boolean
}

/**
 * The question an AI assistant sends the person here to answer: may it use your library?
 * Says who is asking and where the answer goes, since the assistant's name is only its own word.
 */
export function ConnectAssistant({ ticket }: { ticket: string }) {
  const { user } = useApp()
  const { data, error } = useLoad(() => api<Asking>(`/connect/${encodeURIComponent(ticket)}`), [ticket])
  const action = useAction()
  const [readOnly, setReadOnly] = useState(false)
  const answer = (allow: boolean) =>
    action.run(async () => {
      const res = await api<{ redirect: string }>('/connect', 'POST', { ticket, allow, readOnly })
      window.location.assign(res.redirect)
    })
  if (error) {
    return (
      <section className="page connect-assistant">
        <h1>{t('connect.title')}</h1>
        <p role="alert">{error}</p>
        <button onClick={() => navigate(href.home())}>{t('connect.home')}</button>
      </section>
    )
  }
  if (!data) return null
  return (
    <section className="page connect-assistant">
      <h1>{t('connect.title')}</h1>
      <p>
        <strong>{data.name}</strong> {t('connect.asks', { name: user.username })}
      </p>
      <ul>
        <li>{data.site ? t('connect.fromSite', { site: data.site }) : t('connect.fromUnknown')}</li>
        <li>{t(`connect.to.${data.sendsTo.kind}`, { name: data.sendsTo.name })}</li>
        <li>{t('connect.can')}</li>
        <li>{t('connect.sent')}</li>
      </ul>
      {data.readOnly ? (
        <p className="muted">{t('connect.readOnlyAsked')}</p>
      ) : (
        <label className="check">
          <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} /> {t('connect.readOnly')}
        </label>
      )}
      <p className="muted">{t('connect.later')}</p>
      <p className="button-row">
        <button className="primary" disabled={action.busy} onClick={() => answer(true)}>
          {t('connect.allow')}
        </button>{' '}
        <button disabled={action.busy} onClick={() => answer(false)}>
          {t('connect.deny')}
        </button>
      </p>
      <Notice message={action.message} />
    </section>
  )
}
