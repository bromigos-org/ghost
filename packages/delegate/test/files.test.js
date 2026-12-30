import assert from "node:assert/strict"
import { test } from "node:test"
import { fileIn, saysUnwritten, whoHas, writesFiles } from "../src/index.js"

const brief = (goal, deliverable = "A list.") => ({ goal, deliverable, stopWhen: "After one pass." })

test("the file a brief asks for, however it says so", () => {
  for (const [asked, file] of [
    [brief("Count the runs and write the table to notes/2026/table.md."), "notes/2026/table.md"],
    [brief("Count the runs.", "Save the report in ~/notes/runs.md"), "~/notes/runs.md"],
    [brief("Count the runs.", "A report saved to `/srv/notes/runs.csv`."), "/srv/notes/runs.csv"],
    [brief("Write `summary.md`."), "summary.md"],
    [brief("Count.", "The file notes/x.md with the table."), "notes/x.md"],
    [brief("Measure it, then put the numbers in notes/n.json"), "notes/n.json"],
    [brief("Count.", "A file in notes/today/ with one line a run."), "notes/today/"],
  ])
    assert.equal(fileIn(asked), file)
})

test("a brief that only reads about files, or wants the content in the answer, asks for none", () => {
  for (const asked of [
    brief("Find what writes to src/log.js."),
    brief("Find where the log is written in src/log.js."),
    brief("List who reads src/cart.js.", "The path src/cart.js:line of each."),
    brief("Write nothing to src/a.js, only read it."),
    brief("Count the runs.", "Write the table to notes/t.md, or inline."),
    brief("Say whether https://example.org/a/b still holds."),
    brief("Find the file that holds the marker.", "The file path."),
  ])
    assert.equal(fileIn(asked), null, JSON.stringify(asked))
})

test("who may write, and who has a tool", () => {
  assert.deepEqual(["analyst", "scout", "lead", "reviewer", "writer", "builder", "archivist"].filter((job) => !writesFiles(job)), ["analyst", "scout", "lead"])
  assert.equal(writesFiles("analyst", { lead: { shell: "full" } }), false)
  assert.match(whoHas("edit"), /Writer.*Builder/)
  assert.match(whoHas("websearch"), /^the Researcher/)
  assert.equal(whoHas("delegate"), "the Lead")
})

test("an answer that says its file was not written; one about the code only when it had tried to write", () => {
  for (const text of ["I could not write the file, so here it is.", "Unable to save the report.", "I couldn't save it to notes/x.md"]) assert.ok(saysUnwritten(text), text)
  for (const text of ["The report was not saved.", "notes/x.md could not be written.", "Writing failed: permission denied.", "No file was written."]) {
    assert.ok(saysUnwritten(text, { tried: true }), text)
    assert.equal(saysUnwritten(text), false, text)
  }
  for (const text of ["The file is written.", "The test failed to start.", "The function cannot write to src/a.js twice.", "It cannot create two sessions at once."]) assert.equal(saysUnwritten(text), false, text)
})
