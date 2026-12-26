/** A small Kindle file: the list of parts, a header with the given extra records, and pictures. */
export function makeMobi(book: { name: string; extra: [number, string | Buffer][]; images?: Uint8Array[] }): Buffer {
  const images = book.images ?? []
  const extra = book.extra.map(([type, value]) => {
    const data = Buffer.from(value as string)
    const head = Buffer.alloc(8)
    head.writeUInt32BE(type, 0)
    head.writeUInt32BE(data.length + 8, 4)
    return Buffer.concat([head, data])
  })
  const body = Buffer.concat(extra)
  const exth = Buffer.alloc(12)
  exth.write('EXTH', 0, 'latin1')
  exth.writeUInt32BE(12 + body.length, 4)
  exth.writeUInt32BE(extra.length, 8)
  const name = Buffer.from(book.name)
  const headerLength = 232
  const header = Buffer.alloc(16 + headerLength)
  header.write('MOBI', 16, 'latin1')
  header.writeUInt32BE(headerLength, 20)
  header.writeUInt32BE(65001, 28)
  header.writeUInt32BE(header.length + exth.length + body.length, 84)
  header.writeUInt32BE(name.length, 88)
  header.writeUInt32BE(images.length ? 1 : 0xffffffff, 108)
  header.writeUInt32BE(0x40, 128)
  const records = [Buffer.concat([header, exth, body, name, Buffer.alloc(2)]), ...images.map((i) => Buffer.from(i))]
  const head = Buffer.alloc(78 + records.length * 8 + 2)
  head.write('BOOKMOBI', 60, 'latin1')
  head.writeUInt16BE(records.length, 76)
  let at = head.length
  records.forEach((r, i) => {
    head.writeUInt32BE(at, 78 + i * 8)
    at += r.length
  })
  return Buffer.concat([head, ...records])
}
