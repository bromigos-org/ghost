// A stand-in Builder for the task list test: in its own process, it claims a task, "works" on it (writes a
// line to the worked log and waits a little), marks it done, and repeats until nothing is left to claim.
import fs from "node:fs"
import { createTaskList, fileStore } from "../src/index.js"

const [file, session, worked] = process.argv.slice(2)
const list = createTaskList({ store: fileStore(file, "ses_lead") })
const holder = { session, job: "builder" }
for (;;) {
  const claimed = list.claim(holder)
  if (!claimed.ok) break
  fs.appendFileSync(worked, `${claimed.task.id} ${session}\n`)
  await new Promise((resolve) => setTimeout(resolve, 20))
  const done = list.done(holder, claimed.task.id, { note: "check passed" })
  if (!done.ok) throw new Error(done.text)
}
