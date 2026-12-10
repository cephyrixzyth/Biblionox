/**
 * Builders for small comic archives in the formats the server converts for the web reader.
 * RAR can't be written by any library we ship, so these write "stored" (uncompressed) RAR 4 and
 * RAR 5 archives by hand, following the published format descriptions. 7z, tar and zip go
 * through fflate or are written directly.
 */
import { crc32, deflateSync } from 'node:zlib'
import { zipSync } from 'fflate'

export type Entries = Record<string, Uint8Array>

/** A tiny solid-colour PNG, enough for a page. */
export function png(r: number, g: number, b: number, width = 4, height = 4): Uint8Array {
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3).map((_, i) => [r, g, b][i % 3])])
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr.set([8, 2, 0, 0, 0], 8)
  return new Uint8Array(
    Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
  )
}

/** Variable-length integer used by RAR 5: 7 bits per byte, high bit means "more follows". */
function vint(n: number): Buffer {
  const out: number[] = []
  do {
    let b = n & 0x7f
    n = Math.floor(n / 128)
    if (n > 0) b |= 0x80
    out.push(b)
  } while (n > 0)
  return Buffer.from(out)
}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n >>> 0)
  return b
}

function u16(n: number): Buffer {
  const b = Buffer.alloc(2)
  b.writeUInt16LE(n & 0xffff)
  return b
}

/** A RAR 5 header block: CRC32, size, then the given body (type, flags, fields). */
function rar5Block(body: Buffer): Buffer {
  const sized = Buffer.concat([vint(body.length), body])
  return Buffer.concat([u32(crc32(sized)), sized])
}

/** An uncompressed RAR 5 archive. */
export function rar5(entries: Entries): Uint8Array {
  const parts: Buffer[] = [Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00])]
  parts.push(rar5Block(Buffer.concat([vint(1), vint(0), vint(0)]))) // main header, no flags
  for (const [name, data] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name, 'utf8')
    const header = Buffer.concat([
      vint(2), // file header
      vint(0x02), // header has a data area
      vint(data.length), // data size
      vint(0x04), // file flags: data CRC32 present
      vint(data.length), // unpacked size
      vint(0o100644), // attributes: regular file, rw-r--r--
      u32(crc32(data)),
      vint(0), // compression: version 0, method 0 (store)
      vint(1), // host OS: Unix
      vint(nameBytes.length),
      nameBytes
    ])
    parts.push(rar5Block(header), Buffer.from(data))
  }
  parts.push(rar5Block(Buffer.concat([vint(5), vint(0), vint(0)]))) // end of archive
  return new Uint8Array(Buffer.concat(parts))
}

/** A RAR 4 header block; the CRC is the low 16 bits of CRC32 over everything after it. */
function rar4Block(type: number, flags: number, rest: Buffer): Buffer {
  const tail = Buffer.concat([Buffer.from([type]), u16(flags), u16(7 + rest.length), rest])
  return Buffer.concat([u16(crc32(tail)), tail])
}

/** An uncompressed RAR 4 (RAR 2.9 format) archive, still the most common kind of CBR. */
export function rar4(entries: Entries): Uint8Array {
  const parts: Buffer[] = [Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00])]
  parts.push(rar4Block(0x73, 0, Buffer.alloc(6))) // archive header
  const dosTime = ((2026 - 1980) << 25) | (1 << 21) | (1 << 16)
  for (const [name, data] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name, 'latin1')
    const rest = Buffer.concat([
      u32(data.length), // packed size
      u32(data.length), // unpacked size
      Buffer.from([3]), // host OS: Unix
      u32(crc32(data)),
      u32(dosTime),
      Buffer.from([20, 0x30]), // version needed 2.0, method 0x30 (store)
      u16(nameBytes.length),
      u32(0o100644),
      nameBytes
    ])
    parts.push(rar4Block(0x74, 0x8000, rest), Buffer.from(data))
  }
  parts.push(rar4Block(0x7b, 0x4000, Buffer.alloc(0))) // end of archive
  return new Uint8Array(Buffer.concat(parts))
}

/** A plain ustar tar archive. */
export function tar(entries: Entries): Uint8Array {
  const parts: Buffer[] = []
  for (const [name, data] of Object.entries(entries)) {
    const h = Buffer.alloc(512)
    h.write(name, 0, 100, 'utf8')
    h.write('0000644\0', 100)
    h.write('0000000\0', 108)
    h.write('0000000\0', 116)
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124)
    h.write('00000000000\0', 136)
    h.write('        ', 148)
    h.write('0', 156)
    h.write('ustar\0', 257)
    h.write('00', 263)
    let sum = 0
    for (const b of h) sum += b
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
    parts.push(h, Buffer.from(data), Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  parts.push(Buffer.alloc(1024))
  return new Uint8Array(Buffer.concat(parts))
}

export function zip(entries: Entries): Uint8Array {
  return zipSync(entries)
}
