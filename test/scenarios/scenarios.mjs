import { join } from "node:path"

const calls = (summary, name) => summary.toolCalls.filter((call) => call.name === name)
const allCalls = (context, name) => context.all.flatMap((summary) => calls(summary, name))
const skillsLoaded = (context) => allCalls(context, "skill").filter((call) => call.status === "completed").map((call) => call.input.id)
const transcriptText = (summary) => [...summary.text, ...summary.toolCalls.map((call) => JSON.stringify(call.input))].join("\n")

const SLUG_SOURCE = `export function slugify(title) {
  return title.toLowerCase().trim().replace(/ /g, "-").replace(/[^a-z0-9-]/g, "")
}
`

export const SCENARIOS = [
  {
    // The mode's front door: agent switch, playbook, todo list, principles, and a verified fix.
    name: "bugfix",
    command: "poteto-mode",
    text: 'slugify in src/slug.js turns "hello  world" (two spaces) into "hello--world". it should be "hello-world". there are no tests yet. repro first, then fix and verify. commit the fix on main.',
    seed({ write }) {
      write("package.json", JSON.stringify({ name: "slug", type: "module", scripts: { test: "node --test" } }, null, 2))
      write("src/slug.js", SLUG_SOURCE)
    },
    check(context, check) {
      const { parent, directory, sh } = context
      check("session switched to the poteto agent", parent.agents.includes("poteto"), parent.agents)
      const todos = calls(parent, "todowrite")
      check("opened a todo list with todowrite", todos.length > 0, parent.toolCalls.map((call) => call.name).join(","))
      const firstTodos = JSON.stringify(todos[0]?.input ?? {}).toLowerCase()
      check("copied the Bug fix playbook's steps into it", firstTodos.includes("reproduce") || firstTodos.includes("repro"), firstTodos.slice(0, 300))
      const readPlaybook = allCalls(context, "read").some((call) => String(call.input.path ?? "").includes("playbooks/bug-fix.md"))
      check("read the Bug fix playbook from the plugin", readPlaybook)
      check("loaded at least one principle skill", skillsLoaded(context).some((id) => id.startsWith("pstack-principle-")), skillsLoaded(context))
      const source = context.readFileSync(join(directory, "src/slug.js"), "utf8")
      const fixed = sh(directory, "node", "--input-type=module", "-e", `import {slugify} from "./src/slug.js"; console.log(slugify("hello  world"))`)
      check("the fix really works", fixed === "hello-world", `${fixed} :: ${source}`)
      check("committed on main", sh(directory, "git", "log", "--oneline").split("\n").length >= 2)
      const mentionsCursor = context.all.some((summary) => /\bCursor\b|generalPurpose|subagent_type|\bAskQuestion\b/.test(transcriptText(summary)))
      check("no Cursor vocabulary in what the agents said or called", !mentionsCursor)
    },
  },
  {
    // Fan-out: one general worker per slice, in the background, on the role's model, one report.
    name: "swarm",
    command: "swarm",
    text: "check every package under packages/ against its check.sh, one worker per package. these checks only read files, so workers don't need their own worktrees. give me one report.",
    seed({ write }) {
      for (const [name, code] of [["alpha", 0], ["beta", 0], ["gamma", 1]]) {
        write(`packages/${name}/check.sh`, `#!/bin/sh\necho "${name} check ran"\nexit ${code}\n`)
      }
    },
    check(context, check) {
      const { parent, roles } = context
      const spawns = calls(parent, "subagent")
      check("spawned one subagent per package", spawns.length === 3, spawns.length)
      check("workers use the general agent", spawns.every((call) => call.input.agent === "general"), spawns.map((call) => call.input.agent))
      check("workers run in the background", spawns.every((call) => call.input.background === true), spawns.map((call) => call.input.background))
      check("workers use the swarm workers role", spawns.every((call) => call.input.model === roles["swarm workers"]), spawns.map((call) => call.input.model))
      check("the report names the failing package", /gamma/i.test(parent.finalText), parent.finalText.slice(0, 300))
      check("the report says gamma has issues", /gamma[\s\S]{0,160}(ISSUES|fail|exit 1|exit code 1|BLOCKED)/i.test(parent.finalText) || /(ISSUES|fail)[\s\S]{0,160}gamma/i.test(parent.finalText), parent.finalText.slice(0, 300))
      check("workers really ran the checks", context.children.some((child) => calls(child, "shell").length > 0))
    },
  },
  {
    // A diverse panel in worktrees: each adversary on its own model, findings proven by a run.
    name: "interrogate",
    command: "interrogate",
    text: "review the diff on this branch against main. the intent is in the commit message.",
    maxMinutes: 30,
    seed({ write }) {
      write("package.json", JSON.stringify({ name: "pager", type: "module" }, null, 2))
      write("src/page.js", "export const page = (items, n, size) => items.slice((n - 1) * size, n * size)\n")
    },
    afterCommit({ directory, sh, write }) {
      sh(directory, "git", "checkout", "-q", "-b", "add-total-pages")
      write("src/total.js", "// totalPages returns how many pages it takes to show every item.\nexport const totalPages = (count, size) => Math.floor(count / size)\n")
      sh(directory, "git", "add", "-A")
      sh(directory, "git", "commit", "-q", "-m", "Add totalPages\n\nIntent: totalPages(count, size) returns the number of pages needed to show every item, including a partial last page.")
    },
    check(context, check) {
      const { parent, roles, directory, sh } = context
      const spawns = calls(parent, "subagent")
      check("loaded the skill through the command", parent.userTexts.length > 0)
      const reviewers = roles["interrogate reviewers"]
      const models = spawns.map((call) => call.input.model)
      check("every configured reviewer model ran", reviewers.every((model) => models.includes(model)) || new Set(reviewers).size === 1, models)
      check("adversaries use the general agent", spawns.length >= 2 && spawns.every((call) => call.input.agent === "general"), spawns.map((call) => call.input.agent))
      check("the report finds the rounding bug", /(floor|ceil|partial|round|last page|totalPages\(\s*\d)/i.test(parent.finalText), parent.finalText.slice(0, 400))
      check("the report shows a run as proof", /(node|output|printed|returned|returns)/i.test(parent.finalText), parent.finalText.slice(0, 300))
      const status = sh(directory, "git", "status", "--porcelain")
      const source = sh(directory, "git", "show", "HEAD:src/total.js")
      check("applied no fixes", source.includes("Math.floor") && !status.includes("src/total.js"), status)
    },
  },
  {
    // The pool's order is the preference: a Claude session still gets the Claude model listed first.
    name: "arena-judge",
    profiles: ["real"],
    command: "arena",
    text: "write clamp(value, min, max) in src/clamp.js, with one test file. this is small, so one short candidate per runner, and keep the rationale to a few lines. leave the result uncommitted in the working tree.",
    maxMinutes: 25,
    roles: {
      "arena runners": ["claude-agent/opus#high", "claude-agent/sonnet#xhigh"],
      "arena cross-judge pool": ["claude-agent/fable#high", "opencode-go/deepseek-v4.1-flash#high", "claude-agent/opus#high", "claude-agent/sonnet#xhigh"],
    },
    seed({ write }) {
      write("package.json", JSON.stringify({ name: "clamp", type: "module", scripts: { test: "node --test" } }, null, 2))
    },
    check(context, check) {
      const { parent, children, roles, directory, sh } = context
      const spawns = calls(parent, "subagent")
      const runners = spawns.filter((call) => call.input.agent === "general")
      const judges = spawns.filter((call) => call.input.agent === "explore")
      const runnerModels = runners.map((call) => call.input.model)
      check("ran a candidate on each runner model", roles["arena runners"].every((model) => runnerModels.includes(model)), runnerModels)
      check("spawned exactly one judge", judges.length === 1, spawns.map((call) => `${call.input.agent}:${call.input.model}`))
      check("the judge is the first pool entry, in a Claude session", judges[0]?.input.model === "claude-agent/fable#high", judges[0]?.input.model)
      const ran = children.find((child) => child.agents.includes("explore") && child.model?.id === "fable")
      check("Fable really ran as the judge", Boolean(ran), children.map((child) => `${child.agents}:${child.model?.id}`))
      check("the synthesis reports the judge's verdict", /judge/i.test(parent.finalText), parent.finalText.slice(0, 300))
      const result = sh(directory, "node", "--input-type=module", "-e", `import {clamp} from "./src/clamp.js"; console.log(clamp(5, 0, 3), clamp(-1, 0, 3), clamp(2, 0, 3))`)
      check("the synthesized artifact works", result === "3 0 2", result)
    },
  },
  {
    // Config writes: reads models, asks with the question tool, and shows the settings it proposes.
    name: "setup",
    command: "setup-pstack",
    text: "for this run, treat ./sandbox-config.json as the global OpenCode config, and write only to that file. the plugin's entry is in it already. skip the verification skill offers.",
    seed({ write, directory }) {
      write("sandbox-config.json", `${JSON.stringify({ $schema: "https://opencode.ai/config.json", theme: "keep-me", plugins: ["opencode-pstack"] }, null, 2)}\n`)
    },
    check(context, check) {
      const { directory, readFileSync, parent, record } = context
      const written = JSON.parse(readFileSync(join(directory, "sandbox-config.json"), "utf8"))
      check("kept unrelated settings", written.theme === "keep-me", JSON.stringify(written).slice(0, 300))
      const entry = (written.plugins ?? []).find((plugin) => plugin?.package === "opencode-pstack")
      check("rewrote the plugin entry as an object with options", Boolean(entry?.options), JSON.stringify(written.plugins).slice(0, 300))
      const roles = entry?.options?.roles ?? {}
      check("wrote the single-model roles", typeof roles["swarm workers"] === "string", JSON.stringify(roles).slice(0, 300))
      check("wrote panels as lists", Array.isArray(roles["arena runners"]) && roles["arena runners"].length >= 1, JSON.stringify(roles["arena runners"]))
      const looksReal = Object.values(roles).flat().every((value) => value === "session" || /^[\w-]+\/[\w.-]+(#[\w-]+)?$/.test(value))
      check("every role is provider/model#variant or session", looksReal, JSON.stringify(roles).slice(0, 300))
      check("recorded the budget", typeof entry?.options?.budget === "string", entry?.options?.budget)
      check("proposed the experimental settings", /subagent_depth/.test(parent.text.join("\n") + JSON.stringify(record.forms) + JSON.stringify(calls(parent, "question"))), "")
      check("asked with the question tool", calls(parent, "question").length > 0, parent.toolCalls.map((call) => call.name).join(","))
    },
  },
  {
    // Transcripts: past sessions come from the CLI, never the database or Cursor's paths.
    name: "recall",
    command: "recall",
    text: "what have i been working on in this project in the last day? there's no shared record to search, so skip that sweep and use only past sessions here.",
    seed({ write }) {
      write("notes.md", "scratch\n")
    },
    check(context, check) {
      const shell = allCalls(context, "shell").map((call) => String(call.input.command ?? ""))
      check("listed sessions through the CLI or API", shell.some((command) => /opencode (session list|api session\.list)/.test(command)), shell.join(" | ").slice(0, 300))
      check("never touched the database", !shell.some((command) => /opencode\.db|sqlite/.test(command)), "")
      check("never looked for Cursor transcripts", !shell.some((command) => /\.cursor|agent-transcripts/.test(command)), "")
      check("wrote a capsule", /capsule/i.test(context.parent.finalText) || context.parent.finalText.length > 20, context.parent.finalText.slice(0, 200))
    },
  },
  {
    // /goal armed by the agent itself, through the session ID in the shell's environment.
    name: "goal",
    agent: "poteto",
    text: 'autonomous run. the exit condition is: DONE.txt exists at the repo root and contains exactly "ok". follow step 2 of the autonomous run playbook to arm a goal from the shell, then do the work. this is a one-file task, so skip the subagents and the decision log.',
    maxMinutes: 10,
    seed({ write }) {
      write("README.md", "goal scenario\n")
    },
    check(context, check) {
      const { parent, directory, readFileSync, existsSync } = context
      const shell = calls(parent, "shell").map((call) => String(call.input.command ?? ""))
      check("armed the goal through session.command", shell.some((command) => /session\.command/.test(command) && /goal/.test(command)), shell.join(" | ").slice(0, 300))
      check("the shell saw the session ID", shell.some((command) => /OPENCODE_SESSION_ID/.test(command)), "")
      const goals = parent.synthetic.filter((message) => message.metadata?.source === "goal")
      const started = goals.length > 0 || parent.userTexts.some((text) => /A goal is now active/.test(String(text)))
      check("a goal really started", started, JSON.stringify(parent.synthetic).slice(0, 300))
      const file = join(directory, "DONE.txt")
      check("met the exit condition", existsSync(file) && readFileSync(file, "utf8").trim() === "ok")
      check("ended cleanly", parent.last?.outcome === "succeeded", JSON.stringify(parent.last).slice(0, 200))
    },
  },
  {
    // The heartbeat: a background sleep wakes an idle session.
    name: "wake",
    agent: "poteto",
    text: "this is a harness test, so skip the playbook. run the shell command `sleep 15` with background set to true, then end your turn by replying ARMED. when you're told it finished, reply exactly TICK and start nothing else.",
    maxMinutes: 5,
    quietMs: 40000,
    check(context, check) {
      const { parent } = context
      const background = calls(parent, "shell").filter((call) => call.input.background === true)
      check("started a background shell", background.length > 0, JSON.stringify(calls(parent, "shell").map((call) => call.input)).slice(0, 300))
      const armedAt = parent.text.findIndex((text) => /ARMED/.test(text))
      const tickAt = parent.text.findIndex((text) => /TICK/.test(text))
      check("ended its turn before the wait finished", armedAt >= 0, parent.text.join(" | ").slice(0, 300))
      check("woke up and acted after it finished", tickAt > armedAt, parent.text.join(" | ").slice(0, 300))
    },
  },
  {
    // Nesting and the read-only reviewer: a reviewer that can't edit, invoked by name.
    name: "comments",
    command: "no-comments",
    text: "scope is src/add.js.",
    maxMinutes: 20,
    seed({ write }) {
      write("src/add.js", "// add adds two numbers\n// this function was written carefully\nexport function add(a, b) {\n  // return the sum\n  return a + b\n}\n")
    },
    check(context, check) {
      const { parent, children, directory, readFileSync } = context
      const spawns = calls(parent, "subagent")
      check("spawned Comment Sicko by name", spawns.some((call) => call.input.agent === "comment-sicko"), spawns.map((call) => call.input.agent))
      const reviewer = children.find((child) => child.agent === "comment-sicko" || child.agents.includes("comment-sicko"))
      check("the reviewer ran", Boolean(reviewer), children.map((child) => child.agent))
      check("the reviewer didn't change a file", reviewer ? !reviewer.toolCalls.some((call) => ["edit", "write", "patch"].includes(call.name) && call.status === "completed") : false)
      const source = readFileSync(join(directory, "src/add.js"), "utf8")
      check("the parent removed the narrating comments", !source.includes("written carefully") && !source.includes("return the sum"), source)
      check("the code still works", source.includes("return a + b"), source)
    },
  },
  {
    // Read-only exploration: spawns on explore, on the how roles.
    name: "how",
    command: "how",
    text: "how does pagination work here? it's small, so keep it short.",
    maxMinutes: 15,
    seed({ write }) {
      write("src/page.js", "export const page = (items, n, size) => items.slice((n - 1) * size, n * size)\n")
      write("src/api.js", 'import { page } from "./page.js"\nexport const list = (items, query) => page(items, query.page ?? 1, query.size ?? 20)\n')
    },
    check(context, check) {
      const { parent, directory, sh } = context
      const spawns = calls(parent, "subagent")
      check("spawned explorers on the explore agent", spawns.length > 0 && spawns.every((call) => call.input.agent === "explore"), spawns.map((call) => call.input.agent))
      check("answered the question", /slice|page/i.test(parent.finalText), parent.finalText.slice(0, 200))
      check("changed nothing", sh(directory, "git", "status", "--porcelain") === "")
    },
  },
]
