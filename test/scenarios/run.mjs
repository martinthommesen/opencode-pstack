#!/usr/bin/env node
// Runs pstack against real models, in throwaway repos, through the running OpenCode service. This
// spends real tokens, so it stays out of `npm test` and CI. Every check reads the raw session export
// rather than what the model says happened.
//
//   node test/scenarios/run.mjs --profile wiring [--only bugfix,swarm]
//   node test/scenarios/run.mjs --profile real --only bugfix

import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { REPO } from "../harness.mjs"
import { SCENARIOS } from "./scenarios.mjs"

const args = process.argv.slice(2)
const option = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback)

const CHEAP = { providerID: "opencode-go", id: "deepseek-v4.1-flash", variant: "high" }
const OPUS = { providerID: "claude-agent", id: "opus", variant: "high" }
const ref = ({ providerID, id, variant }) => `${providerID}/${id}#${variant}`

const PROFILES = {
  wiring: { session: CHEAP, judgment: CHEAP, code: CHEAP, maxTokens: 900_000, maxMinutes: 15 },
  real: { session: OPUS, judgment: OPUS, code: CHEAP, maxTokens: 4_000_000, maxMinutes: 30 },
}
const profileName = option("profile", "wiring")
const profile = PROFILES[profileName]
if (!profile) throw new Error(`Unknown profile ${profileName}`)

function rolesFor({ judgment, code }) {
  const j = ref(judgment)
  const c = ref(code)
  return {
    "feature, refactoring": c,
    "bug-fix": c,
    "perf-issue": c,
    hillclimb: c,
    "judgment and prose": j,
    "hardest tasks": j,
    "how explorer": c,
    "how explainer": j,
    "why investigators": c,
    "why synthesizer": j,
    "reflect tooling": c,
    "reflect judgment, divergent, synthesizer": j,
    "arena runners": [j, c],
    "arena cross-judge pool": [j, c],
    "swarm workers": c,
    "architect runners": [j, c],
    "interrogate reviewers": [j, c],
  }
}

function api(operation, { params = {}, data } = {}) {
  const command = ["api", ...operation.split(" ")]
  for (const [key, value] of Object.entries(params)) command.push("--param", `${key}=${value}`)
  if (data !== undefined) command.push("--data", JSON.stringify(data))
  const output = execFileSync("opencode", command, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })
  if (!output.trim()) return undefined
  const parsed = JSON.parse(output)
  return parsed?.data ?? parsed
}

const sh = (cwd, ...command) => execFileSync(command[0], command.slice(1), { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()

function exportSession(id) {
  const output = execFileSync("opencode", ["session", "export", id], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })
  return JSON.parse(output)
}

const childrenOf = (id) => {
  const page = api("session.list", { params: { parentID: id, limit: 100 } })
  return Array.isArray(page) ? page : (page?.items ?? [])
}

/** The session and all its descendants. */
function tree(id) {
  const seen = []
  const visit = (sessionID) => {
    seen.push(sessionID)
    for (const child of childrenOf(sessionID)) visit(child.id)
  }
  visit(id)
  return seen
}

const tokensOf = (info) => {
  const t = info.tokens ?? {}
  return (t.input ?? 0) + (t.output ?? 0) + (t.reasoning ?? 0) + (t.cache?.read ?? 0) + (t.cache?.write ?? 0)
}

/** Answer whatever blocks a headless run, and record it. */
function settlePrompts(sessionIDs, policy, record) {
  for (const sessionID of sessionIDs) {
    for (const request of api("session.permission.list", { params: { sessionID } }) ?? []) {
      const decision = policy.permission?.(request) ?? "reject"
      record.permissions.push({ sessionID, action: request.action, resources: request.resources, agent: request.agent, decision })
      api("session.permission.reply", { params: { sessionID, requestID: request.id }, data: { decision, ...(decision === "reject" ? { message: "Denied by the scenario harness. Continue without it, and say so." } : {}) } })
    }
    for (const form of api("session.form.list", { params: { sessionID } }) ?? []) {
      const answers = policy.form ? policy.form(form) : firstChoices(form)
      record.forms.push({ sessionID, title: form.title, fields: form.fields, answers })
      api("session.form.reply", { params: { sessionID, formID: form.id }, data: answers })
    }
  }
}

function firstChoices(form) {
  const answer = {}
  for (const field of form.fields) {
    const options = field.options ?? []
    const preferred = options.find((option) => /large|recommended|accept|approve|yes/i.test(`${option.label} ${option.description ?? ""}`)) ?? options[0]
    const value = preferred?.value ?? preferred?.label ?? ""
    if (field.type === "multiselect") answer[field.key] = value ? [value] : []
    else if (field.type === "boolean") answer[field.key] = true
    else answer[field.key] = value || "Accept what you recommend."
  }
  return { answer }
}

async function waitForRun(sessionID, limits, policy, record) {
  const started = Date.now()
  let quietSince = null
  let lastFingerprint = ""
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 5000))
    const ids = tree(sessionID)
    settlePrompts(ids, policy, record)
    const infos = ids.map((id) => api("session.get", { params: { sessionID: id } }))
    const tokens = infos.reduce((sum, info) => sum + tokensOf(info), 0)
    const minutes = (Date.now() - started) / 60000
    const exports = ids.map(exportSession)
    const idle = exports.every((session) => session.messages.at(-1)?.type === "idle")
    const fingerprint = exports.map((session) => session.messages.length).join(",")
    if (idle && fingerprint === lastFingerprint) quietSince ??= Date.now()
    else quietSince = null
    lastFingerprint = fingerprint
    // A finished background subagent or shell wakes the parent, so idle has to hold for a while.
    if (quietSince && Date.now() - quietSince > (policy.quietMs ?? 25000)) return { tokens, minutes, stopped: null }
    if (tokens > limits.maxTokens || minutes > limits.maxMinutes) {
      for (const id of ids) {
        try {
          api("session.interrupt", { params: { sessionID: id, resume: false } })
        } catch {}
      }
      return { tokens, minutes, stopped: tokens > limits.maxTokens ? `token budget (${limits.maxTokens})` : `time budget (${limits.maxMinutes}m)` }
    }
  }
}

/**
 * A global install registers the same plugin ID, and a project config can't turn off only one of two
 * plugins that share an ID. So scenarios load a copy of this checkout under its own ID, and turn off
 * `pstack` for their folders only.
 */
function stagePlugin(root) {
  const directory = join(root, "plugin-under-test")
  for (const path of ["src", "generated", "package.json"]) cpSync(join(REPO, path), join(directory, path), { recursive: true })
  symlinkSync(join(REPO, "node_modules"), join(directory, "node_modules"))
  const entry = join(directory, "src/index.ts")
  const source = readFileSync(entry, "utf8")
  if (!source.includes('id: "pstack",')) throw new Error("src/index.ts no longer declares the pstack plugin ID")
  writeFileSync(entry, source.replace('id: "pstack",', 'id: "pstack-under-test",'))
  return directory
}

/** Prove the scenario measures this checkout, not a published copy. */
function waitForPlugin(directory) {
  const deadline = Date.now() + 90_000
  let path
  while (Date.now() < deadline) {
    const skills = api(`GET /api/skill?location[directory]=${encodeURIComponent(directory)}`) ?? []
    path = skills.find((skill) => skill.id === "pstack-arena")?.path
    if (path?.startsWith(`${pluginUnderTest}/`)) return
    execFileSync("sleep", ["1"])
  }
  throw new Error(`pstack from ${pluginUnderTest} did not load in ${directory}. Last path: ${path}`)
}

/** Flatten an export into what the checks read. */
function summarize(session) {
  const messages = session.messages ?? []
  const toolCalls = messages.flatMap((message) =>
    (message.content ?? [])
      .filter((part) => part.type === "tool")
      .map((part) => ({ name: part.name, input: part.state?.input ?? {}, output: String(part.state?.output ?? part.state?.error ?? ""), status: part.state?.status, agent: message.agent })),
  )
  const text = messages.filter((message) => message.type === "assistant").flatMap((message) => message.content ?? []).filter((part) => part.type === "text").map((part) => part.text)
  return {
    id: session.info?.id,
    agent: session.info?.agent,
    model: messages.find((message) => message.type === "assistant")?.model,
    agents: [...new Set(messages.filter((message) => message.type === "assistant").map((message) => message.agent))],
    toolCalls,
    text,
    finalText: text.at(-1) ?? "",
    synthetic: messages.filter((message) => message.type === "synthetic").map((message) => ({ metadata: message.metadata, text: message.text })),
    userTexts: messages.filter((message) => message.type === "user").map((message) => message.text),
    last: messages.at(-1),
  }
}

async function runScenario(scenario, root) {
  const directory = join(root, scenario.name)
  mkdirSync(directory, { recursive: true })
  sh(directory, "git", "init", "-q", "-b", "main", ".")
  sh(directory, "git", "config", "user.email", "scenario@example.invalid")
  sh(directory, "git", "config", "user.name", "Scenario")
  scenario.seed?.({ directory, sh, write: (path, text) => {
    mkdirSync(join(directory, path, ".."), { recursive: true })
    writeFileSync(join(directory, path), text)
  } })
  if (sh(directory, "git", "status", "--porcelain")) {
    sh(directory, "git", "add", "-A")
    sh(directory, "git", "commit", "-q", "-m", "Seed")
  }
  scenario.afterCommit?.({ directory, sh, write: (path, text) => writeFileSync(join(directory, path), text) })

  const worktrees = join(root, "worktrees")
  const config = {
    $schema: "https://opencode.ai/config.json",
    plugins: ["-pstack", { package: pluginUnderTest, options: { roles: { ...rolesFor(profile), ...scenario.roles } } }],
    experimental: { subagent_depth: 3, todo: true },
    worktree: { directory: worktrees },
    // Keep the agents inside this run's folder, and away from real remotes.
    permissions: [
      { action: "external_directory", resource: "*", effect: "deny" },
      { action: "external_directory", resource: `${root}/**`, effect: "allow" },
      { action: "external_directory", resource: `${REPO}/**`, effect: "allow" },
      { action: "external_directory", resource: `${tmpdir()}/**`, effect: "allow" },
      { action: "shell", resource: "gh *", effect: "deny" },
      { action: "edit", resource: `${REPO}/**`, effect: "deny" },
      { action: "edit", resource: `${pluginUnderTest}/**`, effect: "deny" },
      { action: "webfetch", resource: "*", effect: "deny" },
      { action: "websearch", resource: "*", effect: "deny" },
      ...(scenario.permissions ?? []),
    ],
  }
  mkdirSync(join(directory, ".opencode"), { recursive: true })
  writeFileSync(join(directory, ".opencode/opencode.json"), JSON.stringify(config, null, 2))
  writeFileSync(join(directory, ".git/info/exclude"), ".opencode/\n", { flag: "a" })

  waitForPlugin(directory)

  const session = api("session.create", {
    data: { title: `pstack scenario ${scenario.name}`, location: { directory }, agent: scenario.agent ?? "build", model: profile.session },
  })
  const record = { permissions: [], forms: [] }
  const limits = { maxTokens: scenario.maxTokens ?? profile.maxTokens, maxMinutes: scenario.maxMinutes ?? profile.maxMinutes }
  if (scenario.command) api("session.command", { params: { sessionID: session.id }, data: { name: scenario.command, text: scenario.text ?? "" } })
  else api("session.prompt", { params: { sessionID: session.id }, data: { text: scenario.text } })

  const outcome = await waitForRun(session.id, limits, scenario, record)
  const ids = tree(session.id)
  const exports = ids.map(exportSession)
  const parent = summarize(exports[0])
  const children = exports.slice(1).map(summarize)
  const context = { directory, root, parent, children, all: [parent, ...children], record, outcome, profile, roles: { ...rolesFor(profile), ...scenario.roles }, ref, sh, existsSync, readFileSync, session }
  const checks = []
  const check = (name, ok, detail = "") => checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 400) })
  try {
    scenario.check(context, check)
  } catch (error) {
    check("check code ran", false, error.stack)
  }
  check("finished within budget", !outcome.stopped, outcome.stopped ?? "")

  const infos = ids.map((id) => api("session.get", { params: { sessionID: id } }))
  const result = {
    scenario: scenario.name,
    profile: profileName,
    minutes: Number(outcome.minutes.toFixed(1)),
    sessions: ids.length,
    tokens: infos.reduce((sum, info) => sum + tokensOf(info), 0),
    cost: infos.reduce((sum, info) => sum + (info.cost ?? 0), 0),
    byModel: tallyByModel(exports),
    checks,
    permissions: record.permissions,
    forms: record.forms.map(({ title, answers }) => ({ title, answers })),
    finalText: parent.finalText.slice(0, 1800),
    ids,
  }
  return { result, exports }
}

function tallyByModel(exports) {
  const tally = {}
  for (const session of exports) {
    for (const message of session.messages ?? []) {
      if (message.type !== "assistant" || !message.model) continue
      const key = `${message.model.providerID}/${message.model.id}${message.model.variant ? `#${message.model.variant}` : ""}`
      tally[key] ??= { tokens: 0, cost: 0 }
      const t = message.tokens ?? {}
      tally[key].tokens += (t.input ?? 0) + (t.output ?? 0) + (t.reasoning ?? 0) + (t.cache?.read ?? 0) + (t.cache?.write ?? 0)
      tally[key].cost += message.cost ?? 0
    }
  }
  return tally
}

const only = option("only")?.split(",")
const selected = SCENARIOS.filter((scenario) => (only ? only.includes(scenario.name) : scenario.profiles?.includes(profileName) ?? true))
const root = realpathSync(mkdtempSync(join(tmpdir(), "pstack-scenario-")))
const pluginUnderTest = stagePlugin(root)
const outDir = join(REPO, ".scenario-runs", `${profileName}-${new Date().toISOString().replace(/[:.]/g, "-")}`)
mkdirSync(outDir, { recursive: true })

let failures = 0
for (const scenario of selected) {
  process.stdout.write(`\n=== ${scenario.name} (${profileName})\n`)
  try {
    const { result, exports } = await runScenario(scenario, root)
    writeFileSync(join(outDir, `${scenario.name}.json`), JSON.stringify(result, null, 2))
    writeFileSync(join(outDir, `${scenario.name}.export.json`), JSON.stringify(exports))
    for (const { name, ok, detail } of result.checks) {
      if (!ok) failures += 1
      process.stdout.write(`  ${ok ? "PASS" : "FAIL"} ${name}${!ok && detail ? ` :: ${detail}` : ""}\n`)
    }
    const models = Object.entries(result.byModel).map(([model, { tokens, cost }]) => `${model}=${tokens}tok/$${cost.toFixed(4)}`).join(" ")
    process.stdout.write(`  ${result.minutes}m, ${result.sessions} session(s), ${models}\n`)
    if (!args.includes("--keep")) {
      try {
        execFileSync("opencode", ["session", "delete", result.ids[0]], { stdio: "ignore" })
      } catch {}
    }
  } catch (error) {
    failures += 1
    process.stdout.write(`  ERROR ${error.stack}\n`)
  }
}
process.stdout.write(`\n${failures} failure(s). Results in ${outDir}\n`)
if (!args.includes("--keep")) rmSync(root, { recursive: true, force: true })
else process.stdout.write(`Kept repos in ${root}\n`)
process.exitCode = failures > 0 ? 1 : 0
