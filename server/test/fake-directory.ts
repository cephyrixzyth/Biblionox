import net from 'node:net'

// A very small LDAP server: simple binds and searches over a fixed list of entries.

export interface FakeEntry {
  dn: string
  password?: string
  attributes: Record<string, string[]>
}

const tlv = (tag: number, body: Buffer) => {
  const n = body.length
  const len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]
  return Buffer.concat([Buffer.from([tag, ...len]), body])
}
const str = (s: string, tag = 0x04) => tlv(tag, Buffer.from(s))
const result = (tag: number, code: number) => tlv(tag, Buffer.concat([tlv(0x0a, Buffer.from([code])), str(''), str('')]))

interface Node {
  tag: number
  body: Buffer
  size: number
}
function read(buf: Buffer): Node | null {
  if (buf.length < 2) return null
  let len = buf[1]
  let at = 2
  if (len & 0x80) {
    const n = len & 0x7f
    if (buf.length < 2 + n) return null
    len = buf.readUIntBE(2, n)
    at += n
  }
  return buf.length < at + len ? null : { tag: buf[0], body: buf.subarray(at, at + len), size: at + len }
}
function children(body: Buffer): Node[] {
  const out: Node[] = []
  for (let rest = body, n = read(rest); n; rest = rest.subarray(n.size), n = read(rest)) out.push(n)
  return out
}

function matches(f: Node, e: FakeEntry): boolean {
  const values = (name: string) => Object.entries(e.attributes).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1] ?? []
  if (f.tag === 0xa0) return children(f.body).every((c) => matches(c, e))
  if (f.tag === 0xa1) return children(f.body).some((c) => matches(c, e))
  if (f.tag === 0x87) return f.body.toString().toLowerCase() === 'objectclass' || values(f.body.toString()).length > 0
  if (f.tag === 0xa3) {
    const [name, value] = children(f.body).map((c) => c.body.toString())
    return values(name).some((v) => v.toLowerCase() === value.toLowerCase())
  }
  return false
}

/** Starts the directory. `binds` lists the names that signed in, newest last. */
export async function fakeDirectory(entries: FakeEntry[]) {
  const binds: string[] = []
  const server = net.createServer((socket) => {
    let waiting = Buffer.alloc(0)
    socket.on('error', () => undefined)
    socket.on('data', (d) => {
      waiting = Buffer.concat([waiting, d])
      for (let m = read(waiting); m; m = read(waiting)) {
        waiting = waiting.subarray(m.size)
        const [id, op] = children(m.body)
        const answer = (body: Buffer) => socket.write(tlv(0x30, Buffer.concat([tlv(0x02, id.body), body])))
        if (op.tag === 0x60) {
          const [, dn, password] = children(op.body).map((c) => c.body.toString())
          const e = entries.find((x) => x.dn === dn)
          // As real directories do: no password is an anonymous sign-in, and succeeds.
          const ok = !password || (!!e?.password && e.password === password)
          if (ok) binds.push(dn)
          answer(result(0x61, ok ? 0 : 49))
        } else if (op.tag === 0x63) {
          const [base, scope, , , , , filter] = children(op.body)
          const root = base.body.toString()
          for (const e of entries) {
            if (scope.body[0] === 0 ? e.dn !== root : !e.dn.endsWith(root)) continue
            if (!matches(filter, e)) continue
            const attributes = Object.entries(e.attributes).map(([k, v]) => tlv(0x30, Buffer.concat([str(k), tlv(0x31, Buffer.concat(v.map((x) => str(x))))])))
            answer(tlv(0x64, Buffer.concat([str(e.dn), tlv(0x30, Buffer.concat(attributes))])))
          }
          answer(result(0x65, 0))
        } else if (op.tag === 0x42) socket.end()
      }
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as net.AddressInfo
  return { url: `ldap://127.0.0.1:${port}`, binds, close: () => new Promise<void>((done) => server.close(() => done())) }
}
