import { test } from "node:test"
import assert from "node:assert/strict"
import { callsOf, stepLines } from "../lib/doing.js"
import { ticketTitles, titled } from "../lib/refs.js"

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
  assert.equal(titled("I read ACME-1 and ACME-9 (session ses_1234567890).", titleOf), "I read “Mend the queue” and ACME-9.")
  assert.equal(titled("ACME-1: Mend the queue", titleOf), "ACME-1: Mend the queue", "not the title twice")
  assert.doesNotMatch(said([["acme.session_show", { query: "ses_1234567890" }], ["shell", { command: "ghost watch ses_1234567890" }], ["acme.page_get", { title: "pg_abcdefgh12" }]]).join("\n"), /ses_|pg_/)
})
