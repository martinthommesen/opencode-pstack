// Shared by the plugin at load time and the generator's checks, so this stays plain JavaScript.

/** Roles that fan out to one subagent per entry. */
export const PANEL_ROLES = new Set([
  "arena runners",
  "arena cross-judge pool",
  "architect runners",
  "interrogate reviewers",
])

export const ROLES = [
  "feature, refactoring",
  "bug-fix",
  "perf-issue",
  "hillclimb",
  "judgment and prose",
  "hardest tasks",
  "how explorer",
  "how explainer",
  "why investigators",
  "why synthesizer",
  "reflect tooling",
  "reflect judgment, divergent, synthesizer",
  "arena runners",
  "arena cross-judge pool",
  "swarm workers",
  "architect runners",
  "interrogate reviewers",
]

const SESSION = "session"

const asEntries = (value) => (Array.isArray(value) ? value : value ? [value] : [])

/** A role's configured models. An empty list means the role runs on the session model. */
export function roleEntries(roles, role) {
  return asEntries(roles?.[role]).filter((entry) => entry !== SESSION)
}

export function renderRole(roles, role) {
  const entries = asEntries(roles?.[role])
  const real = entries.filter((entry) => entry !== SESSION)
  const panel = PANEL_ROLES.has(role)
  if (real.length === 0) {
    if (role === "arena cross-judge pool") return "no model configured, so skip the judge and say so"
    return panel ? "the session model, twice (omit `model` on each)" : "the session model (omit `model`)"
  }
  return entries
    .map((entry) => (entry === SESSION ? "the session model (omit `model`)" : `\`${entry}\``))
    .join(", ")
}

export function renderRoleTable(roles) {
  const rows = ROLES.map((role) => `| \`${role}\` | ${renderRole(roles, role)} |`)
  return ["| Role | Model |", "| --- | --- |", ...rows].join("\n")
}

const PLACEHOLDER = /\{\{role:([^}]+)\}\}|\{\{roles:table\}\}/g

export function renderTemplate(text, roles) {
  return text.replace(PLACEHOLDER, (match, role) => (role ? renderRole(roles, role) : renderRoleTable(roles)))
}

export function unknownRoles(text) {
  return [...text.matchAll(PLACEHOLDER)].map((match) => match[1]).filter((role) => role && !ROLES.includes(role))
}
