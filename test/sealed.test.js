import assert from "node:assert/strict"
import { test } from "node:test"
import { FIRST_PID_NAMESPACE, requireSealed, SEALED_COMMAND, sealed } from "./sealed.js"

test("a test that signals runs only in CI or in a pid namespace of its own, and says how otherwise", () => {
  assert.equal(sealed({ env: { CI: "true" }, platform: "darwin" }), true, "CI")
  assert.equal(sealed({ env: {}, platform: "darwin" }), false)
  assert.equal(sealed({ env: {}, platform: "linux", namespace: () => "pid:[4026534289]" }), true, "a pid namespace of its own")
  assert.equal(sealed({ env: {}, platform: "linux", namespace: () => FIRST_PID_NAMESPACE }), false, "the computer's own")
  assert.equal(sealed({ env: {}, platform: "linux", namespace: () => { throw new Error("no /proc") } }), false, "can't tell: not sealed")
  assert.throws(() => requireSealed(import.meta.url, { env: {}, platform: "darwin" }), (error) => error.message.includes(SEALED_COMMAND) && error.message.includes("sealed.test.js"))
})
