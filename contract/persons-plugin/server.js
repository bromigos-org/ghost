// For contract/sandbox.mjs: a plugin of the person's own settings, which says in a file that it was loaded.
import fs from "node:fs"

export async function setup(ctx) {
  if (ctx.options?.mark) fs.writeFileSync(ctx.options.mark, "loaded")
}

export default { id: "contract.persons-plugin", setup }
