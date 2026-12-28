// The /fleet view's picture: rooms, piles, what moved since the last look, and the same facts in words.
import assert from "node:assert/strict"
import { test } from "node:test"
import { fleetView, lines, mazeScreen, movedSince, nextHit, nextPart, parkedOf, pilesOf, placesOf, STOPS, tellOf, todaysFleet, wayOf } from "../src/index.js"

const view = {
  stages: [["queued", 91, "blocked"], ["working", 25, "healthy"], ["review", 120, "blocked"], ["merge", 7, "healthy"], ["live", 37, "healthy"]].map(([key, count, health]) => ({ key, count, health })),
  held: [
    { section: "others", mover: "vector", waits_for: "VECTOR is sorting this out", count: 90 },
    { section: "others", mover: "vector", waits_for: "Waits for ACME-540 to be done", count: 11 },
    { section: "others", mover: "builder", waits_for: "A builder takes it: work on the engine or the lab", count: 96 },
    { section: "now", mover: "ghost", waits_for: "A ghost is on it", count: 25 },
  ],
}
const cards = (n, more) => Array.from({ length: n }, (_, i) => ({ title: `Piece ${i}`, state: "Writing", mover: "ghost", ghost: "builder", route: `/c/acme/s/ses_${more.at ?? 0}${i}`, ...more }))
const ticketsOf = (now) => ({ groups: [
  { key: "now", cards: now, total: now.length },
  { key: "waiting", total: 199, movers: [
    { mover: "founder", who: "you", total: 2, cards: [{ state: "A question waits for your answer" }, { state: "A question waits for your answer" }] },
    { mover: "vector", who: "VECTOR", total: 101, cards: [] }, { mover: "builder", who: "a builder", total: 96, cards: [] }, { mover: "doctor", who: "the shift doctor", total: 0, cards: [] },
  ] },
  { key: "not_yet", total: 37, cards: [] },
] })
const busy = ticketsOf([...cards(25, { at: 1 }), ...cards(20, { at: 2, state: "Reviewing", mover: "reviewer" })])
const who = (ghost, short) => (short ? "Max" : "Builder · Max")
const text = (drawn) => drawn.rows.map((row) => row.map((part) => part.text).join(""))
const draw = (more = {}, tickets = busy, work = []) => {
  const fleet = fleetView({ view, tickets, work, most: Infinity })
  return { fleet, ...mazeScreen({ width: 120, height: 36, fleet, piles: pilesOf({ view, tickets }), parked: parkedOf(tickets), who, name: "Acme", ...more }) }
}
const blocked = { key: "card:ACME-1", kind: "builder", title: "Say why a run stopped", status: { step: "ci", blocked: "CI failed: contract" }, open: { route: "/c/acme/s/ses_9" } }

test("what waits, by whom it waits for: the store's counts, most first, with the reasons and without ticket keys", () => {
  const piles = pilesOf({ view, tickets: busy })
  assert.deepEqual(piles.map((one) => [one.who, one.count]), [["VECTOR", 101], ["a builder", 96], ["you", 2]])
  assert.deepEqual(piles[0].reasons, [{ words: "VECTOR is sorting this out", count: 90 }, { words: "Waits for another ticket to be done", count: 11 }])
  assert.deepEqual(piles[2].reasons, [{ words: "A question waits for your answer", count: 2 }])
  assert.deepEqual(pilesOf({}), [])
  assert.equal(parkedOf(null), null)
})

test("every line is as wide as the screen, at every size, busy, empty and without an answer", () => {
  for (const [width, height] of [[48, 16], [80, 24], [80, 30], [119, 36], [120, 35], [120, 36], [160, 50], [189, 40], [190, 50], [260, 70]]) {
    for (const tickets of [busy, ticketsOf([]), ticketsOf(cards(400, { at: 3 }))]) {
      for (const pictures of [true, false]) {
        const drawn = draw({ width, height, pictures, look: "21:31" }, tickets, [blocked])
        assert.equal(drawn.rows.length, height)
        for (const line of text(drawn)) assert.equal([...line].length, width, `${width}x${height}`)
        for (const hit of drawn.hits) assert.ok(hit.x >= 0 && hit.y >= 0 && hit.x + hit.w <= width && hit.y + hit.h <= height, `${hit.key} at ${width}x${height}`)
      }
    }
    const none = mazeScreen({ width, height, fleet: fleetView(), empty: "No company in this folder" })
    assert.match(text(none).join("\n"), /No company in this folder/)
    assert.doesNotMatch(text(none).join("\n"), /\b0\b/)
  }
})

test("a busy evening: every ghost listed stands in its room, all of one size, and none anywhere else", () => {
  const drawn = draw()
  const all = text(drawn).join("\n")
  assert.equal(drawn.size, "middle")
  assert.equal(all.match(/▟>_▙/g).length, 25)
  assert.equal(all.match(/▟--▙/g).length, 20)
  for (const words of ["TICKET  91", "WRITING  25", "REVIEW  120", "PULL REQUEST  ?", "CHECKS  ?", "MERGE LINE  7", "LIVE TODAY  37", "101  VECTOR", "96  a builder", "37  parked"]) assert.ok(all.includes(words), words)
  assert.doesNotMatch(all, /more/)
})

test("few ghosts are large, with their names; too many for the smallest size are counted", () => {
  const few = draw({}, ticketsOf(cards(5, { at: 1 })))
  assert.equal(few.size, "large")
  assert.equal(text(few).join("\n").match(/Max/g).length, 5)
  const many = draw({}, ticketsOf(cards(400, { at: 1 })))
  assert.equal(many.size, "small")
  const all = text(many).join("\n")
  const shown = all.match(/▐>_▌ /g).length - 1 // the mark in the heading
  assert.equal(shown + Number(/\+(\d+) more/.exec(all)[1]), 400)
})

test("a blocked ghost turns its room red and says why; it comes before the others", () => {
  const drawn = draw({}, busy, [{ ...blocked, key: "card:ACME-2", title: "Another", status: { step: "ci" }, open: { route: "/c/acme/s/ses_8" } }, blocked])
  const all = text(drawn).join("\n")
  assert.ok(all.indexOf("▟!!▙") > 0 && all.indexOf("▟!!▙") < all.indexOf("*▟>_▙"))
  assert.match(all, /▲ Max: CI failed:/)
  assert.ok(drawn.rows.some((row) => row.some((part) => part.tone === "red" && /╭─/.test(part.text))))
  assert.ok(!draw().rows.some((row) => row.some((part) => part.tone === "red" && /╭─/.test(part.text))))
})

test("what stands in another room than at the last look, by its session; the one way there", () => {
  const before = fleetView({ view, tickets: ticketsOf([...cards(1, { at: 1, state: "Starting" }), ...cards(1, { at: 2, route: null })]) })
  const places = placesOf(before)
  assert.deepEqual(places, { "/c/acme/s/ses_10": "ticket" })
  // The same session, now this session's own work.
  const now = fleetView({ view, work: [{ ...blocked, open: { route: "/c/acme/s/ses_10" } }] })
  const moves = movedSince(places, now)
  assert.deepEqual(moves.map((one) => [one.ghost.key, one.from, one.to]), [["card:ACME-1", "ticket", "ci"]])
  assert.deepEqual(movedSince(null, now), [])
  assert.deepEqual(movedSince({ "/c/acme/s/ses_10": "elsewhere" }, now), [])
  assert.deepEqual(wayOf("ticket", "ci"), ["ticket", "writing", "pr", "review", "ci"])
  assert.deepEqual(wayOf("review", "writing"), ["review", "pr", "writing"])
  const drawn = mazeScreen({ width: 120, height: 36, fleet: now, moves, look: "21:31", who })
  assert.match(text(drawn).join("\n"), /MOVED SINCE 21:31[^]*\* Max +ticket → checks/)
  // On its way it is drawn in the room it passes, once, and the rooms keep their size.
  const walking = mazeScreen({ width: 120, height: 36, fleet: now, moves, look: "21:31", who, at: { "card:ACME-1": "writing" } })
  assert.equal(walking.hits.filter((one) => one.key === "ghost:card:ACME-1" && one.x > 37).length, 1)
  assert.deepEqual(walking.hits.filter((one) => /^room:/.test(one.key)), drawn.hits.filter((one) => /^room:/.test(one.key)))
})

test("live today holds only what went live today", () => {
  const now = Date.parse("2027-01-05T20:00:00")
  const item = (key, live) => ({ key, title: key, status: { step: "live" }, times: { live }, open: null })
  const fleet = todaysFleet(fleetView({ work: [item("today", now - 3_600_000), item("before", now - 48 * 3_600_000), item("unknown", null)] }), now)
  assert.deepEqual(fleet.ghosts.map((one) => one.key), ["today"])
})

test("everything that can be picked says what it is", () => {
  const drawn = draw({ width: 200, height: 50 }, busy, [blocked])
  const about = { fleet: drawn.fleet, piles: pilesOf({ view, tickets: busy }), parked: 37, who }
  for (const { key } of drawn.hits) {
    const told = tellOf(key, about)
    assert.ok(told?.title && told.text, key)
  }
  assert.match(tellOf("pile:vector", about).title, /101 open tickets wait for VECTOR/)
  assert.match(tellOf("pile:vector", about).text, /90: VECTOR is sorting this out · 11: Waits for another ticket/)
  assert.match(tellOf("room:review", about).title, /Review · 120 · more than goes live in a day/)
  assert.match(tellOf("room:ci", about).title, /Checks · \?/)
  assert.deepEqual([tellOf("ghost:card:ACME-1", about).blocked, tellOf("ghost:card:ACME-1", about).text], [true, "CI failed: contract"])
  assert.equal(tellOf("ghost:gone", about), null)
})

test("the arrows reach every ghost, room and pile; Tab goes round the parts", () => {
  for (const pictures of [true, false]) {
    const { hits } = draw({ pictures }, busy, [blocked])
    const seen = new Set(["room:ticket"])
    for (const key of seen) for (const way of ["up", "down", "left", "right"]) seen.add(nextHit(hits, key, way)) // grows while it is read
    assert.deepEqual([...new Set(hits.map((one) => one.key))].filter((key) => !seen.has(key)), [], `pictures ${pictures}`)
    const parts = ["pile:vector", ...STOPS.map((stop) => `room:${stop.key}`)]
    let key = null
    for (const part of [...parts, parts[0]]) assert.equal(key = nextPart(hits, key), part)
    assert.equal(nextPart(hits, "pile:vector", -1), "room:live")
  }
})

test("words are cut to their room; a title's emoji doesn't push the line", () => {
  assert.deepEqual(lines("A builder takes it: work on the engine or the lab", 20, 2), ["A builder takes it:", "work on the engine…"])
  const drawn = draw({}, ticketsOf(cards(2, { at: 1, title: "🚀 界 Launch it" })))
  assert.doesNotMatch(text(drawn).join(""), /🚀|界/)
})
