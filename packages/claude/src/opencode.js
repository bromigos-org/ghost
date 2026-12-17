// The "claude-code" provider for OpenCode's settings: the models the CC: rungs name, each run by the plugin
// (adapters/opencode/lib/claude.js) and not by a network call. No key and no URL: Claude Code has its own sign-in.
import { claudeModel, resolveAll } from "../../jobs/src/index.js"

// claude: claudeStatus(); chains: ghost.json's own chains. {} when the engine is not ready.
export function claudeProvider(claude, chains = {}) {
  if (!claude?.ready) return {}
  const wanted = [...new Set(resolveAll({ chains }).flatMap((row) => row.chain).filter((rung) => rung.startsWith("CC:")).map((rung) => rung.slice(3)).filter(claudeModel))]
  const model = (id) => ({ name: `${id} (your Claude Code)`, package: "aisdk:ghost-claude-code", limit: { context: 200000, output: 32000 }, cost: { input: 0, output: 0, cache: { read: 0, write: 0 } } })
  return { "claude-code": { name: "your Claude Code", models: Object.fromEntries(wanted.map((id) => [id, model(id)])) } }
}
