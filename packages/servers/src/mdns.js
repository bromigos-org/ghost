// A one-shot mDNS browse (RFC 6762 and 6763), written for ghost: one query for a few service types, sent
// to the link-local multicast group from an ordinary port, so responders answer this socket directly
// ("legacy unicast", RFC 6762 section 6.7) and no daemon or port 5353 is needed. Multicast DNS never leaves
// the local link: routers do not forward 224.0.0.251.
//
// browse({ types, timeoutMs }) -> [{ type, instance, host, port, addresses }]

import dgram from "node:dgram"

export const MDNS = { address: "224.0.0.251", port: 5353 }
const TYPE = { A: 1, PTR: 12, TXT: 16, AAAA: 28, SRV: 33 }

function encodeName(name) {
  const parts = name.replace(/\.$/, "").split(".")
  const out = []
  for (const part of parts) {
    const bytes = Buffer.from(part, "utf8")
    if (bytes.length > 63) throw new Error(`label too long: ${part}`)
    out.push(Buffer.from([bytes.length]), bytes)
  }
  out.push(Buffer.from([0]))
  return Buffer.concat(out)
}

// A query with one PTR question per service type.
export function encodeQuery(types, id = 0) {
  const header = Buffer.alloc(12)
  header.writeUInt16BE(id, 0)
  header.writeUInt16BE(types.length, 4)
  const questions = types.map((type) => {
    const tail = Buffer.alloc(4)
    tail.writeUInt16BE(TYPE.PTR, 0)
    tail.writeUInt16BE(1, 2) // class IN
    return Buffer.concat([encodeName(type), tail])
  })
  return Buffer.concat([header, ...questions])
}

// A DNS name at `offset`, following compression pointers. Returns { name, end }.
function readName(buf, offset) {
  const labels = []
  let end = null
  for (let hops = 0; hops < 64; hops++) {
    if (offset >= buf.length) throw new Error("name runs past the packet")
    const len = buf[offset]
    if (len === 0) return { name: labels.join("."), end: end ?? offset + 1 }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= buf.length) throw new Error("name pointer runs past the packet")
      if (end === null) end = offset + 2
      offset = ((len & 0x3f) << 8) | buf[offset + 1]
      continue
    }
    labels.push(buf.toString("utf8", offset + 1, offset + 1 + len))
    offset += 1 + len
  }
  throw new Error("too many name pointers")
}

function ipv6(bytes) {
  const groups = []
  for (let i = 0; i < 16; i += 2) groups.push(bytes.readUInt16BE(i).toString(16))
  return groups.join(":")
}

// Every record in a response: [{ name, type, data }].
export function decodeRecords(buf) {
  const count = (at) => buf.readUInt16BE(at)
  let offset = 12
  for (let q = count(4); q > 0; q--) offset = readName(buf, offset).end + 4
  const records = []
  const total = count(6) + count(8) + count(10)
  for (let r = 0; r < total; r++) {
    const { name, end } = readName(buf, offset)
    const type = buf.readUInt16BE(end)
    const length = buf.readUInt16BE(end + 8)
    const start = end + 10
    if (start + length > buf.length) throw new Error("record runs past the packet")
    let data = null
    if (type === TYPE.PTR) data = readName(buf, start).name
    else if (type === TYPE.SRV) data = { port: buf.readUInt16BE(start + 4), target: readName(buf, start + 6).name }
    else if (type === TYPE.A && length === 4) data = [...buf.subarray(start, start + 4)].join(".")
    else if (type === TYPE.AAAA && length === 16) data = ipv6(buf.subarray(start, start + 16))
    if (data !== null) records.push({ name: name.toLowerCase(), type, data })
    offset = start + length
  }
  return records
}

// The services found in a set of records.
export function servicesFrom(records, types) {
  const wanted = new Set(types.map((type) => type.toLowerCase()))
  const instances = new Map() // instance -> type
  const srv = new Map()
  const addresses = new Map()
  for (const record of records) {
    if (record.type === TYPE.PTR && wanted.has(record.name)) instances.set(record.data.toLowerCase(), record.name)
    else if (record.type === TYPE.SRV) srv.set(record.name, record.data)
    else if (record.type === TYPE.A || record.type === TYPE.AAAA) addresses.set(record.name, [...new Set([...(addresses.get(record.name) ?? []), record.data])])
  }
  const found = []
  for (const [instance, type] of instances) {
    const target = srv.get(instance)
    if (!target) continue
    found.push({ type, instance, host: target.target, port: target.port, addresses: addresses.get(target.target.toLowerCase()) ?? [] })
  }
  return found
}

// Send the query, listen for `timeoutMs`, and return what answered. A network with no multicast route gives [].
export function browse({ types, timeoutMs = 1500, target = MDNS, createSocket = () => dgram.createSocket({ type: "udp4", reuseAddr: true }) } = {}) {
  return new Promise((resolve) => {
    const records = []
    let socket
    try {
      socket = createSocket()
    } catch {
      return resolve([])
    }
    const finish = () => {
      clearTimeout(timer)
      try {
        socket.close()
      } catch {}
      resolve(servicesFrom(records, types))
    }
    const timer = setTimeout(finish, timeoutMs)
    socket.on("error", finish)
    socket.on("message", (message) => {
      try {
        records.push(...decodeRecords(message))
      } catch {
        // Not a packet we can read; ignore it.
      }
    })
    socket.bind(0, () => {
      try {
        socket.setMulticastTTL?.(255)
      } catch {}
      socket.send(encodeQuery(types), target.port, target.address, (error) => error && finish())
    })
  })
}
