// A session's title, where OpenCode's says nothing: OpenCode names a session once, after its first message, so one that began
// with "Hello" is "Greeting" for the rest of the day. The session `bromigos lead` keeps (ses_lead) is simply "Lead".
import { headingOf } from "./crew.js"

export const LEAD_SESSION = "ses_lead"
export const LEAD_TITLE = "Lead"
const EMPTY = /^(?:new session\b.*|untitled|(?:(?:casual|friendly|initial|quick|simple|brief) )?(?:hello|hi|hey|greetings?|chat|check-?in|conversation|introduction)s?(?: (?:exchange|message|only|and check-?in))?)[.!]*$/i

// The title a message gives its session, or null to leave the one it has.
//   session: { id, title, parentID }; text: what the person or a program just wrote
export function titleFor({ id, title, parentID }, text) {
  if (parentID) return null
  if (id === LEAD_SESSION) return title === LEAD_TITLE ? null : LEAD_TITLE
  return EMPTY.test(String(title ?? "").trim()) ? headingOf(text, 48) : null
}

// A rename that fails leaves the title as it is.
export function createTitler({ ctx }) {
  const busy = new Set()
  return async function onMessage({ session, text, actor }) {
    if (actor === "ghost" || busy.has(session)) return
    busy.add(session)
    try {
      const got = await ctx().session.get({ sessionID: session })
      const info = got?.data ?? got
      const next = info ? titleFor({ id: session, title: info.title, parentID: info.parentID }, text) : null
      if (!next) return
      // Once: a name the person gives it afterwards stays. One that said nothing says something now, so only the lead session,
      // which is renamed whatever it is called, needs a note of it. OpenCode writes the metadata whole, other parts of ghost
      // keep theirs there: nothing is awaited between this reading and the write.
      const meta = info.metadata ?? {}
      if (session !== LEAD_SESSION) await ctx().session.update({ sessionID: session, title: next })
      else if (!meta.ghostShift?.titled) await ctx().session.update({ sessionID: session, title: next, metadata: { ...meta, ghostShift: { ...meta.ghostShift, titled: true } } })
    } catch {
    } finally {
      busy.delete(session)
    }
  }
}
