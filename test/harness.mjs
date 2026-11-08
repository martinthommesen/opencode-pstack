import { execFileSync, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

export const REPO = join(dirname(fileURLToPath(import.meta.url)), "..")

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })

/** Boots OpenCode with a throwaway home, so it sees no user config, skills, or credentials. */
export async function startIsolatedServer() {
  const home = mkdtempSync(join(tmpdir(), "pstack-test-home-"))
  const port = await freePort()
  const password = randomBytes(16).toString("hex")
  const headers = { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }
  const env = {
    ...process.env,
    OPENCODE_PASSWORD: password,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local/share"),
    XDG_STATE_HOME: join(home, ".local/state"),
    XDG_CACHE_HOME: join(home, ".cache"),
  }
  const child = spawn("opencode", ["serve", "--hostname", "127.0.0.1", "--port", String(port)], { env, stdio: "ignore" })
  const url = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 60_000
  for (;;) {
    try {
      if ((await fetch(`${url}/api/info`, { headers })).ok) break
    } catch {}
    if (Date.now() > deadline) {
      child.kill()
      throw new Error("OpenCode server did not start within 60 seconds")
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return {
    url,
    home,
    async get(path, directory) {
      const separator = path.includes("?") ? "&" : "?"
      const response = await fetch(`${url}${path}${separator}location[directory]=${encodeURIComponent(directory)}`, { headers })
      if (!response.ok) throw new Error(`${path}: HTTP ${response.status}: ${await response.text()}`)
      const body = await response.json()
      return body.data ?? body
    },
    async getRaw(path) {
      const response = await fetch(`${url}${path}`, { headers })
      if (!response.ok) throw new Error(`${path}: HTTP ${response.status}: ${await response.text()}`)
      const body = await response.json()
      return body.data ?? body
    },
    async post(path, data) {
      const response = await fetch(`${url}${path}`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(data) })
      if (!response.ok) throw new Error(`${path}: HTTP ${response.status}: ${await response.text()}`)
      const text = await response.text()
      if (!text) return undefined
      const body = JSON.parse(text)
      return body.data ?? body
    },
    /** A location's plugins load in the background after its first request. */
    async waitForPlugin(directory) {
      const deadline = Date.now() + 60_000
      while (Date.now() < deadline) {
        const skills = await this.get("/api/skill", directory)
        if (skills.some((skill) => String(skill.id).startsWith("pstack-"))) return
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      throw new Error(`pstack did not load in ${directory} within 60 seconds`)
    },
    stop() {
      child.kill()
      rmSync(home, { recursive: true, force: true })
    },
  }
}

/** A project that loads this repo as a plugin. Each call gets its own directory. */
export function createProject(home, options) {
  const directory = mkdtempSync(join(home, "project-"))
  execFileSync("git", ["init", "-q", directory])
  const entry = options ? { package: REPO, options } : REPO
  writeFileSync(join(directory, "opencode.json"), JSON.stringify({ plugins: [entry] }))
  mkdirSync(join(directory, ".opencode"), { recursive: true })
  return directory
}
