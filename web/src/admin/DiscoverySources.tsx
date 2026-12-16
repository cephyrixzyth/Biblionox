import type { DiscoverySettings, DiscoverySource } from '@biblionox/api-client'
import { useEffect, useState, type FormEvent } from 'react'
import { useApp } from '../context'
import { t, type StringKey } from '../i18n'
import { Notice, Section, useAction, useLoad } from '../tools/ui'

/** Where Home's deals and free-book rows come from: the country, how big a deal must be, and each source. */
export function DiscoverySources() {
  const { client } = useApp()
  const settings = useLoad(() => client.discoverySettings())
  const sources = useLoad(() => client.discoverySources())
  const action = useAction()
  const [form, setForm] = useState<Pick<DiscoverySettings, 'country' | 'minDiscount' | 'enabled'> | null>(null)

  useEffect(() => {
    if (settings.data && !form) setForm({ country: settings.data.country, minDiscount: settings.data.minDiscount, enabled: settings.data.enabled })
  }, [settings.data, form])

  const save = (e: FormEvent) => {
    e.preventDefault()
    if (!form) return
    void action.run(async () => {
      await client.saveDiscoverySettings(form)
      settings.reload()
      return t('admin.saved')
    })
  }

  return (
    <Section title={t('admin.discovery')}>
      <p className="muted">{t('admin.discoveryHelp')}</p>
      {form && (
        <form className="admin-form" onSubmit={save}>
          <label className="check">
            <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
            {t('admin.discoveryEnabled')}
          </label>
          <label>
            {t('admin.discoveryCountry')}
            <input value={form.country} maxLength={2} size={4} onChange={(e) => setForm({ ...form, country: e.target.value.toUpperCase() })} />
          </label>
          <label>
            {t('admin.discoveryMinDiscount')}
            <input type="number" min={5} max={95} value={form.minDiscount} onChange={(e) => setForm({ ...form, minDiscount: Number(e.target.value) })} />
          </label>
          <div className="row">
            <button className="primary" disabled={action.busy}>
              {t('common.save')}
            </button>
            <button
              type="button"
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  await client.refreshDiscovery()
                  return t('admin.discoveryRefreshing')
                })
              }
            >
              {t('admin.discoveryRefresh')}
            </button>
          </div>
        </form>
      )}
      <Notice message={action.message} />
      <ul className="admin-list discovery-sources">
        {sources.data?.sources.map((s) => (
          <SourceItem key={s.id} source={s} onSaved={sources.reload} />
        ))}
      </ul>
    </Section>
  )
}

function SourceItem({ source, onSaved }: { source: DiscoverySource; onSaved: () => void }) {
  const { client } = useApp()
  const action = useAction()
  const [values, setValues] = useState<Record<string, unknown>>(source.settings)
  const fields = Object.entries(source.settingsSchema.properties)
  const rows = source.shelves.map((s) => t(`home.row.${s}` as StringKey)).join(', ')

  const save = (patch: { enabled?: boolean; settings?: Record<string, unknown> }) =>
    action.run(async () => {
      await client.saveDiscoverySource(source.id, patch)
      onSaved()
      return t('admin.discoverySaved', { name: source.name })
    })

  return (
    <li>
      <div>
        <label className="check">
          <input type="checkbox" checked={source.enabled} disabled={action.busy} onChange={(e) => void save({ enabled: e.target.checked })} />
          <strong>{source.name}</strong>
        </label>
        <p className="muted">{source.description}</p>
        <p className="muted">{t('admin.discoveryRows', { rows })}</p>
        {fields.length > 0 && (
          <details>
            <summary>{t('admin.discoveryMore')}</summary>
            <form
              className="admin-form"
              onSubmit={(e) => {
                e.preventDefault()
                void save({ settings: values })
              }}
            >
              {fields.map(([key, p]) =>
                p.type === 'boolean' ? (
                  <label key={key} className="check">
                    <input type="checkbox" checked={values[key] === true} onChange={(e) => setValues({ ...values, [key]: e.target.checked })} />
                    {p.title ?? key}
                  </label>
                ) : (
                  <label key={key}>
                    {p.title ?? key}
                    <input
                      type={p.secret ? 'password' : p.type === 'number' ? 'number' : 'text'}
                      autoComplete="off"
                      value={String(values[key] ?? p.default ?? '')}
                      onChange={(e) => setValues({ ...values, [key]: e.target.value })}
                    />
                  </label>
                )
              )}
              <div className="row">
                <button className="primary" disabled={action.busy}>
                  {t('common.save')}
                </button>
              </div>
            </form>
          </details>
        )}
        <Notice message={action.message} />
      </div>
    </li>
  )
}
