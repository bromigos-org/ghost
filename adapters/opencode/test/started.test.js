import { test } from "node:test"
import assert from "node:assert/strict"
import { workLines } from "../lib/started.js"

const item = (title, step = "filed", more = {}) => ({ key: title, title, status: { step, label: step, blocked: null, ...more } })
const words = ({ status }) => (status.step === "filed" ? "not picked up yet" : "")
const drawn = (items, open) => workLines(items, { words, open: new Set(open) }).map((line) => (line.kind === "group" ? line.words : line.kind === "more" ? (line.open ? "less" : `+ ${line.count} more`) : line.kind === "title" ? `- ${line.item.title}` : `[${line.item.title}]`))
const six = ["a", "b", "c", "d", "e", "f"].map((title) => item(title))

test("up to three things each have their bar; more that say the same share one heading, newest first", () => {
  assert.deepEqual(drawn(six.slice(0, 3)), ["[a]", "[b]", "[c]"])
  assert.deepEqual(drawn(six.slice(0, 4)), ["4 filed, not picked up yet", "- d", "- c", "- b", "- a"])
  assert.deepEqual(drawn(six), ["6 filed, not picked up yet", "- f", "- e", "- d", "- c", "+ 2 more"])
  assert.deepEqual(drawn(six, ["filed, not picked up yet"]), ["6 filed, not picked up yet", "- f", "- e", "- d", "- c", "- b", "- a", "less"])
  assert.equal(drawn(six.slice(0, 5)).length, 6, "never '+ 1 more'")
})

test("what moves or needs somebody keeps its own bar, however many there are, and stands first", () => {
  const moving = ["started", "writing", "pr", "review", "ci", "line", "merged", "pinned"].map((step) => item(step, step))
  const stuck = item("stuck", "filed", { blocked: "Waits for a person" })
  assert.deepEqual(drawn([...six, ...moving, stuck]).slice(0, 10), [...moving.map(({ title }) => `[${title}]`), "[stuck]", "6 filed, not picked up yet"])
  assert.deepEqual(drawn([item("x", "live"), item("y", "live"), item("z", "live"), item("a")]), ["[a]", "3 live", "- z", "- y", "- x"])
})
