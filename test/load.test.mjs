// Loads the plugin into a real OpenCode server, with no model calls. Run this against every OpenCode
// release: it is also the canary for behavior the docs don't promise, such as `update` creating agents.

import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, before, describe, test } from "node:test"
import { REPO, createProject, startIsolatedServer } from "./harness.mjs"

const manifest = JSON.parse(readFileSync(join(REPO, "generated/manifest.json"), "utf8"))
const isOurs = (skill) => String(skill.id).startsWith("pstack-")

describe("plugin load", () => {
  let server
  let defaults
  let configured
  const ROLES = {
    "swarm workers": "acme/code-1#high",
    "arena runners": ["acme/judge-1#xhigh", "acme/code-1#high"],
  }

  before(async () => {
    server = await startIsolatedServer()
    defaults = createProject(server.home)
    configured = createProject(server.home, { roles: ROLES, guardrails: false })
    await Promise.all([server.waitForPlugin(defaults), server.waitForPlugin(configured)])
  })
  after(() => server?.stop())

  test("registers every skill in the manifest", async () => {
    const skills = (await server.get("/api/skill", defaults)).filter(isOurs)
    assert.deepEqual(skills.map((skill) => skill.id).sort(), manifest.skills.map((skill) => skill.id).sort())
  })

  test("advertises only setup-pstack to the model", async () => {
    const skills = (await server.get("/api/skill", defaults)).filter(isOurs)
    const visible = skills.filter((skill) => skill.autoinvoke !== false).map((skill) => skill.id)
    assert.deepEqual(visible, ["pstack-setup-pstack"])
  })

  test("points each skill at its real folder, so supporting files resolve", async () => {
    const skills = await server.get("/api/skill", defaults)
    const mode = skills.find((skill) => skill.id === "pstack-poteto-mode")
    assert.equal(mode.path, join(REPO, "generated/skills/pstack-poteto-mode/SKILL.md"))
    assert.ok(readFileSync(join(mode.path, "../playbooks/feature.md"), "utf8").length > 0)
  })

  test("renders no role placeholders, and defaults every role to the session model", async () => {
    const skills = await server.get("/api/skill", defaults)
    for (const skill of skills.filter(isOurs)) assert.ok(!String(skill.content).includes("{{"), `${skill.id} has a placeholder`)
    const swarm = skills.find((skill) => skill.id === "pstack-swarm")
    assert.match(swarm.content, /`swarm workers` role: the session model \(omit `model`\)/)
    const arena = skills.find((skill) => skill.id === "pstack-arena")
    assert.match(arena.content, /`arena runners` role: the session model, twice/)
  })

  test("writes configured roles into skill text", async () => {
    const skills = await server.get("/api/skill", configured)
    const swarm = skills.find((skill) => skill.id === "pstack-swarm")
    assert.match(swarm.content, /`swarm workers` role: `acme\/code-1#high`/)
    const arena = skills.find((skill) => skill.id === "pstack-arena")
    assert.match(arena.content, /`arena runners` role: `acme\/judge-1#xhigh`, `acme\/code-1#high`/)
  })

  test("tells the model that hidden skills load through the tool", async () => {
    const skills = await server.get("/api/skill", defaults)
    const arena = skills.find((skill) => skill.id === "pstack-arena")
    assert.match(arena.content, /even though most aren't in the advertised list/)
    const agents = await server.get("/api/agent", defaults)
    assert.match(agents.find((agent) => agent.id === "poteto").system, /even though most aren't in the advertised list/)
  })

  test("creates the three agents with the right modes", async () => {
    const agents = await server.get("/api/agent", defaults)
    const mode = (id) => agents.find((agent) => agent.id === id)?.mode
    assert.equal(mode("poteto"), "primary")
    assert.equal(mode("poteto-agent"), "subagent")
    assert.equal(mode("comment-sicko"), "subagent")
  })

  test("gives the poteto agents the mode text, with the role table rendered", async () => {
    const agents = await server.get("/api/agent", defaults)
    for (const id of ["poteto", "poteto-agent"]) {
      const { system } = agents.find((agent) => agent.id === id)
      assert.match(system, /# Poteto mode/)
      assert.match(system, /You are an AI agent running in OpenCode/)
      assert.match(system, /Base directory of poteto-mode: .*generated\/skills\/pstack-poteto-mode/)
      assert.match(system, /\| `swarm workers` \| the session model/)
      assert.match(system, /No model roles are configured/)
      assert.ok(!system.includes("{{"))
    }
  })

  test("omits the no-roles note once roles are configured", async () => {
    const agents = await server.get("/api/agent", configured)
    const { system } = agents.find((agent) => agent.id === "poteto")
    assert.ok(!system.includes("No model roles are configured"))
    assert.match(system, /\| `swarm workers` \| `acme\/code-1#high` \|/)
  })

  test("asks before a force-push on the poteto agents, unless guardrails are off", async () => {
    const hasRule = (agent) => agent.permissions.some((rule) => rule.action === "shell" && rule.resource === "git push *--force*" && rule.effect === "ask")
    const on = await server.get("/api/agent", defaults)
    assert.ok(hasRule(on.find((agent) => agent.id === "poteto")))
    assert.ok(hasRule(on.find((agent) => agent.id === "poteto-agent")))
    const off = await server.get("/api/agent", configured)
    assert.ok(!hasRule(off.find((agent) => agent.id === "poteto")))
  })

  test("denies edits to the comment reviewer, even with guardrails off", async () => {
    const agents = await server.get("/api/agent", configured)
    const { permissions } = agents.find((agent) => agent.id === "comment-sicko")
    assert.ok(permissions.some((rule) => rule.action === "edit" && rule.resource === "*" && rule.effect === "deny"))
  })

  test("adds a command for every workflow skill and none for principles", async () => {
    const commands = (await server.get("/api/command", defaults)).map((command) => command.name)
    for (const skill of manifest.skills) {
      if (skill.command) assert.ok(commands.includes(skill.command), `missing /${skill.command}`)
    }
    assert.ok(!commands.some((name) => name.startsWith("principle-") || name.startsWith("pstack-")))
  })

  test("applies a config change without a restart, which /setup-pstack relies on", async () => {
    const directory = createProject(server.home)
    await server.waitForPlugin(directory)
    const swarmText = async () => (await server.get("/api/skill", directory)).find((skill) => skill.id === "pstack-swarm")?.content ?? ""
    assert.match(await swarmText(), /`swarm workers` role: the session model/)
    writeFileSync(join(directory, "opencode.json"), JSON.stringify({ plugins: [{ package: REPO, options: { roles: { "swarm workers": "acme/after-reload#high" } } }] }))
    let text = ""
    for (let attempt = 0; attempt < 120; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250))
      text = await swarmText()
      if (text.includes("acme/after-reload#high")) break
    }
    assert.match(text, /`swarm workers` role: `acme\/after-reload#high`/)
  })

  test("keeps OpenCode's built-in goal command, which the long-run playbooks use", async () => {
    const commands = (await server.get("/api/command", defaults)).map((command) => command.name)
    assert.ok(commands.includes("goal"))
  })
})
