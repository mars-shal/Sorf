import type { OrbState } from "thinking-orbs"
import type { BeatriceState, ToolCall } from "../hooks/useBeatriceState"

export const IRIS = "#FFFFFF"
export const VIOLET = "#D4D4D8"
export const EMBER = "#E5E5E7"

const SEARCH_RE = /search|weather|news|sport|translate|nearby|place|direction|map|ip|dictionar|geo|wiki|lookup|web/i
const SOLVE_RE = /calc|math|convert|code|command|run|shell|terminal|exec|time|unit/i
const CONNECT_RE = /whatsapp|message|contact|group|send|session|status|link|connect|chat/i
const COMPOSE_RE = /voice|tts|speak|write|draft|reply|compose/i

export function orbStateForTool(label: string): OrbState {
  if (SEARCH_RE.test(label)) return "searching"
  if (SOLVE_RE.test(label)) return "solving"
  if (CONNECT_RE.test(label)) return "connecting"
  if (COMPOSE_RE.test(label)) return "composing"
  return "working"
}

export function orbStateForLabel(label: string): OrbState {
  const clean = label.trim().toLowerCase()
  if (clean === "thinking") return "weaving"
  if (clean.includes("preparing voice")) return "composing"
  return orbStateForTool(clean.replace(/^(running|checking)\s+/i, ""))
}

export function orbStateForTurn(args: {
  state: BeatriceState
  statusLabel: string
  preparingVoice: boolean
  activeTool?: ToolCall
}): OrbState {
  const { state, statusLabel, preparingVoice, activeTool } = args
  if (preparingVoice) return "composing"
  if (state === "listening") return "listening"
  if (state === "thinking") {
    return activeTool ? orbStateForTool(activeTool.label) : orbStateForLabel(statusLabel)
  }
  if (state === "responding") return "composing"
  return "breathing"
}

const TOOL_STATUS_COPY: Record<string, string> = {
  deepSearch: "Searching deeply",
  search: "Searching the web",
  getContents: "Reading the page",
  downloadFile: "Downloading the file",
  summarizeDocuments: "Reading the document",
  transcribeVoiceNotes: "Transcribing voice notes",
  getChats: "Checking WhatsApp chats",
  getChatMessages: "Reading WhatsApp messages",
  getMessages: "Reading WhatsApp messages",
  unreadDigest: "Checking unread chats",
  searchMessages: "Searching WhatsApp",
  summarizeChat: "Summarising the chat",
  getContacts: "Checking contacts",
  getGroups: "Checking groups",
  sendText: "Sending message",
  sendVoiceNote: "Sending voice note",
  getStatusOverview: "Checking WhatsApp status",
  checkNumber: "Checking WhatsApp number",
  groupInfo: "Checking group",
  gmailSearch: "Searching Gmail",
  gmailUnreadDigest: "Checking Gmail",
  calendarToday: "Checking calendar",
  driveSearch: "Searching Drive",
  igProfile: "Checking Instagram",
  igDirectThreads: "Checking Instagram DMs",
  mcp_memory_memory_search: "Searching memory",
  mcp_markitdown_convert_to_markdown: "Reading the document",
}

export function formatStatusLabel(label: string): string {
  const clean = label.trim()
  if (clean === "thinking") return "Thinking"
  if (clean === "transcribing") return "Transcribing"
  if (clean === "preparing voice") return "Composing voice"
  const match = clean.match(/^(running|checking)\s+(.+)$/i)
  const key = (match ? match[2] : clean).trim()
  const copy = TOOL_STATUS_COPY[key] ?? TOOL_STATUS_COPY[key.toLowerCase()]
  if (copy) return copy
  if (match) return `${match[1][0].toUpperCase()}${match[1].slice(1).toLowerCase()} ${key.replace(/([a-z0-9])([A-Z])/g, "$1 $2")}`
  return clean.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase())
}
