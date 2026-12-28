import type { MarkStyleName } from '@biblionox/api-client'
import { mk } from '../lib/marksText'
import { ColorPicker } from './ColorPicker'
import { MARK_STYLES } from './markStyles'
import './marks.css'

export interface MarkLook {
  color: string
  style: MarkStyleName
}

/** The colour and the kind of line for a marked passage. */
export function MarkStyle({ color, style, onChange }: MarkLook & { onChange: (look: MarkLook) => void }) {
  return (
    <div className="mark-look">
      <ColorPicker value={color} onChange={(c) => onChange({ color: c, style })} />
      <span className="mark-styles" role="group" aria-label={mk('style')}>
        {MARK_STYLES.map((s) => (
          <button key={s} type="button" className="mark-style" aria-label={mk(`style.${s}`)} title={mk(`style.${s}`)} aria-pressed={style === s} onClick={() => onChange({ color, style: s })}>
            <span aria-hidden="true" data-style={s}>
              Aa
            </span>
          </button>
        ))}
      </span>
    </div>
  )
}
