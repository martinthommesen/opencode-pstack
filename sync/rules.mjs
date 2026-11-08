// Mechanical rewrites that apply to every Markdown file. Sentence-level changes live in patches.txt.

const escape = (name) => name.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")

const COMMON = [
  [/reasoning level and fast or standard speed/g, "reasoning level"],
  [/ \(from `cursor-team-kit`\)/g, ""],
  [/ from `cursor-team-kit`/g, ""],
  [/ from the `cursor-team-kit` plugin/g, ""],
  [/\bOpen a todolist\b/g, "Open a todo list with `todowrite` (keep it as a checklist in your replies when that tool is absent)"],
  [/\btodolist\b/g, "todo list"],
  [/`AskQuestion` tool/g, "`question` tool"],
  [/`AskQuestion`/g, "the `question` tool"],
  [/\ballow_multiple: true\b/g, "multiple: true"],
  [/`Task`/g, "`subagent`"],
  [/\bTask (tool|subagent|call|spawn)\b/g, "`subagent` $1"],
  [/`subagent_type: generalPurpose`/g, '`agent: "general"`'],
  [/subagent_type: "([a-z-]+)"/g, 'agent: "$1"'],
  [/`subagent_type`/g, "`agent`"],
  [/`generalPurpose`/g, "`general`"],
  [/`run_in_background: true`/g, "`background: true`"],
  [/~\/\.cursor\/skills/g, "~/.config/opencode/skills"],
  [/\.cursor\/skills/g, ".opencode/skills"],
  [/new skill via create-skill/g, "new skill"],
]

/** Rewrite skill names to their namespaced IDs. Only agent-facing text: people type the short commands. */
function rewriteRoutes(text, { names, principles }) {
  const name = names.map(escape).join("|")
  const principle = principles.map(escape).join("|")
  const typedByPeople = new Set(["poteto-mode", "setup-pstack"])
  const routable = names.filter((candidate) => !typedByPeople.has(candidate)).map(escape).join("|")

  return text
    .replace(new RegExp(`\\*\\*(${principle})\\*\\* principle skill`, "g"), "**pstack-principle-$1** skill")
    .replace(new RegExp(`(?<![\\w/-])principle-(${principle})\\b`, "g"), "pstack-principle-$1")
    .replace(new RegExp(`\\*\\*(${name})\\*\\*`, "g"), "**pstack-$1**")
    .replace(new RegExp(`\`(${name})\``, "g"), "`pstack-$1`")
    .replace(new RegExp(`\`/(${routable})\``, "g"), "`pstack-$1`")
    .replace(/(\*\*|`)(pstack-[a-z-]+)(\*\*|`) skill \(`\2`\)/g, "$1$2$3 skill")
}

/** Point relative links at the renamed skill folders, in every file. */
function rewriteLinks(text, { names, principleDirs }) {
  const dirs = [...names, ...principleDirs].map(escape).join("|")
  return text
    .replace(new RegExp(`\\]\\(((?:\\.\\./)+(?:skills/)?)(${dirs})(/[^)]*)?\\)`, "g"), (_, prefix, dir, rest = "") => `](${prefix}pstack-${dir}${rest})`)
}

export function applyRules(text, context) {
  let result = text
  for (const [pattern, replacement] of COMMON) result = result.replace(pattern, replacement)
  if (!context.userFacing) result = rewriteRoutes(result, context)
  return rewriteLinks(result, context)
}
