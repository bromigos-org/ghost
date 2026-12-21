// Where Enter takes you from a card: its own page when the store gave one (the tracker item, the pull request),
// else its session in the company's app through the `bromigos-shift:` link bromigOS's session window answers.
// Opened in the background with the desktop's own opener; on a computer with none, the view copies the address.
import { spawn } from "node:child_process"

export function addressOf(card) {
  if (/^https:\/\//.test(card?.url ?? "")) return card.url
  if (/^\/c\/[a-z0-9-]+\/s\/[A-Za-z0-9_]+/.test(card?.route ?? "")) return `bromigos-shift:${card.route}`
  return null
}

// opener({ env, platform, run }) -> async (card, { late }) => { opened: boolean, address }. Opened only when the
// opener started and did not fail: a missing program, or one that exits with an error (no browser, no handler for
// the link), is not opened, so the view can copy the address instead. One still running after a while is taken as
// opened; if it fails after that, `late(address)` is told.
export const OPEN_WAIT_MS = 3_000
export function opener({ env = process.env, platform = process.platform, run = spawn, waitMs = OPEN_WAIT_MS } = {}) {
  const program = platform === "darwin" ? "open" : env.DISPLAY || env.WAYLAND_DISPLAY ? "xdg-open" : null
  return (card, { late = () => {} } = {}) => {
    const address = addressOf(card)
    if (!address || !program) return Promise.resolve({ opened: false, address })
    return new Promise((resolve) => {
      let child
      try {
        child = run(program, [address], { env, stdio: "ignore", detached: true })
      } catch {
        return resolve({ opened: false, address })
      }
      // Still running after a while: a browser that stays attached; it opened.
      let settled = false
      const settle = (opened) => {
        if (settled) return !opened && late(address)
        settled = true
        clearTimeout(timer)
        resolve({ opened, address })
      }
      const timer = setTimeout(() => settle(true), waitMs)
      timer.unref?.()
      child.once?.("error", () => settle(false))
      child.once?.("exit", (code) => settle(code === 0))
      child.unref?.()
    })
  }
}
