// The terminal screen of `ghost --sandbox`: everything drawn in the box reaches your terminal through here. The
// screen keeps working (moving the cursor, colours, the alternate screen, the mouse, the window's title) and what a
// terminal would do outside the screen does not get through: writing your clipboard (OSC 52), links (OSC 8),
// notifications, setting the folder or the font, and every DCS, SOS, PM and APC string (tmux passthrough, kitty's
// graphics, terminal-specific commands).

import { StringDecoder } from "node:string_decoder"
import { Transform } from "node:stream"

// OSC numbers that only draw: the window's title, and the colours of this screen.
const DRAWS = new Set(["0", "1", "2", "4", "10", "11", "12", "17", "19", "104", "110", "111", "112", "117", "119"])
const TITLES = new Set(["0", "1", "2"])
// A colour's body: numbers, `?` to ask, and colours as rgb:, rgbi: or #hex. Nothing else, and no control character,
// so no other sequence can ride inside one.
const COLOUR = /^(?:[0-9;?]|rgbi?:[0-9a-fA-F./]+|#[0-9a-fA-F]+)*$/
const LIMIT = { csi: 512, osc: 4096 }
// C1 controls, as UTF-8 text sends them.
const C1 = { "\u009b": "csi", "\u009d": "osc", "\u0090": "drop", "\u0098": "drop", "\u009e": "drop", "\u009f": "drop" }

// `report(what)` is told of each thing that was taken out, by kind ("OSC 52", "DCS"), for a count at the end.
export function screenFilter({ report = () => {} } = {}) {
  const decoder = new StringDecoder("utf8")
  let state = "text"
  let held = ""
  let kind = ""
  const plainTitle = (text) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
  function step(text) {
    let out = ""
    for (const char of text) {
      switch (state) {
        case "text":
          if (char === "\x1b") (state = "esc"), (held = char)
          else if (C1[char] === "csi") (state = "csi"), (held = "\x1b[")
          else if (C1[char] === "osc") (state = "osc"), (held = "")
          else if (C1[char] === "drop") (state = "drop"), (kind = "DCS"), report(kind)
          else if (/[\u0080-\u009f]/.test(char)) {
          } // other C1 controls: nothing
          else out += char
          break
        case "esc":
          if (char === "[") (state = "csi"), (held += char)
          else if (char === "]") (state = "osc"), (held = "")
          else if ("PX^_".includes(char)) (state = "drop"), (kind = { P: "DCS", X: "SOS", "^": "PM", _: "APC" }[char]), report(kind)
          else if (char >= " " && char <= "/") (state = "escmid"), (held += char)
          else if (char >= "0" && char <= "~") (out += held + char), (state = "text")
          else (state = "text"), (out += char === "\x1b" ? "" : char)
          break
        case "escmid":
          held += char
          if (char >= "0" && char <= "~") (out += held), (state = "text")
          else if (!(char >= " " && char <= "/") || held.length > 8) state = "text"
          break
        case "csi":
          held += char
          // CSI t moves, resizes or reports the window; only saving and restoring the title (22, 23) draws.
          if (char === "t" && !/^\x1b\[2[23](;|t)/.test(held)) (state = "text"), report("CSI t")
          else if (char >= "@" && char <= "~") (out += held), (state = "text")
          else if (!(char >= " " && char <= "?") || held.length > LIMIT.csi) (state = "text"), report("CSI")
          break
        case "osc":
          if (char === "\x07" || (char === "\\" && held.endsWith("\x1b"))) {
            const body = char === "\\" ? held.slice(0, -1) : held
            const number = /^(\d+)(;|$)/.exec(body)?.[1] ?? ""
            const rest = body.slice(number.length + 1)
            if (TITLES.has(number)) out += `\x1b]${number};${plainTitle(rest)}\x1b\\`
            else if (DRAWS.has(number) && COLOUR.test(rest)) out += `\x1b]${body}\x1b\\`
            else report(`OSC ${number || "?"}`)
            state = "text"
          } else if (held.length > LIMIT.osc) (state = "drop"), (kind = "OSC"), report(kind)
          else held += char
          break
        case "drop":
          // Up to the string's end, ST, as terminals take it; whatever is in it is not shown.
          if (char === "\u009c" || (char === "\\" && held === "\x1b")) (state = "text"), (held = "")
          else held = char === "\x1b" ? "\x1b" : ""
          break
      }
    }
    return out
  }
  return new Transform({
    transform(chunk, _encoding, done) {
      done(null, step(decoder.write(chunk)))
    },
    flush(done) {
      done(null, step(decoder.end()))
    },
  })
}

// Written before the box starts: your window's title is kept, to be given back by RESET.
export const BEGIN = "\x1b[22;0t"
// What your terminal is left in when the box ends, however it ends: the normal screen, a cursor, plain colours and
// your own palette, no mouse, no bracketed paste, and your window's title as it was.
export const RESET = "\x1b[0m\x1b[?1049l\x1b[?25h\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[<u\x1b]104\x1b\\\x1b]110\x1b\\\x1b]111\x1b\\\x1b]112\x1b\\\x1b[23;0t\r\n"
