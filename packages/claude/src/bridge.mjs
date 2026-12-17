// The MCP server Claude Code starts for ghost's tools: a pipe between its stdin and stdout and the ghost that
// started it (a unix socket in a folder only you can open; child.js answers on the other end). It knows nothing
// and keeps nothing. Claude Code gives a stdio server's calls no per-request time limit, which a tool call
// that waits for a person needs.
import net from "node:net"

const socket = net.connect(process.argv[2])
process.stdin.pipe(socket)
socket.pipe(process.stdout)
socket.on("error", () => process.exit(1))
socket.on("close", () => process.exit(0))
