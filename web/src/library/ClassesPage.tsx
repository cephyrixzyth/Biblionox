import { useState } from 'react'
import { useApp } from '../context'
import { ways, type WaysKey } from '../lib/waysText'
import { href } from '../router'
import { useLoad } from '../tools/ui'
import { rulesToQuery } from './address'
import './classes.css'

type Scheme = 'ddc' | 'lcc'

/** 5 is 500 to 599, 59 is 590 to 599. */
const span = (code: string) => (code.length === 3 ? code : `${code.padEnd(3, '0')}\u2013${code.padEnd(3, '9')}`)

/** The books by Dewey or Library of Congress class, one level at a time. */
export function ClassesPage() {
  const { client } = useApp()
  const [scheme, setScheme] = useState<Scheme>('ddc')
  const [at, setAt] = useState('')
  const level = useLoad(() => client.libraryClasses(scheme, at), [scheme, at])
  const name = (code: string) => (code.length === 1 ? ways(`classes.${scheme}.${code}` as WaysKey) : '')
  const shown = (code: string) => (scheme === 'ddc' ? span(code) : code)
  const books = (code: string) => `${href.library()}?${rulesToQuery({ [scheme]: code, sort: scheme })}`
  // Deeper than this the classes are single numbers, and the list of books says more.
  const deeper = (code: string) => (scheme === 'ddc' ? code.length < 3 : code.length === 1)
  const pick = (next: Scheme) => {
    setScheme(next)
    setAt('')
  }
  return (
    <>
      <h1>{ways('classes.title')}</h1>
      <p className="muted">{ways('classes.intro')}</p>
      <div className="tabs" role="group" aria-label={ways('classes.scheme')}>
        <button type="button" aria-pressed={scheme === 'ddc'} onClick={() => pick('ddc')}>
          {ways('classes.dewey')}
        </button>
        <button type="button" aria-pressed={scheme === 'lcc'} onClick={() => pick('lcc')}>
          {ways('classes.congress')}
        </button>
      </div>
      {at && (
        <p>
          <button type="button" onClick={() => setAt(at.slice(0, -1))}>
            {ways('classes.up')}
          </button>{' '}
          <strong>
            {shown(at)} {name(at)}
          </strong>
        </p>
      )}
      {level.error && <p role="alert">{level.error}</p>}
      {level.data && !level.data.classes.length && <p>{ways('classes.none')}</p>}
      <ul className="class-list">
        {level.data?.classes.map((c) => (
          <li key={c.code}>
            <a href={books(c.code)}>
              <span className="class-code">{shown(c.code)}</span> {name(c.code)}
            </a>
            <span className="muted">{ways('classes.books', { count: c.books })}</span>
            {deeper(c.code) && (
              <button type="button" aria-label={ways('classes.openNamed', { name: shown(c.code) })} onClick={() => setAt(c.code)}>
                {ways('classes.open')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </>
  )
}
