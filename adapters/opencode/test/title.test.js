import { test } from "node:test"
import assert from "node:assert/strict"
import { createTitler, LEAD_SESSION, titleFor } from "../lib/title.js"

test("a session named after a hello gets a title from the first request that says something; a good title stays", () => {
  const ask = "Hi! Please find out why the runs stop."
  for (const title of ["Greeting", "Casual greeting", "Friendly check-in", "New session - 2026-01-01", "Hello"]) assert.equal(titleFor({ id: "ses_a", title }, ask), "Find out why the runs stop", title)
  for (const title of ["Lost runs", "Greeting card shop", "Chatbot for the shop"]) assert.equal(titleFor({ id: "ses_a", title }, ask), null, title)
  assert.equal(titleFor({ id: "ses_a", title: "Greeting" }, "hello"), null)
  assert.equal(titleFor({ id: "ses_a", title: "Greeting", parentID: "ses_b" }, ask), null, "a helper's title is ghost's")
  assert.equal(titleFor({ id: LEAD_SESSION, title: "Anything" }, "hello"), "Lead")
  assert.equal(titleFor({ id: LEAD_SESSION, title: "Lead" }, ask), null)
})

test("it is renamed once, by a person's or a program's words, and a failure changes nothing", async () => {
  const updates = []
  const session = { id: "ses_a", title: "Greeting", metadata: { kept: 1 } }
  const ctx = { session: { get: async () => ({ data: session }), update: async (input) => (updates.push(input), Object.assign(session, input)) } }
  const titler = createTitler({ ctx: () => ctx })
  await titler({ session: "ses_a", text: "Find the lost runs", actor: "ghost" })
  assert.equal(updates.length, 0)
  await titler({ session: "ses_a", text: "Find the lost runs", actor: "person" })
  assert.deepEqual(updates, [{ sessionID: "ses_a", title: "Find the lost runs" }], "the metadata, which others write too, is left alone")
  session.title = "My runs"
  await titler({ session: "ses_a", text: "Now sort the logs", actor: "person" })
  assert.equal(updates.length, 1, "a name the person gives it afterwards stays")
  // The lead session is called Lead whatever OpenCode named it, once: that is noted beside what others keep there.
  Object.assign(session, { id: LEAD_SESSION, metadata: { kept: 1, ghostShift: { lab: true } } })
  await titler({ session: LEAD_SESSION, text: "Find the lost runs", actor: "person" })
  assert.deepEqual(updates[1], { sessionID: LEAD_SESSION, title: "Lead", metadata: { kept: 1, ghostShift: { lab: true, titled: true } } })
  session.title = "Night shift"
  await titler({ session: LEAD_SESSION, text: "Now sort the logs", actor: "person" })
  assert.equal(updates.length, 2)
  await createTitler({ ctx: () => ({ session: { get: async () => Promise.reject(new Error("no")) } }) })({ session: "ses_a", text: "x y", actor: "person" })
})
