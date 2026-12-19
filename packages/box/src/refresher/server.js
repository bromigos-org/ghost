// For `ghost --sandbox`, outside the box: the only plugin of the OpenCode that ghost starts when a plan's token is
// about to expire (packages/box/src/plans.js). It asks OpenCode for the plan's active sign-in, which OpenCode
// refreshes first when it is due, by its own code and under its own lock, and writes "ok" or "failed" to the file
// ghost named. It keeps no token and says none.

import fs from "node:fs"

export const id = "ghost-shift.box-refresher"

export async function setup(ctx) {
  const { integration, credential, done } = ctx.options ?? {}
  if (typeof integration !== "string" || typeof credential !== "string" || typeof done !== "string") return
  let ok = false
  try {
    // Only the sign-in the session started with: when another is the active one now, nothing is refreshed.
    const connection = await ctx.integration.connection.active(integration)
    const value = connection?.type === "credential" && connection.id === credential ? await ctx.integration.connection.resolve(connection) : undefined
    ok = value?.type === "oauth" && (value.expires === 0 || value.expires > Date.now() + 60_000)
  } catch {
    ok = false
  }
  fs.writeFileSync(done, ok ? "ok" : "failed")
}

export default { id, setup }
