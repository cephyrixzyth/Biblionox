import { NEXT_BOOK_COUNTDOWN, type NextInSeries } from '@biblionox/api-client'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextBookCard } from '../src/player/NextBookCard'

const next = { workId: 'w2', holdingId: 'h2', seriesName: 'Saga', position: '2', work: { title: 'Two' } } as NextInSeries

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('the next book card', () => {
  it('waits to be asked when the countdown is off', () => {
    vi.useFakeTimers()
    const play = vi.fn()
    const dismiss = vi.fn()
    render(<NextBookCard next={next} countdown={false} onPlay={play} onDismiss={dismiss} />)
    act(() => void vi.advanceTimersByTime(60_000))
    expect(play).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Play now' }))
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(play).toHaveBeenCalledTimes(1)
    expect(dismiss).toHaveBeenCalledTimes(1)
  })

  it('goes on by itself after the countdown, once', () => {
    vi.useFakeTimers()
    const play = vi.fn()
    render(<NextBookCard next={next} countdown onPlay={play} onDismiss={() => undefined} />)
    act(() => void vi.advanceTimersByTime((NEXT_BOOK_COUNTDOWN - 1) * 1000))
    expect(play).not.toHaveBeenCalled()
    act(() => void vi.advanceTimersByTime(5000))
    expect(play).toHaveBeenCalledTimes(1)
  })

  it('does not start anything once it is put away', () => {
    vi.useFakeTimers()
    const play = vi.fn()
    const view = render(<NextBookCard next={next} countdown onPlay={play} onDismiss={() => undefined} />)
    view.unmount()
    act(() => void vi.advanceTimersByTime(60_000))
    expect(play).not.toHaveBeenCalled()
  })
})
