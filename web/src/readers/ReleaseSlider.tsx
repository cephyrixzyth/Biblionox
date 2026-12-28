import { useEffect, useRef, type InputHTMLAttributes } from 'react'

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'onChange' | 'value'> & {
  value: number
  /** Every movement of the handle. */
  onMove: (value: number) => void
  /** Once, when it is let go. */
  onRelease: (value: number) => void
}

/** A range input that tells moving from letting go: React's onChange only reports the first. */
export function ReleaseSlider({ value, onMove, onRelease, ...rest }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const release = useRef(onRelease)
  release.current = onRelease
  useEffect(() => {
    const el = input.current
    if (!el) return
    const done = () => release.current(Number(el.value))
    el.addEventListener('change', done)
    return () => el.removeEventListener('change', done)
  }, [])
  return <input {...rest} ref={input} type="range" value={value} onChange={(e) => onMove(Number(e.target.value))} />
}
