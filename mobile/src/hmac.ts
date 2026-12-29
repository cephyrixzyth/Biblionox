/**
 * HMAC-SHA256 for text in plain ASCII, in hex. The phone's JavaScript has no crypto of its own,
 * and this is all the app needs of it: checking an answer from the server, see homeAddress.ts.
 */
const primes = (count: number) => {
  const found: number[] = []
  for (let n = 2; found.length < count; n++) if (found.every((p) => n % p)) found.push(n)
  return found
}
const fraction = (x: number) => ((x - Math.floor(x)) * 0x100000000) | 0
const K = primes(64).map((p) => fraction(Math.cbrt(p)))
const START = primes(8).map((p) => fraction(Math.sqrt(p)))
const turn = (x: number, by: number) => (x >>> by) | (x << (32 - by))

export function sha256(message: number[]): number[] {
  const bytes = [...message, 0x80]
  while (bytes.length % 64 !== 56) bytes.push(0)
  const bits = message.length * 8
  bytes.push(0, 0, 0, 0, (bits >>> 24) & 255, (bits >>> 16) & 255, (bits >>> 8) & 255, bits & 255)
  const h = [...START]
  for (let at = 0; at < bytes.length; at += 64) {
    const w: number[] = []
    for (let i = 0; i < 64; i++) {
      if (i < 16) {
        const b = at + i * 4
        w.push((bytes[b] << 24) | (bytes[b + 1] << 16) | (bytes[b + 2] << 8) | bytes[b + 3])
      } else {
        const [x, y] = [w[i - 15], w[i - 2]]
        const s0 = turn(x, 7) ^ turn(x, 18) ^ (x >>> 3)
        const s1 = turn(y, 17) ^ turn(y, 19) ^ (y >>> 10)
        w.push((w[i - 16] + s0 + w[i - 7] + s1) | 0)
      }
    }
    let [a, b, c, d, e, f, g, last] = h
    for (let i = 0; i < 64; i++) {
      const one = (last + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0
      const two = ((turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0
      ;[a, b, c, d, e, f, g, last] = [(one + two) | 0, a, b, c, (d + one) | 0, e, f, g]
    }
    ;[a, b, c, d, e, f, g, last].forEach((v, i) => (h[i] = (h[i] + v) | 0))
  }
  return h.flatMap((v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255])
}

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0))

export function hmacSha256(key: string, text: string): string {
  const given = ascii(key)
  const k = given.length > 64 ? sha256(given) : given
  const block = Array.from({ length: 64 }, (_, i) => k[i] ?? 0)
  const inner = sha256([...block.map((b) => b ^ 0x36), ...ascii(text)])
  return sha256([...block.map((b) => b ^ 0x5c), ...inner])
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}
