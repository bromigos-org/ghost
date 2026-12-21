import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { ownerProofHook } from "../lib/ownerproof.js"
import { ownerKey } from "../../../packages/account/src/ownerproof.js"

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-owner-hook-"))
const key = ownerKey(dir)
test.after(() => fs.rmSync(dir, { recursive: true, force: true }))
const signer = { key, sub: "owner-sub" }
const hook = ownerProofHook({ signer, isLead: (agent) => agent === "lead" })
const payloadOf = (proof) => JSON.parse(Buffer.from(proof.split(".")[0], "base64url").toString("utf8"))
const call = (tool, input, agent = "lead") => {
  const event = { tool, input, agent, sessionID: "ses_lead", messageID: "msg_turn", id: "call_1" }
  hook(event)
  return event.input
}

test("the Lead's builder calls are signed, directly and through act", () => {
  const direct = call("bromigos_start_builder", { company: "bromigos", card: "BROMI-4526", key: "start-4526-0001", text: "Build it." })
  assert.deepEqual({ ...payloadOf(direct.owner_proof), iat: 0, exp: 0, jti: "" }, { v: 1, sub: "owner-sub", company: "bromigos", op: "start", key: "start-4526-0001", machine: key.key, session: "ses_lead", turn: "msg_turn", iat: 0, exp: 0, jti: "", card: "BROMI-4526" })
  const viaAct = call("bromigos_act", { tool: "queue_pr", arguments: { company: "bromigos", pr: "bromigos-org/agents#4815", builder: "bld_x" } })
  assert.equal(viaAct.tool, "queue_pr")
  const signed = payloadOf(viaAct.arguments.owner_proof)
  assert.equal(signed.op, "queue_pr")
  assert.equal(signed.pr, "bromigos-org/agents#4815")
  assert.match(viaAct.arguments.key, /^ghost-/, "a call that named no key gets one, and that key is signed")
  assert.equal(signed.key, viaAct.arguments.key)
})

test("what the model wrote as a signature never goes out", () => {
  const fake = "eyJ2IjoxfQ." + "A".repeat(86)
  const byLead = call("bromigos_stop_builder", { company: "bromigos", builder: "bld_x", key: "stop-x-00001", owner_proof: fake })
  assert.notEqual(byLead.owner_proof, fake)
  const byAnother = call("bromigos_stop_builder", { company: "bromigos", builder: "bld_x", key: "stop-x-00001", owner_proof: fake }, "builder")
  assert.equal(byAnother.owner_proof, undefined, "another job's call goes unsigned, and its own signature is dropped")
  const throughAct = call("bromigos_act", { tool: "steer_builder", arguments: { company: "bromigos", builder: "bld_x", text: "x", owner_proof: fake } }, "scout")
  assert.equal(throughAct.arguments.owner_proof, undefined)
  const unsignable = call("bromigos_start_builder", { company: "Not A Slug", card: "BROMI-1", owner_proof: fake })
  assert.equal(unsignable.owner_proof, undefined, "a call ghost can't sign goes out unsigned, never with the model's")
})

test("everything else is left as it is", () => {
  for (const [tool, input] of [["bromigos_flow", { companies: ["bromigos"] }], ["bromigos_act", { tool: "tickets", arguments: { owner_proof: "x" } }], ["other_start_builder", { owner_proof: "x" }], ["bash", { command: "ls" }]]) {
    const before = JSON.stringify(input)
    assert.equal(JSON.stringify(call(tool, input)), before, tool)
  }
  const unsigned = ownerProofHook({ signer: null, isLead: () => true })
  const event = { tool: "bromigos_start_builder", input: { company: "bromigos", card: "BROMI-1", owner_proof: "x" }, agent: "lead", sessionID: "s", messageID: "m" }
  unsigned(event)
  assert.equal(event.input.owner_proof, undefined, "with no key here, nothing is signed and nothing the model wrote goes out")
})
