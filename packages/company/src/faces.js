// The lab's fleet as three ghosts: running, waiting for a machine, and free. From one report of the company's engine (the
// statistics' `fleet`: what its last planning round counted, `as_of`), so the three numbers are of one moment. An old
// report, or none, is unknown: never free, never a zero. Pure, no clock of its own.
//
//   running  runs that have started (work, reviews and scheduled jobs), each once
//   waiting  runs handed out that no machine has started yet, by kind of machine
//   free     places for work that nobody holds: the most there may be less those in use
export const REPORT_MS = 60 * 60_000 // the engine reports several times an hour; after an hour its numbers say nothing about now

const whole = (value) => (Number.isInteger(value) && value >= 0 ? value : null)
// The report's runner sets as a person reads them.
const machine = ({ set, label }) => (set === "public" ? "a GitHub machine" : /spark/.test(label ?? "") ? "a model machine" : set === "amd64" || /amd64/.test(label ?? "") ? "an Intel/AMD machine" : "a machine")
const sum = (rows, key) => (rows.length && rows.every((row) => whole(row[key]) !== null) ? rows.reduce((n, row) => n + row[key], 0) : null)

// { at, known, running, waiting, free, places, for: [{ words, count }], shells } or null when the store has no such report
// at all. `for`: what the waiting ones wait for, most first. `shells`: jobs of running ghosts that wait for a machine of
// their own right now, when the store reads the lab's pools.
export function facesOf({ stats, company = null, now }) {
  const fleet = stats?.fleet
  const mine = fleet?.state === "ok" ? fleet.by_company?.find((row) => row?.company === company) : null
  const at = Date.parse(mine?.as_of ?? "")
  if (!Number.isFinite(at)) return null
  if (now - at > REPORT_MS) return { at, known: false, running: null, waiting: null, free: null, places: null, for: [], shells: null }
  const rows = Array.isArray(mine.runners) ? mine.runners : []
  const [used, places] = [whole(mine.slots?.in_use), whole(mine.slots?.capacity)]
  const waits = new Map()
  for (const row of rows) if (whole(row.queued)) waits.set(machine(row), (waits.get(machine(row)) ?? 0) + row.queued)
  const pools = mine.pools?.state === "ok" && Array.isArray(mine.pools.pools) ? mine.pools.pools.filter((pool) => /shell/.test(pool?.pool ?? "")) : []
  return { at, known: true, running: sum(rows, "running"), waiting: sum(rows, "queued"), free: used === null || places === null ? null : Math.max(0, places - used), places, for: [...waits].map(([words, count]) => ({ words, count })).sort((a, b) => b.count - a.count), shells: sum(pools, "waiting") }
}

// The three faces, 9 by 8 dots each, drawn as 4 lines of half blocks. `blank`: a report too old to say.
const BODY = ["..#####..", ".#######.", "#########", "#########", "#########", "#########", "#########", "#..###..#"]
const EYES = { running: ["3,3", "3,4", "6,3", "6,4"], waiting: ["2,3", "3,4", "5,4", "6,3"], free: ["1,4", "2,4", "5,4", "6,4"], blank: [] }
export function faceLines(kind) {
  const eyes = new Set(EYES[kind])
  const dot = (x, y) => BODY[y][x] === "#" && !eyes.has(`${x},${y}`)
  return [0, 2, 4, 6].map((y) => Array.from({ length: 9 }, (_, x) => [" ", "▄", "▀", "█"][(dot(x, y) ? 2 : 0) + (dot(x, y + 1) ? 1 : 0)]).join(""))
}
