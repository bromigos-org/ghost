// Tests that start or signal processes run only where a slip can't reach anything else (22 Dec 2026: a test run
// on a person's own computer signalled what was not its own): in CI, or in a pid namespace of the run's own, where
// a kill reaches only the run's processes. Checked, not taken from a variable: the computer's own pid namespace is
// the kernel's first, whose number is fixed (PROC_PID_INIT_INO, 0xEFFFFFFC); any other is a namespace of its own. A
// container's namespace counts too: a slip there reaches the container's processes, never the person's own session,
// which is what this keeps them from.
import fs from "node:fs"
import path from "node:path"

export const SEALED_COMMAND = "unshare --user --map-current-user --pid --fork --kill-child --mount-proc -- node --test"

export const FIRST_PID_NAMESPACE = "pid:[4026531836]"

export function sealed({ env = process.env, platform = process.platform, namespace = () => fs.readlinkSync("/proc/self/ns/pid") } = {}) {
  if (env.CI === "true" || env.GITHUB_ACTIONS === "true") return true
  if (platform !== "linux") return false
  try {
    const own = namespace()
    return /^pid:\[\d+\]$/.test(own) && own !== FIRST_PID_NAMESPACE
  } catch {
    return false
  }
}

/** Throws, naming the command to use, unless the run is sealed (above). `file`: the test file, as import.meta.url. */
export function requireSealed(file, options) {
  if (sealed(options)) return
  const name = path.relative(process.cwd(), new URL(file).pathname)
  throw new Error(`${name} starts and signals processes, so it runs only in CI or in a pid namespace of its own. Run it as:\n  ${SEALED_COMMAND} ${name}`)
}
