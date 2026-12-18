// A model your gateway serves that no job's role asks for, such as one newer than your ghost.json names, is
// in OpenCode's model picker by its own name (and `ghost run -m lab/<id>`), without changing your ghost.json;
// every model's display name says who pays for it.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { after, before, describe, it } from "node:test"
import { tempDir } from "./temp.js"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const GHOST = path.join(ROOT, "bin", "ghost.mjs")
const LISTED = ["local", "chatgpt-main", "gemini-long", "gpt-6.3-astra", "qwen3-embedding-0.6b", "gpt-6.2-sol"]

let server
let url
before(async () => {
  server = http.createServer((request, response) => {
    if (request.url === "/v1/model/info" && server.info) return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: server.info }))
    if (request.url !== "/v1/models") return response.writeHead(404).end()
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: LISTED.map((id) => ({ id })) }))
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  url = `http://127.0.0.1:${server.address().port}/v1`
})
after(() => server.close())

function config(ghostJson) {
  const dir = tempDir("ghost-byname-")
  const env = { PATH: process.env.PATH, HOME: dir, GHOST_MIRROR: "off", GHOST_GATEWAY_URL: url, GHOST_GATEWAY_KEY: "none" }
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) env[name] = path.join(dir, name.toLowerCase())
  if (ghostJson) {
    fs.mkdirSync(path.join(env.XDG_CONFIG_HOME, "ghost-shift"), { recursive: true })
    fs.writeFileSync(path.join(env.XDG_CONFIG_HOME, "ghost-shift", "ghost.json"), JSON.stringify(ghostJson))
  }
  // Not spawnSync: the fake gateway answers from this same process.
  const child = spawn(process.execPath, [GHOST, "config", "--check"], { cwd: dir, env })
  let stdout = ""
  let stderr = ""
  child.stdout.on("data", (chunk) => (stdout += chunk))
  child.stderr.on("data", (chunk) => (stderr += chunk))
  return new Promise((resolve, reject) =>
    child.on("exit", (code) => {
      if (code !== 0) return reject(new Error(stderr))
      resolve(JSON.parse(stdout))
    }),
  )
}

describe("every model by name", () => {
  it("lists the gateway's other chat models by name, and leaves embedding models out", async () => {
    const settings = await config()
    const models = settings.providers.lab.models
    assert.equal(models["gpt-6.3-astra"].name, "gpt-6.3-astra", "no role: no payer guessed")
    assert.equal(models["gpt-6.2-sol"].name, "gpt-6.2-sol")
    assert.equal(models["qwen3-embedding-0.6b"], undefined)
    assert.equal(settings.model, "lab/chatgpt-main", "the Lead stays on its role")
    // The jobs still run only on their roles' models.
    assert.ok(!settings.plugins[0].options.available.includes("gpt-6.3-astra"))
  })

  it("says who pays for each role's model, and for a model ghost.json gives a role", async () => {
    const models = (await config()).providers.lab.models
    assert.equal(models["chatgpt-main"].name, "chatgpt-main · ChatGPT plan")
    assert.equal(models["gemini-long"].name, "gemini-long · Gemini API")
    assert.equal(models.local.name, "local · own model")
    const mapped = await config({ models: { "chatgpt-main": "gpt-6.3-astra" } })
    assert.equal(mapped.providers.lab.models["gpt-6.3-astra"].name, "gpt-6.3-astra · ChatGPT plan")
    assert.equal(mapped.model, "lab/gpt-6.3-astra")
  })

  it("names the real model behind each name when the gateway says (LiteLLM), with who pays and its price", async () => {
    server.info = [
      { model_name: "chatgpt-main", litellm_params: { model: "chatgpt/gpt-6.2-sol" }, model_info: { input_cost_per_token: null } },
      { model_name: "gemini-long", litellm_params: { model: "gemini/gemini-4-hydrogen" }, model_info: { input_cost_per_token: 1.5e-6, output_cost_per_token: 7.5e-6 } },
      { model_name: "gpt-6.3-astra", litellm_params: { model: "chatgpt/gpt-6.3-astra" }, model_info: {} },
      { model_name: "gpt-6.2-sol", litellm_params: { model: "github_copilot/gpt-6.2-sol" }, model_info: { input_cost_per_token: 2e-6 } },
    ]
    try {
      const models = (await config()).providers.lab.models
      assert.equal(models["chatgpt-main"].name, "GPT-6.2 Sol · ChatGPT plan")
      assert.equal(models["gemini-long"].name, "Gemini 4 Hydrogen · Gemini API")
      assert.deepEqual([models["gemini-long"].cost.input, models["gemini-long"].cost.output], [1.5, 7.5], "a key billed by the token is counted")
      assert.equal(models["gpt-6.3-astra"].name, "GPT-6.3 Astra · ChatGPT plan", "no role: the gateway's provider says who pays")
      assert.equal(models["gpt-6.2-sol"].name, "GPT-6.2 Sol · Copilot plan")
      assert.equal(models["gpt-6.2-sol"].cost.input, 0, "a plan is never counted by the token")
      assert.equal(models.local.name, "local · own model", "a name the gateway says nothing about keeps its own")
    } finally {
      server.info = null
    }
  })

  it("leaves OpenCode's own hosted models off unless ghost.json names them", async () => {
    const deny = [{ action: "provider.use", resource: "opencode", effect: "deny" }]
    assert.deepEqual((await config()).policies, deny)
    assert.deepEqual((await config({ opencodeModels: [] })).policies, deny)
    const named = await config({ opencodeModels: ["big-pickle"] })
    assert.equal(named.policies, undefined)
    assert.deepEqual(named.plugins[0].options.opencodeModels, ["big-pickle"], "the plugin holds to the names")
    for (const wrong of [true, "big-pickle", [""]]) await assert.rejects(config({ opencodeModels: wrong }), /"opencodeModels" names the models/)
  })
})
