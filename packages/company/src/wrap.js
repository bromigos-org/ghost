// Words onto lines of a width: whole words where they fit, a word longer than the line cut across lines, and always
// at least one character a line, so a line too narrow for anything (width 1, a wide character) can never stop it
// moving on. `measure` gives a text's width in terminal cells (the screen passes Bun.stringWidth).

const characters = (text) => [...text].length

export function wrapLines(text, width, measure = characters) {
  const lines = []
  let rest = String(text ?? "").replace(/\s+/g, " ").trim()
  while (rest) {
    if (measure(rest) <= width) {
      lines.push(rest)
      break
    }
    // The longest start that fits; with nothing that fits, the first character on a line of its own.
    let head = ""
    for (const letter of rest) {
      if (measure(head + letter) > width) break
      head += letter
    }
    if (!head) head = [...rest][0]
    // Back to the last space, when there is one inside the start (a word isn't cut when it can move down whole).
    const space = head.lastIndexOf(" ")
    const chunk = space > 0 ? head.slice(0, space) : head
    lines.push(chunk)
    rest = rest.slice(chunk.length).trimStart()
  }
  return lines
}
