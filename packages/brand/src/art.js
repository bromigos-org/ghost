// The ghost art, in four sizes, drawn by GPT-6.3 Astra for ghost (reviewed and kept as drawn).
// Each size has a Unicode drawing (block elements, one cell each) and an ASCII one, and a colour map of the
// same shape: G the ghost, F its face (the prompt, cut out of the body), W the wordmark, T the tagline, . none.

export const ART = {
  wide: {
    unicode: {
      lines: [
        "   ▄██████▄               ██                                    ",
        " ▄██████████▄             ██                              ██    ",
        "▐████████████▌   ▄██████  ██▄███▄    ▄████▄    ▄██████  ███████ ",
        "██████>_██████  ██    ██  ██    ██  ██    ██  ▀█▄▄▄▄      ██    ",
        "██████████████   ▀██████  ██    ██   ▀████▀   ▄▄▄▄▄█▀     ▀█▄▄▄ ",
        "██████████████   ▄▄▄▄▄█▀                                        ",
        "▀██▀ ▀██▀ ▀██▀  a Ghost Shift crew for your terminal            ",
      ],
      map: [
        "...GGGGGGGG...............WW....................................",
        ".GGGGGGGGGGGG.............WW..............................WW....",
        "GGGGGGGGGGGGGG...WWWWWWW..WWWWWWW....WWWWWW....WWWWWWW..WWWWWWW.",
        "GGGGGGFFGGGGGG..WW....WW..WW....WW..WW....WW..WWWWWW......WW....",
        "GGGGGGGGGGGGGG...WWWWWWW..WW....WW...WWWWWW...WWWWWWW.....WWWWW.",
        "GGGGGGGGGGGGGG...WWWWWWW........................................",
        "GGGG.GGGG.GGGG..T.TTTTT.TTTTT.TTTT.TTT.TTTT.TTTTTTTT............",
      ],
    },
    ascii: {
      lines: [
        "    ______       #######  ##    ##   ######    #######  ########",
        "  /        \\    ##        ##    ##  ##    ##  ##           ##   ",
        " /          \\   ##  ####  ########  ##    ##   ######      ##   ",
        "|    >_      |  ##    ##  ##    ##  ##    ##        ##     ##   ",
        "|            |   #######  ##    ##   ######   #######      ##   ",
        "|   /\\  /\\   |                                                  ",
        "|__/  \\/  \\__|  a Ghost Shift crew for your terminal            ",
      ],
      map: [
        "....GGGGGG.......WWWWWWW..WW....WW...WWWWWW....WWWWWWW..WWWWWWWW",
        "..G........G....WW........WW....WW..WW....WW..WW...........WW...",
        ".G..........G...WW..WWWW..WWWWWWWW..WW....WW...WWWWWW......WW...",
        "G....FF......G..WW....WW..WW....WW..WW....WW........WW.....WW...",
        "G............G...WWWWWWW..WW....WW...WWWWWW...WWWWWWW......WW...",
        "G...GG..GG...G..................................................",
        "GGGG..GG..GGGG..T.TTTTT.TTTTT.TTTT.TTT.TTTT.TTTTTTTT............",
      ],
    },
  },
  medium: {
    unicode: {
      lines: [
        " ▄████▄         █                   █   ",
        "▐██████▌   ▄███ █▄██▄  ▄██▄  ▄███  ████ ",
        "███>_███  █   █ █   █ █    █ ▀▄▄▄   █   ",
        "████████   ▀▀▀█ █   █  ▀██▀  ▄▄▄█   ▀▄▄ ",
        "▀█▀██▀█▀  ▀▀▀▀▀                         ",
      ],
      map: [
        ".GGGGGG.........W...................W...",
        "GGGGGGGG...WWWW.WWWWW..WWWW..WWWW..WWWW.",
        "GGGFFGGG..W...W.W...W.W....W.WWWW...W...",
        "GGGGGGGG...WWWW.W...W..WWWW..WWWW...WWW.",
        "GGGGGGGG..WWWWW.........................",
      ],
    },
    ascii: {
      lines: [
        "  ____     #### #   #  ####  ##### #####",
        " /    \\   #     #   # #    # #       #  ",
        "|  >_  |  #  ## ##### #    #  ####   #  ",
        "|      |  #   # #   # #    #     #   #  ",
        "|_/\\_/\\|   #### #   #  ####  #####   #  ",
      ],
      map: [
        "..GGGG.....WWWW.W...W..WWWW..WWWWW.WWWWW",
        ".G....G...W.....W...W.W....W.W.......W..",
        "G..FF..G..W..WW.WWWWW.W....W..WWWW...W..",
        "G......G..W...W.W...W.W....W.....W...W..",
        "GGGGGGGG...WWWW.W...W..WWWW..WWWWW...W..",
      ],
    },
  },
  narrow: {
    unicode: {
      lines: [
        " ▄████▄         ",
        "███>_███  ghost ",
        "▀█▀██▀█▀        ",
      ],
      map: [
        ".GGGGGG.........",
        "GGGFFGGG..WWWWW.",
        "GGGGGGGG........",
      ],
    },
    ascii: {
      lines: [
        " /----\\         ",
        "|  >_  |  ghost ",
        "|_/\\/\\_|        ",
      ],
      map: [
        ".GGGGGG.........",
        "G..FF..G..WWWWW.",
        "GGGGGGGG........",
      ],
    },
  },
  tiny: {
    unicode: {
      lines: [
        "█>_█ ghost",
      ],
      map: [
        "GFFG.WWWWW",
      ],
    },
    ascii: {
      lines: [
        "[>_] ghost",
      ],
      map: [
        "GFFG.WWWWW",
      ],
    },
  },
}
