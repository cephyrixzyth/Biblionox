import { useState } from 'react'
import { t } from '../i18n'
import { starsText } from './format'

/** Five stars, filled to a rating. Read-only unless onChange is given; half stars by tapping the left half. */
export function Stars({ value, onChange, label }: { value: number | null; onChange?: (v: number | null) => void; label?: string }) {
  const [hover, setHover] = useState<number | null>(null)
  const shown = hover ?? value ?? 0
  const fill = (i: number) => Math.max(0, Math.min(1, shown - i))
  const stars = (
    <span className="stars" aria-hidden="true">
      {[0, 1, 2, 3, 4].map((i) => (
        <span key={i} className="star" style={{ ['--fill' as string]: `${fill(i) * 100}%` }}>
          ★
        </span>
      ))}
    </span>
  )
  if (!onChange) {
    if (value == null) return null
    return (
      <span className="stars-ro" title={t('journal.ratingOf', { stars: starsText(value) })}>
        {stars}
        <span className="sr">{t('journal.ratingOf', { stars: starsText(value) })}</span>
      </span>
    )
  }
  // A slider is the accessible control; the stars above it are what the eye and pointer use.
  return (
    <span className="stars-edit" onMouseLeave={() => setHover(null)}>
      <span
        className="stars-hit"
        onMouseMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect()
          setHover(Math.max(0.5, Math.ceil(((e.clientX - box.left) / box.width) * 10) / 2))
        }}
        onClick={() => hover !== null && onChange(hover === value ? null : hover)}
      >
        {stars}
      </span>
      <input
        className="sr-range"
        type="range"
        min={0}
        max={5}
        step={0.5}
        aria-label={label ?? t('journal.rating')}
        aria-valuetext={value ? t('journal.ratingOf', { stars: starsText(value) }) : t('journal.notRated')}
        value={value ?? 0}
        onChange={(e) => onChange(Number(e.target.value) || null)}
      />
      {value != null && (
        <button className="link" onClick={() => onChange(null)}>
          {t('journal.clearRating')}
        </button>
      )}
    </span>
  )
}
