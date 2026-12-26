import { useState } from 'react'
import { t } from '../i18n'
import './links.css'

/** A link shown this once, for an admin to copy and pass on. */
export function OneTimeLink({ url, help }: { url: string; help: string }) {
  const [copied, setCopied] = useState(false)
  // Only there on https and localhost; elsewhere the field can be copied by hand.
  const canCopy = !!navigator.clipboard
  return (
    <div className="one-time-link" role="status">
      <label>
        {help}
        <input readOnly value={url} onFocus={(e) => e.target.select()} />
      </label>
      {canCopy && (
        <button type="button" onClick={() => void navigator.clipboard.writeText(url).then(() => setCopied(true), () => undefined)}>
          {t(copied ? 'admin.linkCopied' : 'admin.linkCopy')}
        </button>
      )}
    </div>
  )
}
