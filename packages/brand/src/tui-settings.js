// The TUI settings ghost hands OpenCode, so a new session opens on ghost's start screen from the first frame rather
// than on OpenCode's own home screen until ghost's TUI plugin loads (about two seconds on OpenCode 2.4.5).
//
// OpenCode 2.4.5 reads OPENCODE_CLI_CONFIG_CONTENT over its TUI settings file (cli.json): object into object, and a
// list in the variable in place of the file's. Its `plugins` list is loaded in the TUI's first pass, and an entry
// "-<id>" switches a built-in plugin off (packages/brand/test/tui-settings.test.js has where this was read). ghost
// adds two entries to the list you already have: its own TUI plugin (adapters/opencode, the plugin OpenCode also
// loads later from ghost's server settings, which it takes once), and "-opencode.home.footer", the footer that puts
// OpenCode's version in the corner (ghost's own footer takes its place).
//
// Nothing is handed over when your settings can't be read whole as JSON (OpenCode also reads comments and trailing
// commas): a list ghost could not read would take the place of yours. OpenCode then draws its own home screen until
// ghost's plugin loads, as before. Your cli.json itself is never changed.
import fs from "node:fs"

export const HOME_FOOTER = "opencode.home.footer"

const object = (value) => typeof value === "object" && value !== null && !Array.isArray(value)
const NONE = Symbol("none")
function parsed(text) {
  if (text === undefined || text === null || text === "") return NONE
  try {
    const value = JSON.parse(text)
    return object(value) ? value : null
  } catch {
    return null
  }
}
const named = (entry) => (typeof entry === "string" ? entry : object(entry) && typeof entry.package === "string" ? entry.package : null)

// The value for OPENCODE_CLI_CONFIG_CONTENT, or null to leave it as it is. `file` is OpenCode's cli.json, `content`
// the variable as ghost was started with it, `adapter` the folder of ghost's OpenCode plugin.
export function tuiSettings({ file, content, adapter }) {
  const yours = parsed(content)
  if (yours === null) return null
  const mine = yours === NONE ? {} : yours
  let plugins = mine.plugins
  if (plugins === undefined) {
    let text
    try {
      text = fs.readFileSync(file, "utf8")
    } catch (error) {
      if (error?.code !== "ENOENT") return null
    }
    const saved = parsed(text)
    if (saved === null) return null
    plugins = saved === NONE ? [] : (saved.plugins ?? [])
  }
  if (!Array.isArray(plugins)) return null
  const names = plugins.map(named)
  const footer = names.some((name) => name === HOME_FOOTER || name === `-${HOME_FOOTER}`)
  return JSON.stringify({ ...mine, plugins: [...plugins, ...(footer ? [] : [`-${HOME_FOOTER}`]), ...(names.includes(adapter) ? [] : [adapter])] })
}
