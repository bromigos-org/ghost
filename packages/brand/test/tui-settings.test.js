// The TUI settings ghost hands OpenCode (packages/brand/src/tui-settings.js), so its start screen is there from the
// first frame. What OpenCode 2.4.5 does with them, read from the @opencode/cli-linux-x64 2.4.5 binary on 2026-12-23
// and seen on its screen in a terminal:
//   - it reads OPENCODE_CLI_CONFIG_CONTENT over its cli.json, object into object, a list (or anything else) in the
//     variable taking the place of the file's (its `be`/`Se` merge);
//   - the TUI plugins it loads in its first pass are that settings' `plugins` list (`plugin`, singular, is not read);
//     ghost's TUI plugin otherwise loads only once the server's settings are in, about two seconds later;
//   - an entry "-<id>" switches a built-in plugin off: "-opencode.home.footer" is the home screen's footer with
//     OpenCode's version on its right.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { HOME_FOOTER, tuiSettings } from "../src/tui-settings.js"
import { tempDir } from "../../../test/temp.js"

const ADAPTER = "/opt/ghost/adapters/opencode"
const cliFile = (content) => {
  const file = path.join(tempDir("ghost-tui-"), "cli.json")
  if (content !== undefined) fs.writeFileSync(file, content)
  return file
}

test("with no settings of yours: ghost's plugin and OpenCode's footer off", () => {
  const content = tuiSettings({ file: cliFile(), content: undefined, adapter: ADAPTER })
  assert.deepEqual(JSON.parse(content), { plugins: [`-${HOME_FOOTER}`, ADAPTER] })
  assert.equal(HOME_FOOTER, "opencode.home.footer")
})

test("the plugins you list in cli.json stay, in their order, ahead of ghost's; nothing else of the file is copied", () => {
  const file = cliFile(JSON.stringify({ theme: { name: "nord" }, plugins: ["my-plugin", { package: "./local", options: { a: 1 } }] }))
  assert.deepEqual(JSON.parse(tuiSettings({ file, content: undefined, adapter: ADAPTER })), {
    plugins: ["my-plugin", { package: "./local", options: { a: 1 } }, `-${HOME_FOOTER}`, ADAPTER],
  })
})

test("your own OPENCODE_CLI_CONFIG_CONTENT is kept whole, and its plugins win over the file's, as in OpenCode", () => {
  const file = cliFile(JSON.stringify({ plugins: ["from-file"] }))
  const mine = JSON.stringify({ mouse: false, plugins: ["from-env"] })
  assert.deepEqual(JSON.parse(tuiSettings({ file, content: mine, adapter: ADAPTER })), { mouse: false, plugins: ["from-env", `-${HOME_FOOTER}`, ADAPTER] })
  const noPlugins = JSON.stringify({ mouse: false })
  assert.deepEqual(JSON.parse(tuiSettings({ file, content: noPlugins, adapter: ADAPTER })), { mouse: false, plugins: ["from-file", `-${HOME_FOOTER}`, ADAPTER] })
})

test("ghost's entries are not added twice, and a footer you switched back on stays on", () => {
  const file = cliFile(JSON.stringify({ plugins: [ADAPTER, `-${HOME_FOOTER}`] }))
  assert.deepEqual(JSON.parse(tuiSettings({ file, content: undefined, adapter: ADAPTER })).plugins, [ADAPTER, `-${HOME_FOOTER}`])
  const on = cliFile(JSON.stringify({ plugins: [HOME_FOOTER] }))
  assert.deepEqual(JSON.parse(tuiSettings({ file: on, content: undefined, adapter: ADAPTER })).plugins, [HOME_FOOTER, ADAPTER])
  const asPackage = cliFile(JSON.stringify({ plugins: [{ package: ADAPTER }] }))
  assert.deepEqual(JSON.parse(tuiSettings({ file: asPackage, content: undefined, adapter: ADAPTER })).plugins, [{ package: ADAPTER }, `-${HOME_FOOTER}`])
})

test("settings ghost can't read whole are left as they are: nothing is handed over", () => {
  // OpenCode reads comments and trailing commas in both; ghost reads plain JSON only, and would lose your plugins.
  assert.equal(tuiSettings({ file: cliFile('{ // mine\n "plugins": ["a"], }'), content: undefined, adapter: ADAPTER }), null)
  assert.equal(tuiSettings({ file: cliFile(), content: "{ plugins: [] }", adapter: ADAPTER }), null)
  assert.equal(tuiSettings({ file: cliFile('["not", "an object"]'), content: undefined, adapter: ADAPTER }), null)
  assert.equal(tuiSettings({ file: cliFile(), content: JSON.stringify({ plugins: "not a list" }), adapter: ADAPTER }), null)
  // A folder where the file should be.
  const dir = path.join(tempDir("ghost-tui-"), "cli.json")
  fs.mkdirSync(dir)
  assert.equal(tuiSettings({ file: dir, content: undefined, adapter: ADAPTER }), null)
})

test("an empty OPENCODE_CLI_CONFIG_CONTENT is none, as OpenCode takes it", () => {
  assert.deepEqual(JSON.parse(tuiSettings({ file: cliFile(), content: "", adapter: ADAPTER })), { plugins: [`-${HOME_FOOTER}`, ADAPTER] })
})
