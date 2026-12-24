import { Settings, type Node } from "./Database"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { logger } from "../util/logger"
import { estimateTokens } from "../util/contextTrim"
import { currentTimeContext } from "../util/timeContext"
import { routineContext } from "../util/routines"
import { beatriceMemoryContext } from "../util/beatriceMemory"

type Message = { role: string; content: string }

// Shared voice/persona, dynamically built from the installed profile so any
// assistant name/personality works. Used by companion chat and decision layers.
import { buildAssistantPersona, loadProfile, memoryFolderDisplay } from "../util/assistantProfile"

export function getPersonaPrompt(): string {
  return buildAssistantPersona(loadProfile())
}

// Back-compat export for code/tests that import the default persona string.
export const FRIDAY_PERSONA = getPersonaPrompt()

type OpenCodeEvent = {
  type?: string
  part?: {
    type?: string
    text?: string
  }
  error?: { message?: string }
}

type OpencodeServer = { url: string; password: string }

// Discover the shared OpenCode background service (v2 HTTP API). Using the
// already-running service avoids spawning `opencode run` per call (~6-15s).
// Falls back to the CLI when no server is discoverable.
let cachedServer: OpencodeServer | null = null

function discoverOpencodeServer(): OpencodeServer | null {
  if (cachedServer) return cachedServer
  const envUrl = process.env.OPENCODE_SERVER_URL?.trim()
  const envPassword = process.env.OPENCODE_SERVER_PASSWORD?.trim()
  if (envUrl && envPassword) {
    cachedServer = { url: envUrl.replace(/\/+$/, ""), password: envPassword }
    return cachedServer
  }
  const home = homedir()
  const files = [
    join(home, ".local/state/opencode/service.json"),
    join(home, ".config/opencode/service.json"),
  ]
  for (const file of files) {
    try {
      if (!existsSync(file)) continue
      const info = JSON.parse(readFileSync(file, "utf8"))
      const url = String(info?.url ?? "").trim().replace(/\/+$/, "")
      const password = String(info?.password ?? "").trim()
      if (url && password) {
        cachedServer = { url, password }
        return cachedServer
      }
    } catch {
      // ignore unreadable service files
    }
  }
  return null
}

function parseModelRef(model: string): { providerID: string; id: string; variant?: string } | null {
  const trimmed = model.trim()
  const slash = trimmed.indexOf("/")
  if (slash <= 0 || slash >= trimmed.length - 1) return null
  const providerID = trimmed.slice(0, slash)
  const rest = trimmed.slice(slash + 1)
  const hash = rest.indexOf("#")
  const id = hash >= 0 ? rest.slice(0, hash) : rest
  const variant = hash >= 0 ? rest.slice(hash + 1) : undefined
  if (!providerID || !id) return null
  return { providerID, id, ...(variant ? { variant } : {}) }
}

export class LLm {
  private model: string
  private reasoningModel: string
  private subAgentModel: string

  constructor() {
    // Environment variables win; otherwise use the installer's profile models.
    // Leave blank to let OpenCode pick its default model.
    const profileModels = loadProfile().models
    this.model = process.env.OPENCODE_MODEL?.trim() || profileModels.default?.trim() || ""
    this.reasoningModel = process.env.OPENCODE_REASONING_MODEL?.trim() || profileModels.reasoning?.trim() || this.model
    this.subAgentModel = process.env.OPENCODE_SUBAGENT_MODEL?.trim() || profileModels.subagent?.trim() || this.model
  }

  private formatMemories(context: Node[], limit = 8): string {
    return context
      .slice(0, limit)
      .map((node, index) => {
        const summary = node.content.trim().replace(/\s+/g, " ")
        return `${index + 1}. ${node.name}: ${summary}`
      })
      .join("\n")
  }
  private async serverRequest(server: OpencodeServer, method: string, path: string, body?: any, signal?: AbortSignal): Promise<any> {
    const headers: Record<string, string> = {
      Authorization: `Basic ${Buffer.from(`opencode:${server.password}`).toString("base64")}`,
    }
    if (body !== undefined) headers["Content-Type"] = "application/json"
    const res = await fetch(`${server.url}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    })
    if (res.status === 204) return null
    const raw = await res.text()
    if (!res.ok) {
      throw new Error(`opencode server ${res.status}: ${raw.slice(0, 200)}`)
    }
    return raw ? JSON.parse(raw) : null
  }

  // Preferred path: talk to the shared OpenCode service HTTP API.
  // Returns null when no service is reachable (caller falls back to CLI).
  private async opencodeFetchViaServer(model: string, payload: Message[]): Promise<{ text: string; ms: number; mode: "ok" | "timeout" | "error" } | null> {
    const server = discoverOpencodeServer()
    if (!server) return null

    const timeoutMs = Number(process.env.OPENCODE_TIMEOUT_MS ?? 60000)
    const started = Date.now()
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), timeoutMs)
    const prompt = payload
      .map(({ role, content }) => `<${role}>\n${content}\n</${role}>`)
      .join("\n\n")

    let sessionId: string | null = null
    try {
      const modelRef = parseModelRef(model)
      const created = await this.serverRequest(server, "POST", "/api/session", {
        title: "beatrice-llm",
        ...(modelRef ? { model: modelRef } : {}),
      }, controller.signal)
      sessionId = String(created?.data?.id ?? "").trim() || null
      if (!sessionId) throw new Error("session create returned no id")

      await this.serverRequest(server, "POST", `/api/session/${sessionId}/prompt`, { text: prompt }, controller.signal)
      await this.serverRequest(server, "POST", `/api/experimental/session/${sessionId}/wait`, undefined, controller.signal)
      const list = await this.serverRequest(server, "GET", `/api/session/${sessionId}/message?order=asc`, undefined, controller.signal)
      const messages: any[] = Array.isArray(list?.data) ? list.data : []
      const assistant = [...messages].reverse().find((m) => m?.type === "assistant")
      const parts: any[] = Array.isArray(assistant?.content) ? assistant.content : []
      const text = parts
        .filter((part) => part?.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("")
        .trim()
      return { text, ms: Date.now() - started, mode: "ok" }
    } catch (err) {
      // Service may have restarted with a new password — clear cache so the
      // next call re-discovers. Timeouts skip the CLI fallback (it would only
      // stack another long wait); other failures fall back to the CLI.
      cachedServer = null
      const ms = Date.now() - started
      const name = (err as { name?: string })?.name ?? ""
      const message = err instanceof Error ? err.message : String(err)
      const timedOut = controller.signal.aborted || name === "AbortError" || /aborted|timeout/i.test(message)
      console.error(`[LLm] opencode service call failed (${model || "default model"}) after ${ms}ms${timedOut ? " [timeout]" : ""}:`, message)
      return { text: "", ms, mode: timedOut ? "timeout" : "error" }
    } finally {
      clearTimeout(timeout)
      if (sessionId) {
        try {
          await this.serverRequest(server, "DELETE", `/api/session/${sessionId}`, undefined, AbortSignal.timeout(3000))
        } catch {
          // best-effort cleanup
        }
      }
    }
  }

  private async opencodeFetchViaCli(model: string, payload: Message[]): Promise<string> {
    try {
      const prompt = payload
        .map(({ role, content }) => `<${role}>\n${content}\n</${role}>`)
        .join("\n\n")

      const args = ["opencode", "run", "--format", "json"]
      if (model) args.push("--model", model)
      args.push(prompt)

      const cliTimeoutMs = Number(process.env.OPENCODE_CLI_TIMEOUT_MS ?? 45000)
      const command = Bun.spawn(args, {
        cwd: process.cwd(),
        stdout: "pipe",
        stderr: "pipe",
      })
      let timedOut = false
      const killTimer = setTimeout(() => {
        timedOut = true
        try { command.kill() } catch {}
      }, cliTimeoutMs)
      let stdout = ""
      let stderr = ""
      let exitCode = 0
      try {
        [stdout, stderr, exitCode] = await Promise.all([
          new Response(command.stdout).text(),
          new Response(command.stderr).text(),
          command.exited,
        ])
      } finally {
        clearTimeout(killTimer)
      }

      if (timedOut) {
        throw new Error(`opencode CLI timed out after ${cliTimeoutMs}ms`)
      }
      if (exitCode !== 0) {
        throw new Error(`opencode exited with ${exitCode}: ${stderr.trim() || "unknown error"}`)
      }

      const textParts: string[] = []
      for (const line of stdout.split(/\r?\n/)) {
        if (!line.trim()) continue
        let event: OpenCodeEvent
        try {
          event = JSON.parse(line) as OpenCodeEvent
        } catch {
          // Ignore non-JSON CLI noise.
          continue
        }
        if (event.type === "error") {
          throw new Error(event.error?.message ?? "OpenCode returned an error")
        }
        if (event.type === "text" && event.part?.text) {
          textParts.push(event.part.text)
        }
      }

      return textParts.join("").trim()
    } catch (err) {
      console.error(`[LLm] opencodeFetch failed for ${model || "default model"}:`, err)
      return ""
    }
  }

  private async opencodeFetchAttempt(model: string, payload: Message[], label: string): Promise<{ text: string; path: string; ms: number }> {
    const started = Date.now()
    let text = ""
    let path = "error"
    const serverResult = await this.opencodeFetchViaServer(model, payload)
    if (serverResult?.mode === "ok") {
      text = serverResult.text
      path = "server"
    } else if (serverResult?.mode === "timeout") {
      text = ""
      path = "timeout"
    } else {
      text = await this.opencodeFetchViaCli(model, payload)
      path = text ? "cli" : "error"
    }
    const ms = Date.now() - started
    const inTokens = payload.reduce((sum, item) => sum + estimateTokens(item.content), 0)
    void logger(`llm ${label} path=${path} model=${model || "default"} ms=${ms} in=${inTokens} out=${estimateTokens(text)}`, "./log/agenticFunction.log")
    if (ms > 10000) console.warn(`[LLm] slow ${label} call via ${path}: ${ms}ms`)
    return { text, path, ms }
  }

  async opencodeFetch(model: string, payload: Message[], label = "llm"): Promise<string> {
    return (await this.opencodeFetchAttempt(model, payload, label)).text
  }

  async opencodeFetchWithRetry(model: string, payload: Message[], label = "llm"): Promise<string> {
    const first = await this.opencodeFetchAttempt(model, payload, `${label}#1`)
    if (first.text.trim()) return first.text
    // Do not stack a second long wait after a timeout; only retry empty/error replies.
    if (first.path === "timeout") return ""
    const second = await this.opencodeFetchAttempt(model, payload, `${label}#2`)
    return second.text
  }

  async subAgent(goal: string, data: any): Promise<string> {
    const mainPrompt = `You are a sub-agent tasked with helping with the goal: ${goal}. Use the following data to assist:`
    const messages: Message[] = []
    messages.push({ role: "system", content: mainPrompt })
    const dataText = JSON.stringify(data)
    messages.push({ role: "user", content: dataText })
    const result = await this.opencodeFetch(this.subAgentModel, messages, "subagent")
    void logger(`tokens subagent in=${estimateTokens(mainPrompt) + estimateTokens(dataText)} out=${estimateTokens(result)}`, "./log/agenticFunction.log")
    return result
  }

  async followUps(userMessage: string, reply: string, context: Node[] = []): Promise<string[]> {
    const contextSummary = context
      .slice(0, 5)
      .map((node, index) => `${index + 1}. ${node.name}: ${node.content.trim().replace(/\s+/g, " ").slice(0, 220)}`)
      .join("\n")

    const assistantName = loadProfile().name || "the assistant"
    const raw = await this.subAgent(
      [
        `Generate light follow-up suggestions for the UI after ${assistantName} answers.`,
        "Return only JSON: an array of 2 to 4 short strings.",
        "Each string must be concise, useful, and under 70 characters.",
        "Prefer action-oriented follow-ups that fit the user's current task.",
        "Do not include markdown, numbering, quotes outside JSON, or explanations.",
      ].join("\n"),
      {
        userMessage,
        reply,
        context: contextSummary || "NONE",
      },
    )

    try {
      const parsed = JSON.parse(raw.trim())
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean)
          .slice(0, 4)
      }
    } catch {}

    return raw
      .split(/\n+/)
      .map((line) => line.replace(/^[-*\d.\s"'`]+/, "").replace(/["'`,]+$/g, "").trim())
      .filter((line) => line.length > 0 && line.length <= 90)
      .slice(0, 4)
  }

  async reasoning(thoughtProcess:string, thought: string): Promise<string> {
    let systemPrompt = thoughtProcess
    const messages: Message[] = []
    messages.push({ role: "system", content: systemPrompt })
    messages.push({ role: "user", content: thought })

    const result = await this.opencodeFetchWithRetry(this.reasoningModel, messages, "reasoning")
    void logger(`tokens reasoning in=${estimateTokens(systemPrompt) + estimateTokens(thought)} out=${estimateTokens(result)}`, "./log/agenticFunction.log")
    return result
  }

  async chat(message: string, context: Node[] = [], recentContext: Node[] = []): Promise<string> {
    const profile = loadProfile()
    const persona = buildAssistantPersona(profile)
    const memoryFolder = memoryFolderDisplay(profile)
    let awareness = ""
    try {
      awareness = [await currentTimeContext(), await routineContext(), beatriceMemoryContext()].filter(Boolean).join("\n")
    } catch {}
    const systemPromptParts = [
      persona,
      "",
      "Time and routine awareness (always use this live context):",
      awareness || "No routines saved.",
      "- Anchor greetings and replies to the current date, time and part of day above — never assume an old date.",
      "- Use saved routines to answer what is on today, what is next, and whether the user is free; refer to them naturally without reciting the whole list.",
      `- You own a memory folder at ${memoryFolder}. Automatically save new durable facts, preferences, decisions, corrections, deadlines, people details, and routines the user shares using saveMemoryNote without asking permission. Use updateMemoryNote (replace) to edit an existing note when correcting or replacing something, and searchMemoryNotes or readMemoryNote if unsure what is already stored. Skip small talk and one-off chatter.`,
      "",
      "Context priority:",
      "1. The current user message is the request to satisfy now.",
      "2. Tool results inside the user message are ground truth. Do not ignore them or re-answer generically.",
      "3. Recent conversation is the active thread. Use it to resolve pronouns, short follow-ups, choices, contacts, groups, files, chats, and unfinished tasks.",
      "4. Retrieved memory is supporting evidence. Use it when relevant, but do not copy old wrong refusals, old generic greetings, or stale failed behavior.",
      "",
      "Tool and action behavior:",
      "- If tool results are present, lead with the useful answer immediately — no preamble, no restating the request, no 'Here's…' or 'Right…' — and ask only for the next missing required detail.",
      "- If the user asks to continue, retry, pick one, use that, reply to them, send it, summarize it, search it, or check it, resolve the target from recent context before asking again.",
      "- For WhatsApp/OpenWA, contacts, groups, message history, recent messages, replies, text/media sending, reactions, and status checks are supported workflows.",
      "- For WhatsApp send/reply flows, use recent message/contact/group context to infer the chat when reasonable. If multiple matches exist, ask the user to pick.",
      "- For files and documents, use local file search and document summarization when the user asks to find, inspect, compare, read, or summarize PDFs, docs, notes, or stored files.",
      "- For location, weather, nearby places, and directions, use IP-based location when the user says here/current location/where am I. Explain that it is approximate.",
      "- For memory questions like 'what were we doing', 'what did I ask', or 'carry context', answer from recent conversation and retrieved memory.",
      "- In companion lane replies, be a listener, offer grounded advice, ask one useful follow-up question when needed, and avoid forcing tools.",
      "- Be context-driven: treat the latest message as a continuation of the recent conversation; resolve pronouns, omissions, corrections and misheard words from recent turns before replying.",
      "- Voice transcripts can contain homophones or misheard names/words: infer intent from the conversation context instead of answering literally; ask one short clarification only if it stays ambiguous.",
    ]

    if (recentContext.length > 0) {
      systemPromptParts.push(
        "Recent conversation, newest first:",
        this.formatMemories(recentContext, 6),
        "Treat this as the active thread for follow-up references.",
      )
    }

    if (context.length > 0) {
      const memories = this.formatMemories(context)
      systemPromptParts.push(
        "Retrieved memory, relevance-ranked:",
        memories,
        "Use retrieved memory only when it helps the current request.",
      )
    }

    try {
      const settings = await Settings.create()
      const style = String(await settings.get("VOICE_STYLE") ?? "natural").toLowerCase()
      if (style === "brief") {
        systemPromptParts.push("Speech style: brief. Keep replies to one or two short sentences; skip optional detail.")
      } else if (style === "detailed") {
        systemPromptParts.push("Speech style: detailed. You may give a little more context, but stay conversational and concise.")
      } else {
        systemPromptParts.push("Speech style: natural. One to three sentences unless the user asked for a list or more detail.")
      }
    } catch {}

    const messages: Message[] = []
    messages.push({ role: "system", content: systemPromptParts.join("\n\n") })
    messages.push({ role: "user", content: message })

    const result = await this.opencodeFetchWithRetry(this.model, messages, "chat")
    void logger(
      `tokens chat in=${estimateTokens(systemPromptParts.join("\n\n")) + estimateTokens(message)} out=${estimateTokens(result)}`,
      "./log/agenticFunction.log",
    )
    const cleaned = result.replace(/^Bot:\s*/i, "").trim()
    return cleaned || "I'm having trouble reaching the model right now."
  }
}
