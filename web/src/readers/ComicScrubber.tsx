import { useState } from 'react'
import { t } from '../i18n'
import { ReleaseSlider } from './ReleaseSlider'

interface Props {
  page: number
  total: number
  rtl: boolean
  /** Pages with a bookmark, marked on the bar. */
  marked: number[]
  onJump: (page: number) => void
}

/**
 * The bar for moving through the pages. Dragging only shows where it would land: the page changes
 * when the bar is let go, so a brush against it on the way past doesn't lose the place.
 */
export function ComicScrubber({ page, total, rtl, marked, onJump }: Props) {
  const [aim, setAim] = useState<number | null>(null)
  const shown = aim ?? page
  const along = total > 1 ? shown / (total - 1) : 0
  const at = (p: number) => `${(total > 1 ? (rtl ? 1 - p / (total - 1) : p / (total - 1)) : 0) * 100}%`
  const label = t('reader.page', { page: String(shown + 1), total: String(total) })
  return (
    <div className="comic-scrub">
      <div className="comic-scrub-track">
        {aim !== null && (
          <output className="comic-bubble" style={{ left: `${(rtl ? 1 - along : along) * 100}%` }}>
            {label}
          </output>
        )}
        {marked.map((p) => (
          <span key={p} className="comic-tick" style={{ left: at(p) }} aria-hidden="true" />
        ))}
        <ReleaseSlider
          min={1}
          max={total}
          value={shown + 1}
          dir={rtl ? 'rtl' : 'ltr'}
          aria-label={t('reader.goToPage')}
          aria-valuetext={label}
          onMove={(v) => setAim(v - 1)}
          onRelease={(v) => {
            setAim(null)
            onJump(v - 1)
          }}
        />
      </div>
    </div>
  )
}
