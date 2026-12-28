// Run when a ghost in a Herdr pane ended without saying so (index.js guardExit): the pane's line goes.
import { createPane, paneHere } from "./index.js"

const at = paneHere()
if (at) await createPane({ at }).release()
