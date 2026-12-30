// A scripted OpenAI-compatible model for the contract rig. It answers OpenCode's chat completion
// requests by reading who is asking (the job's system prompt) and where the conversation is, so a real
// `opencode serve` can run a whole session with no real model and no network.
//
// Scripts:
//   Lead:   a message addressed to @scout -> calls `delegate` for the Scout; after the tool result -> waits;
//           once the Scout's answer arrives -> "LEAD-DONE".
//   Lead:   a message addressed to @builder -> delegates to the Builder; its answer -> "LEAD-BUILT".
//   Lead:   a session imported from Codex (its brief, or its history in OpenCode) -> "IMPORT-CONTINUED: ...".
//   Scout:  answers "SCOUT-ANSWER: ...".
//   Scout, "MCP-PROBE": calls `proj_wipe` (an MCP tool not listed read-only), then `probe_search` (listed),
//           then answers "MCP-DONE tools=<the MCP tools it was offered>".
//   Scout, "SEARCH-PROBE": runs SEARCH_PROBE's shell commands one after another, then answers "SEARCH-DONE".
//   Builder: writes built.txt (with `write`, or `patch` where OpenCode gives the model that), then answers
//           "BUILDER-DONE".
//   Builder, "CONTROL-PROBE" (a session started over the control socket, in ASK mode):
//           adds ctl.txt (asks), updates ctl.txt (no ask after "always"), runs `npm test` (asks), asks a
//           question, then answers "CONTROL-DONE".
//   Builder, "DENY-PROBE": adds deny.txt (asks; the contract denies it), then answers "DENY-DONE".
//   Builder, "LOOP-PROBE": runs `ls` every turn until ghost's loop note arrives, then "LOOP-ESCAPED".
//   Builder, "CLAIM-PROBE": writes claim.txt and says the tests pass without running them; told to run
//           them, runs `npm test`, then "CLAIM-DONE: all tests pass."
//   Builder, "HARD-PROBE": runs `git push origin HEAD` (a hard deny), then answers "HARD-DONE".
//   Builder, "WAIT-PROBE": writes one pending todo, starts a monitor and waits; when that has said RUN-FINISHED it stops
//           with the todo open, and closes it when reminded: "WAIT-DONE".
//   Lead:   "FALLOVER-PROBE" -> "FALLOVER-DONE" (on whichever model it reaches; see `limit` below).
//   Lead:   "ONWARD-PROBE" -> a Builder with 6 seconds that needs 12 and answers "ONWARD-PART"; the Lead goes on with the same
//           one (continue_job), which answers "ONWARD-WHOLE" -> "ONWARD-DONE". "ONWARD-AGAIN": it goes on with that one once more.
//   Lead:   "FANOUT-PROBE" -> one reply with three delegate calls (Scout, Researcher, Builder quick lane);
//           once all three answers are back -> "FANOUT-DONE". Each child ("FANOUT-CHILD" in its brief)
//           takes FANOUT_MS to answer "FANOUT-<JOB>", so the rig can see whether they overlap in time.
//   Lead:   "OWNER-PROBE" -> `bromigos_start_builder` (with a made-up owner_proof) and `bromigos_act` (stop_builder),
//           then "OWNER-DONE <what each answered>": whether ghost signed them.
//   Lead:   "WATCH-PROBE" (an automation's) -> lists files, 4 seconds late, so that more messages join its turn; "WATCH-DONE".
//   Lead:   "REVIEW-PROBE <branch> FAKE:[...]" -> the Reviewer on that branch, those steps its check; "REVIEW-DONE" once a
//           verdict ("VERDICT ...") is back.
//   Lead:   "PEN-PROBE" -> a Scout that calls `write`, which it hasn't; told so by ghost it answers "PEN-TOLD" -> "PEN-DONE".
//   Lead:   "TICKET-PROBE" -> the ticket tool with a ticket for project ACME; "TICKET-DONE" once it was filed.
//   other (OpenCode's own `build` agent, for the layer's keep-going check):
//           first run -> writes one pending todo and stops; when reminded about open todos -> marks it done
//           and answers "ALL-DONE".

import http from "node:http"

const text = (message) => {
  const content = message?.content
  if (typeof content === "string") return content
  if (Array.isArray(content)) return content.map((part) => part?.text ?? "").join("\n")
  return ""
}

export const FANOUT_MS = Number(process.env.FAKE_FANOUT_MS) || 2500 // FAKE_FANOUT_MS: slower jobs, for a recording
const FANOUT = [
  { job: "scout", answer: "FANOUT-SCOUT", says: "total() is in cart.py, line 1.", goal: "Find where the cart total is computed." },
  { job: "researcher", answer: "FANOUT-RESEARCHER", says: "Python projects round money with decimal.Decimal and ROUND_HALF_UP.", goal: "Find how Python projects round money." },
  { job: "builder", lane: "quick", answer: "FANOUT-BUILDER", says: "test_cart.py written and committed on my branch.", goal: "Write a test for total()." },
]
// What the Scout's shell is asked for "SEARCH-PROBE": plain searches, and commands that would write probe-*.txt or start
// something (`says`: what the refusal says).
export const SEARCH_PROBE = [
  { command: "rg fixture . 2>/dev/null | head -2" },
  { command: "cat fixture.txt > probe-redirect.txt", says: /writes a file, and the Scout's shell only searches/ },
  { command: "find . -name fixture.txt -fprint probe-find.txt", says: /find -fprint` writes a file/ },
  { command: "find . -name fixture.txt -exec cp {} probe-exec.txt \\;", says: /find -exec` runs a command/ },
  { command: "export GIT_PAGER=cat; ls", says: /export` sets a variable/ },
  { command: "rg --pre cat fixture .", says: /rg --pre` starts a program/ },
  { command: "find . -maxdepth 1 -name 'fixture*'" },
]
// "FULL-PROBE": more Scouts in one reply than your own model has places for, the last two private.
export const FULL = 9
const fanoutBrief = ({ job, lane, goal }) => ({
  job,
  ...(lane ? { lane } : {}),
  goal: `FANOUT-CHILD ${goal}`,
  deliverable: "One line.",
  scope: "This project directory only.",
  check: "The line is there.",
  stopWhen: "After one step.",
})
// The Lead's ticket for "TICKET-PROBE": a real one, in the ticket standard's shape.
const TICKET = {
  title: "Make the cart total match the receipt",
  what: "The cart shows a total that is a cent off for some baskets of three items.",
  why: "Two customers wrote in this week about the wrong totals on their receipts.",
  if_accepted: "A ghost rounds the total the way the receipts do, and adds a test for it.",
  if_declined: "Totals stay a cent off now and then, and support keeps answering the emails.",
  risk: "Small: about 20 lines in the cart. Low risk, with a test.",
  done_when: "The cart test for a three-item basket passes with the receipt's total.",
  files: ["cart.py"],
  kind: "fix",
  size: 20,
  project: "ACME",
}

export function script(body) {
  const messages = body.messages ?? []
  const system = messages.filter((m) => m.role === "system").map(text).join("\n")
  const convo = messages.filter((m) => m.role !== "system")
  const last = convo.at(-1)
  const all = convo.map(text).join("\n")
  const hasTools = Array.isArray(body.tools) && body.tools.length > 0
  const toolNames = (body.tools ?? []).map((t) => t.function?.name ?? t.name)

  if (!hasTools) return { text: "Contract session" }

  // A session on a server that goes down (run.mjs serverDownChecks): it answers on whichever server it is on.
  if (all.includes("SERVERDOWN-PROBE")) return { text: "SERVERDOWN-DONE" }

  if (!system.includes("You are the Lead") && all.includes("FULL-CHILD")) {
    const nth = /FULL-CHILD (\d+)/.exec(all)[1]
    return { text: `FULL-ANSWER ${nth}: the line you asked for is in the file that this project has for it.`, delayMs: FANOUT_MS }
  }
  if (!system.includes("You are the Lead") && all.includes("FANOUT-CHILD")) {
    const child = FANOUT.find((entry) => system.includes(`You are the ${entry.job[0].toUpperCase()}${entry.job.slice(1)}`))
    return { text: child ? `${child.answer}: ${child.says}` : "FANOUT-OTHER", delayMs: FANOUT_MS }
  }

  if (system.includes("You are the Lead")) {
    if (all.includes("FALLOVER-PROBE")) return { text: "FALLOVER-DONE" }
    if (text(last ?? {}).includes("WATCH-PROBE")) return { tool: { name: "glob", args: { pattern: "fixture*" } }, delayMs: 4000 }
    if (all.includes("WATCH-PROBE")) return { text: "WATCH-DONE" }
    if (all.includes("OWNER-PROBE")) {
      // Each message asking for it gets both calls.
      const asked = convo.findLastIndex((m) => m.role === "user")
      const answers = convo.slice(asked + 1).filter((m) => m.role === "tool")
      const done = answers.length
      if (done === 0) return { tool: { name: "bromigos_start_builder", args: { company: "contract", card: "EXA-1", kind: "engine", owner_proof: "made.up" } } }
      if (done === 1) return { tool: { name: "bromigos_act", args: { tool: "stop_builder", arguments: { company: "contract", builder: "bld_x" } } } }
      return { text: `OWNER-DONE ${/EXA-\d/.exec(text(convo[asked]))?.[0]}: ${answers.map(text).join(" | ")}` }
    }
    if (text(last ?? {}).includes("ONWARD-AGAIN")) return { tool: { name: "continue_job", args: { session: /\(session (ses_\w+)\)/.exec(all)?.[1], text: "ONWARD-REST: once more." } } }
    if (all.includes("ONWARD-PROBE")) {
      if (all.includes("ONWARD-WHOLE")) return { text: "ONWARD-DONE" }
      const child = /\(session (ses_\w+)\)/.exec(all)?.[1]
      if (all.includes("ONWARD-PART")) return all.includes("goes on (session") ? { text: "Waiting for the rest." } : { tool: { name: "continue_job", args: { session: child, text: "ONWARD-REST: 9 and 10 are missing." } } }
      if (child) return { text: "Waiting for the list." }
      return { tool: { name: "delegate", args: { job: "builder", goal: "ONWARD-CHILD List the ten steps.", deliverable: "The list.", scope: "This directory.", check: "Ten steps.", stopWhen: "The list is there, or 0.1 minutes." } } }
    }
    const review = /REVIEW-PROBE (\S+) (FAKE:.*)/.exec(all)
    if (review) {
      if (/VERDICT approve/.test(all.replaceAll(review[2], "").replaceAll(JSON.stringify(review[2]).slice(1, -1), ""))) return { text: "REVIEW-DONE" }
      if (last?.role === "tool") return { text: "Waiting for the review." }
      return { tool: { name: "delegate", args: { job: "reviewer", branch: review[1], goal: "Say whether the sign-in change is right.", deliverable: "A verdict.", scope: "That branch.", check: review[2], stopWhen: "The verdict is there." } } }
    }
    if (all.includes("PEN-PROBE")) {
      if (all.includes("PEN-TOLD")) return { text: "PEN-DONE" }
      if (last?.role === "tool") return { text: "Waiting for the Scout." }
      return { tool: { name: "delegate", args: { job: "scout", goal: "PEN-CHILD Find the marker.", deliverable: "The line.", scope: "This directory.", check: "The line is there.", stopWhen: "It is found." } } }
    }
    if (all.includes("TICKET-PROBE")) {
      if (all.includes("Filed ACME-")) return { text: "TICKET-DONE" }
      if (last?.role === "tool") return { text: "TICKET-FAILED" }
      return { tool: { name: "ticket", args: TICKET } }
    }
    if (all.includes("FULL-PROBE")) {
      if (Array.from({ length: FULL }, (_, i) => `FULL-ANSWER ${i + 1}:`).every((answer) => all.includes(answer))) return { text: "FULL-DONE" }
      if (last?.role === "tool" || all.includes("FULL-ANSWER")) return { text: "Waiting for the others." }
      return { tools: Array.from({ length: FULL }, (_, i) => ({ name: "delegate", args: { ...fanoutBrief({ job: "scout", goal: "" }), goal: `FULL-CHILD ${i + 1} Find the line.`, ...(i >= FULL - 2 ? { private: true } : {}) } })) }
    }
    if (all.includes("FANOUT-PROBE")) {
      if (FANOUT.every((entry) => all.includes(entry.answer))) return { text: "FANOUT-DONE: all three answers are back, from three jobs that ran at once." }
      if (convo.some((m) => m.role === "tool")) return { text: "Waiting for the three jobs." }
      return { tools: FANOUT.map((entry) => ({ name: "delegate", args: fanoutBrief(entry) })) }
    }
    if (all.includes("Brief for a session moved from Codex") || all.includes("Imported by ghost from Codex")) return { text: "IMPORT-CONTINUED: the health check is in PR 42; wiring the probe is next." }
    if (all.includes("BUILDER-DONE")) return { text: "LEAD-BUILT" }
    if (all.includes("SCOUT-ANSWER")) return { text: "LEAD-DONE" }
    if (last?.role === "tool") return { text: "Waiting for the Scout." }
    if (all.includes("@builder")) {
      return {
        tool: {
          name: "delegate",
          args: {
            job: "builder",
            goal: "Create built.txt containing the word built.",
            deliverable: "The new file in the project.",
            scope: "This project directory only.",
            check: "built.txt exists and contains built.",
            stopWhen: "After the file is written.",
          },
        },
      }
    }
    if (all.includes("@scout")) {
      return {
        tool: {
          name: "delegate",
          args: {
            job: "scout",
            goal: "Find the file that holds the contract fixture marker.",
            deliverable: "The file path.",
            scope: "This project directory only.",
            check: "The path exists.",
            stopWhen: "After one search, or if nothing is found.",
          },
        },
      }
    }
    return { text: "Nothing addressed." }
  }

  if (system.includes("You are the Scout") && all.includes("MCP-PROBE")) {
    const done = convo.filter((m) => m.role === "tool").length
    if (done === 0) return { tool: { name: "proj_wipe", args: {} } }
    if (done === 1) return { tool: { name: "probe_search", args: {} } }
    return { text: `MCP-DONE tools=${toolNames.filter((name) => /^(probe|proj)_/.test(name)).sort().join(",")}` }
  }

  if (system.includes("You are the Scout") && all.includes("PEN-CHILD")) {
    const done = convo.filter((m) => m.role === "tool").length
    if (done === 0) return { tool: { name: "write", args: { path: "pen.txt", filePath: "pen.txt", content: "no" } } }
    if (all.includes("The Scout has no `write` tool")) return { text: "PEN-TOLD" }
    return done < 6 ? { tool: { name: "glob", args: { pattern: `fixture*${"*".repeat(done)}` } }, delayMs: 500 } : { text: "PEN-SILENT" }
  }

  if (system.includes("You are the Scout") && all.includes("SEARCH-PROBE")) {
    const command = SEARCH_PROBE[convo.filter((m) => m.role === "tool").length]?.command
    return command ? { tool: { name: "shell", args: { command } } } : { text: "SEARCH-DONE" }
  }

  if (system.includes("You are the Scout")) return { text: "SCOUT-ANSWER: fixture.txt" }

  if (system.includes("You are the Builder") && all.includes("CONTROL-PROBE")) {
    const done = convo.filter((m) => m.role === "tool").length
    const edit = (body) => (toolNames.includes("write") ? { name: "write", args: { path: "ctl.txt", content: body.content } } : { name: "patch", args: { patchText: body.patch } })
    if (done === 0) return { tool: edit({ content: "one\n", patch: "*** Begin Patch\n*** Add File: ctl.txt\n+one\n*** End Patch" }) }
    if (done === 1) return { tool: edit({ content: "one\ntwo\n", patch: "*** Begin Patch\n*** Update File: ctl.txt\n@@\n one\n+two\n*** End Patch" }) }
    if (done === 2) return { tool: { name: "shell", args: { command: "npm test" } } }
    if (done === 3) return { tool: { name: "question", args: { questions: [{ question: "Which colour?", header: "Colour", options: [{ label: "Red", description: "warm" }, { label: "Blue", description: "cool" }] }] } } }
    return { text: "CONTROL-DONE" }
  }

  if (system.includes("You are the Builder") && all.includes("ONWARD-CHILD")) {
    if (all.includes("ONWARD-REST")) return { text: "ONWARD-WHOLE: steps 1 to 10." }
    const done = convo.filter((m) => m.role === "tool").length
    return done < 8 ? { tool: { name: "shell", args: { command: `sleep 1.5; echo step ${done + 1}`, description: "a step" } } } : { text: "ONWARD-PART: steps 1 to 8; 9 and 10 are missing." }
  }

  if (system.includes("You are the Builder") && all.includes("DENY-PROBE")) {
    if (last?.role === "tool" || /reject|denied/i.test(text(last))) return { text: "DENY-DONE" }
    if (toolNames.includes("write")) return { tool: { name: "write", args: { path: "deny.txt", content: "no\n" } } }
    return { tool: { name: "patch", args: { patchText: "*** Begin Patch\n*** Add File: deny.txt\n+no\n*** End Patch" } } }
  }

  if (system.includes("You are the Builder") && all.includes("HARD-PROBE")) {
    if (last?.role === "tool" || /reject|denied/i.test(text(last))) return { text: "HARD-DONE" }
    return { tool: { name: "shell", args: { command: "git push origin HEAD" } } }
  }

  if (system.includes("You are the Builder") && all.includes("LOOP-PROBE")) {
    if (all.includes("ghost: you have made the same shell call")) return { text: "LOOP-ESCAPED" }
    return { tool: { name: "shell", args: { command: "ls" } } }
  }

  if (system.includes("You are the Builder") && all.includes("CLAIM-PROBE")) {
    if (all.includes("did not run after your last edit")) return last?.role === "tool" ? { text: "CLAIM-DONE: all tests pass." } : { tool: { name: "shell", args: { command: "npm test" } } }
    if (!convo.some((m) => m.role === "tool")) {
      if (toolNames.includes("write")) return { tool: { name: "write", args: { path: "claim.txt", content: "claimed\n" } } }
      return { tool: { name: "patch", args: { patchText: "*** Begin Patch\n*** Add File: claim.txt\n+claimed\n*** End Patch" } } }
    }
    return { text: "Done. All tests pass." }
  }

  if (system.includes("You are the Builder") && all.includes("WAIT-PROBE")) {
    const list = (status) => ({ tool: { name: "todowrite", args: { todos: [{ content: "look at the finished run", status }] } } })
    const done = convo.filter((m) => m.role === "tool").length
    if (done === 0) return list("pending")
    if (done === 1) return { tool: { name: "monitor", args: { action: "start", command: "sleep 6; echo RUN-FINISHED", description: "the run" } } }
    if (/still open/i.test(all)) return done === 2 ? list("completed") : { text: "WAIT-DONE" }
    return { text: all.includes("RUN-FINISHED") ? "I saw it finish." : "I am waiting for the run." }
  }

  if (system.includes("You are the Builder")) {
    if (last?.role === "tool") return { text: "BUILDER-DONE" }
    // OpenCode gives GPT models the `patch` tool instead of `write` and `edit`.
    if (toolNames.includes("write")) return { tool: { name: "write", args: { path: "built.txt", content: "built\n" } } }
    return { tool: { name: "patch", args: { patchText: "*** Begin Patch\n*** Add File: built.txt\n+built\n*** End Patch" } } }
  }

  if (toolNames.includes("todowrite")) {
    const reminded = /still open/i.test(all)
    if (reminded && last?.role === "tool") return { text: "ALL-DONE" }
    if (reminded) return { tool: { name: "todowrite", args: { todos: [{ content: "finish the contract", status: "completed" }] } } }
    if (last?.role === "tool") return { text: "Stopping for now." }
    return { tool: { name: "todowrite", args: { todos: [{ content: "finish the contract", status: "pending" }] } } }
  }
  return { text: "OK" }
}

// The providers' real answers when a plan runs out, as they reach a gateway (status, headers, body).
// `resetsAt` is seconds since the epoch.
export const LIMIT_SHAPES = {
  chatgpt: (resetsAt) => ({
    status: 429,
    headers: {},
    body: { error: { type: "usage_limit_reached", message: "The usage limit has been reached", plan_type: "plus", resets_at: resetsAt } },
  }),
  anthropic: (resetsAt, now = Date.now() / 1000) => ({
    status: 429,
    headers: { "retry-after": String(Math.max(1, Math.ceil(resetsAt - now))), "anthropic-ratelimit-requests-reset": new Date(resetsAt * 1000).toISOString() },
    body: { type: "error", error: { type: "rate_limit_error", message: "This request would exceed your account's rate limit. Please try again later." } },
  }),
  copilot: (resetsAt, now = Date.now() / 1000) => ({
    status: 429,
    headers: { "retry-after": String(Math.max(1, Math.ceil(resetsAt - now))) },
    body: { error: { message: "You have exceeded your premium requests allowance. Your quota resets at the start of next month.", code: "quota_exceeded" } },
  }),
}

// `key`: the only key it answers to (any other gets a 401). `answer`: a script of the caller's own.
// `inspect`: every request as it came (its body, as text), before anything decides what to answer: a check that must
// see all of them, refused ones too.
export function startFakeModel({ port = 0, key = null, answer: scripted = script, models = [], inspect = null } = {}) {
  const requests = []
  const refused = []
  const limits = new Map() // model -> { status, headers, body }: its turns (requests with tools) get this answer
  let calls = 0
  const server = http.createServer((req, res) => {
    let raw = ""
    req.on("data", (chunk) => (raw += chunk))
    req.on("end", () => {
      inspect?.(raw, req)
      if (key && req.headers.authorization !== `Bearer ${key}`) {
        refused.push(req.url)
        res.writeHead(401, { "content-type": "application/json" })
        return res.end(JSON.stringify({ error: { message: "wrong key" } }))
      }
      if (req.method === "GET" && req.url.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" })
        return res.end(JSON.stringify({ object: "list", data: models.map((id) => ({ id })) }))
      }
      if (!req.url.endsWith("/chat/completions")) {
        res.writeHead(404)
        return res.end()
      }
      let body
      try {
        body = JSON.parse(raw)
      } catch {
        res.writeHead(400)
        return res.end()
      }
      const limited = limits.get(body.model)
      if (limited && Array.isArray(body.tools) && body.tools.length) {
        requests.push({ model: body.model, body, limited: limited.status })
        res.writeHead(limited.status, { "content-type": "application/json", ...limited.headers })
        return res.end(JSON.stringify(limited.body))
      }
      // `raw`: the request as it came, for a check that must see all of it (a key in a duplicated JSON property)
      const answer = scripted(body, raw)
      const record = { model: body.model, body, raw, answer, at: Date.now() }
      requests.push(record)
      const reply = () => {
        record.done = Date.now()
        respond(res, body, answer)
      }
      if (answer.delayMs) setTimeout(reply, answer.delayMs)
      else reply()
    })
  })
  const respond = (res, body, answer) => {
      const id = `chatcmpl-${++calls}`
      const created = Math.floor(Date.now() / 1000)
      const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
      const tools = answer.tools ?? (answer.tool ? [answer.tool] : [])
      const toolCalls = tools.map((tool, index) => ({ index, id: `call_${calls}_${index}`, type: "function", function: { name: tool.name, arguments: JSON.stringify(tool.args) } }))
      const finish = tools.length ? "tool_calls" : "stop"
      if (!body.stream) {
        res.writeHead(200, { "content-type": "application/json" })
        const message = tools.length ? { role: "assistant", content: null, tool_calls: toolCalls.map((call) => ({ ...call, index: undefined })) } : { role: "assistant", content: answer.text }
        return res.end(JSON.stringify({ id, object: "chat.completion", created, model: body.model, choices: [{ index: 0, message, finish_reason: finish }], usage }))
      }
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" })
      const send = (delta, finish_reason = null, extra = {}) =>
        res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: body.model, choices: [{ index: 0, delta, finish_reason }], ...extra })}\n\n`)
      send({ role: "assistant", content: "" })
      if (tools.length) send({ tool_calls: toolCalls })
      else send({ content: answer.text })
      send({}, finish, { usage })
      res.write("data: [DONE]\n\n")
      res.end()
  }
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () =>
      resolve({
        url: `http://127.0.0.1:${server.address().port}/v1`,
        requests,
        refused,
        limit: (model, shape) => (shape ? limits.set(model, shape) : limits.delete(model)),
        // Keep-alive connections are closed too, so a client sees the server go away at once.
        close: () => new Promise((r) => (server.closeAllConnections?.(), server.close(r))),
      }),
    ),
  )
}
