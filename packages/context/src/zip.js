// Zip files for skills, in and out: the form Claude and ChatGPT take a skill upload in, and the form a skill
// is often shared in. A small reader and writer of our own (deflate from Node's zlib, CRC-32 here), enough
// for a folder of text and small files; no encryption, no zip64, no multi-disk archives.

import zlib from "node:zlib"

const LOCAL = 0x04034b50
const CENTRAL = 0x02014b50
const END = 0x06054b50

export const MAX_ENTRIES = 1000
export const MAX_BYTES = 32 * 1024 * 1024

const TABLE = new Uint32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

export function crc32(bytes) {
  let c = 0xffffffff
  for (const byte of bytes) c = TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

// A zip of [{ name, data }] (name with / between folders): a Buffer.
export function writeZip(files) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const { name, data } of files) {
    const nameBytes = Buffer.from(name, "utf8")
    const raw = Buffer.from(data)
    const packed = zlib.deflateRawSync(raw)
    const stored = packed.length >= raw.length
    const body = stored ? raw : packed
    const crc = crc32(raw)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(LOCAL, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // names are UTF-8
    local.writeUInt16LE(stored ? 0 : 8, 8)
    local.writeUInt32LE(0x00210000, 10) // 1980-01-01 00:00, so the same skill packs to the same bytes
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    locals.push(local, nameBytes, body)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(CENTRAL, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(stored ? 0 : 8, 10)
    central.writeUInt32LE(0x00210000, 12)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE((0o100644 * 0x10000) >>> 0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBytes)
    offset += local.length + nameBytes.length + body.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(END, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

// The files of a zip: [{ name, data }], folders left out. Refuses what could write outside the folder it is
// unpacked in (absolute names, "..", backslashes), and archives over MAX_ENTRIES files or MAX_BYTES unpacked.
// With `keep`, only the files whose names it accepts are unpacked, and the limits count those alone: one
// skill's folder out of a whole repository's archive.
export function readZip(buffer, { keep } = {}) {
  const bytes = Buffer.from(buffer)
  let end = -1
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 65535); at--) {
    if (bytes.readUInt32LE(at) === END) {
      end = at
      break
    }
  }
  if (end < 0) throw new Error("not a zip file")
  const count = bytes.readUInt16LE(end + 10)
  if (!keep && count > MAX_ENTRIES) throw new Error(`the zip has ${count} files; at most ${MAX_ENTRIES}`)
  let at = bytes.readUInt32LE(end + 16)
  const files = []
  let total = 0
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== CENTRAL) throw new Error("the zip's directory is damaged")
    const flags = bytes.readUInt16LE(at + 8)
    const method = bytes.readUInt16LE(at + 10)
    const crc = bytes.readUInt32LE(at + 16)
    const size = bytes.readUInt32LE(at + 20)
    const rawSize = bytes.readUInt32LE(at + 24)
    const nameLength = bytes.readUInt16LE(at + 28)
    const extra = bytes.readUInt16LE(at + 30)
    const comment = bytes.readUInt16LE(at + 32)
    const offset = bytes.readUInt32LE(at + 42)
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString("utf8")
    at += 46 + nameLength + extra + comment
    if (name.endsWith("/")) continue
    if (flags & 1) throw new Error(`${name} is encrypted`)
    if (name.startsWith("/") || name.includes("\\") || /^[A-Za-z]:/.test(name) || name.split("/").includes("..")) throw new Error(`the zip names a file outside its folder: ${name.slice(0, 80)}`)
    if (name.startsWith("__MACOSX/") || name.split("/").at(-1) === ".DS_Store") continue
    if (keep && !keep(name)) continue
    if (keep && files.length >= MAX_ENTRIES) throw new Error(`more than ${MAX_ENTRIES} files to unpack`)
    total += rawSize
    if (total > MAX_BYTES) throw new Error(`the zip unpacks to more than ${MAX_BYTES >> 20} MiB`)
    if (bytes.readUInt32LE(offset) !== LOCAL) throw new Error(`the zip's entry for ${name} is damaged`)
    const start = offset + 30 + bytes.readUInt16LE(offset + 26) + bytes.readUInt16LE(offset + 28)
    const body = bytes.subarray(start, start + size)
    let data
    if (method === 0) data = Buffer.from(body)
    else if (method === 8) data = zlib.inflateRawSync(body, { maxOutputLength: Math.max(rawSize, 1) })
    else throw new Error(`${name} is packed in a way ghost does not read (method ${method})`)
    if (data.length !== rawSize || crc32(data) !== crc) throw new Error(`${name} in the zip is damaged`)
    files.push({ name, data })
  }
  return files
}
