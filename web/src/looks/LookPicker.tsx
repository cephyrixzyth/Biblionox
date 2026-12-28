import { t, type StringKey } from '../i18n'
import { LOOKS, type Look } from './looks'

/** The looks, each as a small drawing of how its shelves appear. */
export function LookPicker({ name, look, onLook }: { name: string; look: Look; onLook: (l: Look) => void }) {
  return (
    <div className="look-list" role="radiogroup" aria-label={t('look.label')}>
      {LOOKS.map((id) => (
        <label key={id}>
          <input type="radio" className="sr" name={name} value={id} checked={id === look} onChange={() => onLook(id)} />
          <span className={`look-art look-art-${id}`} aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
          {t(`look.${id}` as StringKey)}
        </label>
      ))}
    </div>
  )
}
