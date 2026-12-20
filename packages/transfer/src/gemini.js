// Gemini CLI stores legacy JSON snapshots and newer JSONL logs. The log's
// mutation records address message IDs, so replay them before building turns.
// Format: @google/gemini-cli-core's chatRecordingTypes and chatRecordingService.
export const GEMINI = "gemini-cli"
export const GEMINI_FILE = /^session-.*\.jsonl?$/
export const geminiMetadata = (record) =>
  typeof record?.sessionId === "string" && Boolean(record.sessionId) &&
  typeof record.projectHash === "string" && Boolean(record.projectHash)

const parse = (text) => {
  try {
    return JSON.parse(text)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return null
  }
}

export function geminiHeader(head) {
  const line = parse(head.split("\n", 1)[0])
  if (geminiMetadata(line)) return line
  const snapshot = parse(head)
  if (geminiMetadata(snapshot)) return snapshot
  // Legacy snapshots put metadata before the messages array. The bounded
  // preview may stop inside that array, so validate just the object prefix.
  const messages = /,\s*"messages"\s*:\s*\[/.exec(head)
  const prefix = messages && parse(head.slice(0, messages.index) + "}")
  return geminiMetadata(prefix) ? prefix : null
}

export function geminiText(content) {
  const parts = Array.isArray(content) ? content : [content]
  return parts.map((part) => {
    if (typeof part === "string") return part
    return !part?.thought && typeof part?.text === "string" ? part.text : ""
  }).join("")
}

export function geminiReplay() {
  let metadata = {}
  const messages = new Map()
  const add = (message) => {
    if (typeof message?.id === "string") messages.set(message.id, message)
  }
  const update = (patch) => {
    const message = messages.get(patch?.id)
    if (!message) return
    if (patch.content !== undefined) message.content = patch.content
    if (!Array.isArray(patch.toolCalls) || !Array.isArray(message.toolCalls)) return
    for (const tool of patch.toolCalls) {
      const call = message.toolCalls.find((entry) => entry?.id === tool?.id)
      if (call && tool?.result !== undefined) call.result = tool.result
    }
  }
  return {
    push(record) {
      if (typeof record?.$rewindTo === "string") {
        if (!messages.has(record.$rewindTo)) messages.clear()
        else {
          let remove = false
          for (const id of messages.keys()) {
            if (id === record.$rewindTo) remove = true
            if (remove) messages.delete(id)
          }
        }
      } else if (record?.$patch && typeof record.$patch === "object") {
        const patch = record.$patch
        update(patch)
        if (Array.isArray(patch.updates)) patch.updates.forEach(update)
        if (Array.isArray(patch.removeIds)) for (const id of patch.removeIds) messages.delete(id)
        if (Array.isArray(patch.orderIds)) for (const id of new Set(patch.orderIds)) {
          const message = messages.get(id)
          if (message) {
            messages.delete(id)
            messages.set(id, message)
          }
        }
      } else if (typeof record?.id === "string") add(record)
      else if (record?.$set && typeof record.$set === "object") {
        const { messages: checkpoint, ...fields } = record.$set
        metadata = { ...metadata, ...fields }
        if (Array.isArray(checkpoint)) {
          messages.clear()
          checkpoint.forEach(add)
        }
      } else if (geminiMetadata(record)) {
        const { messages: initial, ...fields } = record
        metadata = { ...metadata, ...fields }
        if (Array.isArray(initial)) initial.forEach(add)
      }
    },
    done: () => ({ ...metadata, messages: [...messages.values()] }),
  }
}

export function geminiPreview(head, complete, header) {
  if (Array.isArray(header.messages)) return header
  const replay = geminiReplay()
  const lines = head.split("\n")
  if (!complete) lines.pop()
  for (const line of lines) replay.push(parse(line))
  return replay.done()
}
