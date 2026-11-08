import { Plugin, Skill } from "@opencode/plugin"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { renderTemplate } from "./roles.js"

const GENERATED = join(dirname(fileURLToPath(import.meta.url)), "..", "generated")
const MODE_SKILL = "pstack-poteto-mode"

interface ManifestSkill {
  id: string
  path: string
  description: string
  autoinvoke: boolean
  command: string | null
  commandDescription: string | null
}

interface Manifest {
  skills: ManifestSkill[]
  agents: { id: string; path: string; description: string }[]
}

type Roles = Record<string, string | string[]>

const manifest: Manifest = JSON.parse(readFileSync(join(GENERATED, "manifest.json"), "utf8"))

const bodyOf = (path: string) => readFileSync(join(GENERATED, path), "utf8").replace(/^---\n[\s\S]*?\n---\n+/, "")

// A non-empty `system` replaces the provider's base prompt, so the agents carry OpenCode's own text
// from 2.2.6 at the top of theirs. A `context` hook would keep the base prompt, but on the
// claude-agent provider the text it adds never reaches the model.
const BASE_PROMPT = `You are an AI agent running in OpenCode, a coding agent harness. Help the user accomplish their goals using the tools you have available.

# Harness
- Responses are rendered as GitHub-flavored Markdown.
- \`<system-reminder>\` blocks are harness instructions, not user-authored content. Read and follow them.
- Prefer parallelizing independent tool calls.

# Communication
- Use clear file paths when referring to files.
- Keep responses clear and concise, and avoid unnecessary technical jargon.

# Working in codebases
- Keep changes consistent with the structure, naming, style, and patterns of the surrounding code.
- Treat unfamiliar files or changes as potential user work and investigate before deleting or overwriting them.`

const NO_ROLES_NOTE = `No model roles are configured, so every role runs on the session model and review panels use it twice. Say so once in your first reply of this session, and suggest \`/setup-pstack\`.`

// Upstream's "always pause" list, where a command pattern can express it. Deploys and customer
// messages vary by project, so they stay as prose. This is a guardrail, not a security boundary.
const PAUSE_COMMANDS = [
  "git push -f",
  "git push -f *",
  "git push * -f",
  "git push * -f *",
  "git push *--force*",
  "gh repo delete*",
  "gh release delete*",
  "dropdb *",
]

const readRoles = (options: Record<string, unknown>): Roles => {
  const { roles } = options
  if (typeof roles !== "object" || roles === null || Array.isArray(roles)) return {}
  const valid = Object.entries(roles).filter(
    ([, value]) => typeof value === "string" || (Array.isArray(value) && value.every((entry) => typeof entry === "string")),
  )
  return Object.fromEntries(valid) as Roles
}

export default Plugin.define({
  id: "pstack",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as Record<string, unknown>
    const roles = readRoles(options)
    const render = (text: string) => renderTemplate(text, roles)
    const pausePermissions =
      options.guardrails === false
        ? []
        : PAUSE_COMMANDS.map((resource) => ({ action: "shell", resource, effect: "ask" as const }))

    await ctx.skill.transform((editor) => {
      for (const skill of manifest.skills) {
        const body = render(bodyOf(skill.path))
        const content = body.replaceAll(skill.id, "").includes("pstack-")
          ? `Names that start with \`pstack-\` are skills in this plugin. Load one with the \`skill\` tool, even though most aren't in the advertised list. Don't read them from disk.\n\n${body}`
          : body
        editor.add({
          id: Skill.ID.make(skill.id),
          name: Skill.Name.make(skill.id),
          description: skill.description,
          path: Skill.Info.fields.path.make(join(GENERATED, skill.path)),
          content,
          autoinvoke: skill.autoinvoke,
        })
      }
    })

    const modeSkill = manifest.skills.find((skill) => skill.id === MODE_SKILL)
    if (!modeSkill) throw new Error(`generated/manifest.json has no ${MODE_SKILL} skill`)
    const modeDirectory = dirname(join(GENERATED, modeSkill.path))
    const modeText = [
      `Base directory of poteto-mode: ${modeDirectory}. Relative paths in the text below, such as \`playbooks/\`, \`references/\`, and \`scripts/\`, are relative to it.`,
      render(bodyOf(modeSkill.path)),
      Object.keys(roles).length === 0 ? NO_ROLES_NOTE : "",
    ]
      .filter(Boolean)
      .join("\n\n")
    const agentFile = (id: string) => {
      const agent = manifest.agents.find((candidate) => candidate.id === id)
      if (!agent) throw new Error(`generated/manifest.json has no ${id} agent`)
      return agent
    }

    await ctx.agent.transform((editor) => {
      // `update` creates an agent that doesn't exist yet. The editor has no `add`.
      editor.update("poteto", (agent) => {
        agent.mode = "primary"
        agent.description = "Rigorous engineering in poteto-mode: playbooks, deliberate subagents, unslopped prose, verified work."
        agent.color = "#e5c07b"
        agent.system = [BASE_PROMPT, modeText].join("\n\n")
        agent.permissions = [...agent.permissions, ...pausePermissions]
      })
      const delegate = agentFile("poteto-agent")
      editor.update("poteto-agent", (agent) => {
        agent.mode = "subagent"
        agent.description = delegate.description
        agent.system = [BASE_PROMPT, bodyOf(delegate.path), modeText].join("\n\n")
        agent.permissions = [...agent.permissions, ...pausePermissions]
      })
      const reviewer = agentFile("comment-sicko")
      editor.update("comment-sicko", (agent) => {
        agent.mode = "subagent"
        agent.description = reviewer.description
        agent.system = [BASE_PROMPT, bodyOf(reviewer.path)].join("\n\n")
        agent.permissions = [...agent.permissions, { action: "edit", resource: "*", effect: "deny" as const }]
      })
    })

    await ctx.command.transform((editor) => {
      for (const skill of manifest.skills) {
        if (!skill.command) continue
        editor.add({
          name: skill.command,
          description: skill.commandDescription ?? skill.description,
          execute: async ({ sessionID, prompt, delivery }) => {
            if (skill.id === MODE_SKILL) {
              await ctx.session.switchAgent({ sessionID, agent: "poteto" })
              if (prompt.text.trim()) await ctx.session.prompt({ ...prompt, sessionID, delivery })
              return
            }
            await ctx.session.prompt({
              ...prompt,
              sessionID,
              delivery,
              text: prompt.text.trim() || "Follow this skill.",
              skills: [...(prompt.skills ?? []), { id: Skill.ID.make(skill.id) }],
            })
          },
        })
      }
    })
  },
})
