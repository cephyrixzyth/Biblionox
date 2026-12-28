import { t, type StringKey } from '../i18n'
import { MARK_COLORS } from './pdf-marks'

export const COLOR_NAMES: StringKey[] = ['reader.color.yellow', 'reader.color.green', 'reader.color.blue', 'reader.color.pink', 'reader.color.red', 'reader.color.black']

export function ColorPicker({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  return (
    <span className="mark-colors" role="group" aria-label={t('reader.color')}>
      {MARK_COLORS.map((c, i) => (
        <button key={c} type="button" className="mark-color" style={{ background: c }} aria-label={t(COLOR_NAMES[i])} aria-pressed={value === c} onClick={() => onChange(c)} />
      ))}
    </span>
  )
}
