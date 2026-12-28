// The mark of a system-wide install (docs/control-socket.md, "Installing system-wide"). A distribution can give root's
// OpenCode a group that nobody is in and that owns nothing else (setgid). A process gets that group only by starting
// that very file, and its /proc/<pid>/status shows it, although ghost closes the rest of its /proc entries (nonDumpable).
// So another program of yours, such as a remote control, can tell ghost from a program that only pretends to be it.
//
// Two things follow from such a start, and ghost sets both right in each OpenCode process, as its plugins load:
//
//   - every program OpenCode starts would have the group too. ghost takes your own group back and keeps the mark as its
//     saved group, which no program it starts gets.
//   - the system leaves out some of the environment (LD_LIBRARY_PATH, TMPDIR, ...), for the jobs' commands as well. `ghost`
//     puts these beside it (keptEnv), and the plugins put them back (settleMark, putBack).
//
// Without a marked OpenCode nothing here does anything.

import fs from "node:fs"

const KEPT = "GHOST_KEPT_ENV"
// What glibc takes from the environment of a program with a group of its own (sysdeps/generic/unsecvars.h).
const DROPPED = /^(LD_\w+|MALLOC_\w+|SEGFAULT_\w+|GCONV_PATH|GETCONF_DIR|GLIBC_TUNABLES|HOSTALIASES|LOCALDOMAIN|LOCPATH|NIS_PATH|NLSPATH|RESOLV_HOST_CONF|RES_OPTIONS|TMPDIR|TZDIR)$/

// What to add to the environment OpenCode's program `binary` starts with: nothing, unless it is marked.
export function keptEnv(binary, env = process.env, { stat = (file) => fs.statSync(file, { throwIfNoEntry: false }) } = {}) {
  const mode = binary ? (stat(binary)?.mode ?? 0) : 0
  if (!(mode & 0o2000)) return {}
  const kept = Object.fromEntries(Object.entries(env).filter(([name, value]) => DROPPED.test(name) && value))
  return Object.keys(kept).length ? { [KEPT]: JSON.stringify(kept) } : {}
}

// Puts back in `env` what the start left out. The variable stays: OpenCode's window starts its server the same way, and
// a session it opens keeps the environment the window started with, so a shell command's is put right as well.
export function putBack(env) {
  let kept
  try {
    kept = JSON.parse(env[KEPT] || "{}")
  } catch {
    return
  }
  for (const [name, value] of Object.entries(kept ?? {})) if (DROPPED.test(name) && typeof value === "string") env[name] ??= value
}

// Called as each of ghost's plugins loads, before a job can start a program. Returns true when the mark is kept as the
// saved group, false when there is none, or why it could not. `load` is for tests: () => ({ getgid, getegid, setresgid }).
export async function settleMark({ env = process.env, platform = process.platform, load } = {}) {
  putBack(env)
  if (platform !== "linux") return false
  try {
    let libc
    if (load) libc = await load()
    else {
      if (typeof globalThis.Bun === "undefined" || process.getgid() === process.getegid()) return false
      const { dlopen, FFIType } = await import("bun:ffi")
      libc = dlopen("libc.so.6", {
        getgid: { args: [], returns: FFIType.u32 },
        getegid: { args: [], returns: FFIType.u32 },
        // The C library's own call: it changes every thread of the process, a bare system call only one.
        setresgid: { args: [FFIType.u32, FFIType.u32, FFIType.u32], returns: FFIType.i32 },
      }).symbols
    }
    const own = libc.getgid()
    if (libc.getegid() === own) return false
    const asIs = 0xffffffff
    return libc.setresgid(asIs, own, asIs) === 0 ? true : "setresgid refused"
  } catch (error) {
    return `setresgid failed: ${error?.message ?? error}`
  }
}
