import { useState } from 'react'
import { t, type StringKey } from '../i18n'
import { api } from '../tools/api'
import { Notice, Section, useAction, useLoad } from '../tools/ui'

const WAYS = ['comics', 'managers', 'podcasts', 'assistants'] as const
type Way = (typeof WAYS)[number]
type Settings = Record<Way, boolean> & { addresses: Record<Way, string> }

/** The ways in for apps made for other servers, and for AI assistants: each can be turned off. */
export function OutsideApps() {
  const loaded = useLoad(() => api<Settings>('/admin/outside'))
  // What was last chosen here, shown at once while it saves.
  const [chosen, setChosen] = useState<Settings | null>(null)
  const data = chosen ?? loaded.data
  const action = useAction()
  return (
    <Section title={t('admin.outside')}>
      <p className="muted">{t('admin.outsideHelp')}</p>
      {data && (
        <ul className="admin-list">
          {WAYS.map((way) => (
            <li key={way}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={data[way]}
                  disabled={action.busy}
                  onChange={(e) => {
                    const on = e.target.checked
                    setChosen({ ...data, [way]: on })
                    void action.run(async () => {
                      try {
                        setChosen(await api<Settings>('/admin/outside', 'PUT', { [way]: on }))
                      } catch (err) {
                        setChosen(null)
                        throw err
                      }
                      return t('admin.saved')
                    })
                  }}
                />
                {t(`admin.outside.${way}` as StringKey)}
              </label>
              <p className="muted">
                {t(`admin.outside.${way}Help` as StringKey)} <code>{data.addresses[way]}</code>
              </p>
            </li>
          ))}
        </ul>
      )}
      <Notice message={action.message} />
    </Section>
  )
}
