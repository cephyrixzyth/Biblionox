import { t } from '../i18n'
import { api } from '../tools/api'
import { Notice, Section, useAction, useLoad } from '../tools/ui'

/** Who may add books from the browser, and how big a file may be. */
export function UploadSettings() {
  const { data, reload } = useLoad(() => api<{ members: boolean; maxSizeMb: number }>('/admin/uploads'))
  const action = useAction()
  if (!data) return null
  const save = (change: object) =>
    void action.run(async () => {
      await api('/admin/uploads', 'PUT', change)
      reload()
      return t('admin.saved')
    })
  return (
    <Section title={t('admin.uploads')}>
      <p className="muted">{t('admin.uploadsHelp')}</p>
      <div className="admin-form">
        <label className="check">
          <input type="checkbox" checked={data.members} disabled={action.busy} onChange={(e) => save({ members: e.target.checked })} /> {t('admin.uploadsMembers')}
        </label>
        <label>
          {t('admin.uploadsMax')}
          <input
            key={data.maxSizeMb}
            type="number"
            min={1}
            max={102400}
            defaultValue={data.maxSizeMb}
            onBlur={(e) => {
              if (e.target.value && Number(e.target.value) !== data.maxSizeMb) save({ maxSizeMb: Number(e.target.value) })
            }}
          />
        </label>
      </div>
      <Notice message={action.message} />
    </Section>
  )
}
