// The first program in the box of `ghost --sandbox`: the box's loopback address leads, through one Unix socket, to
// the part outside (outside.js), and ghost runs with that as its way out. When the part outside stops, or this
// program does, the box ends with everything in it: a session never goes on without it.
//
//   node inside.mjs <socket> <port> here|apart <command> [args]
//
// "apart": the command gets a process group of its own, and is interrupted when the part outside says so.
import { spawn } from "node:child_process"
import http from "node:http"
import net from "node:net"

const [file, port, how, command, ...args] = process.argv.slice(2)
let child = null
const over = (why) => {
  console.error(`ghost: the part outside the sandbox ${why}, so this session ends`)
  process.exit(1)
}
const hold = http.request({ socketPath: file, path: "/hold" }, (answer) => {
  answer.setEncoding("utf8")
  answer.on("data", (said) => {
    if (said.includes("interrupt") && child) process.kill(how === "apart" ? -child.pid : child.pid, how === "apart" ? "SIGINT" : "SIGTERM")
    // The window's size, from outside: set on this terminal, which tells the programs on it.
    const size = /size (\d{1,4}) (\d{1,4})/.exec(said)
    if (size && how === "here") spawn("stty", ["rows", size[1], "cols", size[2]], { stdio: ["inherit", "ignore", "ignore"] })
  })
  answer.on("close", () => over("stopped"))
})
hold.on("error", () => over("is not there"))
hold.end()

const bridge = net.createServer({ allowHalfOpen: true }, (near) => {
  const far = net.connect({ path: file, allowHalfOpen: true })
  near.on("error", () => far.destroy())
  far.on("error", () => near.destroy())
  near.on("close", () => far.destroy())
  near.pipe(far).pipe(near)
})
bridge.on("error", () => over("cannot be reached"))
bridge.listen(Number(port), "127.0.0.1", () => {
  child = spawn(command, args, { stdio: "inherit", detached: how === "apart" })
  // Ctrl-C and the like belong to ghost and the OpenCode it runs.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => signal !== "SIGINT" && child.kill(signal))
  child.on("error", (error) => (console.error(`ghost: ${error.message}`), process.exit(1)))
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
})
