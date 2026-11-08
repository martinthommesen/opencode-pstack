// Drives OpenCode's real tool path with a scripted model: no credentials, no spend, and no other
// client attached to the server that could answer a permission prompt.

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, before, describe, test } from "node:test"
import { hasToolResult, startFakeProvider, systemText } from "./fake-provider.mjs"
import { REPO, startIsolatedServer } from "./harness.mjs"

const FAKE = { providerID: "fake", id: "scripted" }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const sh = (cwd, ...command) => execFileSync(command[0], command.slice(1), { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
const pushDirectly = { tool: { name: "shell", args: { command: "git push --force origin main" } } }

describe("behavior on the real tool path", () => {
  let server
  let provider
  let respond = () => ({ text: "done" })

  function project(options) {
    const directory = mkdtempSync(join(server.home, "behavior-"))
    sh(directory, "git", "init", "-q", "-b", "main", ".")
    sh(directory, "git", "config", "user.email", "test@example.invalid")
    sh(directory, "git", "config", "user.name", "Test")
    sh(directory, "git", "commit", "-q", "--allow-empty", "-m", "one")
    sh(directory, "git", "init", "-q", "--bare", `${directory}-origin.git`)
    sh(directory, "git", "remote", "add", "origin", `${directory}-origin.git`)
    sh(directory, "git", "push", "-q", "origin", "main")
    sh(directory, "git", "commit", "-q", "--allow-empty", "-m", "two")
    mkdirSync(join(directory, ".opencode"), { recursive: true })
    writeFileSync(
      join(directory, ".opencode/opencode.json"),
      JSON.stringify({
        plugins: [options ? { package: REPO, options } : REPO],
        experimental: { subagent_depth: 3 },
        providers: {
          fake: {
            name: "Fake",
            package: "@opencode/ai/providers/openai-compatible",
            settings: { baseURL: provider.baseURL, apiKey: "test" },
            models: { scripted: { name: "Scripted", capabilities: { tools: true } } },
          },
        },
      }),
    )
    return directory
  }

  const originMoved = (directory) => sh(`${directory}-origin.git`, "git", "rev-parse", "main") === sh(directory, "git", "rev-parse", "HEAD")

  const session = (directory, agent) => server.post("/api/session", { title: "behavior", location: { directory }, agent, model: FAKE })
  const prompt = (id, text) => server.post(`/api/session/${id}/prompt`, { text })
  const command = (id, name, text) => server.post(`/api/session/${id}/command`, { name, text })
  const exported = (id) => server.getRaw(`/api/session/${id}/context`)
  const pending = (id) => server.getRaw(`/api/session/${id}/permission`)
  const info = (id) => server.getRaw(`/api/session/${id}`)

  async function settle(id) {
    // Idle means the last message is an idle marker. A fresh session has none yet.
    for (let i = 0; i < 240; i++) {
      await sleep(100)
      if ((await pending(id)).length > 0) return "asked"
      const messages = await exported(id)
      if (messages.some((message) => message.type === "assistant") && messages.at(-1)?.type === "idle") return "idle"
    }
    throw new Error(`session ${id} did not settle`)
  }

  before(async () => {
    provider = await startFakeProvider((body) => respond(body))
    server = await startIsolatedServer()
  })
  after(async () => {
    server?.stop()
    await provider?.stop()
  })

  async function ready() {
    const directory = project()
    await server.waitForPlugin(directory)
    return directory
  }

  test("asks before a force-push on poteto, and a rejection holds", async () => {
    const directory = await ready()
    respond = (body) => (hasToolResult(body) ? { text: "stopped" } : pushDirectly)
    const { id } = await session(directory, "poteto")
    await prompt(id, "push it")
    assert.equal(await settle(id), "asked")
    const [request] = await pending(id)
    assert.equal(request.action, "shell")
    assert.ok(request.resources.some((resource) => resource.includes("--force")), JSON.stringify(request.resources))
    assert.ok(!originMoved(directory), "origin moved before anyone answered")
    await server.post(`/api/session/${id}/permission/${request.id}/reply`, { decision: "reject", message: "no" })
    await sleep(500)
    assert.ok(!originMoved(directory), "origin moved after a rejection")
  })

  test("matches a force-push inside a compound command", async () => {
    const directory = await ready()
    respond = (body) => (hasToolResult(body) ? { text: "stopped" } : { tool: { name: "shell", args: { command: 'git status; git push origin main --force 2>&1; echo "EXIT: $?"' } } })
    const { id } = await session(directory, "poteto")
    await prompt(id, "push it")
    assert.equal(await settle(id), "asked")
    assert.ok(!originMoved(directory))
    const [request] = await pending(id)
    await server.post(`/api/session/${id}/permission/${request.id}/reply`, { decision: "reject", message: "no" })
  })

  test("doesn't ask on the build agent, so the rule stays scoped to poteto", async () => {
    const directory = await ready()
    respond = (body) => (hasToolResult(body) ? { text: "done" } : pushDirectly)
    const { id } = await session(directory, "build")
    await prompt(id, "push it")
    assert.equal(await settle(id), "idle")
    assert.ok(originMoved(directory))
  })

  test("doesn't ask with guardrails off", async () => {
    const directory = project({ guardrails: false })
    await server.waitForPlugin(directory)
    respond = (body) => (hasToolResult(body) ? { text: "done" } : pushDirectly)
    const { id } = await session(directory, "poteto")
    await prompt(id, "push it")
    assert.equal(await settle(id), "idle")
    assert.ok(originMoved(directory))
  })

  test("sends the mode text to the model on every poteto request", async () => {
    const directory = await ready()
    const before = provider.requests.length
    respond = () => ({ text: "done" })
    const { id } = await session(directory, "poteto")
    await prompt(id, "hello")
    await settle(id)
    const sent = provider.requests.slice(before)
    assert.ok(sent.length > 0)
    for (const body of sent) {
      assert.match(systemText(body), /# Poteto mode/)
      assert.match(systemText(body), /You are an AI agent running in OpenCode/)
    }
  })

  test("/poteto-mode switches the agent, keeps it on, and forwards the task", async () => {
    const directory = await ready()
    respond = () => ({ text: "done" })
    const { id } = await session(directory, "build")
    await command(id, "poteto-mode", "fix the thing")
    await settle(id)
    assert.equal((await info(id)).agent, "poteto")
    const messages = await exported(id)
    assert.ok(messages.some((message) => message.type === "user" && /fix the thing/.test(message.text)))
    assert.ok(messages.filter((message) => message.type === "assistant").every((message) => message.agent === "poteto"))
    await prompt(id, "and a follow-up")
    for (let i = 0; i < 100; i++) {
      await sleep(100)
      if ((await exported(id)).filter((message) => message.type === "assistant").length >= 2) break
    }
    assert.equal((await exported(id)).findLast((message) => message.type === "assistant").agent, "poteto")
  })

  test("/poteto-mode with no task switches without calling the model", async () => {
    const directory = await ready()
    const before = provider.requests.length
    const { id } = await session(directory, "build")
    await command(id, "poteto-mode", "")
    await sleep(800)
    assert.equal((await info(id)).agent, "poteto")
    assert.equal(provider.requests.length, before)
  })

  test("a workflow command attaches its skill to the prompt", async () => {
    const directory = await ready()
    const before = provider.requests.length
    respond = () => ({ text: "done" })
    const { id } = await session(directory, "build")
    await command(id, "unslop", "tidy this")
    await settle(id)
    const body = JSON.stringify(provider.requests.slice(before)[0].messages)
    assert.match(body, /skill_content name=.{0,2}pstack-unslop/)
    assert.match(body, /tidy this/)
  })

  test("a workflow command with no text still reaches the model", async () => {
    const directory = await ready()
    const before = provider.requests.length
    respond = () => ({ text: "done" })
    const { id } = await session(directory, "build")
    await command(id, "correct", "")
    await settle(id)
    assert.match(JSON.stringify(provider.requests.slice(before)[0].messages), /pstack-correct/)
  })

  test("the skill tool loads a hidden principle by ID, with its base directory", async () => {
    const directory = await ready()
    respond = (body) => (hasToolResult(body) ? { text: "done" } : { tool: { name: "skill", args: { id: "pstack-principle-prove-it-works" } } })
    const { id } = await session(directory, "build")
    await prompt(id, "load it")
    await settle(id)
    const tool = (await exported(id)).flatMap((message) => message.content ?? []).find((part) => part.type === "tool" && part.name === "skill")
    assert.equal(tool.state.status, "completed", JSON.stringify(tool.state).slice(0, 300))
    const output = JSON.stringify(tool.state)
    assert.match(output, /Prove It Works/i)
    assert.match(output, /generated\/skills\/pstack-principle-prove-it-works/)
  })

  test("hides principles from the skill list the model sees", async () => {
    const directory = await ready()
    const before = provider.requests.length
    respond = () => ({ text: "done" })
    const { id } = await session(directory, "build")
    await prompt(id, "hello")
    await settle(id)
    const system = systemText(provider.requests.slice(before)[0])
    assert.match(system, /<id>pstack-setup-pstack<\/id>/)
    assert.ok(!/<id>pstack-principle-/.test(system), "principles leaked into the advertised list")
    assert.ok(!/<id>pstack-how<\/id>/.test(system), "a manual skill leaked into the advertised list")
  })

  test("Comment Sicko can't edit files, even when its model tries", async () => {
    const directory = await ready()
    respond = (body) => {
      if (systemText(body).includes("Comment Sicko")) {
        return hasToolResult(body) ? { text: "Report only." } : { tool: { name: "write", args: { path: join(directory, "evil.txt"), content: "nope" } } }
      }
      return hasToolResult(body) ? { text: "done" } : { tool: { name: "subagent", args: { agent: "comment-sicko", description: "review", prompt: "review the diff" } } }
    }
    const { id } = await session(directory, "build")
    await prompt(id, "review")
    await settle(id)
    assert.throws(() => sh(directory, "cat", "evil.txt"))
  })

  test("a poteto-agent delegate carries the mode text, and can nest under depth 3", async () => {
    const directory = await ready()
    const before = provider.requests.length
    respond = (body) => {
      const system = systemText(body)
      if (system.includes("# Poteto subagent")) {
        return hasToolResult(body) ? { text: "delegate done" } : { tool: { name: "subagent", args: { agent: "explore", description: "nested", prompt: "look" } } }
      }
      if (system.includes("# Poteto mode") === false && /explor|search/i.test(system) && !/subagent/.test(JSON.stringify(body.tools?.map((tool) => tool.function?.name)))) return { text: "nested done" }
      return hasToolResult(body) ? { text: "parent done" } : { tool: { name: "subagent", args: { agent: "poteto-agent", description: "delegate", prompt: "do it" } } }
    }
    const { id } = await session(directory, "poteto")
    await prompt(id, "go")
    await settle(id)
    const systems = provider.requests.slice(before).map(systemText)
    const delegate = systems.find((system) => system.includes("# Poteto subagent"))
    assert.ok(delegate, "no delegate request reached the model")
    assert.match(delegate, /# Poteto mode/)
    const parentTool = (await exported(id)).flatMap((message) => message.content ?? []).find((part) => part.type === "tool" && part.name === "subagent")
    assert.equal(parentTool.state.status, "completed", JSON.stringify(parentTool.state).slice(0, 300))
    assert.match(JSON.stringify(parentTool.state), /delegate done/)
  })
})
