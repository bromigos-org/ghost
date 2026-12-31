// What a Claude Code session has read, from its own transcript: Claude Code says nothing back over the inbox, and its
// settings may hold a message for the person's yes or refuse it.
//
// A long session's transcript grows to gigabytes, more than Node can hold as one text, so it is never held whole: ghost notes
// where it ended when a message went in, its place, and looks only at what was written from there on, a piece at a time. With it
// goes a digest of what stood right before: that shows later whether it is still the same transcript.
//
// Where only one of the two can be had, a message comes twice rather than never. A transcript is known by its contents, not by which file
// it is: one that was moved, or restored with its folder, is a new file, and a message that wasn't read yet must still come. So a copy
// from before a message came in, put back in the transcript's place, brings the message once more, to a session that no longer knows it
// either.

import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const PIECE = 1 << 20
const NEWLINE = 10
const TAIL = 1024
// Its queue's own lines say only that a message arrived.
const QUEUE = Buffer.from('{"type":"queue-operation"')

// The session's transcript, or null when it has none yet. Throws when a folder it could be in can't be looked into.
export function transcriptOf(session, env = process.env) {
  const projects = path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects")
  let folders
  try {
    folders = fs.readdirSync(projects)
  } catch (error) {
    if (error.code === "ENOENT") return null
    throw error
  }
  let closed = null
  for (const folder of folders) {
    const file = path.join(projects, folder, `${session}.jsonl`)
    try {
      if (fs.statSync(file, { throwIfNoEntry: false })) return file
    } catch (error) {
      if (error.code !== "ENOTDIR") closed ??= error
    }
  }
  if (closed) throw closed
  return null
}

const digest = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 32)
async function tailAt(handle, at) {
  const bytes = Buffer.alloc(Math.min(TAIL, at))
  const { bytesRead } = await handle.read(bytes, 0, bytes.length, at - bytes.length)
  return digest(bytes.subarray(0, bytesRead))
}

// Which file it is: before the first byte of an empty one nothing else tells it from another.
const statOf = async (handle) => {
  const stat = await handle.stat()
  // A folder in its place has a size too on some systems, and none on others.
  if (stat.isFile && !stat.isFile()) throw new Error("the transcript is no file")
  return stat
}
const fileOf = (stat) => `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`

// Where the transcript ends now: { at, tail }, or { at: 0, file } while nothing is in it, or { none: true } when there is none yet. Throws when it
// can't be read. whole: where its last whole line ends, before one that is half written.
export async function placeOf(session, env, { whole = false } = {}) {
  const file = transcriptOf(session, env)
  if (!file) return { none: true }
  const handle = await fs.promises.open(file)
  try {
    const stat = await statOf(handle)
    const at = whole ? await lineStart(handle, stat.size, PIECE) : stat.size
    return at ? { at, tail: await tailAt(handle, at) } : { at: 0, file: fileOf(stat) }
  } finally {
    await handle.close()
  }
}

// Where the line that the byte at `at` stands in begins.
async function lineStart(handle, at, piece) {
  const buffer = Buffer.allocUnsafe(piece)
  for (let end = at; end > 0; ) {
    const length = Math.min(piece, end)
    const { bytesRead } = await handle.read(buffer, 0, length, end - length)
    if (bytesRead !== length) throw new Error("the transcript got shorter while it was read")
    const newline = buffer.subarray(0, length).lastIndexOf(NEWLINE)
    if (newline !== -1) return end - length + newline + 1
    end -= length
  }
  return 0
}

// What each of the messages in `marks` [[its id, its place, or null when it has none: an older ghost noted none]]
// can be told: a Map of its id to
//   "read"     the transcript names it behind its place, or anywhere when it has none, and not in a line of the queue
//   "unread"   all that was written from its place on is there, and nothing of it does; or there was no transcript when it went in, and what
//              there is by now, if anything, doesn't (its place is noted as soon as one is begun: serve.js)
//   "lost"     that can't be told and never will be: its place isn't in this transcript any more, or it has none and no line names it
//              (it may have stood in another one)
// One that is not in the Map may be told another time: the transcript changed while it was looked through. Throws when it can't be read.
export async function readIn(session, marks, { env, piece = PIECE, open = fs.promises.open } = {}) {
  const answers = new Map()
  const file = marks.length ? transcriptOf(session, env) : null
  if (!file) {
    // Never begun, or gone: a place in it is lost with it.
    for (const [id, place] of marks) answers.set(id, place?.none ? "unread" : "lost")
    return answers
  }
  const longest = Math.max(QUEUE.length, ...marks.map(([id]) => Buffer.byteLength(id)))
  const handle = await open(file)
  try {
    const stat = await statOf(handle)
    const { size } = stat
    const here = async (place) => (place.at ? place.at <= size && (await tailAt(handle, place.at)) === place.tail : place.file === fileOf(stat))
    const wanted = new Map()
    for (const [id, place] of marks) {
      if (place && !place.none && !(await here(place))) answers.set(id, "lost")
      else wanted.set(id, { bytes: Buffer.from(id), from: place?.at ?? 0, placed: Boolean(place) })
    }
    if (!wanted.size) return answers
    // From the start of the line that the first place stands in: a line may have been half written then, and whose it is says its start.
    let at = await lineStart(handle, Math.min(...[...wanted.values()].map(({ from }) => from)), piece)
    const buffer = Buffer.allocUnsafe(piece + longest)
    let held = 0 // bytes of the line at work, kept from the piece before: an id may lie across two
    let start = true // whether `held` begins a line
    let queue = false // whether the line at work is the queue's
    while (at < size && wanted.size) {
      const { bytesRead } = await handle.read(buffer, held, piece, at)
      if (!bytesRead) break
      const base = at - held
      at += bytesRead
      const all = buffer.subarray(0, held + bytesRead)
      let line = 0
      for (;;) {
        const end = all.indexOf(NEWLINE, line)
        const part = all.subarray(line, end === -1 ? all.length : end)
        if (start) queue = part.subarray(0, QUEUE.length).equals(QUEUE)
        if (!queue) for (const [id, { bytes, from }] of wanted) if (part.includes(bytes, Math.max(0, from - base - line))) (answers.set(id, "read"), wanted.delete(id))
        if (end === -1) {
          // The start of a line stays until it is long enough to tell whose it is.
          const keep = Math.min(part.length, longest)
          start = start && part.length <= longest
          buffer.copyWithin(0, all.length - keep, all.length)
          held = keep
          break
        }
        line = end + 1
        start = true
      }
    }
    if (at >= size) for (const [id, { placed }] of wanted) answers.set(id, placed ? "unread" : "lost")
  } finally {
    await handle.close()
  }
  return answers
}
