import { t, type StringKey } from '../i18n'
import { setReaderPrefs, useReaderPrefs } from '../lib/prefs'
import './covers.css'

const SIZES = ['s', 'm', 'l'] as const

/** How large the covers are, kept with the person's preferences. */
export function CoverSize() {
  const { coverSize } = useReaderPrefs()
  return (
    <div className="segmented cover-size" role="group" aria-label={t('covers.size')}>
      {SIZES.map((size) => (
        <button key={size} type="button" aria-pressed={coverSize === size} title={t(`covers.${size}` as StringKey)} onClick={() => setReaderPrefs({ coverSize: size })}>
          <span aria-hidden="true" className={`size-mark size-${size}`} />
          <span className="sr">{t(`covers.${size}` as StringKey)}</span>
        </button>
      ))}
    </div>
  )
}
