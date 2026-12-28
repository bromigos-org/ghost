import { test } from "node:test"
import assert from "node:assert/strict"
import { activityRuns, callsOf, didOf, stepLines } from "../lib/doing.js"
import { createTitles, refOf, refsIn, targetOf, ticketTitles, titled, titledSpans } from "../lib/refs.js"

const said = (steps, options) => stepLines(steps.map(([tool, input, status = "completed"]) => ({ tool, input, status })), options).map((line) => line.text)

test("a step says what is done, never the tool's own name for it", () => {
  assert.deepEqual(
    said([
      ["read", { filePath: "/a/b/server.js" }],
      ["shell", { command: "cd /a/b && npm test" }],
      ["websearch", { query: "lost runs" }],
      ["acme.run_records", {}],
      ["acme_file_ticket", { title: "Mend the queue" }],
      ["act", { tool: "acme.session_show", args: { ref: "ACME-12" } }],
      [null, undefined, "running"],
    ]),
    ["reads server.js", "runs npm test", "searches the web for “lost runs”", "reads run records", "files “Mend the queue”", "looks up ACME-12", "prepares its next step"],
  )
})

test("equal steps in a row are counted together, one that failed stands alone", () => {
  const read = ["acme.run_records", {}]
  assert.deepEqual(said([read, read, read, ["websearch", { query: "a" }], ["websearch", { query: "b" }]]), ["reads 3 run records", "searches the web · 2"])
  assert.deepEqual(stepLines([read, [...read, "error"], read].map(([tool, input, status = "completed"]) => ({ tool, input, status }))).map(({ state, count }) => [state, count]), [["completed", 1], ["error", 1], ["completed", 1]])
  assert.deepEqual(stepLines([{ said: "Now the logs." }]), [{ said: "Now the logs." }])
})

test("a script is told by the calls it made", () => {
  const call = { tool: "acme.tickets_get", input: { ref: "ACME-1" }, status: "completed" }
  assert.deepEqual(callsOf({ name: "execute", state: { status: "completed", metadata: { toolCalls: [call, call] } } }), [call, call])
  assert.deepEqual(said([["acme.tickets_get", { ref: "ACME-1" }], ["acme.tickets_get", { ref: "ACME-2" }]]), ["looks up 2 tickets"])
  assert.deepEqual(callsOf({ name: "execute", state: { status: "running" } }), [{ tool: null, status: "running" }])
  assert.deepEqual(callsOf({ name: "read", state: { status: "completed", input: { path: "a" } } }), [{ tool: "read", input: { path: "a" }, status: "completed" }])
  assert.deepEqual(stepLines([undefined, {}].map((part) => callsOf(part)[0])).length, 1, "a part without a state or a name breaks nothing")
})

test("a ticket is said by its title where ghost knows it, by its number only without one, and no id is ever drawn", () => {
  const titles = ticketTitles([{ cards: [{ ref: "ACME-1", title: "Mend the queue" }, { ref: "ACME-3", title: "ACME-3" }] }, { movers: [{ cards: [{ ref: "ACME-2", title: "Sort the logs" }] }] }], [{ card: "ACME-4", title: "Count the runs" }, {}])
  const titleOf = (key) => titles.get(key) ?? null
  assert.deepEqual([...titles.keys()], ["ACME-1", "ACME-2", "ACME-4"])
  assert.deepEqual(said([["acme.tickets_get", { ref: "ACME-1" }]], { titleOf }), ["looks up “Mend the queue”"])
  assert.deepEqual(said([["acme.tickets_get", { ref: "ACME-9" }]], { titleOf }), ["looks up ACME-9"])
  const page = () => null
  assert.equal(titled("I read ACME-1 and ACME-9 (session ses_1234567890).", { page, ticket: titleOf }), "I read “Mend the queue” and ACME-9.")
  assert.equal(titled("ACME-1: Mend the queue", { page, ticket: titleOf }), "ACME-1: Mend the queue", "not the title twice")
  assert.doesNotMatch(said([["acme.session_show", { query: "ses_1234567890" }], ["shell", { command: "ghost watch ses_1234567890" }], ["acme.page_get", { title: "pg_abcdefgh12" }]]).join("\n"), /ses_|pg_/)
})

const PG = "pg_0123456789abcdefghjkmnpqrs"
const titles = { page: ({ id }) => (id === PG ? "Lost runs" : null), ticket: (key) => ({ "ACME-1": "Mend the queue" })[key] ?? null }

test("what a stretch of work did is said in words, what changed something first, and what failed", () => {
  const call = (tool, input = {}, status = "completed") => ({ tool, input, status })
  const calls = [...Array(12).fill(call("acme.run_records")), ...Array(5).fill(call("acme.file_ticket", { title: "x" })), call("shell", { command: "ls" }), call("read", { path: "a" }), call("websearch", { query: "q" }), call("read", {}, "error")]
  assert.equal(didOf(calls), "Filed 5 tickets, ran 1 command, read 12 run records, 2 more, 1 failed")
  assert.equal(didOf([call("ticket", { title: "x" }), call("websearch"), call("websearch")]), "Filed 1 ticket, searched the web 2 times")
  assert.equal(didOf([call("read", {}, "running"), { tool: null, status: "completed" }]), null)
})

test("a stretch of work is known on the screen by OpenCode's own count of it", () => {
  const tool = (name, more = {}) => ({ type: "tool", name, state: { status: "completed", ...more } })
  const said = (text) => ({ type: "text", text })
  const messages = [
    { type: "user", text: "go" },
    { type: "assistant", finish: "tool-calls", time: { completed: 1 }, content: [{ type: "reasoning", text: "hm" }, tool("shell"), tool("read"), tool("read")] },
    { type: "assistant", finish: "stop", time: { completed: 2 }, content: [tool("execute", { metadata: { toolCalls: [{ tool: "acme.file_ticket", status: "completed" }, { tool: "acme.file_ticket", status: "completed" }] } }), said("Done."), tool("edit")] },
    { type: "idle" },
    { type: "assistant", finish: "stop", content: [tool("tasks")] },
    { type: "assistant", finish: "stop", content: [said("nothing")] },
  ]
  assert.deepEqual(activityRuns(messages).map(({ label, calls }) => [label, calls.length]), [["1 command, 1 thought, 2 reads, 2 tools", 5], ["1 edit", 1], ["1 tool", 1]])
})

test("pages and tickets in the Lead's words are links by their titles; commands, tables and the source stay as written", () => {
  const plain = (spans, options) => titledSpans(spans, { titles, ...options }).map(({ text, target }) => (target ? [text, target] : text))
  assert.deepEqual(refsIn(`see page:acme/${PG}, ACME-1`), [{ text: "see " }, { page: { company: "acme", id: PG }, text: `page:acme/${PG}` }, { text: ", " }, { ticket: "ACME-1", text: "ACME-1" }])
  assert.deepEqual(plain([{ text: `See page:acme/${PG} and ACME-1.` }]), ["See ", ["Lost runs", `ghost-page:acme/${PG}`], " and ", ["Mend the queue", "ghost-ticket:ACME-1"], "."])
  assert.deepEqual(plain([{ text: `\`${PG}\``, code: true }]), [["Lost runs", `ghost-page:/${PG}`]])
  assert.deepEqual(plain([{ text: `ghost docs show ${PG}`, code: true }]), [`ghost docs show ${PG}`], "a command is there to be copied")
  assert.deepEqual(plain([{ text: "ACME-9 stays; pg_0000000000000000000000zzzz too" }]), ["ACME-9", " stays; ", ["a page", "ghost-page:/pg_0000000000000000000000zzzz"], " too"])
  assert.deepEqual(plain([{ text: "ACME-1: Mend the queue" }]), [["ACME-1", "ghost-ticket:ACME-1"], ": Mend the queue"], "not the title twice")
  assert.deepEqual(plain([{ text: "it ran in session " }, { text: "ses_1234567890" }]), ["it ran in a session"])
  assert.deepEqual(plain([{ text: "@Scout", target: "ses_1234567890" }]), [["@Scout", "ses_1234567890"]], "OpenCode's own link stays")
  assert.deepEqual(plain([{ text: "ACME-1" }], { tableCell: true }), ["Mend the queue"])
  assert.deepEqual(plain([{ text: "ACME-1" }], { conceal: false }), ["ACME-1"])
  for (const ref of [{ page: { company: "acme", id: PG } }, { page: { company: null, id: PG } }, { ticket: "ACME-1" }]) assert.deepEqual(refOf(targetOf(ref)), ref)
  assert.equal(refOf("ses_1234567890"), null)
})

test("a page's title is asked for once, and one that can't be read stays a page", async () => {
  const asked = []
  let changed = 0
  const found = createTitles({ loadPage: async ({ id }) => (asked.push(id), id === PG ? " Lost runs " : Promise.reject(new Error("no"))), tickets: () => new Map([["ACME-1", "Mend the queue"]]), changed: () => changed++ })
  assert.deepEqual([found.page({ company: "acme", id: PG }), found.page({ company: "acme", id: PG }), found.page({ company: "acme", id: "pg_x" })], [null, null, null])
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual([found.page({ company: "acme", id: PG }), found.page({ company: "acme", id: "pg_x" }), found.ticket("ACME-1"), found.ticket("ACME-2")], ["Lost runs", null, "Mend the queue", null])
  assert.deepEqual([asked, changed], [[PG, "pg_x"], 1])
})
