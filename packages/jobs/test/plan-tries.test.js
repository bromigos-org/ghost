import assert from "node:assert/strict"
import { test } from "node:test"
import { createPlanBook, DEFAULTS, resolve, LAB_SHORT } from "../src/index.js"

// A plan that is out is tried again now and then (book.tryOut): one cheap call, at most once every tryMs.
// The limit answers are the providers' real bodies, as in plans.test.js (ChatGPT's usage_limit_reached with
// its resets_at, OpenAI's insufficient_quota).
const NOW = Date.parse("2026-12-06T20:00:00Z")
const MIN = 60_000
const THREE_DAYS = new Date(NOW + 3 * 24 * 3600_000).toISOString()
const usageLimit = (resetsAt) => ({ kind: "provider.quota", status: 429, message: "The usage limit has been reached", body: JSON.stringify({ error: { type: "usage_limit_reached", message: "The usage limit has been reached", plan_type: "plus", resets_at: Date.parse(resetsAt) / 1000 } }) })
const OPENAI_QUOTA = { status: 429, message: "You exceeded your current quota, please check your plan and billing details.", body: JSON.stringify({ error: { message: "You exceeded your current quota, please check your plan and billing details.", type: "insufficient_quota", param: null, code: "insufficient_quota" } }) }

test("a plan that comes back early is back at its next try: isOut is false and its models are in the chain again", async () => {
  const book = createPlanBook()
  book.markOut("chatgpt", THREE_DAYS, NOW)
  const chain = resolve("lead").chain
  assert.equal(resolve("lead", { exclude: book.excluded(chain, NOW) }).model, LAB_SHORT, "while it is out the lead runs past it")
  const tried = []
  const at = NOW + DEFAULTS.tryMs
  const result = await book.tryOut(async (plan) => (tried.push(plan), { ok: true }), at)
  assert.deepEqual(tried, ["chatgpt"])
  assert.deepEqual(result, { back: ["chatgpt"], still: [], untried: [] })
  assert.equal(book.isOut("chatgpt", at), false)
  assert.equal(resolve("lead", { exclude: book.excluded(chain, at) }).model, "chatgpt-main")
  assert.equal(book.nextReset(at), null)
})

test("a plan whose try still answers with a limit stays out, and is tried at most once every 30 minutes", async () => {
  assert.equal(DEFAULTS.tryMs, 30 * MIN)
  const book = createPlanBook()
  book.markOut("chatgpt", THREE_DAYS, NOW)
  const tried = []
  const limited = async (plan) => (tried.push(plan), { ok: false, error: OPENAI_QUOTA })
  // Not yet due: nothing is called.
  assert.deepEqual(await book.tryOut(limited, NOW + 29 * MIN), { back: [], still: [], untried: [] })
  assert.equal(tried.length, 0)
  assert.equal(book.nextTry(NOW), NOW + 30 * MIN)
  assert.deepEqual((await book.tryOut(limited, NOW + 30 * MIN)).still, [{ plan: "chatgpt", why: "limit" }])
  assert.equal(book.isOut("chatgpt", NOW + 30 * MIN), true)
  const chain = resolve("lead").chain
  assert.equal(resolve("lead", { exclude: book.excluded(chain, NOW + 30 * MIN) }).model, LAB_SHORT)
  // Asked again right away and ten minutes on: still not tried a second time.
  await book.tryOut(limited, NOW + 30 * MIN)
  await book.tryOut(limited, NOW + 40 * MIN)
  assert.equal(tried.length, 1)
  assert.equal(book.nextTry(NOW + 40 * MIN), NOW + 60 * MIN)
  await book.tryOut(limited, NOW + 60 * MIN)
  assert.equal(tried.length, 2)
  assert.equal(book.isOut("chatgpt", NOW + 60 * MIN), true)
  // Still out until the reset it was given, as before.
  assert.equal(book.resetOf("chatgpt"), THREE_DAYS)
})

test("a try's own limit answer with a reset time replaces the one noted", async () => {
  const book = createPlanBook()
  book.markOut("chatgpt", THREE_DAYS, NOW)
  const sooner = "2026-12-07T08:00:00.000Z"
  await book.tryOut(async () => ({ ok: false, error: usageLimit(sooner) }), NOW + 30 * MIN)
  assert.equal(book.resetOf("chatgpt"), sooner)
  assert.equal(book.isOut("chatgpt", Date.parse(sooner) + 1000), false)
})

test("a try that fails another way, throws, or cannot be made leaves the plan out", async () => {
  const book = createPlanBook()
  book.markOut("chatgpt", THREE_DAYS, NOW)
  book.markOut("copilot", THREE_DAYS, NOW)
  book.markOut("claude", THREE_DAYS, NOW)
  const answers = {
    chatgpt: async () => ({ ok: false, error: { status: 500, message: "Internal server error" } }),
    copilot: async () => {
      throw new Error("fetch failed")
    },
    claude: async () => null,
  }
  const result = await book.tryOut((plan) => answers[plan](), NOW + 30 * MIN)
  assert.deepEqual(result, {
    back: [],
    still: [
      { plan: "chatgpt", why: "failed", message: "Internal server error" },
      { plan: "copilot", why: "failed", message: "fetch failed" },
    ],
    untried: ["claude"],
  })
  for (const plan of ["chatgpt", "copilot", "claude"]) assert.equal(book.isOut(plan, NOW + 30 * MIN), true)
})

test("tryMs is never below 30 minutes: a shorter, negative or unreadable setting is read as 30 minutes", async () => {
  for (const tryMs of [1000, 29 * MIN, 0, -5, Number.NaN, Infinity, "10", null]) {
    const book = createPlanBook({ tryMs })
    book.markOut("chatgpt", THREE_DAYS, NOW)
    const calls = []
    await book.tryOut(async (plan) => (calls.push(plan), { ok: false, error: OPENAI_QUOTA }), NOW + 29 * MIN)
    assert.equal(calls.length, 0, `tryMs ${String(tryMs)}: not tried before 30 minutes`)
    await book.tryOut(async (plan) => (calls.push(plan), { ok: false, error: OPENAI_QUOTA }), NOW + 30 * MIN)
    assert.equal(calls.length, 1, `tryMs ${String(tryMs)}: tried at 30 minutes`)
  }
})

test("a longer tryMs is kept, and a remembered plan is tried from when it was remembered", async () => {
  const book = createPlanBook({ tryMs: 60 * MIN })
  book.remember("chatgpt", { until: NOW + 6 * 3600_000, resets_at: null }, NOW)
  const calls = []
  await book.tryOut(async (plan) => (calls.push(plan), { ok: true }), NOW + 59 * MIN)
  assert.equal(calls.length, 0)
  assert.deepEqual((await book.tryOut(async (plan) => (calls.push(plan), { ok: true }), NOW + 60 * MIN)).back, ["chatgpt"])
  assert.equal(book.remembered(NOW + 60 * MIN).size, 0)
})

test("a plan marked out again while its try was on the way stays out, whatever the try answered", async () => {
  for (const answer of [{ ok: true }, { ok: false, error: OPENAI_QUOTA }, null]) {
    const book = createPlanBook()
    book.markOut("chatgpt", THREE_DAYS, NOW)
    const newer = "2026-12-13T20:00:00.000Z"
    const result = await book.tryOut(async () => {
      // A session's own turn ran out on the plan meanwhile.
      book.markOut("chatgpt", newer, NOW + 30 * MIN)
      return answer
    }, NOW + 30 * MIN)
    assert.deepEqual(result, { back: [], still: [{ plan: "chatgpt", why: "replaced" }], untried: [] })
    assert.equal(book.isOut("chatgpt", NOW + 31 * MIN), true)
    assert.equal(book.resetOf("chatgpt"), newer, "the newer reset is kept, not the try's")
  }
})

test("a plan that answered, then ran out again while a later plan was tried, is not reported back", async () => {
  const book = createPlanBook()
  book.markOut("chatgpt", THREE_DAYS, NOW)
  book.markOut("copilot", THREE_DAYS, NOW)
  const newer = "2026-12-13T20:00:00.000Z"
  const result = await book.tryOut(async (plan) => {
    // While copilot is tried, a session's own turn on chatgpt runs out once more.
    if (plan === "copilot") book.markOut("chatgpt", newer, NOW + 30 * MIN)
    return { ok: true }
  }, NOW + 30 * MIN)
  assert.deepEqual(result, { back: ["copilot"], still: [{ plan: "chatgpt", why: "replaced" }], untried: [] })
  assert.equal(book.isOut("chatgpt", NOW + 31 * MIN), true)
  assert.equal(book.resetOf("chatgpt"), newer)
  assert.equal(book.isOut("copilot", NOW + 31 * MIN), false)
})
