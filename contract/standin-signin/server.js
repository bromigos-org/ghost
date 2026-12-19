// For contract/sandbox.mjs: a sign-in method of a stand-in plan, whose refresh rotates both tokens, as ChatGPT's does.
// The refresher (packages/box/src/refresher) has OpenCode refresh through it; this says, in a file, that it was asked.
import fs from "node:fs"

export async function setup(ctx) {
  const { asked, fail } = ctx.options ?? {}
  ctx.integration.transform((editor) =>
    editor.method.update({
      integrationID: "openai",
      method: { id: "standin-oauth", type: "oauth", label: "Stand-in" },
      authorize: async () => {
        throw new Error("unused sign-in")
      },
      refresh: async (value) => {
        fs.appendFileSync(asked, `${value.refresh}\n`)
        if (fail) throw new Error("the stand-in refuses")
        return { ...value, access: `${value.access}-fresh`, refresh: `${value.refresh}-rotated`, expires: Date.now() + 3_600_000 }
      },
    }),
  )
}

export default { id: "contract.standin-signin", setup }
