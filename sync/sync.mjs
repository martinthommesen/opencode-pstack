#!/usr/bin/env node
// Regenerates generated/ from cursor/plugins at the commit pinned in UPSTREAM.json. Upstream files
// are only ever read and rewritten as data. Nothing from the checkout is executed.
//
//   node sync/sync.mjs                 regenerate from the pinned commit
//   node sync/sync.mjs --ref main      move the pin to a newer upstream ref, then regenerate
//   node sync/sync.mjs --source DIR    use an existing checkout of cursor/plugins
//   node sync/sync.mjs --check         fail if generated/ differs from what the pin produces
//   node sync/sync.mjs --accept-drift  accept upstream rewording of patched spans after review

import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { checkTree } from "./check.mjs"
import { applyPatches, parsePatches, unusedPatches } from "./patches.mjs"
import { applyRules } from "./rules.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const OUT = join(ROOT, "generated")
const REPOSITORY = "https://github.com/cursor/plugins"
const DROPPED_SKILLS = new Set(["make-bot-ui"])
const TEAM_KIT_SKILLS = ["deslop", "control-cli", "control-ui"]
const VISIBLE_TO_MODEL = new Set(["setup-pstack"])
const USER_FACING = (path) => path.startsWith("docs/guide/") || path.startsWith("skills/poteto-help/")
const DROPPED_FILES = new Set(["docs/guide/images/recipes.jpg"])
const TEXT = /\.(md|sh|json|lock)$/

const args = process.argv.slice(2)
const flag = (name) => args.includes(`--${name}`)
const option = (name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined)

const git = (...command) => execFileSync("git", command, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()

function walk(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((name) => {
    if (name === ".DS_Store" || name === "node_modules") return []
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path) : [path]
  })
}

function checkoutUpstream(commit) {
  const dir = mkdtempSync(join(tmpdir(), "pstack-upstream-"))
  git("clone", "--quiet", "--filter=blob:none", "--sparse", "--no-checkout", REPOSITORY, dir)
  git("-C", dir, "sparse-checkout", "set", "pstack", "cursor-team-kit")
  git("-C", dir, "checkout", "--quiet", commit)
  return dir
}

/** Upstream path relative to pstack/, which patches and overrides are keyed by, for each source file. */
function collectSources(upstream) {
  const pstack = join(upstream, "pstack")
  const kit = join(upstream, "cursor-team-kit")
  const sources = []
  const add = (base, path, key) => sources.push({ path, key: key ?? relative(base, path) })
  for (const name of readdirSync(join(pstack, "skills"))) {
    if (DROPPED_SKILLS.has(name) || !existsSync(join(pstack, "skills", name, "SKILL.md"))) continue
    for (const path of walk(join(pstack, "skills", name))) add(pstack, path)
  }
  for (const name of TEAM_KIT_SKILLS) {
    for (const path of walk(join(kit, "skills", name))) add(kit, path)
  }
  for (const path of walk(join(pstack, "agents"))) add(pstack, path)
  for (const path of walk(join(pstack, "docs", "guide"))) add(pstack, path)
  return sources.filter((source) => !DROPPED_FILES.has(source.key))
}

function target(key) {
  const match = key.match(/^skills\/([^/]+)(\/.*)$/)
  return match ? `skills/pstack-${match[1]}${match[2]}` : key
}

function readDescription(frontmatter) {
  const lines = frontmatter.split("\n")
  const index = lines.findIndex((line) => line.startsWith("description:"))
  if (index < 0) return ""
  const value = lines[index].slice("description:".length).trim()
  if (value === ">-" || value === ">" || value === "|") {
    const block = []
    for (const line of lines.slice(index + 1)) {
      if (!line.startsWith(" ")) break
      block.push(line.trim())
    }
    return block.join(" ")
  }
  if (value.startsWith('"')) return JSON.parse(value)
  if (value.startsWith("'")) return value.slice(1, -1).replaceAll("''", "'")
  return value
}

/** Rename the skill and normalize the fields OpenCode reads. */
function rewriteFrontmatter(text, name) {
  const match = text.match(/^---\n([\s\S]*?)\n---\n/)
  if (!match) throw new Error(`skills/${name}/SKILL.md has no frontmatter`)
  const description = readDescription(match[1])
  const fields = [`name: pstack-${name}`, `description: ${JSON.stringify(description)}`]
  if (!VISIBLE_TO_MODEL.has(name)) fields.push("disable-model-invocation: true")
  return { text: `---\n${fields.join("\n")}\n---\n${text.slice(match[0].length)}`, description }
}

function commandDescription(name, description, table) {
  if (table[name]) return table[name]
  const sentence = description.split(/(?<=[.!?])\s/)[0]
  return sentence.length > 120 ? `${sentence.slice(0, 117)}...` : sentence
}

function build(upstream, pin) {
  const problems = []
  const lockPath = join(ROOT, "sync", "patches.lock.json")
  const lock = { entries: existsSync(lockPath) ? JSON.parse(readFileSync(lockPath, "utf8")) : {}, next: {}, accept: flag("accept-drift") }
  const patches = parsePatches(readFileSync(join(ROOT, "sync", "patches.txt"), "utf8"))
  const overrideRoot = join(ROOT, "sync", "overrides")
  const overrideKeys = new Set(walk(overrideRoot).map((path) => relative(overrideRoot, path)))
  const commandTable = JSON.parse(readFileSync(join(ROOT, "sync", "commands.json"), "utf8"))

  const sources = collectSources(upstream)
  const keys = new Set(sources.map((source) => source.key))
  const skillNames = [...new Set(sources.map((source) => source.key.match(/^skills\/([^/]+)\//)?.[1]).filter(Boolean))].sort()
  const principleDirs = skillNames.filter((name) => name.startsWith("principle-"))
  const principles = principleDirs.map((name) => name.slice("principle-".length))
  const names = skillNames.filter((name) => !name.startsWith("principle-"))
  const skills = []
  const files = new Map()

  for (const { path, key } of sources) {
    if (!TEXT.test(key) && !patches.some((patch) => patch.files.includes(key))) {
      files.set(target(key), { bytes: readFileSync(path), mode: statSync(path).mode })
      continue
    }
    let text = readFileSync(path, "utf8")
    const original = text
    if (overrideKeys.has(key)) {
      text = readFileSync(join(overrideRoot, key), "utf8")
      const hashKey = `override:${key}`
      const hash = parsePatchesHash(original)
      if (lock.entries[hashKey] && lock.entries[hashKey] !== hash && !lock.accept) {
        problems.push(`${key}: upstream changed this overridden file. Review it, update sync/overrides/${key}, then rerun with --accept-drift.`)
      }
      lock.next[hashKey] = hash
    } else {
      text = applyPatches(key, text, patches, lock, problems)
    }
    const skill = key.match(/^skills\/([^/]+)\/SKILL\.md$/)?.[1]
    if (skill) {
      const rewritten = rewriteFrontmatter(text, skill)
      text = rewritten.text
      const id = `pstack-${skill}`
      skills.push({
        id,
        path: `skills/${id}/SKILL.md`,
        description: rewritten.description,
        autoinvoke: VISIBLE_TO_MODEL.has(skill),
        command: skill.startsWith("principle-") ? null : skill,
        commandDescription: skill.startsWith("principle-") ? null : commandDescription(skill, rewritten.description, commandTable),
      })
    }
    if (key.endsWith(".md") && !overrideKeys.has(key)) {
      text = applyRules(text, { names, principles, principleDirs, userFacing: USER_FACING(key) })
    }
    files.set(target(key), { text, mode: statSync(path).mode })
  }

  for (const patch of unusedPatches(patches, keys)) {
    problems.push(`patches.txt:${patch.line}: names a file that upstream no longer has: ${patch.files.join(", ")}`)
  }
  for (const key of overrideKeys) {
    if (!keys.has(key)) problems.push(`sync/overrides/${key}: upstream no longer has this file`)
  }

  const skillIds = new Set(skills.map((skill) => skill.id))
  const plain = new Map([...files].map(([path, file]) => [path, file.text ?? null]))
  problems.push(...checkTree(plain, { skillIds, knownOutside: ["../README.md"] }))

  const version = JSON.parse(readFileSync(join(upstream, "pstack", "plugin.json"), "utf8")).version
  const manifest = {
    upstream: { repository: REPOSITORY, commit: pin, pstackVersion: version },
    skills: skills.sort((a, b) => a.id.localeCompare(b.id)),
    agents: [...files.entries()]
      .filter(([path]) => path.startsWith("agents/"))
      .map(([path, file]) => ({
        id: path.slice("agents/".length).replace(/\.md$/, ""),
        path,
        description: readDescription(file.text.match(/^---\n([\s\S]*?)\n---\n/)[1]),
      })),
  }
  files.set("manifest.json", { text: `${JSON.stringify(manifest, null, 2)}\n`, mode: 0o644 })
  for (const [name, source] of [["pstack", "pstack/LICENSE"], ["cursor-team-kit", "cursor-team-kit/LICENSE"]]) {
    files.set(`licenses/${name}.txt`, { bytes: readFileSync(join(upstream, source)), mode: 0o644 })
  }
  return { files, problems, lock }
}

function parsePatchesHash(text) {
  return execFileSync("git", ["hash-object", "--stdin"], { input: text, encoding: "utf8" }).trim()
}

function writeTree(files, root) {
  rmSync(root, { recursive: true, force: true })
  for (const [path, file] of files) {
    const out = join(root, path)
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, file.bytes ?? file.text)
    if (file.mode & 0o111) chmodSync(out, 0o755)
  }
}

function differences(files, root) {
  const seen = new Set(files.keys())
  const out = []
  for (const [path, file] of files) {
    const existing = join(root, path)
    if (!existsSync(existing)) out.push(`missing: ${path}`)
    else if (!readFileSync(existing).equals(Buffer.from(file.bytes ?? file.text))) out.push(`differs: ${path}`)
  }
  for (const path of walk(root)) if (!seen.has(relative(root, path))) out.push(`extra: ${relative(root, path)}`)
  return out
}

const upstreamPath = join(ROOT, "UPSTREAM.json")
const pinned = JSON.parse(readFileSync(upstreamPath, "utf8"))
let commit = pinned.commit
if (option("ref")) commit = git("ls-remote", REPOSITORY, option("ref")).split(/\s/)[0]

const source = option("source")
const upstream = source ?? checkoutUpstream(commit)
if (source) commit = git("-C", source, "rev-parse", "HEAD")

try {
  const { files, problems, lock } = build(upstream, commit)
  if (problems.length > 0) {
    console.error(`${problems.length} problem(s). generated/ was not changed.\n`)
    for (const problem of problems) console.error(`  ${problem}`)
    process.exitCode = 1
  } else if (flag("check")) {
    const diff = differences(files, OUT)
    if (diff.length > 0) {
      console.error(`generated/ is out of date. Run node sync/sync.mjs and commit the result.\n`)
      for (const line of diff.slice(0, 40)) console.error(`  ${line}`)
      process.exitCode = 1
    } else {
      console.log(`generated/ matches ${commit.slice(0, 7)}.`)
    }
  } else {
    writeTree(files, OUT)
    writeFileSync(join(ROOT, "sync", "patches.lock.json"), `${JSON.stringify(Object.fromEntries(Object.entries(lock.next).sort()), null, 2)}\n`)
    writeFileSync(upstreamPath, `${JSON.stringify({ repository: REPOSITORY, commit }, null, 2)}\n`)
    console.log(`Generated ${files.size} files from ${commit.slice(0, 7)}.`)
  }
} finally {
  if (!source) rmSync(upstream, { recursive: true, force: true })
}
