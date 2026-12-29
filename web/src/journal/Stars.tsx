import { useEffect, useState } from 'react'
import { t } from '../i18n'
import { own } from '../lib/ownText'
import { useReaderPrefs } from '../lib/prefs'
import { starsText } from './format'
import { fromScale, SCALE_MAX, SCALE_STEP, toScale, type RatingScale } from './ratingScale'

const pointsText = (stars: number, scale: RatingScale) => own('scale.of', { points: starsText(toScale(stars, scale)), max: SCALE_MAX[scale] })

/** A rating typed as points, saved when the box is left. */
function Points({ value, scale, label, onChange }: { value: number | null; scale: RatingScale; label?: string; onChange: (v: number | null) => void }) {
  const now = value == null ? '' : starsText(toScale(value, scale))
  const [text, setText] = useState(now)
  useEffect(() => setText(now), [now])
  const save = () => {
    if (text === now) return
    const next = fromScale(Number(text), scale)
    if (next === value) setText(now)
    else onChange(next)
  }
  return (
    <span className="stars-number">
      <input type="number" min={0} max={SCALE_MAX[scale]} step={SCALE_STEP[scale]} aria-label={label ?? t('journal.rating')} value={text} onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && save()} /> / {SCALE_MAX[scale]}
    </span>
  )
}

/** Five stars, filled to a rating. Read-only unless onChange is given; half stars by tapping the left half. */
export function Stars({ value, onChange, label }: { value: number | null; onChange?: (v: number | null) => void; label?: string }) {
  const { ratingScale: scale } = useReaderPrefs()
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
    if (scale !== 'stars') return <span className="stars-points">{pointsText(value, scale)}</span>
    return (
      <span className="stars-ro" title={t('journal.ratingOf', { stars: starsText(value) })}>
        {stars}
        <span className="sr">{t('journal.ratingOf', { stars: starsText(value) })}</span>
      </span>
    )
  }
  if (scale !== 'stars') return <Points value={value} scale={scale} label={label} onChange={onChange} />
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
