import { t } from '../i18n'
import '../share/shared.css'
import { api } from '../tools/api'
import { Notice, Section, useAction, useLoad } from '../tools/ui'

interface Overview {
  enabled: boolean
  downloads: boolean
  links: { id: string; title: string | null; username: string; downloads: boolean; expiresAt: string | null; lastUsedAt: string | null }[]
}

const date = (iso: string) => new Date(iso).toLocaleDateString()

/** Whether anyone may make public links, and every link there is. */
export function ShareSettings() {
  const { data, reload } = useLoad(() => api<Overview>('/admin/share-links'))
  const action = useAction()
  if (!data) return null
  const run = (work: () => Promise<unknown>) =>
    void action.run(async () => {
      await work()
      reload()
      return t('admin.saved')
    })
  const save = (change: object) => run(() => api('/admin/share-links', 'PUT', change))
  return (
    <Section title={t('admin.share')}>
      <p className="muted">{t('admin.shareHelp')}</p>
      <div className="admin-form">
        <label className="check">
          <input type="checkbox" checked={data.enabled} disabled={action.busy} onChange={(e) => save({ enabled: e.target.checked })} /> {t('admin.shareOn')}
        </label>
        <label className="check">
          <input type="checkbox" checked={data.downloads} disabled={action.busy || !data.enabled} onChange={(e) => save({ downloads: e.target.checked })} /> {t('admin.shareFiles')}
        </label>
      </div>
      {data.enabled && (
        <>
          <h3>{t('admin.shareOpen')}</h3>
          {!data.links.length && <p className="muted">{t('admin.shareNone')}</p>}
          <ul className="share-overview">
            {data.links.map((l) => (
              <li key={l.id}>
                <span>
                  <strong>{l.title ?? t('admin.shareGone')}</strong>{' '}
                  <span className="muted">
                    {[t('admin.shareBy', { name: l.username }), l.lastUsedAt ? t('shareLink.used', { when: date(l.lastUsedAt) }) : t('shareLink.unused'), l.expiresAt && t('shareLink.until', { when: date(l.expiresAt) }), l.downloads && t('shareLink.withFiles')].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <button type="button" disabled={action.busy} aria-label={`${t('shareLink.stop')}: ${l.title ?? ''}`} onClick={() => run(() => api(`/share-links/${l.id}`, 'DELETE'))}>
                  {t('shareLink.stop')}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <Notice message={action.message} />
    </Section>
  )
}
