import assert from "node:assert/strict"
import { setImmediate } from "node:timers/promises"
import test from "node:test"

import { createFallover } from "../lib/fallover.js"
import { serverMap } from "../lib/servers.js"

const START = Date.parse("2026-12-06T20:00:00Z")
const RESET = new Date(START + 3 * 86400_000).toISOString()
const INTERVAL = 30 * 60_000

test("an automatic tick reports a failed recovery callback and keeps probing", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: START })
  const diagnostics = t.mock.method(console, "error", () => {})
  let attempts = 0
  const fallover = createFallover({
    provider: "lab",
    servers: serverMap({}),
    onServers() {
      if (attempts === 1) throw new Error("recovery callback failed")
    },
    tryPlan(plan) {
      assert.ok(["first", "second"].includes(plan))
      attempts++
      return { ok: true }
    },
  })
  try {
    fallover.book.remember("first", { until: Date.parse(RESET) })
    fallover.book.markOut("second", RESET, START + INTERVAL)
    await fallover.tick()
    t.mock.timers.tick(INTERVAL)
    await setImmediate()
    assert.equal(fallover.book.isOut("first"), false)
    assert.match(diagnostics.mock.calls[0]?.arguments[0] ?? "", /fallover timer/i)

    t.mock.timers.tick(INTERVAL)
    await setImmediate()
    assert.equal(attempts, 2)
    assert.equal(fallover.book.isOut("second"), false)
  } finally {
    fallover.close()
  }
})

test("an automatic tick reports a rejected plan probe and retries at the interval", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: START })
  const diagnostics = t.mock.method(console, "error", () => {})
  let attempts = 0
  const fallover = createFallover({
    provider: "lab",
    servers: serverMap({}),
    tryPlan(plan) {
      assert.equal(plan, "first")
      if (++attempts === 1) return Promise.reject(new Error("transport failed"))
      return { ok: true }
    },
  })
  try {
    fallover.book.markOut("first", RESET)
    await fallover.tick()
    t.mock.timers.tick(INTERVAL)
    await setImmediate()
    assert.equal(fallover.book.isOut("first"), true)
    assert.match(diagnostics.mock.calls[0]?.arguments[0] ?? "", /plan recovery probe failed/i)

    t.mock.timers.tick(INTERVAL - 1)
    assert.equal(attempts, 1)
    t.mock.timers.tick(1)
    await setImmediate()
    assert.equal(fallover.book.isOut("first"), false)
  } finally {
    fallover.close()
  }
})
