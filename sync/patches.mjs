import { createHash } from "node:crypto"

const sha = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16)

/**
 * patches.txt holds sentence-level changes, written against upstream's exact text.
 *
 *   === skills/a/SKILL.md, skills/b/SKILL.md
 *   --- find          (or --- from / --- to, for a span that ends at the first match of `to`)
 *   exact upstream text
 *   --- replace
 *   new text
 *   --- end
 *
 * `--- find all` replaces every occurrence. Every patch must match, and the lock records a hash
 * of the upstream text it replaced, so upstream rewording a patched sentence fails the sync.
 */
export function parsePatches(source) {
  const patches = []
  let files = null
  let current = null
  let section = null
  let line_number = 0
  const flush = () => {
    if (current && section) current[section] = current[section].join("\n")
    section = null
  }
  for (const line of source.split("\n")) {
    line_number += 1
    if (line.startsWith("=== ")) {
      files = line.slice(4).split(",").map((file) => file.trim())
      continue
    }
    const marker = line.match(/^--- (find all|find|from|to|replace|end)$/)
    if (marker) {
      if (marker[1] === "end") {
        flush()
        patches.push(current)
        current = null
        continue
      }
      flush()
      if (marker[1] !== "to" && marker[1] !== "replace") current = { files, line: line_number, all: marker[1] === "find all" }
      section = marker[1] === "find all" ? "find" : marker[1]
      current[section] = []
      continue
    }
    if (section) current[section].push(line)
  }
  return patches
}

export function applyPatches(path, text, patches, lock, problems) {
  let result = text
  for (const patch of patches) {
    if (!patch.files.includes(path)) continue
    const label = `${path} (patches.txt:${patch.line})`
    const key = `${path}#${sha(patch.find ?? `${patch.from}\u0000${patch.to}`)}`
    let matched
    if (patch.find !== undefined) {
      if (!result.includes(patch.find)) {
        problems.push(`${label}: text not found, upstream may have changed it: ${patch.find.slice(0, 90)}`)
        continue
      }
      matched = patch.find
      result = patch.all ? result.replaceAll(patch.find, patch.replace) : result.replace(patch.find, () => patch.replace)
    } else {
      const start = result.indexOf(patch.from)
      const end = start < 0 ? -1 : result.indexOf(patch.to, start + patch.from.length)
      if (start < 0 || end < 0) {
        problems.push(`${label}: span not found, upstream may have changed it: ${patch.from.slice(0, 90)}`)
        continue
      }
      matched = result.slice(start, end + patch.to.length)
      result = result.slice(0, start) + patch.replace + result.slice(end + patch.to.length)
    }
    const hash = sha(matched)
    if (lock.entries[key] && lock.entries[key] !== hash && !lock.accept) {
      problems.push(`${label}: upstream reworded this span. Review it, then rerun with --accept-drift. Now reads: ${matched.slice(0, 200)}`)
    }
    lock.next[key] = hash
  }
  return result
}

export function unusedPatches(patches, paths) {
  return patches.filter((patch) => patch.files.some((file) => !paths.has(file)))
}
