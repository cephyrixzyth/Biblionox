import { ways } from '../lib/waysText'
import type { CastChoice } from './narrationCast'

/** Gives each character of a book a voice of their own in the audiobook made from it. */
export function NarrationCastEditor({ cast, voices, busy, onSwitch, onChange }: { cast: CastChoice | null; voices: string[]; busy: boolean; onSwitch: (on: boolean) => void; onChange: (c: CastChoice) => void }) {
  const choice = (value: string, set: (v: string) => void) => (
    <select value={value} onChange={(e) => set(e.target.value)}>
      <option value="">{ways('cast.narrator')}</option>
      {voices.map((v) => (
        <option key={v} value={v}>
          {v}
        </option>
      ))}
    </select>
  )
  return (
    <div className="narration-cast">
      <label className="narration-cast-switch">
        <input type="checkbox" checked={!!cast || busy} disabled={busy} onChange={(e) => onSwitch(e.target.checked)} />
        {ways('cast.switch')}
      </label>
      {busy && <p role="status">{ways('cast.looking')}</p>}
      {cast && (
        <>
          <p className="muted">{ways(cast.people.length ? 'cast.help' : 'cast.none')}</p>
          <ul className="plain">
            {cast.people.map((p, i) => (
              <li key={p.name}>
                <label>
                  <span>
                    {p.name} <span className="muted">{ways('cast.lines', { n: p.lines })}</span>
                  </span>
                  {choice(p.voice, (voice) => onChange({ ...cast, people: cast.people.map((q, k) => (k === i ? { ...q, voice } : q)) }))}
                </label>
              </li>
            ))}
            <li>
              <label>
                <span>{ways('cast.others')}</span>
                {choice(cast.others, (others) => onChange({ ...cast, others }))}
              </label>
            </li>
          </ul>
        </>
      )}
    </div>
  )
}
