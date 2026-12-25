// Stage Lines' data: the stage each event puts a ticket at, each ticket's line through the last hour (a flat stretch
// is waiting, a step back up a retry), which tickets are drawn, and the reads that bring their events.
import assert from "node:assert/strict"
import { test } from "node:test"
import { LINE_STAGES, readStageLines, stageLineOf, stageLines, stageOfEvent, stageSampleOf } from "../src/index.js"

const NOW = Date.parse("2026-12-21T21:15:00Z")
const at = (minutes) => new Date(NOW + minutes * 60_000).toISOString()
const state = (minutes, payload) => ({ type: "state.changed", occurred_at: at(minutes), payload })

test("the stage an event puts a ticket at", () => {
  assert.deepEqual(LINE_STAGES.map((stage) => stage.key), ["ticket", "writing", "pr", "review", "ci", "line", "pin", "roll", "publish", "check", "live"])
  assert.equal(stageOfEvent(state(0, { flow_step: "check" })), "check")
  assert.equal(stageOfEvent(state(0, { lane: "queued", phrase: "Queued" })), "ticket")
  assert.equal(stageOfEvent(state(0, { lane: "working", phrase: "Writing" })), "writing")
  assert.equal(stageOfEvent(state(0, { phrase: "Opening the pull request" })), "pr")
  assert.equal(stageOfEvent(state(0, { phrase: "Reviewing" })), "review")
  assert.equal(stageOfEvent(state(0, { phrase: "Merging", flow_step: "merge" })), "line")
  assert.equal(stageOfEvent(state(0, { flow_step: "publish" })), "publish")
  assert.equal(stageOfEvent(state(0, { flow_step: "live" })), "live")
  assert.equal(stageOfEvent({ type: "pr.merged", occurred_at: at(0), payload: {} }), "pin")
  assert.equal(stageOfEvent({ type: "attempt.started", payload: { mode: "review" } }), "review")
  assert.equal(stageOfEvent({ type: "note.added", payload: {} }), null)
})

test("a line: where it stood when the hour began, then each change of stage; repeats are no point", () => {
  const events = [
    state(-90, { phrase: "Writing", lane: "working" }),
    state(-40, { phrase: "Opening the pull request" }),
    state(-35, { phrase: "Reviewing" }),
    state(-34, { phrase: "Reviewing" }),
    state(-20, { phrase: "Fixing", lane: "working" }),
    state(-10, { phrase: "Merging", flow_step: "merge" }),
    state(5, { flow_step: "pin" }),
  ]
  const points = stageLineOf(events, { from: NOW - 60 * 60_000, now: NOW })
  assert.deepEqual(points.map((point) => [(point.at - NOW) / 60_000, point.stage]), [[-60, "writing"], [-40, "pr"], [-35, "review"], [-20, "writing"], [-10, "line"]])
  const graph = stageLines({ sessions: [{ key: "a", title: "Fold steps", events }, { key: "b", title: "Nothing", events: [] }], now: NOW })
  assert.deepEqual(graph.lines.map((line) => [line.key, line.retries]), [["a", 1]])
})

test("which tickets: this session's own first, then the cards moving now, each once, at most eight", () => {
  const work = [{ sessionId: "ses_aaaaaaaaaaaaaaaaaaaaaaaaa1", title: "Mine", kind: "builder" }, { open: { route: "/c/acme/s/ses_aaaaaaaaaaaaaaaaaaaaaaaaa2" }, title: "Mine too" }]
  const cards = Array.from({ length: 10 }, (_, i) => ({ title: `Card ${i}`, ghost: "builder", route: `/c/acme/s/ses_bbbbbbbbbbbbbbbbbbbbbbbbb${i}` }))
  cards.unshift({ title: "Same as mine", route: "/c/acme/s/ses_aaaaaaaaaaaaaaaaaaaaaaaaa1" })
  const sample = stageSampleOf({ work, tickets: { groups: [{ key: "now", cards }] } })
  assert.equal(sample.length, 8)
  assert.deepEqual(sample.slice(0, 3).map((one) => [one.title, one.mine]), [["Mine", true], ["Mine too", true], ["Card 0", false]])
})

test("a busy session: its events are read back in chunks until one says where it stood before the hour", async () => {
  const asked = []
  // 1,000 events: the last 700 inside the hour (no stage before), one stage change at seq 250, before the hour.
  const event = (seq) => (seq === 250 ? state(-90, { phrase: "Reviewing" }) : { type: "note.added", seq, occurred_at: at(seq > 300 ? -30 : -100), payload: {} })
  const get = async (route) => {
    asked.push(route)
    if (route.includes("/sessions?ids=")) return { sessions: [{ session_id: "ses_aaaaaaaaaaaaaaaaaaaaaaaaa1", last_seq: 1000 }] }
    const after = Number(/after=(\d+)/.exec(route)[1])
    const limit = Number(/limit=(\d+)/.exec(route)[1])
    return { events: Array.from({ length: limit }, (_, i) => event(after + i + 1)) }
  }
  const graph = await readStageLines({ get, company: "acme", sample: [{ id: "ses_aaaaaaaaaaaaaaaaaaaaaaaaa1", title: "Busy" }], now: NOW })
  assert.equal(asked.length, 1 + 2, "the row, then 600-1000 and 200-600, which holds the change at 250: no further")
  assert.equal(graph.lines[0].points[0].stage, "review")
})

test("titles are names: a builder's id out, a bare ticket key is no title", () => {
  const sample = stageSampleOf({ work: [{ sessionId: "ses_aaaaaaaaaaaaaaaaaaaaaaaaa1", title: "ACME-12", kind: "ticket" }, { sessionId: "ses_aaaaaaaaaaaaaaaaaaaaaaaaa2", title: "Builder bld_0123abcd on it" }] })
  assert.deepEqual(sample.map((one) => one.title), [null, "Builder on it"])
})

test("the reads: the sessions' rows once, then each one's last events", async () => {
  const asked = []
  const get = async (route) => {
    asked.push(route)
    if (route.includes("/sessions?ids=")) return { sessions: [{ session_id: "ses_aaaaaaaaaaaaaaaaaaaaaaaaa1", last_seq: 900 }] }
    return { events: [state(-30, { phrase: "Reviewing" })] }
  }
  const graph = await readStageLines({ get, company: "acme", sample: [{ id: "ses_aaaaaaaaaaaaaaaaaaaaaaaaa1", title: "Mine" }], now: NOW })
  assert.deepEqual(asked.slice(0, 2), ["/v1/t/acme/sessions?ids=ses_aaaaaaaaaaaaaaaaaaaaaaaaa1", "/v1/t/acme/sessions/ses_aaaaaaaaaaaaaaaaaaaaaaaaa1/events?after=500&limit=400"])
  assert.equal(graph.lines[0].points[0].stage, "review")
  assert.deepEqual((await readStageLines({ get, company: "acme", sample: [], now: NOW })).lines, [])
})
