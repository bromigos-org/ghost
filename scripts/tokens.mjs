#!/usr/bin/env node
// Copies ghost's dark colours from their one source, bromigOS driftglass/tokens.json (world "wick"), into
// packages/brand/src/tokens.js, and says at which commit. The light colours keep their own source (BRODEC's
// GhostPalette.light): DRIFTGLASS has no light world yet.
//
//   node scripts/tokens.mjs <commit>            fetch the file at that bromigOS commit and write tokens.js
//   node scripts/tokens.mjs <commit> --check    say whether tokens.js matches it, and change nothing
//   TOKENS_FILE=<path> node scripts/tokens.mjs <commit> [--check]   the same, from a copy on disk

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const [commit, mode] = process.argv.slice(2)
if (!/^[0-9a-f]{40}$/.test(commit ?? "")) {
  console.error("usage: node scripts/tokens.mjs <bromigOS commit, 40 hex> [--check]")
  process.exit(2)
}
const target = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "packages", "brand", "src", "tokens.js")
const text = process.env.TOKENS_FILE
  ? fs.readFileSync(process.env.TOKENS_FILE, "utf8")
  : await fetch(`https://raw.githubusercontent.com/bromigos-org/bromigOS/${commit}/driftglass/tokens.json`).then((answer) => {
      if (!answer.ok) throw new Error(`bromigOS ${commit.slice(0, 12)}: driftglass/tokens.json answered HTTP ${answer.status}`)
      return answer.text()
    })
const source = JSON.parse(text)
if (source.schema !== 1) throw new Error(`driftglass/tokens.json has schema ${source.schema}; this copies schema 1`)
const wick = source.worlds?.wick
if (!wick) throw new Error("driftglass/tokens.json has no world wick")

const current = fs.readFileSync(target, "utf8")
const block = /(\n  dark: \{\n)([\s\S]*?)(\n  \},\n  light: \{)/
const names = [...block.exec(current)[2].matchAll(/^    (\w+): "#[0-9a-f]{6}",$/gm)].map((found) => found[1])
const missing = names.filter((name) => !/^#[0-9a-f]{6}$/i.test(wick[name] ?? ""))
if (missing.length) throw new Error(`world wick has no plain colour for ${missing.join(", ")}`)
const short = commit.slice(0, 8)
const next = current
  .replace(block, (_, open, _old, close) => `${open}${names.map((name) => `    ${name}: "${wick[name].toLowerCase()}",`).join("\n")}${close}`)
  .replace(/^  dark: ".*",$/m, `  dark: "bromigOS driftglass/tokens.json (world wick) @ ${short}",`)
  .replace(/^\/\/ dark: .*\n\/\/ +.*\n/m, `// dark:  the "Wick" world of DRIFTGLASS, from its one source for every renderer: bromigOS\n//        driftglass/tokens.json, at bromigOS ${short} (copied by scripts/tokens.mjs).\n`)
if (mode === "--check") {
  const same = next === current
  console.log(same ? `tokens.js matches bromigOS ${short}` : `tokens.js differs from bromigOS ${short}: run node scripts/tokens.mjs ${commit}`)
  process.exit(same ? 0 : 1)
}
fs.writeFileSync(target, next)
console.log(`tokens.js: dark from bromigOS ${short}, ${names.length} colours`)
