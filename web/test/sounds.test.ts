import { expect, it } from 'vitest'
import { noise, SOUNDS } from '../src/readers/sounds'

it('makes every sound within range, without silence or a click where it loops', () => {
  for (const kind of SOUNDS) {
    const data = noise(kind, 8000, 4)
    expect(data).toHaveLength(32_000)
    let peak = 0
    let power = 0
    for (const v of data) {
      peak = Math.max(peak, Math.abs(v))
      power += v * v
    }
    expect(peak, kind).toBeLessThanOrEqual(1)
    expect(Math.sqrt(power / data.length), kind).toBeGreaterThan(0.01)
    // The step from the last sample back to the first is no bigger than steps inside the sound.
    let step = 0
    for (let i = 1; i < data.length; i++) step = Math.max(step, Math.abs(data[i] - data[i - 1]))
    expect(Math.abs(data[0] - data[data.length - 1]), kind).toBeLessThanOrEqual(step)
  }
})
