import { TAP_ACTIONS, TAP_LAYOUTS, tapLayoutOf, type TapLayout } from '@biblionox/api-client'
import { setReaderPrefs, useReaderPrefs } from '../lib/prefs'
import { tp, type TapsKey } from '../lib/tapsText'
import './taps.css'

/** What a tap on each part of the page does. */
export function TapSettings() {
  const { taps } = useReaderPrefs()
  const layout = taps ? tapLayoutOf(taps) : 'off'
  return (
    <section aria-labelledby="prefs-taps">
      <h2 id="prefs-taps">{tp('title')}</h2>
      <label>
        {tp('layout')}
        <select value={layout} onChange={(e) => setReaderPrefs({ taps: e.target.value === 'off' ? null : [...TAP_LAYOUTS[e.target.value as TapLayout]] })}>
          <option value="off">{tp('off')}</option>
          {(Object.keys(TAP_LAYOUTS) as TapLayout[]).map((k) => (
            <option key={k} value={k}>
              {tp(k)}
            </option>
          ))}
          {layout === 'own' && <option value="own">{tp('own')}</option>}
        </select>
      </label>
      <p className="muted small">{tp('help')}</p>
      {taps && (
        <div className="tap-page">
          {taps.map((a, i) => {
            const action = tp(`action.${a}`)
            return (
              <button
                key={i}
                data-does={a}
                aria-label={tp('part', { part: tp(`part.${i}` as TapsKey), action })}
                onClick={() => setReaderPrefs({ taps: taps.map((old, at) => (at === i ? TAP_ACTIONS[(TAP_ACTIONS.indexOf(old) + 1) % TAP_ACTIONS.length] : old)) })}
              >
                {action}
              </button>
            )
          })}
        </div>
      )}
    </section>
  )
}
