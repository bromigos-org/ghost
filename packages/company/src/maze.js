// The /fleet view's picture: the fleet as a maze of seven rooms, one for each step from ticket to live, with what waits
// for somebody piled up outside it, on the left. Pure: it makes the screen's cells and says what lies where; tui.jsx puts
// them on the terminal. Nothing in it is made up: a ghost stands in the room its work has reached and nowhere between two
// rooms, a pile is the store's own count, and what the store does not say is "?".
import { STOPS } from "./fleet.js"
import { plainWords } from "./view.js"

export const PICTURE = { width: 120, height: 36 } // the least room the picture needs; under it, and with pictures off, words
const WIDE = 190 // from here on, a list of the work beside the maze
const LEFT = 36

const NAMES = { ticket: "TICKET", writing: "WRITING", pr: "PULL REQUEST", review: "REVIEW", ci: "CHECKS", line: "MERGE LINE", live: "LIVE TODAY" }
export const roomName = (key) => NAMES[key].toLowerCase()
// Counted by the store; for the others only the ghosts that are listed are known.
const COUNTED = new Set(["ticket", "writing", "review", "line", "live"])
const MEANS = {
  ticket: "tickets in the queue for a free ghost",
  writing: "tickets a ghost works on, whatever its step",
  pr: "the store gives no total here",
  review: "changes that wait for a review",
  ci: "the store gives no total here",
  line: "changes waiting to be tested together and merged",
  live: "changes that went live today",
}
const OPENS = { ticket: "lists the tickets", writing: "lists the tickets", pr: "says why it waits", review: "says why it waits", ci: "says why it waits", line: "says why it waits", live: "shows what went live" }
const number = (n) => (n === null || n === undefined ? "?" : n.toLocaleString("en-US"))
const many = (n, one) => `${number(n)} ${n === 1 ? one : `${one}s`}`
const untitled = "a ticket without a title"

// What waits for somebody before it can go on, most first: [{ key, mover, who, count, reasons: [{ words, count }] }].
// No step is known for these, so they stand in no room.
export function pilesOf({ view = null, tickets = null } = {}) {
  const group = tickets?.groups?.find((one) => one.key === "waiting")
  return (group?.movers ?? [])
    .filter((one) => one.total > 0)
    .map((one) => {
      const said = new Map()
      const add = (text, n) => {
        const words = plainWords(text)
        if (words) said.set(words, (said.get(words) ?? 0) + n)
      }
      for (const row of view?.held ?? []) if (row.section === "others" && row.mover === one.mover) add(row.waits_for, row.count)
      if (!said.size) for (const card of one.cards) add(card.waitsFor ?? card.state, 1)
      const reasons = [...said].map(([words, count]) => ({ words, count })).sort((a, b) => b.count - a.count)
      return { key: `pile:${one.mover}`, mover: one.mover, who: one.who, count: one.total, reasons }
    })
    .sort((a, b) => b.count - a.count)
}
// The parked ones: they wait for other work or a date, for nobody.
export const parkedOf = (tickets) => tickets?.groups?.find((one) => one.key === "not_yet")?.total ?? null

// Where everything stands now, to compare with at the next look. A card with neither session nor page has no lasting key.
// By its work session where it has one: what is one session's own item is a company card in another.
const placeKey = (ghost) => ghost.route ?? (/^now:/.test(ghost.key) ? null : ghost.key)
export const placesOf = (fleet) => Object.fromEntries((fleet?.ghosts ?? []).filter(placeKey).map((one) => [placeKey(one), one.stop]))
// What stands in another room than at the last look: [{ ghost, from, to }].
export const movedSince = (places, fleet) =>
  (fleet?.ghosts ?? []).map((ghost) => ({ ghost, from: places?.[placeKey(ghost)], to: ghost.stop })).filter(({ from, to }) => NAMES[from] && from !== to)
// The room Live today holds what went live today: an own item that did so on another day, or at a time nobody recorded, is done and gone.
export function todaysFleet(fleet, now = Date.now()) {
  const day = (at) => new Date(at).toDateString()
  return { ...fleet, ghosts: fleet.ghosts.filter((one) => one.stop !== "live" || (one.liveAt && day(one.liveAt) === day(now))) }
}
// The rooms a ghost passes on its one way, both ends included, in the maze's own order.
export function wayOf(from, to) {
  const at = (key) => STOPS.findIndex((stop) => stop.key === key)
  const step = Math.sign(at(to) - at(from))
  const way = []
  for (let i = at(from); ; i += step) {
    way.push(STOPS[i].key)
    if (i === at(to) || !step) return way
  }
}

export const eyesOf = (ghost) => (ghost.blocked ? "!!" : ghost.stop === "live" ? "OK" : ghost.waiting ? "--" : ">_")
export const toneOf = (ghost) => (ghost.blocked ? "red" : ghost.waiting ? "amberText" : ghost.mine || ghost.stop === "live" ? "accent" : "ink2")
export const stateOf = (ghost) => (ghost.blocked ? "blocked" : ghost.stop === "live" ? "live" : ghost.waiting ? "waiting" : "working")

// What one thing on the screen is, in words: { title, text, tone, blocked }. `who` names a ghost by its job.
export function tellOf(key, { fleet, piles = [], parked = null, moves = [], who = () => "Ghost" }) {
  const pile = piles.find((one) => one.key === key)
  if (pile) {
    const why = pile.reasons.slice(0, 3).map((one) => (pile.reasons.length > 1 ? `${number(one.count)}: ${one.words}` : one.words)).join(" · ")
    return { tone: "amberText", title: `${number(pile.count)} open ${pile.count === 1 ? "ticket waits" : "tickets wait"} for ${pile.who} · Enter lists them`, text: why || "The store does not say why" }
  }
  if (key === "parked") return { tone: "ink2", title: `${many(parked, "ticket")} parked · Enter lists them`, text: "They wait for other work or a date, and start by themselves then" }
  const room = fleet.stops.find((one) => `room:${one.key}` === key)
  if (room) {
    const here = fleet.ghosts.filter((one) => one.stop === room.key).length
    const counted = COUNTED.has(room.key)
    const name = roomName(room.key)
    const means = counted && room.count === null ? `The store gave no number of ${MEANS[room.key]}` : `${MEANS[room.key].charAt(0).toUpperCase()}${MEANS[room.key].slice(1)}`
    const title = [`${name.charAt(0).toUpperCase()}${name.slice(1)} · ${number(counted ? room.count : null)}`, room.busy && "more than goes live in a day", `Enter ${OPENS[room.key]}`].filter(Boolean).join(" · ")
    return { tone: room.busy ? "amberText" : "ink", title, text: `${means} · ${here ? `${many(here, "ghost")} listed` : "no ghost listed"}` }
  }
  const ghost = fleet.ghosts.find((one) => `ghost:${one.key}` === key)
  if (!ghost) return null
  const move = moves.find((one) => one.ghost.key === ghost.key)
  const at = roomName(ghost.stop)
  const more = ghost.reason && ghost.reason.toLowerCase() !== at && !/^a ghost is on it$/i.test(ghost.reason) ? `: ${ghost.reason}` : ""
  const now = ghost.blocked ? ghost.reason ?? ghost.blocked : `${stateOf(ghost) === "live" ? "live" : `${stateOf(ghost)}, at ${at}`}${more}`
  return {
    tone: toneOf(ghost),
    blocked: Boolean(ghost.blocked),
    title: `${ghost.mine ? "* " : ""}${who(ghost)} · ${ghost.title ?? untitled}`,
    text: [now, move && `was at ${roomName(move.from)} at the last look`].filter(Boolean).join(" · "),
  }
}

// ---- The screen, cell by cell ---------------------------------------------------------------------------------

// Every sign on the screen is one cell wide: a title's wider ones (and those of no width) become "·".
function odd(ch) {
  const n = ch.codePointAt(0)
  const within = [[0, 31], [0x300, 0x36f], [0x1100, 0x115f], [0x200b, 0x200f], [0x2600, 0x27bf], [0x2e80, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe00, 0xfe6f], [0xff00, 0xff60]]
  return n > 0xffff || within.some(([from, to]) => n >= from && n <= to)
}
const cells = (text) => [...String(text)]
const narrow = (text) => cells(text).map((ch) => (odd(ch) ? "·" : ch)).join("")
export function cut(text, room) {
  const all = cells(narrow(text))
  return all.length <= room ? all.join("") : room < 1 ? "" : `${all.slice(0, room - 1).join("").trimEnd()}…`
}
// Words over at most `most` lines of `room` cells; the last one is cut.
export function lines(text, room, most) {
  const out = []
  for (const word of narrow(text).split(/\s+/).filter(Boolean)) {
    const longer = out.length ? `${out.at(-1)} ${word}` : null
    if (longer !== null && (cells(longer).length <= room || out.length === most)) out[out.length - 1] = longer
    else out.push(word)
  }
  return out.map((line) => cut(line, room))
}

function screen(width, height) {
  const grid = Array.from({ length: height }, () => Array.from({ length: width }, () => [" ", "ink", null, false]))
  const hits = []
  const put = (x, y, text, tone = "ink", { bg, bold = false } = {}) => {
    for (const ch of cells(text)) {
      if (y >= 0 && y < height && x >= 0 && x < width) grid[y][x] = [ch, tone, bg === undefined ? grid[y][x][2] : bg, bold]
      x++
    }
    return x
  }
  const fill = (x, y, w, h, bg) => {
    for (let row = y; row < y + h; row++) put(x, row, " ".repeat(Math.max(0, w)), "ink", { bg })
  }
  const hit = (key, x, y, w, h = 1) => hits.push({ key, x, y, w, h })
  const rows = () =>
    grid.map((row) => {
      const parts = []
      for (const [ch, tone, bg, bold] of row) {
        const last = parts.at(-1)
        if (last && last.bg === bg && (ch === " " || (last.bold === bold && last.tone === tone))) last.text += ch
        else parts.push({ text: ch, tone, bg, bold })
      }
      return parts
    })
  return { put, fill, hit, hits, rows }
}

const BITS = " ▏▎▍▌▋▊▉"
function barOf(n, peak, room) {
  const size = peak ? Math.min(room, (n * room) / peak) : 0
  const full = Math.floor(size)
  return "█".repeat(full) + (full === room || !n ? "" : BITS[Math.max(full ? 0 : 1, Math.floor((size - full) * 8))].trim())
}

// The ghosts' three sizes, in cells with the space beside them; one size for the whole maze, the largest that fits.
const SIZES = [{ key: "large", w: 8, h: 4 }, { key: "middle", w: 6, h: 2 }, { key: "small", w: 6, h: 1 }]

function ghostAt(s, x, y, size, ghost, { label, moved, selected }) {
  const tone = toneOf(ghost)
  const eyes = eyesOf(ghost)
  const face = { bg: tone, bold: true }
  const pick = { bold: true }
  if (size === "large") {
    s.put(x + 1, y, "▄██▄", tone)
    s.put(x + 1, y + 1, ` ${eyes} `, "canvas", face)
    s.put(x + 1, y + 2, "█▀▀█", tone)
    const words = cut(`${ghost.mine ? "*" : ""}${label}`, moved ? 6 : 7) + (moved ? "↗" : "")
    s.put(x + Math.max(0, 3 - Math.ceil(cells(words).length / 2)), y + 3, words, tone, { bold: true })
    if (selected) {
      s.put(x, y + 1, "▸", "info", pick)
      s.put(x + 5, y + 1, "◂", "info", pick)
    }
    return
  }
  const [left, right] = size === "middle" ? ["▟", "▙"] : ["▐", "▌"]
  s.put(x, y, selected ? "▸" : ghost.mine ? "*" : " ", selected ? "info" : tone, pick)
  s.put(x + 1, y, left, tone)
  s.put(x + 2, y, eyes, "canvas", face)
  s.put(x + 4, y, right, tone)
  if (moved) s.put(x + 5, y, "↗", "info", pick)
  if (size === "middle") s.put(x + 1, y + 1, "█▀▀█", tone)
}

// The rooms: three rows, on a way that turns at each end. A row's rooms share its width in these parts.
const PLAN = [["ticket", "writing"], ["review", "pr"], ["ci", "line", "live"]]
const SHARE = { ticket: 24, writing: 53, review: 46, pr: 31, ci: 24, line: 29, live: 21 }
const GAP = 3
const sum = (all) => all.reduce((a, b) => a + b, 0)

function roomsFor({ x, y, width, height, ghosts }) {
  const across = PLAN.map((keys) => {
    const room = width - GAP * (keys.length - 1)
    const shares = sum(keys.map((key) => SHARE[key]))
    let left = x
    return keys.map((key, i) => {
      const w = i === keys.length - 1 ? x + width - left : Math.round((SHARE[key] * room) / shares)
      const box = { key, l: left, r: left + w - 1, ghosts: ghosts.filter((one) => one.stop === key) }
      left += w + GAP
      return box
    })
  })
  // Each row has two walls, and between two rows is a line for the door.
  const inner = height - 2 * PLAN.length - (PLAN.length - 1)
  const per = (box, size) => Math.max(1, Math.floor((box.r - box.l - 2) / size.w))
  const need = (row, size) => Math.max(4, ...row.map((box) => Math.ceil(box.ghosts.length / per(box, size)) * size.h))
  const size = SIZES.find((one) => sum(across.map((row) => need(row, one))) <= inner) ?? SIZES.at(-1)
  const heights = across.map((row) => need(row, size))
  // Too many even for the smallest: the tallest rows give up lines, and say how many they leave out.
  while (sum(heights) > inner) heights[heights.indexOf(Math.max(...heights))]--
  for (let i = 0; sum(heights) < inner; i++) heights[i % heights.length]++
  let top = y
  for (const [i, row] of across.entries()) {
    for (const box of row) Object.assign(box, { t: top, b: top + heights[i] + 1, per: per(box, size) })
    top += heights[i] + 3
  }
  return { size, rooms: Object.fromEntries(across.flat().map((box) => [box.key, box])) }
}

function drawRoom(s, box, size, { stop, selected, moved, who }) {
  const { key, l, t, r, b, ghosts, per } = box
  const red = ghosts.find((one) => one.blocked)
  const wall = red ? "red" : "done"
  const across = "─".repeat(r - l - 1)
  s.fill(l, t, r - l + 1, b - t + 1, red ? "redTint" : "side")
  for (let y = t + 1; y < b; y++) {
    s.put(l, y, "│", wall)
    s.put(r, y, "│", wall)
  }
  s.put(l, t, `╭${across}╮`, wall)
  s.put(l, b, `╰${across}╯`, wall)
  const mark = selected === `room:${key}`
  const name = `${mark ? "▸" : " "}${NAMES[key]} `
  const count = ` ${number(COUNTED.has(key) ? stop.count : null)} `
  const end = s.put(s.put(l + 2, t, name, mark ? "info" : "ink", { bg: "s2", bold: true }), t, count, "canvas", { bg: stop.busy ? "amberText" : "ink2", bold: true })
  s.hit(`room:${key}`, l + 2, t, end - l - 2)
  box.sign = end
  const inner = b - t - 1
  const fits = Math.floor(inner / size.h) * per
  const shown = ghosts.length > fits ? ghosts.slice(0, Math.max(0, Math.floor((inner - 1) / size.h) * per)) : ghosts
  const rows = Math.ceil(shown.length / per)
  // A free line between two rows where there is one, so that they read as rows.
  const pitch = rows > 1 && rows * (size.h + 1) - 1 <= inner ? size.h + 1 : size.h
  // The large ones share the room's width; the smaller ones stand in columns, so that they can be counted.
  const wide = r - l - 3
  const inRow = size.key === "large" ? Math.ceil(shown.length / rows) : per
  const place = (i) => {
    if (size.key !== "large") return l + 2 + (i % per) * size.w
    const beside = Math.min(inRow, shown.length - Math.floor(i / inRow) * inRow)
    return l + 2 + Math.floor((((i % inRow) + 0.5) * wide) / beside - (size.w - 2) / 2)
  }
  const first = t + 1 + (size.key === "large" && inner - (rows * (pitch - 1) + 1) >= 1 && rows * size.h + 1 <= inner ? 1 : 0)
  for (const [i, ghost] of shown.entries()) {
    const x = place(i)
    const y = first + Math.floor(i / inRow) * pitch
    ghostAt(s, x, y, size.key, ghost, { label: who(ghost, true), moved: moved.has(ghost.key), selected: selected === `ghost:${ghost.key}` })
    s.hit(`ghost:${ghost.key}`, x, y, size.w - 1, size.h)
  }
  const used = first - t - 1 + rows * pitch - (pitch - size.h)
  if (shown.length < ghosts.length) s.put(l + 3, b - 1, `+${ghosts.length - shown.length} more`, "amberText", { bold: true })
  else if (red && used < inner) {
    const said = lines(`▲ ${who(red, true)}: ${red.reason ?? red.blocked}`, r - l - 5, Math.min(3, inner - used))
    for (const [i, line] of said.entries()) s.put(l + (i ? 4 : 2), b - said.length + i, line, "redText", { bold: true })
  }
}

function drawDoors(s, rooms) {
  for (const [i, stop] of STOPS.slice(0, -1).entries()) {
    const from = rooms[stop.key]
    const to = rooms[STOPS[i + 1].key]
    if (from.b < to.t) {
      // Down, clear of the next room's sign.
      const right = Math.min(from.r, to.r)
      const x = Math.min(Math.max(Math.floor((Math.max(from.l, to.l) + right) / 2), to.sign + 3), right - 3)
      for (let y = from.b; y <= to.t; y++) s.put(x - 2, y, y === from.b ? "╮   ╭" : y === to.t ? "╯   ╰" : "│ ↓ │", "done", { bg: "side" })
      s.put(x, from.b + 1, "↓", "accentText", { bold: true })
    } else {
      const [a, z] = from.l < to.l ? [from, to] : [to, from]
      const y = Math.floor((Math.max(a.t, z.t) + Math.min(a.b, z.b)) / 2)
      const wide = z.l - a.r - 1
      s.put(a.r, y - 1, `╰${"─".repeat(wide)}╯`, "done")
      s.put(a.r, y + 1, `╭${"─".repeat(wide)}╮`, "done")
      s.put(a.r, y, " ".repeat(wide + 2), "ink", { bg: "side" })
      s.put(a.r + 1 + Math.floor(wide / 2), y, a === from ? "→" : "←", "accentText", { bold: true })
    }
  }
}

// "Ines, Lia" where that fits, else how many.
function namesOf(ghosts, who) {
  const names = ghosts.map((one) => who(one, true)).join(", ")
  return ghosts.length === 1 || names.length <= 11 ? names : many(ghosts.length, "ghost")
}

// The moves in words, those that went the same way together: [{ who, way, mine, key }], the person's own first.
export function movesInWords(moves, who) {
  const ways = new Map()
  const short = (key) => (key === "live" ? "live" : key === "pr" ? "PR" : roomName(key))
  for (const move of moves) {
    const way = `${short(move.from)} → ${short(move.to)}`
    ways.set(way, [...(ways.get(way) ?? []), move.ghost])
  }
  return [...ways]
    .map(([way, ghosts]) => ({ way, mine: ghosts.some((one) => one.mine), who: namesOf(ghosts, who), key: `ghost:${ghosts[0].key}` }))
    .sort((a, b) => b.mine - a.mine)
}

function heading(s, { width, name, updated, stale }) {
  s.fill(0, 0, width, 1, "s2")
  s.put(2, 0, "▐>_▌", "accentText")
  s.put(3, 0, ">_", "canvas", { bg: "accentText" })
  s.put(s.put(8, 0, "ghost", "accentText", { bold: true }) + 2, 0, "/fleet", "ink", { bold: true })
  const stamp = updated ? `${stale ? "~ As of" : "Updated"} ${updated}` : ""
  s.put(width - stamp.length - 2, 0, stamp, stale ? "amberText" : "ink2")
  const named = s.put(23, 0, cut(name, width >= PICTURE.width ? 16 : Math.max(0, width - stamp.length - 26)), "ink2")
  if (width < PICTURE.width) return
  let x = named + 3
  for (const [text, tone] of [["* yours", "accentText"], [">_ working", "ink2"], ["-- waiting", "amberText"], ["!! blocked", "red"], ["↗ moved", "info"]]) x = s.put(x, 0, text, tone) + 3
}

function pilesAt(s, { x, y, room, most, piles, parked, selected, words }) {
  const peak = Math.max(1, ...piles.map((one) => one.count))
  if (!piles.length) s.put(x, y, cut(words, room), "ink3")
  // A line for the count and one for the bar; then, as far as there is space, one for each reason, a second one for the longer
  // ones, and a free one between two piles.
  const why = piles.map((pile) => lines(pile.reasons[0]?.words ?? "", room, 2))
  const tall = piles.map(() => 2)
  const gap = piles.map(() => 0)
  let spare = most - 2 * piles.length - (parked ? 1 : 0)
  const give = (to, wants) => piles.forEach((_, i) => {
    if (spare > 0 && wants(i)) spare--, to[i]++
  })
  give(tall, (i) => why[i].length > 0)
  give(tall, (i) => why[i].length > 1)
  give(gap, () => true)
  let at = piles.length ? y : y + 1
  for (const [i, pile] of piles.entries()) {
    if (at + 2 > y + most) {
      s.put(x, at - 1, `+${piles.length - i} more`, "ink3")
      break
    }
    const mark = selected === pile.key
    s.put(x, at, number(pile.count).padStart(4), "amberText", { bold: true })
    s.put(x + 6, at, cut(pile.who, room - 6), mark ? "info" : "ink", { bold: true })
    if (mark) s.put(x - 1, at, "▸", "info", { bold: true })
    s.put(x, at + 1, "·".repeat(room), "s3")
    s.put(x, at + 1, barOf(pile.count, peak, room), "amberText")
    const said = tall[i] === 3 ? [cut(pile.reasons[0].words, room)] : why[i].slice(0, tall[i] - 2)
    for (const [n, line] of said.entries()) s.put(x, at + 2 + n, line, "ink2")
    s.hit(pile.key, x - 1, at, room + 1, tall[i])
    at += tall[i] + gap[i]
  }
  if (parked && at < y + most) {
    const mark = selected === "parked"
    s.put(x - 1, at, mark ? "▸" : " ", "info", { bold: true })
    s.put(x, at, cut(`${number(parked).padStart(4)}  parked: other work, a date`, room), mark ? "info" : "ink3")
    s.hit("parked", x - 1, at++, room + 1)
  }
  return at
}

function movesAt(s, { x, y, room, most, moves, look, who }) {
  if (most < 2 || !look) return y
  s.put(x, y++, cut(`MOVED SINCE ${look}`, room), "info", { bold: true })
  const all = movesInWords(moves, who)
  if (!all.length) {
    s.put(x, y, "Nothing in another room", "ink3")
    return y + 1
  }
  const shown = all.length > most - 1 ? all.slice(0, most - 2) : all
  for (const move of shown) {
    s.put(x, y, cut(`${move.mine ? "* " : ""}${move.who}`, 11), move.mine ? "accentText" : "ink")
    s.put(x + 12, y, cut(move.way, room - 12), "ink2")
    s.hit(move.key, x, y++, room)
  }
  if (shown.length < all.length) s.put(x, y++, `and ${many(all.length - shown.length, "other way")}`, "ink3")
  return y
}

const mineFirst = (ghosts) => ghosts.filter((one) => one.mine).sort((a, b) => Boolean(b.blocked) - Boolean(a.blocked))

function mineAt(s, { x, y, room, most, ghosts, selected }) {
  const mine = mineFirst(ghosts)
  if (most < 2 || !mine.length) return y
  s.put(x, y++, "* YOURS", "accentText", { bold: true })
  const shown = mine.length > most - 1 ? mine.slice(0, most - 2) : mine
  for (const ghost of shown) {
    const mark = selected === `ghost:${ghost.key}`
    if (mark) s.put(x - 1, y, "▸", "info", { bold: true })
    s.put(x, y, cut(ghost.title ?? untitled, room), ghost.blocked ? "red" : "ink2")
    s.hit(`ghost:${ghost.key}`, x - 1, y++, room + 1)
  }
  if (shown.length < mine.length) s.put(x, y++, `+${mine.length - shown.length} more`, "ink3")
  return y
}

function tellAt(s, { x, y, w, told }) {
  s.fill(x, y, w, 4, told?.blocked ? "redTint" : "s2")
  if (!told) return
  if (told.blocked) for (let i = 0; i < 4; i++) s.put(x, y + i, "▌", "red")
  let at = x + 2
  if (told.blocked) at = s.put(at, y + 1, " ! BLOCKED ", "canvas", { bg: "red", bold: true }) + 2
  s.put(at, y + 1, cut(told.title, x + w - at - 1), told.blocked ? "ink" : told.tone, { bold: true })
  s.put(x + 2, y + 2, cut(told.text, w - 4), told.blocked ? "redText" : "ink2")
}

function listAt(s, { x, y, w, most, ghosts, moves, selected, who }) {
  s.fill(x, y, w, most, "side")
  const end = y + most
  for (const own of [mineFirst(ghosts), ghosts.filter((one) => !one.mine)]) {
    if (!own.length || y + 4 > end) continue
    s.put(x + 1, y, own[0].mine ? " YOURS " : " COMPANY ", "canvas", { bg: own[0].mine ? "accentText" : "ink2", bold: true })
    s.put(x + 13, y, "Helper      Work / step", "ink3")
    y += 2
    for (const [i, ghost] of own.entries()) {
      // The last lines say how many are left out.
      if (y + (i < own.length - 1 ? 3 : 2) > end) {
        s.put(x + 25, y, `+${own.length - i} more`, "ink3")
        y = end
        break
      }
      const move = moves.find((one) => one.ghost.key === ghost.key)
      if (ghost.blocked) s.fill(x + 1, y, w - 2, 2, "redTint")
      if (selected === `ghost:${ghost.key}`) s.put(x + 1, y, "▸", "info", { bold: true })
      s.put(x + 3, y, stateOf(ghost), toneOf(ghost))
      s.put(x + 13, y, cut(who(ghost, true), 11), "ink", { bold: true })
      s.put(x + 25, y, cut(ghost.title ?? untitled, w - 26), "ink")
      s.put(x + 25, y + 1, cut(move ? `↗ ${roomName(move.from)} → ${roomName(ghost.stop)}` : roomName(ghost.stop), w - 26), move ? "info" : "ink3")
      s.hit(`ghost:${ghost.key}`, x + 1, y, w - 2, 2)
      y += 2
    }
    y++
  }
}

// The picture.
function picture(o) {
  const { width, height, fleet, moves, selected, who, at } = o
  const s = screen(width, height)
  const wide = width >= WIDE
  const right = wide ? width - 72 : width - 1
  const panel = { x: 3, room: LEFT - 4 }
  heading(s, o)
  s.fill(1, 2, LEFT, height - 4, "side")
  s.put(3, 2, "OPEN TICKETS  /  WAITING FOR", "amberText", { bold: true })
  // Moved and Yours stand at the panel's foot; the piles have what is above them.
  const mine = wide ? 0 : fleet.ghosts.filter((one) => one.mine).length
  const movesRoom = o.look ? 1 + Math.min(5, Math.max(1, movesInWords(moves, who).length)) : 0
  const mineRoom = mine ? 1 + Math.min(6, mine) : 0
  const below = movesRoom + (movesRoom && mineRoom ? 1 : 0) + mineRoom
  const bottom = height - 2
  pilesAt(s, { ...o, ...panel, y: 4, most: bottom - 4 - below - (below ? 1 : 0), words: o.empty ?? "Nothing waits for anybody" })
  const y = movesAt(s, { ...o, ...panel, y: bottom - below, most: movesRoom })
  if (mineRoom) mineAt(s, { ...panel, y: y + (movesRoom ? 1 : 0), most: mineRoom, ghosts: fleet.ghosts, selected })
  const x = LEFT + 3
  // The rooms are laid out for where everything stands in the end: nothing changes its size while a ghost is on its way.
  const { size, rooms } = roomsFor({ x, y: 2, width: right - x, height: height - 9, ghosts: fleet.ghosts })
  const there = (one) => at[one.key] ?? one.stop
  for (const room of Object.values(rooms)) {
    room.ghosts = fleet.ghosts.filter((one) => there(one) === room.key).sort((a, b) => Boolean(b.blocked) - Boolean(a.blocked) || Boolean(at[b.key]) - Boolean(at[a.key]))
  }
  const moved = new Set(moves.map((move) => move.ghost.key))
  for (const stop of fleet.stops) drawRoom(s, rooms[stop.key], size, { stop, selected, moved, who })
  drawDoors(s, rooms)
  tellAt(s, { x, y: height - 6, w: right - x, told: o.told })
  if (wide) listAt(s, { x: right + 1, y: 2, w: 70, most: height - 4, ghosts: fleet.ghosts, moves, selected, who })
  s.fill(0, height - 1, width, 1, "s2")
  s.put(2, height - 1, "← ↑ ↓ → pick   Tab next part   Enter open   p words only   s strip   Esc close   ? not reported", "info")
  return { rows: s.rows(), hits: s.hits, size: size.key }
}

// The same facts in words and bars: for a small window, and for people who switch the picture off.
function plain(o) {
  const { width, height, fleet, piles, moves, selected, who } = o
  const s = screen(width, height)
  const room = width - 4
  const end = height - 1
  const roomy = 2 + piles.length + 6 + fleet.stops.length + 3 < end
  heading(s, o)
  let y = roomy ? 2 : 1
  s.put(2, y++, "OPEN TICKETS  /  WAITING FOR", "amberText", { bold: true })
  if (!piles.length) s.put(2, y++, cut(o.empty ?? "Nothing waits for anybody", room), "ink3")
  for (const pile of piles) {
    const mark = selected === pile.key
    if (mark) s.put(1, y, "▸", "info", { bold: true })
    s.put(2, y, number(pile.count).padStart(4), "amberText", { bold: true })
    s.put(8, y, cut(pile.who, 17), mark ? "info" : "ink")
    s.put(26, y, cut(pile.reasons[0]?.words ?? "", width - 28), "ink2")
    s.hit(pile.key, 1, y++, width - 2)
  }
  if (o.parked) {
    const mark = selected === "parked"
    if (mark) s.put(1, y, "▸", "info", { bold: true })
    s.put(2, y, cut(`${number(o.parked).padStart(4)}  parked: wait for other work or a date`, room), mark ? "info" : "ink3")
    s.hit("parked", 1, y++, width - 2)
  }
  if (roomy) y++
  tellAt(s, { x: 1, y, w: width - 2, told: o.told })
  y += roomy ? 5 : 4
  const bars = width >= 70 ? 18 : 0
  const names = 21 + (bars ? bars + 3 : 0)
  const peak = Math.max(1, ...fleet.stops.map((stop) => (COUNTED.has(stop.key) ? stop.count ?? 0 : 0)))
  for (const stop of fleet.stops) {
    if (y >= end) break
    const key = `room:${stop.key}`
    const count = COUNTED.has(stop.key) ? stop.count : null
    const busy = stop.busy
    const mark = selected === key
    if (mark) s.put(1, y, "▸", "info", { bold: true })
    s.put(2, y, roomName(stop.key), mark ? "info" : "ink")
    s.put(14, y, number(count).padStart(5), busy ? "amberText" : "ink", { bold: true })
    if (bars && count !== null) {
      s.put(21, y, "·".repeat(bars), "s3")
      s.put(21, y, barOf(count, peak, bars), busy ? "amberText" : "done")
    }
    s.hit(key, 1, y, names - 3)
    let x = names
    const here = fleet.ghosts.filter((one) => one.stop === stop.key)
    for (const [i, ghost] of here.entries()) {
      const words = `${ghost.mine ? "*" : ""}${who(ghost, true)}${ghost.blocked ? "!!" : ghost.waiting ? "--" : ""}`
      const more = `+${here.length - i}`
      if (x + words.length + (i < here.length - 1 ? 2 + more.length : 0) > width - 1) {
        s.put(x, y, more, "ink3")
        break
      }
      if (selected === `ghost:${ghost.key}`) s.put(x - 1, y, "▸", "info", { bold: true })
      s.hit(`ghost:${ghost.key}`, x, y, words.length)
      x = s.put(x, y, words, toneOf(ghost)) + 2
    }
    y++
  }
  if (y + 3 < end) y = movesAt(s, { ...o, x: 2, y: y + 1, room, most: Math.min(6, end - y - 1) })
  if (y + 3 < end) mineAt(s, { x: 2, y: y + 1, room, most: end - y - 1, ghosts: fleet.ghosts, selected })
  s.fill(0, end, width, 1, "s2")
  const fits = width >= PICTURE.width && height >= PICTURE.height
  s.put(2, end, cut(`↑ ↓ → pick   Enter open   ${fits ? "p picture   " : ""}s strip   Esc close   ? not reported`, width - 3), "info")
  return { rows: s.rows(), hits: s.hits, size: "words" }
}

// The /fleet screen: { rows: [[{ text, tone, bg, bold }]], hits: [{ key, x, y, w, h }], size }.
//   fleet, piles, parked, moves   as above
//   at        the rooms of ghosts still on their one way ({ key: room }); all others stand where they are
//   look      when the screen was last looked at, in words; null the first time
//   told      what the selected thing is (tellOf)
//   pictures  false: words and bars only
export function mazeScreen(o) {
  const all = { piles: [], parked: null, moves: [], at: {}, selected: null, who: () => "Ghost", pictures: true, name: "", look: null, told: null, ...o }
  return all.pictures && all.width >= PICTURE.width && all.height >= PICTURE.height ? picture(all) : plain(all)
}

// What an arrow key picks next: the nearest thing that lies that way. A ghost also stands in the lists: its first place counts.
export function nextHit(hits, key, way) {
  const first = hits.filter((one, i) => hits.findIndex((other) => other.key === one.key) === i)
  const now = first.find((one) => one.key === key)
  if (!now) return first[0]?.key ?? null
  const mid = (one) => [one.x + one.w / 2, (one.y + one.h / 2) * 2] // a cell is about twice as high as wide
  const [x, y] = mid(now)
  let best = null
  for (const one of first) {
    if (one === now) continue
    const [ox, oy] = mid(one)
    const along = { left: x - ox, right: ox - x, up: y - oy, down: oy - y }[way]
    const across = Math.abs(way === "left" || way === "right" ? oy - y : ox - x)
    if (along <= 0.5) continue
    const far = along + across * 2
    if (!best || far < best.far) best = { key: one.key, far }
  }
  return best?.key ?? now.key
}

// Tab: the largest pile, then each room's sign in the steps' order, then round again.
export function nextPart(hits, key, by = 1) {
  const pile = hits.find((one) => /^pile:/.test(one.key))?.key
  const rooms = STOPS.map((stop) => `room:${stop.key}`).filter((room) => hits.some((one) => one.key === room))
  const parts = [...(pile ? [pile] : []), ...rooms]
  if (!parts.length) return key
  const at = parts.indexOf(key)
  return at < 0 ? parts[0] : parts[(at + by + parts.length) % parts.length]
}
