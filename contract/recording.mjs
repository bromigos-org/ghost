// Which recording of OpenCode's epilogue a version is checked against (contract/epilogue.mjs).
//
// A version recorded with `--record` has its own file; any other (the nightly `dev`, a `latest` newer than the pin)
// is checked against the pinned version's recording, so the check fails when OpenCode's exit lines change across an
// upgrade, not because the new version has no file of its own.
import fs from "node:fs"
import path from "node:path"

export const recordingFile = (dir, version) => path.join(dir, `opencode-${version}-epilogue.json`)

export function recordingFor(dir, version, pin) {
  for (const candidate of [version, pin]) {
    const file = recordingFile(dir, candidate)
    if (fs.existsSync(file)) return { file, version: candidate }
  }
  throw new Error(`no recording of OpenCode's epilogue for ${version} nor for the pin ${pin} in ${dir}: record one with node contract/epilogue.mjs ${pin} --record`)
}
