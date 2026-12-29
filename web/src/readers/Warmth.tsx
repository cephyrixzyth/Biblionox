import { strengthAt } from '../lib/evening'
import { ev } from '../lib/eveningText'
import { setReaderPrefs, useReaderPrefs, WARMEST } from '../lib/prefs'
import { useNow } from '../lib/useNow'
import './evening.css'

/** The warm tint over an open book. Clicks and touches pass through it. */
export function Warmth() {
  const { warmth, eink } = useReaderPrefs()
  const now = useNow(warmth.level > 0 && warmth.evening)
  const strength = eink ? 0 : (warmth.level / 100) * (warmth.evening ? strengthAt(warmth.from, warmth.to, now) : 1)
  return strength > 0 ? <div className="warmth" style={{ opacity: Math.round(strength * 100) / 100 }} aria-hidden="true" /> : null
}

export function WarmthSettings() {
  const { warmth } = useReaderPrefs()
  const set = (patch: Partial<typeof warmth>) => setReaderPrefs({ warmth: { ...warmth, ...patch } })
  return (
    <>
      <label>
        {ev('warmth')}
        <input type="range" min={0} max={WARMEST} step={5} value={warmth.level} aria-valuetext={`${warmth.level}%`} onChange={(e) => set({ level: Number(e.target.value) })} />
      </label>
      {warmth.level > 0 && (
        <label className="check">
          <input type="checkbox" checked={warmth.evening} onChange={(e) => set({ evening: e.target.checked })} /> {ev('warmth.evening')}
        </label>
      )}
      {warmth.level > 0 && warmth.evening && (
        <div className="evening-hours">
          <label>
            {ev('from')}
            <input type="time" value={warmth.from} onChange={(e) => e.target.value && set({ from: e.target.value })} />
          </label>
          <label>
            {ev('to')}
            <input type="time" value={warmth.to} onChange={(e) => e.target.value && set({ to: e.target.value })} />
          </label>
        </div>
      )}
    </>
  )
}
