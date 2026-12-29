import { confirmRemove } from '../components/ask'
import { useState, type FormEvent } from 'react'
import { t, type StringKey } from '../i18n'
import { api } from '../tools/api'
import { Notice, Section, useAction, useLoad } from '../tools/ui'

type Kind = 'kobo' | 'kosync' | 'opds' | 'email'
interface Device {
  id: string
  kind: Kind
  name: string
  settings: { address?: string; format?: string; small?: boolean }
  lastSeenAt: string | null
}
type Setup = Record<string, string | undefined>
const KINDS: Kind[] = ['kobo', 'kosync', 'opds', 'email']

/** Connects e-readers and reading apps: Kobo sync, KOReader progress sync, OPDS catalogues and send-by-email. */
export function DevicesPage() {
  const { data, reload } = useLoad(() => api<{ devices: Device[] }>('/devices'))
  const action = useAction()
  const [kind, setKind] = useState<Kind>('kobo')
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [shown, setShown] = useState<{ device: Device; setup: Setup } | null>(null)

  const add = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      const made = await api<Device & { setup: Setup }>('/devices', 'POST', { kind, name: name || undefined, settings: kind === 'email' ? { address } : {} })
      setShown({ device: made, setup: made.setup })
      setName('')
      setAddress('')
      reload()
    })
  }

  return (
    <>
      <p className="muted">{t('devices.intro')}</p>
      {shown && <SetupCard device={shown.device} setup={shown.setup} onClose={() => setShown(null)} />}
      <Section title={t('devices.yours')}>
        {data && !data.devices.length && <p>{t('devices.none')}</p>}
        <ul className="admin-list">
          {data?.devices.map((d) => (
            <li key={d.id}>
              <div>
                <strong>{d.name}</strong> <span className="muted">{t(`devices.kind.${d.kind}` as StringKey)}</span>
                <div className="muted">{d.lastSeenAt ? t('devices.lastSeen', { when: new Date(d.lastSeenAt).toLocaleString() }) : t('devices.neverSeen')}</div>
                {d.kind === 'email' && (
                  <label className="inline">
                    <input
                      type="checkbox"
                      checked={!!d.settings.small}
                      disabled={action.busy}
                      onChange={(e) => {
                        const small = e.target.checked
                        void action.run(async () => {
                          await api(`/devices/${d.id}`, 'PATCH', { settings: { small } })
                          reload()
                        })
                      }}
                    />{' '}
                    {t('devices.small')}
                  </label>
                )}
              </div>
              <div className="row">
                {d.kind !== 'email' && (
                  <button
                    disabled={action.busy}
                    onClick={() =>
                      action.run(async () => {
                        const again = await api<Device & { setup: Setup }>(`/devices/${d.id}/reset`, 'POST')
                        setShown({ device: again, setup: again.setup })
                      })
                    }
                  >
                    {t('devices.newLink')}
                  </button>
                )}
                <button
                  className="danger"
                  disabled={action.busy}
                  onClick={async () => {
                    if (!(await confirmRemove(t('devices.removeConfirm', { name: d.name }), t('admin.remove')))) return
                    void action.run(async () => {
                      await api(`/devices/${d.id}`, 'DELETE')
                      reload()
                    })
                  }}
                >
                  {t('admin.remove')}
                </button>
              </div>
            </li>
          ))}
        </ul>
        <Notice message={action.message} />
      </Section>
      <Section title={t('devices.add')}>
        <form className="admin-form" onSubmit={add}>
          <label>
            {t('devices.kindLabel')}
            <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`devices.kind.${k}` as StringKey)}
                </option>
              ))}
            </select>
          </label>
          <p className="muted">{t(`devices.about.${kind}` as StringKey)}</p>
          <label>
            {t('devices.name')}
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t(`devices.kind.${kind}` as StringKey)} />
          </label>
          {kind === 'email' && (
            <label>
              {t('devices.address')}
              <input type="email" value={address} onChange={(e) => setAddress(e.target.value)} required />
            </label>
          )}
          <button className="primary" disabled={action.busy}>
            {t('devices.add')}
          </button>
        </form>
      </Section>
    </>
  )
}

/** What to type into the device. Passwords and links are only shown here, right after they are made. */
function SetupCard({ device, setup, onClose }: { device: Device; setup: Setup; onClose: () => void }) {
  const rows: [StringKey, string | undefined][] =
    device.kind === 'kobo'
      ? [['devices.setup.apiEndpoint', setup.apiEndpoint]]
      : device.kind === 'kosync'
        ? [
            ['devices.setup.server', setup.server],
            ['login.username', setup.username],
            ['login.password', setup.password]
          ]
        : device.kind === 'opds'
          ? [
              ['devices.setup.opds12', setup.opds12],
              ['devices.setup.opds2', setup.opds2]
            ]
          : []
  return (
    <section className="tools-section setup-card" aria-labelledby="setup-title" role="region">
      <h2 id="setup-title">{t('devices.setup.title', { name: device.name })}</h2>
      <p>{t(`devices.steps.${device.kind}` as StringKey)}</p>
      {rows.length > 0 && (
        <dl>
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt>{t(label)}</dt>
              <dd>
                <code>{value}</code>{' '}
                {value && navigator.clipboard && (
                  <button type="button" className="link" onClick={() => void navigator.clipboard.writeText(value)}>
                    {t('devices.copy')}
                  </button>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {device.kind !== 'email' && <p className="muted">{t('devices.setup.once')}</p>}
      <button onClick={onClose}>{t('devices.setup.done')}</button>
    </section>
  )
}
