// A visit to a helper without leaving the Lead: what it was asked, what it said last, what it waits for, and who gets what the
// person writes there. Pure: tui.jsx draws it and sends.
import { withoutIds, wroteIt } from "./senders.js"

const KEPT = 30 // drafts remembered

const plain = (text) => withoutIds(String(text ?? "")).replace(/^\s*(?:[-*>#]+|\d+\.)\s+/gm, "").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim()

// { goal, last: { text, at } | null, asks } of a helper's session. `asks`: what it waits for the person with (a permission,
// a question), in words, or null.
export function visitOf({ messages = [], permissions = [], forms = [] }) {
  const brief = messages.find((message) => message.type === "user" && message.text)?.text ?? ""
  const goal = brief.match(/^Goal: ([\s\S]*?)(?=\n[A-Z][A-Za-z ]{2,14}: |\n\n|(?![\s\S]))/m)?.[1] ?? brief
  const said = messages.filter((message) => message.type === "assistant").flatMap((message) => (message.content ?? []).filter((part) => part.type === "text" && part.text?.trim()).map((part) => ({ text: plain(part.text), at: message.time?.completed ?? message.time?.created ?? null }))).at(-1)
  return { goal: plain(goal), last: said ?? null, asks: permissions.length ? "your yes to go on" : forms.length ? plain(forms[0].title) || "an answer" : null }
}

// What the person wrote to it themselves so far.
export const wroteTo = (messages = []) => messages.slice(1).filter((message) => message.type === "user" && wroteIt(message).from.kind === "person").length

// Who gets it. A helper reads only while it works; whatever is written after that would start it again, on its own. So a
// text written to one that has ended stays here, and goes to the Lead only when the person, told so, sends it once more.
//   send(to, working)  { send: "helper" | "lead" } or { ask: "lead" }: nothing goes out, the recipient on the screen changes
export const recipient = (working) => (working ? "helper" : "lead")
export const send = (to, working) => (to === "helper" && !working ? { ask: "lead" } : { send: to })

// Sends to the helper, then tells the Lead. Sent once the helper has it: what goes wrong with the note after that never says
// "not sent", or the person would send it a second time. Throws only when the helper did not get it. { told: does the Lead know }.
export async function deliver({ prompt, note }) {
  await prompt()
  try {
    await note()
    return { told: true }
  } catch {
    return { told: false }
  }
}

// The person's words for the Lead, which name the helper they are about.
export const aboutHelper = ({ short, topic }, text) => `About ${short}${topic ? ` (${topic})` : ""}: ${text}`

// Drafts by helper; an empty one is none.
export const keepDraft = (drafts, id, text) => Object.fromEntries([...Object.entries(drafts).filter(([key]) => key !== id), ...(text.trim() ? [[id, text]] : [])].slice(-KEPT))
