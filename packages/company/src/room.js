// Whether a plan has room for more work now, from the store's list of your subscriptions (GET /v1/plans, view.js
// writerOfPlan). The same pace the sidebar shows: a plan used more than ten points past an even pace through its week
// or month has none to spare, nor has one that is out or resting. Of several accounts of one plan, one with room is
// enough. No account, no company, no reading or an old one: not known, and nothing is held back for it.

import { writerOfPlan } from "./view.js"
import { get, placeOf, readConfig, readToken, userConfigFile } from "./index.js"

const FAMILY = { chatgpt: "gpt", claude: "claude", copilot: "copilot", "github-copilot": "copilot" }
const EVERY_MS = 5 * 60_000
const WAIT_MS = 3_000

// Why the plan takes no more, in words, or null when it has room or nothing is known.
export function noRoom(plans, plan, now) {
  const read = (plans ?? []).filter((one) => one.family === FAMILY[plan]).map((one) => writerOfPlan(one, now)).filter((one) => !one.stale && one.health !== "unknown")
  if (!read.length || read.some((one) => one.health === "healthy")) return null
  const ahead = read.find((one) => one.health === "slow")
  return ahead ? `ahead of its pace: ${ahead.used}% used, ${ahead.pace}% of its ${ahead.window} gone` : "used up for now"
}

// `look(folder)`: the reading for that folder's company, at most five minutes old, waited for three seconds at most.
// `why(folder, plan)`: noRoom from the last one.
export function createPlanRoom({ env = process.env, configFile = userConfigFile(env), fetchImpl = fetch, token = readToken, now = Date.now } = {}) {
  const readings = new Map() // store and company -> { at, plans, reading }
  const entryOf = (folder) => {
    const place = placeOf({ config: readConfig(configFile), folder, env })
    if (!place) return null
    const key = `${place.store} ${place.company}`
    if (!readings.has(key)) readings.set(key, { ...place, at: -Infinity, plans: null, reading: null })
    return readings.get(key)
  }
  async function read(entry) {
    try {
      const got = await token({ configFile, env, now: now() })
      const said = got.token ? await get({ store: entry.store, token: got.token, route: `/v1/plans?companies=${encodeURIComponent(entry.company)}`, fetchImpl }) : null
      entry.plans = Array.isArray(said?.plans) ? said.plans : null
    } catch {
      entry.plans = null
    }
    entry.at = now()
    entry.reading = null
  }
  return {
    async look(folder) {
      const entry = entryOf(folder)
      if (!entry || now() - entry.at < EVERY_MS) return
      entry.reading ??= read(entry)
      let timer = null
      await Promise.race([entry.reading, new Promise((done) => (timer = setTimeout(done, WAIT_MS)))])
      clearTimeout(timer)
    },
    why: (folder, plan) => noRoom(entryOf(folder)?.plans, plan, now()),
  }
}
