// Installable tool packs. The installer lets the user choose which packs to
// enable; the decision prompt and tool executor both respect that selection.
export type ToolPackId =
  | "core"
  | "web"
  | "documents"
  | "memory"
  | "routines"
  | "flights"
  | "whatsapp"
  | "instagram"
  | "google"
  | "shell"
  | "mcp"

export type ToolPack = {
  id: ToolPackId
  label: string
  description: string
  defaultEnabled: boolean
  tools: string[]
  prefixes?: string[]
}

export const TOOL_PACKS: ToolPack[] = [
  {
    id: "core",
    label: "Core assistant",
    description: "Clock/time awareness, math, conversions, dictionary, spelling and settings.",
    defaultEnabled: true,
    tools: ["getSettings", "getSetting", "setSetting", "resetSettings", "time", "math", "convert", "getDictionary", "spellCheck"],
  },
  {
    id: "web",
    label: "Web & live info",
    description: "SearXNG search, deep research, URL reading/downloads, weather, maps, stocks, sports, currency, translate, Wikipedia.",
    defaultEnabled: true,
    tools: ["search", "getContents", "deepSearch", "downloadFile", "wikipedia", "weather", "whereAmI", "Directions", "nearbyPlaces", "currency", "sports", "stock", "translate"],
  },
  {
    id: "documents",
    label: "Documents & summaries",
    description: "Find files and summarize PDFs/docs/notes into study guides.",
    defaultEnabled: true,
    tools: ["summarizeDocuments", "findSimilarFiles"],
  },
  {
    id: "memory",
    label: "Memory notes",
    description: "Save, edit, search and read notes in the assistant's own memory folder.",
    defaultEnabled: true,
    tools: ["saveMemoryNote", "updateMemoryNote", "searchMemoryNotes", "listMemoryNotes", "readMemoryNote"],
  },
  {
    id: "routines",
    label: "Routines",
    description: "Weekly routine memory, schedule lookup and next-up awareness.",
    defaultEnabled: true,
    tools: ["saveRoutine", "listRoutines", "deleteRoutine", "todayRoutines"],
  },
  {
    id: "flights",
    label: "Flight fare watcher",
    description: "Check fares and watch routes for price drops/targets.",
    defaultEnabled: true,
    tools: ["watchFlightFare", "listFlightWatches", "removeFlightWatch", "checkFlightFares"],
  },
  {
    id: "whatsapp",
    label: "WhatsApp (OpenWA)",
    description: "Chats, messages, sends, voice notes, templates, reminders, groups, channels, VIPs and automation.",
    defaultEnabled: true,
    tools: [
      "createSession", "listSessions", "getSession", "startSession", "stopSession", "deleteSession", "getQRCode",
      "sendText", "sendImage", "sendDocument", "sendAudio", "sendLocation", "sendReaction", "replyToMessage",
      "getChats", "getChatMessages", "getMessages", "markChatRead", "checkNumber", "getContacts", "getGroups",
      "getStatusOverview", "unreadDigest", "transcribeVoiceNotes", "sendVoiceNote", "searchMessages", "saveSearchResult",
      "remindToReply", "saveTemplate", "listTemplates", "deleteTemplate", "sendTemplate", "scheduleMessage",
      "listScheduled", "cancelScheduled", "setAutoReply", "getAutoReplyStatus", "setVip", "listVips",
      "broadcastMessage", "forwardMessage", "setContactAlias", "listContactAliases", "setBirthday", "listBirthdays",
      "groupInfo", "createGroup", "groupAction", "summarizeChat", "getLabels", "labelChat", "getChatsByLabel",
      "autoLabel", "contactAction", "listChannels", "readChannel", "subscribeChannel", "unsubscribeChannel",
      "listApprovals", "revokeApproval",
    ],
  },
  {
    id: "instagram",
    label: "Instagram (read-only)",
    description: "Profiles, search, posts, stories, feed, direct threads (read) and notifications.",
    defaultEnabled: false,
    tools: ["igProfile", "igSearch", "igUserPosts", "igFeed", "igStories", "igDownloadMedia", "igDirectThreads", "igDirectRead", "igNotifications"],
  },
  {
    id: "google",
    label: "Google (read-only)",
    description: "Gmail search/read/digest, Google Calendar list, Drive search/read.",
    defaultEnabled: false,
    tools: ["gmailSearch", "gmailRead", "gmailUnreadDigest", "calendarToday", "calendarList", "driveSearch", "driveRead"],
  },
  {
    id: "shell",
    label: "Shell commands",
    description: "Run allowlisted local shell commands. Off by default because it is powerful.",
    defaultEnabled: false,
    tools: ["shell"],
  },
  {
    id: "mcp",
    label: "MCP servers",
    description: "Tools exposed by connected MCP servers (mcp_* tools).",
    defaultEnabled: true,
    tools: [],
    prefixes: ["mcp_"],
  },
]

export const ALL_TOOL_PACK_IDS = TOOL_PACKS.map((pack) => pack.id)

export function normalizePackIds(input: unknown): string[] | null {
  if (!Array.isArray(input)) return null
  const known = new Set<string>(ALL_TOOL_PACK_IDS)
  const packs = input.map((item) => String(item ?? "").trim().toLowerCase()).filter((item) => known.has(item))
  return Array.from(new Set(packs))
}

export function toolPackForTool(toolName: string): ToolPackId {
  if (toolName.startsWith("mcp_")) return "mcp"
  for (const pack of TOOL_PACKS) {
    if (pack.tools.includes(toolName)) return pack.id
    if (pack.prefixes?.some((prefix) => toolName.startsWith(prefix))) return pack.id
  }
  return "core"
}

export function isToolEnabledByPacks(toolName: string, enabledPacks?: string[] | null): boolean {
  if (!enabledPacks || enabledPacks.length === 0) return true
  if (enabledPacks.includes("all")) return true
  const pack = toolPackForTool(toolName)
  return enabledPacks.includes(pack)
}

export function enabledPackLabels(enabledPacks?: string[] | null): string {
  if (!enabledPacks || enabledPacks.length === 0) return "all packs"
  return enabledPacks.map((id) => TOOL_PACKS.find((pack) => pack.id === id)?.label ?? id).join(", ")
}
