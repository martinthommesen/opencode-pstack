import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { unknownRoles } from "../src/roles.js"

// Each term names Cursor-specific behavior that has to be mapped before a file ships.
const FORBIDDEN = [
  [/\bCursor\b/, "Cursor"],
  [/\.cursor\b|\bcursor-team-kit\b|cursor\.(com|sh)|cursor\/plugins/, "Cursor path or URL"],
  [/agent-transcripts/, "transcript path"],
  [/pstack-models|always-applied/, "model rule"],
  [/inherit-parent/, "inherit-parent alias"],
  [/generalPurpose|subagent_type|run_in_background|readonly: (true|false)|cloud_base_branch|environment: "/, "Task field"],
  [/AskQuestion/, "AskQuestion"],
  [/`Task`|\bTask (tool|subagent|call|spawn|error)\b/, "Task tool"],
  [/\/loop\b/, "/loop"],
  [/create-skill/, "create-skill"],
  [/\bcloud[- ](agent|VM|subagent)s?\b/i, "cloud agent"],
  [/(?<![\w/])(grok-\d|claude-(opus|sonnet|fable|haiku)-\d|gpt-\d[\w.-]*-(x?high|fast)|composer-)/, "hardcoded model"],
  [/fast or standard speed/, "fast mode"],
  [/built-in PR tool/, "built-in PR tool"],
  [/Custom Modes?\b|Option\+Enter|Alt\+Enter/, "Custom Mode"],
  [/make-bot-ui|automations\/benny|FOR_AGENTS|update_state|SendToUser/, "dropped feature"],
  [/`\/(visualize|in-cloud)`/, "unmapped command"],
]

const USER_FACING = /^(docs\/guide\/|skills\/pstack-poteto-help\/)/
const ROUTE = /\bpstack-([a-z0-9][a-z0-9-]*)/g
const NOT_SKILLS = new Set(["upstream"])
const LINK = /\]\(([^)\s]+)\)/g

export function checkTree(files, { outRoot, skillIds, knownOutside = [] }) {
  const problems = []
  const paths = new Set(files.keys())
  const exists = (path) => paths.has(path) || [...paths].some((candidate) => candidate.startsWith(`${path}/`))

  for (const [path, text] of files) {
    if (typeof text !== "string") continue
    const checkable = path.endsWith(".md") || path.endsWith(".sh")
    if (!checkable) continue
    const lines = text.split("\n")
    for (const [pattern, label] of FORBIDDEN) {
      lines.forEach((line, index) => {
        if (pattern.test(line)) problems.push(`${path}:${index + 1}: ${label}: ${excerpt(line, pattern)}`)
      })
    }
    if (!path.endsWith(".md")) continue
    for (const role of unknownRoles(text)) problems.push(`${path}: unknown role ${role}`)
    if (text.includes("{{role") && !path.endsWith("/SKILL.md")) problems.push(`${path}: role placeholders only render in SKILL.md, because other files are read straight from disk`)
    for (const [, target] of text.matchAll(LINK)) {
      const href = target.replace(/[#?].*/, "")
      if (!href || href === "url" || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("<")) continue
      const resolved = join(dirname(path), href).replace(/\/$/, "")
      if (resolved.startsWith("..") || !exists(resolved)) {
        if (!knownOutside.includes(resolved)) problems.push(`${path}: dead link ${target}`)
      }
    }
    if (USER_FACING.test(path)) continue
    for (const [, id] of text.matchAll(ROUTE)) {
      if (NOT_SKILLS.has(id) || id.endsWith("-") || skillIds.has(`pstack-${id}`)) continue
      problems.push(`${path}: route to unknown skill pstack-${id}`)
    }
    for (const [match, name] of text.matchAll(/\*\*([a-z][a-z0-9-]*)\*\*( principle)? skill\b/g)) {
      if (!name.startsWith("pstack-")) problems.push(`${path}: unrouted skill reference: ${match}`)
    }
  }
  return problems
}

function excerpt(line, pattern) {
  const at = line.search(pattern)
  return (at > 60 ? "…" : "") + line.slice(Math.max(0, at - 60), at + 80)
}

export const outPathExists = (root, path) => existsSync(resolve(root, path))
