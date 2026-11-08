import { createServer } from "node:http"

/**
 * An OpenAI-compatible endpoint that replays scripted turns, so tests can drive OpenCode's real tool
 * path with no credentials or spend. `respond` receives the request body and returns
 * `{ text }` or `{ tool: { name, args } }`. Every request is kept for assertions.
 */
export async function startFakeProvider(respond) {
  const requests = []
  const server = createServer((request, response) => {
    let raw = ""
    request.on("data", (chunk) => (raw += chunk))
    request.on("end", () => {
      const body = JSON.parse(raw || "{}")
      const titling = !body.tools || body.tools.length === 0
      if (!titling) requests.push(body)
      const turn = titling ? { text: "Scenario" } : respond(body)
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const chunk = (delta, finish = null) =>
        response.write(`data: ${JSON.stringify({ id: "fake", object: "chat.completion.chunk", created: 0, model: "scripted", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
      chunk({ role: "assistant", content: "" })
      if (turn.tool) {
        chunk({ tool_calls: [{ index: 0, id: `call_${requests.length}`, type: "function", function: { name: turn.tool.name, arguments: JSON.stringify(turn.tool.args) } }] })
        chunk({}, "tool_calls")
      } else {
        chunk({ content: turn.text ?? "done" })
        chunk({}, "stop")
      }
      response.write("data: [DONE]\n\n")
      response.end()
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return {
    baseURL: `http://127.0.0.1:${server.address().port}/v1`,
    requests,
    stop: () => new Promise((resolve) => server.close(resolve)),
  }
}

/** True once the conversation holds a tool result after the last user message. */
export function hasToolResult(body) {
  const messages = body.messages ?? []
  const lastUser = messages.map((message) => message.role).lastIndexOf("user")
  return messages.slice(lastUser + 1).some((message) => message.role === "tool")
}

export const systemText = (body) =>
  (body.messages ?? [])
    .filter((message) => message.role === "system")
    .map((message) => (typeof message.content === "string" ? message.content : JSON.stringify(message.content)))
    .join("\n")
