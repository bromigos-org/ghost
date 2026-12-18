// ghost's colours: the Ghost UI tokens every Bromigos app shares, by their shared names, so ghost looks like
// the rest of the crew's screens. Not chosen here. Each set is copied from its one source and says where it
// came from; to change a colour, change it there and copy it again (test/brand.test.js checks contrast).
//
// dark:  the "Wick" world as the DRIFTGLASS formula derives it: bromigOS tools/board/ghost-tokens.py
//        (desktop/lib/bromigos_ghostui.py on themes/wick/colors.toml), at bromigOS b4276aec.
// light: the Ghost UI's light theme: BRODEC lib/src/design/ghost_tokens.dart, GhostPalette.light, at
//        brodec a91e66773.
// Both repositories are public, under github.com/bromigos-org.

export const SOURCES = {
  dark: "bromigOS tools/board/ghost-tokens.py (world wick) @ b4276aec",
  light: "brodec lib/src/design/ghost_tokens.dart GhostPalette.light @ a91e66773",
}

export const TOKENS = {
  dark: {
    canvas: "#060b06",
    side: "#090f09",
    s1: "#0c1f0b",
    s2: "#152814",
    s3: "#233622",
    ink: "#e8ffe0",
    ink2: "#c4f5bb",
    ink3: "#7e927e",
    accent: "#39ff14",
    accentText: "#9cff8a",
    onAccent: "#000500",
    accentTint: "#0c2808",
    done: "#58ce44",
    amberText: "#dbcb72",
    onAmber: "#191507",
    amberTint: "#1b1b0b",
    red: "#ff766f",
    redText: "#ffd9d6",
    redTint: "#241813",
    info: "#3fe0c5",
    tipBg: "#e8ffe0",
    tipFg: "#000500",
  },
  light: {
    canvas: "#f0f4ee",
    side: "#f6f9f5",
    s1: "#ffffff",
    s2: "#e1eadd",
    s3: "#d4e0cf",
    ink: "#102010",
    ink2: "#31452f",
    ink3: "#4f624d",
    accent: "#0c6b0c",
    accentText: "#0c6b0c",
    onAccent: "#ffffff",
    accentTint: "#dcefd6",
    done: "#2b6e22",
    amberText: "#6e5300",
    onAmber: "#1a1400",
    amberTint: "#f6edcd",
    red: "#b3261e",
    redText: "#8c1d18",
    redTint: "#f9dedc",
    info: "#1f5f8b",
    tipBg: "#102010",
    tipFg: "#f0f4ee",
  },
}

// The tokens that are text, each read on the canvas and on a raised surface (s1).
export const TEXT_TOKENS = ["ink", "ink2", "ink3", "accentText", "done", "amberText", "red", "info"]

export const tokensFor = (mode) => TOKENS[mode === "light" ? "light" : "dark"]

// WCAG 2 contrast of two hex colours.
export function contrast(a, b) {
  const lum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
