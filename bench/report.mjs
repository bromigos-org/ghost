// The b1 comparison report from bench rows: per-arm passes and token totals, and the case IDs one arm (by
// default the early-stop arm, stop_first) lost against each other arm (measure.js `compare`).
//
//   node bench/report.mjs [--arm stop_first] <rows.jsonl> [<row.json> …]
//
// Each file holds one JSON row per line (run.mjs --out writes one); a row is scored when the caller's checks
// set its `pass` to true or false. Prints the report as JSON.

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { compare } from "./measure.js"

export function readRows(files) {
  return files.flatMap((file) =>
    fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line)),
  )
}

export function main(argv) {
  const files = []
  let arm = "stop_first"
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--arm") arm = argv[++i]
    else files.push(argv[i])
  }
  if (!files.length || !arm) throw new Error("usage: node bench/report.mjs [--arm <arm>] <rows.jsonl> …")
  return compare(readRows(files), { arm })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(`${JSON.stringify(main(process.argv.slice(2)), null, 2)}\n`)
}
