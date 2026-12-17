// Temp folders for tests, removed when the test file ends. Each file runs in a process of its own, and the
// removal waits for that process's exit: by then its servers and children are done, and a run that node
// ends itself (--test-force-exit) still comes through here.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const made = []

process.on("exit", () => {
  for (const dir of made) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      // Still there: scripts/test.mjs fails the run and names it.
    }
  }
})

/** A new, empty folder under `base`, its name starting with `prefix`. */
export function tempDir(prefix, base = os.tmpdir()) {
  const dir = fs.mkdtempSync(path.join(base, prefix))
  made.push(dir)
  return dir
}
