/** Quiet sounds to read by, worked out in the browser: nothing is downloaded, so they play offline too. */
export const SOUNDS = ['rain', 'waves', 'fire', 'wind', 'deep'] as const
export type Sound = (typeof SOUNDS)[number]

/** Loops of this length are long enough not to be noticed. */
const SECONDS = 24
const RATE = 24_000

/** One loop of a sound, as samples from -1 to 1 whose end runs on into its start. */
export function noise(kind: Sound, rate: number, seconds: number): Float32Array<ArrayBuffer> {
  const n = Math.round(rate * seconds)
  const fade = Math.round(Math.min(rate, n / 4))
  const raw = new Float32Array(n + fade)
  let low = 0
  let mid = 0
  let crackle = 0
  // How much of each new step is kept: less of it makes a deeper sound.
  const soft = (hz: number) => 1 - Math.exp((-2 * Math.PI * hz) / rate)
  const a = soft({ rain: 900, waves: 500, fire: 140, wind: 420, deep: 110 }[kind])
  const b = soft({ rain: 200, waves: 60, fire: 30, wind: 160, deep: 15 }[kind])
  for (let i = 0; i < raw.length; i++) {
    const white = Math.random() * 2 - 1
    low += a * (white - low)
    mid += b * (low - mid)
    let v = low - mid
    if (kind === 'rain') v += white * 0.12
    if (kind === 'fire') {
      if (Math.random() < 7 / rate) crackle = 0.4 + Math.random() * 0.6
      crackle *= Math.exp(-90 / rate)
      v += white * crackle * 0.35
    }
    raw[i] = v
  }
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    // The run-on past the end fades out under the start, so going round again makes no click.
    const w = i < fade ? i / fade : 1
    out[i] = i < fade ? raw[i] * Math.sqrt(w) + raw[n + i] * Math.sqrt(1 - w) : raw[i]
    // Swells come and go a whole number of times in a loop.
    const turns = (cycles: number) => Math.sin((2 * Math.PI * cycles * i) / n)
    if (kind === 'waves') out[i] *= 0.55 + 0.45 * turns(Math.max(1, Math.round(seconds / 8)))
    if (kind === 'wind') out[i] *= 0.65 + 0.2 * turns(Math.max(1, Math.round(seconds / 12))) + 0.15 * turns(Math.max(1, Math.round(seconds / 5)))
  }
  let peak = 0
  for (const v of out) peak = Math.max(peak, Math.abs(v))
  if (peak) for (let i = 0; i < n; i++) out[i] *= 0.9 / peak
  return out
}

/** Plays one sound at a time. */
export class SoundPlayer {
  private ctx: AudioContext | null = null
  private gain: GainNode | null = null
  private source: AudioBufferSourceNode | null = null

  play(kind: Sound, volume: number) {
    this.source?.stop()
    this.source = null
    if (!this.ctx) {
      this.ctx = new AudioContext()
      this.gain = this.ctx.createGain()
      this.gain.connect(this.ctx.destination)
    }
    const buffer = this.ctx.createBuffer(1, RATE * SECONDS, RATE)
    buffer.copyToChannel(noise(kind, RATE, SECONDS), 0)
    const source = this.ctx.createBufferSource()
    source.buffer = buffer
    source.loop = true
    source.connect(this.gain!)
    this.volume(volume)
    source.start()
    this.source = source
    void this.ctx.resume()
  }

  /** From 0 to 1; squared, as loudness is heard. */
  volume(v: number) {
    if (this.gain) this.gain.gain.value = v * v
  }

  stop() {
    this.source?.stop()
    this.source = null
    void this.ctx?.close()
    this.ctx = null
    this.gain = null
  }
}
