import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { renderRole, renderTemplate, unknownRoles } from "../src/roles.js"
import { checkTree } from "../sync/check.mjs"
import { applyPatches, parsePatches } from "../sync/patches.mjs"
import { applyRules } from "../sync/rules.mjs"

const lock = (entries = {}, accept = false) => ({ entries, next: {}, accept })
const patch = (body) => parsePatches(`=== a.md\n${body}\n`)

describe("patches", () => {
  test("replaces an exact sentence", () => {
    const problems = []
    const out = applyPatches("a.md", "one two three", patch("--- find\ntwo\n--- replace\n2\n--- end"), lock(), problems)
    assert.equal(out, "one 2 three")
    assert.deepEqual(problems, [])
  })

  test("replaces a span up to the first match of its end anchor", () => {
    const problems = []
    const out = applyPatches("a.md", "keep START x END y END keep", patch("--- from\nSTART\n--- to\nEND\n--- replace\nnew\n--- end"), lock(), problems)
    assert.equal(out, "keep new y END keep")
  })

  test("fails when upstream removed the text a patch targets", () => {
    const problems = []
    applyPatches("a.md", "reworded", patch("--- find\noriginal\n--- replace\nnew\n--- end"), lock(), problems)
    assert.match(problems[0], /text not found/)
  })

  test("fails when upstream rewords inside a patched span, until accepted", () => {
    const patches = patch("--- from\nSTART\n--- to\nEND\n--- replace\nnew\n--- end")
    const first = lock()
    applyPatches("a.md", "START old END", patches, first, [])
    const problems = []
    applyPatches("a.md", "START reworded END", patches, lock(first.next), problems)
    assert.match(problems[0], /upstream reworded/)
    const accepted = []
    applyPatches("a.md", "START reworded END", patches, lock(first.next, true), accepted)
    assert.deepEqual(accepted, [])
  })
})

describe("rules", () => {
  const context = { names: ["how", "unslop", "poteto-mode"], principles: ["prove-it-works"], principleDirs: ["principle-prove-it-works"], userFacing: false }

  test("routes skill names to namespaced IDs in agent-facing text", () => {
    assert.equal(applyRules("the **how** skill", context), "the **pstack-how** skill")
    assert.equal(applyRules("run `/unslop`", context), "run `pstack-unslop`")
    assert.equal(applyRules("the **prove-it-works** principle skill", context), "the **pstack-principle-prove-it-works** skill")
    assert.equal(applyRules("(principle-prove-it-works)", context), "(pstack-principle-prove-it-works)")
  })

  test("drops a command that repeats its skill", () => {
    assert.equal(applyRules("the **how** skill (`/how`)", context), "the **pstack-how** skill")
  })

  test("leaves the commands people type alone", () => {
    assert.equal(applyRules("start with `/poteto-mode`", context), "start with `/poteto-mode`")
    assert.equal(applyRules("run `/how` now", { ...context, userFacing: true }), "run `/how` now")
  })

  test("repoints relative links in every kind of file", () => {
    const expected = "[x](../../skills/pstack-how/SKILL.md)"
    assert.equal(applyRules("[x](../../skills/how/SKILL.md)", { ...context, userFacing: true }), expected)
    assert.equal(applyRules("[x](../how/SKILL.md)", context), "[x](../pstack-how/SKILL.md)")
    assert.equal(applyRules("[x](../../how/SKILL.md)", context), "[x](../../pstack-how/SKILL.md)")
  })

  test("maps Cursor's tool names", () => {
    assert.equal(applyRules("Spawn with `Task`", context), "Spawn with `subagent`")
    assert.equal(applyRules("If the Task tool rejects", context), "If the `subagent` tool rejects")
    assert.equal(applyRules("use `AskQuestion`", context), "use the `question` tool")
    assert.equal(applyRules("`subagent_type: generalPurpose`", context), '`agent: "general"`')
  })
})

describe("checks", () => {
  const check = (text, path = "skills/pstack-a/SKILL.md") =>
    checkTree(new Map([[path, text], ["skills/pstack-a/x.md", "x"]]), { skillIds: new Set(["pstack-a"]) })

  test("flags Cursor terms, unknown routes, and dead links", () => {
    assert.match(check("Open Cursor")[0], /Cursor/)
    assert.match(check("use pstack-missing")[0], /unknown skill/)
    assert.match(check("[x](./nope.md)")[0], /dead link/)
    assert.match(check("the **how** skill")[0], /unrouted/)
  })

  test("allows OpenCode's provider/model syntax and valid links", () => {
    assert.deepEqual(check("`opencode/claude-opus-5-5` and [x](./x.md) and pstack-a"), [])
  })

  test("keeps role placeholders out of files read straight from disk", () => {
    assert.match(check("{{role:swarm workers}}", "skills/pstack-a/references/r.md")[0], /only render in SKILL.md/)
  })
})

describe("roles", () => {
  test("renders a single role, a panel, and the fallback", () => {
    assert.equal(renderRole({ "swarm workers": "a/b#high" }, "swarm workers"), "`a/b#high`")
    assert.equal(renderRole({ "arena runners": ["a/b", "c/d"] }, "arena runners"), "`a/b`, `c/d`")
    assert.equal(renderRole({}, "swarm workers"), "the session model (omit `model`)")
    assert.equal(renderRole({}, "arena runners"), "the session model, twice (omit `model` on each)")
    assert.match(renderRole({}, "arena cross-judge pool"), /skip the judge/)
  })

  test("treats session as a panel seat that omits the model", () => {
    assert.equal(renderRole({ "arena runners": ["session", "c/d"] }, "arena runners"), "the session model (omit `model`), `c/d`")
  })

  test("finds unknown roles", () => {
    assert.deepEqual(unknownRoles("{{role:swarm workers}} {{role:nope}}"), ["nope"])
    assert.ok(!renderTemplate("{{roles:table}}", {}).includes("{{"))
  })
})
