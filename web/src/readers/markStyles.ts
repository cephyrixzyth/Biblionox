import type { Annotation, MarkStyleName } from '@biblionox/api-client'
import { Overlayer } from 'foliate-js/overlayer.js'
import { MARK_COLORS } from './pdf-marks'

/** The ways a marked passage can be drawn in an ebook. */
export const MARK_STYLES = ['highlight', 'underline', 'squiggly', 'strikethrough'] as const satisfies readonly MarkStyleName[]

export const styleOf = (a: { data?: Annotation['data'] }): MarkStyleName => MARK_STYLES.find((s) => s === a.data?.style) ?? 'highlight'

/** What the server keeps for a style: nothing for the plain one. */
export const styleData = (style: MarkStyleName) => (style === 'highlight' ? null : { style })

/** A mark as the page draws it. */
export const drawnMark = (a: Pick<Annotation, 'locator' | 'color' | 'data'>) => ({ value: a.locator, color: a.color ?? MARK_COLORS[0], style: styleOf(a) })

export const drawStyle = (style: MarkStyleName | undefined) => Overlayer[style ?? 'highlight']
