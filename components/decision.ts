import type { Node } from "../model/Database"
import { Settings } from "../model/Database"
import { LLm } from "../model/LLm"
import { KEYWORD_LABELS } from "../util/keywordGeneration"
import { logger } from "../util/logger"
import { currentTimeContext } from "../util/timeContext"
import { routineContext } from "../util/routines"
import { beatriceMemoryContext } from "../util/beatriceMemory"
import { buildAssistantPersona, loadProfile, memoryFolderDisplay } from "../util/assistantProfile"
import {
  TOOL_DEFS,
  getToolListString,
  deterministicRoutes,
  isEverydayConversation,
  isGreeting,
  isLocationQuery,
  isWeatherQuery,
  isDirectionsQuery,
  looksLikeWhatsApp,
  looksLikeSchool,
  looksLikeFiles,
  looksLikeMath,
  sanitizeToolArgs,
  everydayConversationScore,
} from "./agenticFunction"

export type Lane = "tool" | "companion" | "clarify"
export type DecisionSource = "deterministic" | "model" | "fallback" | "off"

export type ToolCall = { name: string; args: string; id?: string }

export type Decision = {
  lane: Lane
  manner: string
  confidence: number
  tools: ToolCall[]
  ask: string
  reply: string
  followUps: string[]
  source: DecisionSource
}

const llm = new LLm()

const TOOL_MODE_OFF_HINT = "Tools are disabled right now (TOOL_MODE=off)."

function localManner(message: string): string {
  const text = message.trim().toLowerCase()
  if (!text) return "Smalltalk"
  if (isGreeting(text)) return /thanks?|thank you/.test(text) ? "Gratitude" : "Greeting"
  if (/\b(thanks?|thank you|appreciate)\b/.test(text)) return "Gratitude"
  if (/\b(tired|exhausted|sleepy)\b/.test(text)) return "Tired"
  if (/\b(stressed|overwhelmed|anxious|worried)\b/.test(text)) return "Stressed"
  if (/\b(sad|upset|down|lonely|cry)\b/.test(text)) return "Sad"
  if (/\b(angry|furious|annoyed|frustrated|pissed)\b/.test(text)) return "Frustrated"
  if (/\b(excited|can't wait|cant wait|hyped|amazing|awesome)\b/.test(text)) return "Excited"
  if (/\b(hungry|want to eat|wanna eat|craving)\b/.test(text)) return "Hungry"
  if (/\?$/.test(text) || /^(what|why|how|when|where|who|which|can|do|does|did|is|are|will|should|would|could)\b/.test(text)) return "Question"
  return "Request"
}

function localHints(message: string): string[] {
  const hints: string[] = []
  if (isGreeting(message)) hints.push("message is a greeting")
  if (looksLikeWhatsApp(message)) hints.push("message references WhatsApp/OpenWA workflows")
  if (/\b(instagram|insta|ig)\b/i.test(message)) hints.push("message references Instagram workflows")
  if (isWeatherQuery(message)) hints.push("message is about weather")
  if (isLocationQuery(message)) hints.push("message asks about current location")
  if (isDirectionsQuery(message)) hints.push("message asks for directions")
  if (looksLikeSchool(message)) hints.push("message mentions documents/summaries")
  if (looksLikeFiles(message)) hints.push("message mentions local files")
  if (looksLikeMath(message)) hints.push("message looks like math")
  if (/\b(?:today|tonight|tomorrow|now|this (?:morning|afternoon|evening)|next (?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|later|in \d+ \w+)\b/i.test(message)) {
    hints.push("message uses relative time — anchor it to the current time context")
  }
  if (/\b(?:routine|routines|schedule|timetable|gym|tutoring|class)\b/i.test(message)) hints.push("message references the user's weekly routine/schedule")
  if (/\b(?:remember|note that|memory|from now on|don'?t forget|correct|update (?:my|the|your) note)\b/i.test(message)) hints.push("message may need a memory save or edit in Memory/beatrice")
  if (/\b(?:flight|flights|fare|fares|ticket|tickets|lagos to abuja|abuja to lagos)\b/i.test(message)) hints.push("message references flights or fares")
  if (isEverydayConversation(message)) hints.push(`local scorer says everyday conversation (score ${everydayConversationScore(message)})`)
  return hints
}

function formatRecent(recent: Node[]): string {
  return recent
    .slice(0, 6)
    .map((node, index) => `${index + 1}. ${node.name}: ${node.content.trim().replace(/\s+/g, " ").slice(0, 300)}`)
    .join("\n")
}

function formatMemory(memory: Node[]): string {
  return memory
    .slice(0, 6)
    .map((node, index) => `${index + 1}. ${node.name}: ${node.content.trim().replace(/\s+/g, " ").slice(0, 220)}`)
    .join("\n")
}

export function buildDecisionPrompt(message: string, recent: Node[], memory: Node[], inputOrigin?: string, awareness?: string, toolCatalog?: string): string {
  const profile = loadProfile()
  const assistantName = profile.name || "the assistant"
  const hints = localHints(message)
  if (inputOrigin === "voice") hints.push("this message came from voice transcription — tolerate misheard words/names using context")
  return [
    `You are ${assistantName}'s decision brain. In ONE pass you decide what the user is trying to do, whether a tool is needed, and — when no tool is needed — you write the reply yourself.`,
    "",
    `Return ONLY one valid JSON object. No markdown fences, no prose before or after. Exact shape:`,
    `{"lane":"tool"|"companion"|"clarify","manner":"<label>","confidence":0.0,"tools":[{"name":"<tool>","args":"<pipe-separated args>"}],"ask":"","reply":"","followUps":[]}`,
    "",
    "## Lanes",
    '- "tool": the user asks for a concrete action, live/external data, or a local workflow that a tool in the catalog provides. Put the tools in execution order in "tools". Leave "reply" empty.',
    '- "companion": greetings, small talk, feelings, venting, advice, explanations, opinions, writing help, tutoring, or memory questions. "tools" must be []. Put the answer in "reply".',
    '- "clarify": the user clearly wants a tool action but a required target or value is missing (for example "send a message" with no recipient or text). Put ONE short question in "ask". "tools" must be [].',
    "",
    "## Rules",
    `- manner must be EXACTLY one label from: ${KEYWORD_LABELS}`,
    "- confidence is 0.0-1.0 for your lane choice.",
    "- followUps: 2-4 very short suggested next user messages (under 60 chars) when lane is companion; [] otherwise.",
    "- Reply/ask style: sound like a real person speaking. Never start with 'Here's…', 'Right…', 'Okay…', 'Sure thing', 'Great question', or by announcing what you're about to do — start with the answer. Do not address the user by name every turn (never as an opener). Use short spoken sentences ending with full stops; no markdown, bullet symbols, colon-led lists, or spoken numbering unless asked. Ask at most one useful follow-up question and never end every reply with a generic 'anything else?'. No emojis; avoid em dashes unless truly needed.",
    '- Resolve pronouns and follow-ups ("it", "him", "them", "the first one", "send it", "reply to him", "summarize that") from RECENT CONVERSATION before asking.',
    "- Never invoke a tool that is not in the tool catalog. Never invent tool names.",
    '- Tool args are ONE pipe-separated string in the exact order documented; omit the sessionId for WhatsApp tools (it defaults to the configured session) — e.g. sendText args are "recipient|message" and getMessages args are "chatId|limit". Use "" when the tool takes no args. Never pass placeholders like <id> or the tool\'s own name/description as args.',
    '- If the user asks for weather, directions, or location "here"/"near me", use whereAmI together with weather/Directions/nearbyPlaces as appropriate.',
    '- For WhatsApp sends use sendText with args "recipient|message" (omit the sessionId unless the user names one).',
    "- Do not claim actions succeeded. If a required value is missing, use clarify.",
    "- Multi-step chains: when a request needs dependent steps (e.g. search then download then summarize, or find a message then send it), return multiple tool calls in execution order (max 8). A later step's args may reference an earlier step's JSON result with $<step number>.<field> (e.g. $2.path or $1.chatId), or $<stepId>.<field> when that step has an \"id\". Example: [{\"name\":\"downloadFile\",\"args\":\"https://example.com/a.pdf\"},{\"name\":\"summarizeDocuments\",\"args\":\"$1.path\"}].",
    '- If the user asks to connect to WhatsApp, check WhatsApp status, or check/read/send messages, use the WhatsApp tools (getStatusOverview, getMessages, getContacts, getGroups, sendText) — never web search.',
    "- The current user message is the request to satisfy now. Recent conversation is the active thread. Retrieved memory is supporting evidence only.",
    "- Be context-driven: treat the latest message as a continuation of the recent conversation. Resolve pronouns, omissions, corrections and garbled words from recent turns and context events before acting.",
    `- Memory behavior: you own ${memoryFolderDisplay(profile)}. Automatically save durable new facts, preferences, decisions, corrections, deadlines, important people details, and routines with saveMemoryNote (no confirmation needed). If the user corrects or replaces something already noted, use updateMemoryNote with title|replace|content so the existing note is edited. Use searchMemoryNotes/readMemoryNote if unsure what is saved. Never store transient small talk.`,
    "- If the message came from a voice transcript, allow for misheard words, homophones and names (e.g. 'to' for two, 'won' for one, slightly wrong contact names). Infer the intended meaning from context and contacts; for a send/reply to a named recipient, ask a short confirmation instead of guessing.",
    "",
    `## ${assistantName} persona (for "reply" and "ask")`,
    buildAssistantPersona(profile),
    "",
    "## Tool catalog",
    toolCatalog ?? getToolListString(),
    "",
    "## Recent conversation, newest first",
    formatRecent(recent) || "NONE",
    "",
    "## Retrieved memory",
    formatMemory(memory) || "NONE",
    "",
    "## Current time and routine awareness",
    awareness || "NONE",
    "",
    "## Local rule hints (prior only, not binding)",
    hints.length ? hints.map((hint) => `- ${hint}`).join("\n") : "NONE",
  ].join("\n")
}

// --- JSON parsing / validation (pure, unit-testable) ---

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseDecisionJson(raw: string): Record<string, any> | null {
  if (!raw) return null
  let text = raw.replace(/```(?:json)?/gi, "").trim()
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  if (start === -1 || end === -1 || end <= start) return null
  text = text.slice(start, end + 1)
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function coerceArgs(value: unknown): string {
  if (value == null) return ""
  if (typeof value === "string") return value.trim()
  if (Array.isArray(value)) return value.map((v) => String(v ?? "")).join("|")
  if (typeof value === "object") return Object.values(value as Record<string, unknown>).map((v) => String(v ?? "")).join("|")
  return String(value)
}

export function normalizeToolCalls(raw: unknown): ToolCall[] {
  const calls: ToolCall[] = []
  const push = (name: unknown, args: unknown, id?: unknown) => {
    const toolName = String(name ?? "").trim()
    if (!toolName || !(toolName in TOOL_DEFS)) return
    const stepId = typeof id === "string" && id.trim() ? id.trim().replace(/^\$/, "") : undefined
    calls.push({ name: toolName, args: coerceArgs(args), ...(stepId ? { id: stepId } : {}) })
  }

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string") {
        const match = item.match(/^([A-Za-z0-9_]+)\s*[:(]\s*(.*?)\)?$/)
        if (match) push(match[1], match[2])
        continue
      }
      if (item && typeof item === "object") {
        const entry = item as Record<string, unknown>
        push(entry.name ?? entry.tool, entry.args ?? entry.input ?? entry.arguments ?? "", entry.id ?? entry.step ?? entry.as)
      }
    }
  } else if (raw && typeof raw === "object") {
    for (const [name, args] of Object.entries(raw as Record<string, unknown>)) {
      push(name, args)
    }
  }
  return calls
}

function snapManner(value: unknown, message: string): string {
  const candidate = String(value ?? "").trim()
  if (!candidate) return localManner(message)
  const canonical = KEYWORD_LABELS.split(", ").find((label) => label.toLowerCase() === candidate.toLowerCase())
  return canonical ?? localManner(message)
}

export function validateDecision(raw: Record<string, any>, message: string, toolsEnabled = true): Decision {
  const rawLane = String(raw?.lane ?? "").trim().toLowerCase()
  let lane: Lane = rawLane === "tool" || rawLane === "companion" || rawLane === "clarify" ? rawLane : "companion"

  const confidenceRaw = Number(raw?.confidence)
  const confidence = Number.isFinite(confidenceRaw) ? Math.min(1, Math.max(0, confidenceRaw)) : 0.5
  const manner = snapManner(raw?.manner, message)
  const ask = String(raw?.ask ?? "").trim()
  const reply = String(raw?.reply ?? "").trim()
  const followUps = (Array.isArray(raw?.followUps) ? raw.followUps : [])
    .map((item: unknown) => String(item ?? "").trim())
    .filter((item: string, index: number, list: string[]) => item && item.length <= 90 && list.indexOf(item) === index)
    .slice(0, 4)

  let tools = lane === "tool" && toolsEnabled ? normalizeToolCalls(raw?.tools) : []

  if (lane === "tool" && !toolsEnabled) {
    lane = "companion"
  }

  if (lane === "tool" && tools.length === 0) {
    return {
      lane: "clarify",
      manner,
      confidence,
      tools: [],
      ask: ask || "What exactly should I do? Give me the target or details.",
      reply: "",
      followUps: [],
      source: "model",
    }
  }

  // Guard against the observed misroute where a WhatsApp request was sent to
  // web search: if the message clearly references WhatsApp/messages and the
  // only chosen tool is search (without the user asking to search the web),
  // ask for the missing target instead of searching.
  if (
    lane === "tool" &&
    tools.length > 0 &&
    tools.every((call) => call.name === "search") &&
    looksLikeWhatsApp(message) &&
    !/\b(search|google|web|internet|look\s*up|lookup)\b/i.test(message)
  ) {
    return {
      lane: "clarify",
      manner,
      confidence,
      tools: [],
      ask: 'Do you want me to check your WhatsApp messages or contacts? Tell me the contact or group name (or say "recent").',
      reply: "",
      followUps: [],
      source: "model",
    }
  }

  // Reject placeholder / leaked arguments before anything executes.
  for (const call of tools) {
    const hint = sanitizeToolArgs(call.name, call.args)
    if (hint) {
      return {
        lane: "clarify",
        manner,
        confidence,
        tools: [],
        ask: hint,
        reply: "",
        followUps: [],
        source: "model",
      }
    }
  }

  if (lane === "tool" && confidence < 0.35) {
    // Low-confidence tool call with no deterministic backing — don't guess.
    return {
      lane: "companion",
      manner,
      confidence,
      tools: [],
      ask: "",
      reply,
      followUps,
      source: "model",
    }
  }

  return {
    lane,
    manner,
    confidence,
    tools: lane === "tool" ? tools : [],
    ask: lane === "clarify" ? ask || "Could you give me a bit more detail so I know what to do?" : "",
    reply: lane === "companion" ? reply : "",
    followUps: lane === "companion" ? followUps : [],
    source: "model",
  }
}

export type DecideInput = {
  message: string
  recent: Node[]
  memory: Node[]
  inputOrigin?: string
  // Test seam: override the model call (defaults to llm.reasoning).
  invoke?: (prompt: string, message: string) => Promise<string>
}

export async function decideTurn(input: DecideInput): Promise<Decision> {
  const { message } = input
  const invoke = input.invoke ?? ((prompt: string, text: string) => llm.reasoning(prompt, text))

  let toolsEnabled = true
  try {
    const settings = await Settings.create()
    const toolMode = await settings.get("TOOL_MODE")
    if (toolMode === "off") {
      // Tools are off: skip the decision model and let the companion chat answer.
      return {
        lane: "companion",
        manner: localManner(message),
        confidence: 1,
        tools: [],
        ask: "",
        reply: "",
        followUps: [],
        source: "off",
      }
    }
    if (toolMode === "manual") toolsEnabled = false
  } catch {
    // Settings unavailable — keep tools enabled and let toolCheck gate them.
  }

  // Stage 1: exact commands + safety settings never wait on a model.
  const deterministic = deterministicRoutes(message)
  if (deterministic.length > 0) {
    return {
      lane: "tool",
      manner: localManner(message),
      confidence: 1,
      tools: deterministic.map(([name, args]) => ({ name, args })),
      ask: "",
      reply: "",
      followUps: [],
      source: "deterministic",
    }
  }

  if (!toolsEnabled) {
    // Manual tool mode: deterministic only, model-routed tools disabled.
    return {
      lane: "companion",
      manner: localManner(message),
      confidence: 1,
      tools: [],
      ask: "",
      reply: "",
      followUps: [],
      source: "off",
    }
  }

  // Stage 2: one model pass decides lane + manner + tools (or writes the reply).
  let awareness = ""
  try {
    awareness = [await currentTimeContext(), await routineContext(), beatriceMemoryContext()].filter(Boolean).join("\n")
  } catch {}
  let enabledPacks: string[] | undefined
  try {
    const settings = await Settings.create()
    const rawPacks = await settings.get("ENABLED_TOOL_PACKS")
    if (Array.isArray(rawPacks)) enabledPacks = rawPacks.map(String)
  } catch {}
  const prompt = buildDecisionPrompt(message, input.recent, input.memory, input.inputOrigin, awareness, getToolListString(enabledPacks))
  const started = Date.now()
  let rawText = await invoke(prompt, message)
  let parsed = parseDecisionJson(rawText)
  if (!parsed && rawText.trim()) {
    // One correction attempt when the model returned non-JSON prose.
    rawText = await invoke(
      `${prompt}\n\nIMPORTANT: Your previous output was not valid JSON. Return ONLY the JSON object with the exact shape requested.`,
      message,
    )
    parsed = parseDecisionJson(rawText)
  }

  if (!parsed) {
    await logger(`decision fallback (model returned no valid JSON) in ${Date.now() - started}ms`)
    return {
      lane: "companion",
      manner: localManner(message),
      confidence: 0,
      tools: [],
      ask: "",
      reply: "",
      followUps: [],
      source: "fallback",
    }
  }

  const decision = validateDecision(parsed, message, toolsEnabled)
  if (!input.invoke) {
    await logger(
      `decision source=model lane=${decision.lane} manner=${decision.manner} confidence=${decision.confidence} tools=${decision.tools.map((t) => `${t.name}(${t.args})`).join(",") || "none"} ms=${Date.now() - started}`,
    )
  }
  return decision
}
