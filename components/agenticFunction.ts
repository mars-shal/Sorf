import { IST } from "../agentic_functions/informationSearchTools"
import { Study } from "../agentic_functions/schoolTools"
import { ConnectionTools } from "../agentic_functions/connectionTools"
import { WHATSAPP_EXTRA_TOOLS, executeWhatsAppExtraTool, type ToolExecOptions } from "../agentic_functions/whatsappTools"
import { INSTAGRAM_TOOLS, executeInstagramTool } from "../agentic_functions/instagramTools"
import { GOOGLE_TOOLS, executeGoogleTool } from "../agentic_functions/googleTools"
import { LIFE_TOOLS, executeLifeTool } from "../agentic_functions/lifeTools"
import { MEMORY_TOOLS, executeMemoryTool } from "../agentic_functions/memoryTools"
import { inferMemoryTitle } from "../util/beatriceMemory"
import { isToolEnabledByPacks, toolPackForTool } from "../util/toolPacks"
import { parseFarePhrase, resolveCity } from "../util/flightFares"
import { resolveTimezoneFromText } from "../util/timeContext"
import { getContactMeta, isApproved, setPendingConfirmation } from "../util/whatsappStore"
import { findContactByAlias } from "../util/contactGraph"
import { appendContextEvent } from "../util/contextStore"
import { callMcpTool, getMcpToolDefs, getMcpToolMeta, initializeMcp } from "../util/mcpClient"
import { find_similar_files } from "../util/findFiles"
import { DEFAULT_SHELL_ALLOWLIST, parseAllowlist, runAllowlistedShell } from "../util/command"
import { Settings } from "../model/Database"
import { existsSync } from "node:fs"
import { logger } from "../util/logger"
import { isSimilarContactName, normalizeContactName, phoneHint, withPhoneHint } from "../util/contactMatch"

const ist = new IST()
const study = new Study()
let ct: ConnectionTools | null = null

export type ToolStatusEvent = {
  id: string
  label: string
  status: "pending" | "running" | "complete" | "error"
  detail?: string
}

type ToolStatusHandler = (event: ToolStatusEvent) => void
type RecipientCandidate = { label: string; value: string; type: "contact" | "group"; exact?: boolean }

const CONNECTION_TOOLS = new Set([
  ...WHATSAPP_EXTRA_TOOLS,
  "createSession",
  "listSessions",
  "getSession",
  "startSession",
  "stopSession",
  "deleteSession",
  "getQRCode",
  "sendText",
  "sendImage",
  "sendDocument",
  "sendAudio",
  "sendLocation",
  "sendReaction",
  "replyToMessage",
  "getChats",
  "getChatMessages",
  "getMessages",
  "markChatRead",
  "checkNumber",
  "getContacts",
  "getGroups",
  "getStatusOverview",
])

const ONLINE_TOOLS = new Set([
  "search",
  "getContents",
  "deepSearch",
  "downloadFile",
  "findSimilarFiles",
  "Directions",
  "wikipedia",
  "weather",
  "time",
  "currency",
  "sports",
  "nearbyPlaces",
  "stock",
  "translate",
])

const SCHOOL_TOOLS = new Set([
  "summarizeDocuments",
])

function parseCoords(args: string): [number, number] {
  const parts = args.split(",").map((s) => parseFloat(s.trim()))
  const lat = parts[0] ?? Number.NaN
  const lng = parts[1] ?? Number.NaN
  if (!Number.isNaN(lat) && !Number.isNaN(lng)) return [lat, lng]
  return [0, 0]
}

function parseConvert(args: string): [number, string, string] {
  // Accept "300 mm to m", "300 mm m", "300mm to m", "convert 300 mm into m".
  const tokens = args
    .replace(/\b(?:convert|into|to|in|as)\b/gi, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (tokens.length === 0) return [0, "", ""]

  let value = Number.NaN
  let rest = tokens
  const glued = tokens[0]!.match(/^([-+]?\d*\.?\d+)\s*([a-zA-Z]+)$/)
  if (glued) {
    value = parseFloat(glued[1]!)
    rest = [glued[2]!, ...tokens.slice(1)]
  } else {
    value = parseFloat(tokens[0]!)
    rest = tokens.slice(1)
  }
  if (Number.isNaN(value) || rest.length < 2) return [0, "", ""]
  return [value, rest[0]!.toLowerCase(), rest[1]!.toLowerCase()]
}

function parseSettingArgs(args: string): [string, any] {
  const pipeParts = args.split("|").map((s) => s.trim())
  if (pipeParts.length >= 2) return [pipeParts[0] ?? "", pipeParts.slice(1).join("|")]

  const eqIdx = args.indexOf("=")
  if (eqIdx >= 0) {
    return [args.slice(0, eqIdx).trim(), args.slice(eqIdx + 1).trim()]
  }

  const [key, ...rest] = args.trim().split(/\s+/)
  return [key ?? "", rest.join(" ")]
}

function splitArgs(args: string): string[] {
  return args.split("|").map((s) => s.trim())
}

function parseCoordsOrPlace(value: string): { lat: number; lng: number } | string {
  const trimmed = value.trim()
  const parts = trimmed.split(",").map((s) => parseFloat(s.trim()))
  if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
    return { lat: parts[0]!, lng: parts[1]! }
  }
  return trimmed
}

export function looksLikeMath(query: string): boolean {
  return /\b(calculate|solve|simplify|factor|derive|differentiate|integrate|convert)\b/i.test(query) ||
    /^\s*[-+*/().\d\s^]+=?\s*$/.test(query)
}

function looksLikeExternalInfo(query: string): boolean {
  return /\b(search|look up|google|web|internet|latest|current|today|yesterday|tomorrow|news|weather|stock|price|score|scored|world cup|match result|exchange rate|population of|who is|what is happening)\b/i.test(query) ||
    /^https?:\/\//i.test(query.trim())
}

export function isLocationQuery(query: string): boolean {
  return /\b(where am i|were am i|where am eye|where r we|where are we|where am i located|my location|current location|ip location|where is this|where are we|show my location)\b/i.test(query)
}

export function isWeatherQuery(query: string): boolean {
  return /\bweather\b/i.test(query)
}

export function isDirectionsQuery(query: string): boolean {
  return /\b(directions?|route|map|navigate|navigation|how do i get to|get to)\b/i.test(query)
}

export function looksLikeWhatsApp(query: string): boolean {
  return /\b(whatsapp|openwa|session|qr code|send text|send message|send to|text to|message to|dm|send image|send document|send audio|send voice note|voice notes?|send location|send reaction|reply to|contacts?|groups?|check number|message history|status overview|unread|chats?|conversations?|broadcast|template|auto[- ]?reply|focus mode|vip|labe(l|ls)|channel|alias|birthday|remind me to reply|transcribe)\b/i.test(query)
}

export function looksLikeSchool(query: string): boolean {
  return /\b(summarize|summary|study notes|notes from|class notes|lecture notes|convert documents|pdf notes|docs notes)\b/i.test(query)
}

export function looksLikeFiles(query: string): boolean {
  return /\b(find|search|locate|look for).*\b(file|document|pdf|doc|docx)\b|\bfiles?\b/i.test(query)
}

// Greeting pattern shared by routing guards. Matches elongated forms
// ("heyy", "heyyy", "hiii", "yo", "suuup") that a plain \b misses.
const GREETING_START_PATTERN = /^(hi+|hey+|hello+|yo+|sup+|thanks?|thank you|good (morning|afternoon|evening))\b/i

export function isGreeting(query: string): boolean {
  return GREETING_START_PATTERN.test(query.trim())
}

export function everydayConversationScore(query: string): number {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return 0
  let score = 0

  if (GREETING_START_PATTERN.test(normalized)) score += 4
  if (/\b(i'm|im|i am|feeling|felt|tired|stress|stressed|anxious|sad|upset|happy|lonely|angry|overwhelmed|confused|messed up|rough day|bad day|miss her|miss him|miss them)\b/.test(normalized)) score += 4
  if (/\b(can we talk|talk to me|listen|vent|advice|what do you think|what should i do|help me think|help me think through this|i need advice|need advice|i need to talk|just listening|listen to me)\b/.test(normalized)) score += 5
  if (/\b(that was stressful|this is stressful|that's stressful|it was stressful|i need to talk|i'm tired today|im tired today)\b/.test(normalized)) score += 4
  if (/\b(casual|chat|conversation|how are you|what's up|whats up|tell me about your day)\b/.test(normalized)) score += 2
  if (/\b(send|search|summarize|weather|location|direction|map|message|contact|group|file|document|pdf|note|reply|openwa|whatsapp|tool)\b/.test(normalized)) score -= 5

  return score
}

export function isEverydayConversation(query: string): boolean {
  return everydayConversationScore(query) >= 4
}

export function extractWhatsAppSendRequest(query: string): { recipient: string; message: string } | null {
  const normalized = query.trim().replace(/\s+/g, " ")
  if (!/\b(send|text|message|dm)\b/i.test(normalized)) return null

  const toMatch = normalized.match(/\bto\b\s+(.+)$/i)
  if (!toMatch?.[1]) return null

  let tail = toMatch[1].trim()
  if (!tail) return null

  const messageSplit = tail.match(/^(.*?)(?:\s+(?:and\s+)?(?:saying|say|telling(?: them)?|tell(?: them)?|with message|message|text)\s+)(.+)$/i)

  let recipient = (messageSplit?.[1] ?? tail).trim()
  let message = (messageSplit?.[2] ?? "").trim()

  recipient = recipient.replace(/\b(?:one of my contacts?|my contacts?|my contact|a contact|contact|one of my groups?|my groups?|my group|a group|group)\b.*$/i, "").trim()
  recipient = recipient.replace(/\b(?:and|then)\b.*$/i, "").trim()
  recipient = recipient.replace(/[,.!?]+$/g, "").trim()

  message = message.replace(/^["'“”]+|["'“”]+$/g, "").trim()
  message = message.replace(/^(?:and\s+)?(?:saying|say|telling(?: them)?|tell(?: them)?|with message|message|text)\s+/i, "").trim()

  // Also understand the common "send <message> to <recipient>" order, e.g.
  // "send hello to Teni" or "text happy birthday to Mum".
  if (!message) {
    const front = normalized.match(/^(?:send|text|message|dm)\s+(?:a\s+)?(.+?)\s+to\s+(.+)$/i)
    if (front?.[1] && front[2] && !/^(?:message|msg)$/i.test(front[1].trim())) {
      message = front[1].trim().replace(/^["'“”]+|["'“”]+$/g, "")
      recipient = front[2]
        .replace(/\b(?:one of my contacts?|my contacts?|my contact|a contact|contact|one of my groups?|my groups?|my group|a group|group)\b.*$/i, "")
        .replace(/\b(?:and|then)\b.*$/i, "")
        .replace(/[,.!?]+$/g, "")
        .trim()
    }
  }

  if (!recipient) return null
  return { recipient, message }
}

// Pronouns / anaphora that need conversation context to resolve. Deterministic
// parsers must not treat these as literal recipient names.
const PRONOUN_TARGET_PATTERN = /^(?:him|her|them|it|that|this|those|these|one|someone|somebody|everyone|the\s+(?:first|second|third|fourth|fifth)(?:\s+one)?|first|second|third|fourth|fifth)(?:\s+one)?$/i

export function isPronounTarget(target: string): boolean {
  return PRONOUN_TARGET_PATTERN.test(target.trim().replace(/[,.!?]+$/g, ""))
}

export function contactLabel(item: any): string {
  const name = [item?.name, item?.pushName, item?.shortName, item?.subject, item?.title]
    .map((value) => (value == null ? "" : String(value).trim()))
    .find((value) => value.length > 0)
  if (name) return name
  return String(item?.number ?? item?.id ?? item?.chatId ?? "contact")
}

function candidateValue(item: any): string {
  const id = String(item?.id ?? item?.chatId ?? "")
  // WhatsApp's newer @lid ids cannot always be messaged directly; map back to
  // the phone-number chat id when we know it.
  if (/@lid$/i.test(id) && item?.number) {
    const digits = String(item.number).replace(/[^\d]/g, "")
    if (digits) return `${digits}@c.us`
  }
  if (id) return id
  const digits = String(item?.number ?? "").replace(/[^\d]/g, "")
  return digits ? `${digits}@c.us` : ""
}

function normalizeRecipientText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "")
}

export function directRecipient(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return false
  if (/@[cg]\.us$/i.test(trimmed) || /@lid$/i.test(trimmed)) return true
  const digits = trimmed.replace(/[^\d]/g, "")
  return /^\+?\d[\d\s-]{6,}\d$/.test(trimmed) || digits.length >= 8
}

export async function getRecipientCandidates(sessionId: string, target: string): Promise<RecipientCandidate[]> {
  const trimmed = target.trim()
  if (!trimmed || directRecipient(trimmed)) return []
  // Saved contact aliases ("Teni" -> chat id) take precedence.
  const graphContact = findContactByAlias(trimmed)
  const graphTarget = graphContact?.whatsappChatId
    || (graphContact?.name ? undefined : undefined)
  if (graphTarget) {
    return [{ label: trimmed, value: graphTarget, type: /@g\.us$/i.test(graphTarget) ? "group" : "contact", exact: true }]
  }
  const aliasTarget = getContactMeta().aliases[trimmed.toLowerCase()]
  if (aliasTarget) {
    return [{ label: trimmed, value: aliasTarget, type: /@g\.us$/i.test(aliasTarget) ? "group" : "contact", exact: true }]
  }
  if (!ct) ct = await ConnectionTools.create()
  // OpenWA's getGroups can fail transiently (puppeteer getChats error);
  // don't let one failed call kill contact resolution.
  const [contactsResult, groupsResult] = await Promise.allSettled([ct.getContacts(sessionId), ct.getGroups(sessionId)])
  const contactsRaw = contactsResult.status === "fulfilled" ? contactsResult.value : []
  const groupsRaw = groupsResult.status === "fulfilled" ? groupsResult.value : []
  if (contactsResult.status === "rejected" && groupsResult.status === "rejected") {
    throw contactsResult.reason
  }
  const contacts = Array.isArray(contactsRaw) ? contactsRaw : contactsRaw?.data ?? contactsRaw?.contacts ?? []
  const groups = Array.isArray(groupsRaw) ? groupsRaw : groupsRaw?.data ?? groupsRaw?.groups ?? []
  const normalizedTarget = normalizeContactName(trimmed)
  const scoreItems = (items: Array<{ item: any; type: "contact" | "group" }>) =>
    items
      .map(({ item, type }) => {
        const nameFields = [item?.name, item?.pushName, item?.shortName, item?.subject, item?.title]
          .filter(Boolean)
          .map(String)
        const idFields = [item?.id, item?.chatId, item?.number]
          .filter(Boolean)
          .map(String)
        const allFields = [...nameFields, ...idFields]
        const exact = allFields.some((field) => normalizeContactName(field) === normalizedTarget)
        const partial = !exact && normalizedTarget.length >= 3 && allFields.some((field) => {
          const normalized = normalizeContactName(field)
          if (normalized.length < 3) return false
          return normalized.includes(normalizedTarget) || normalizedTarget.includes(normalized)
        })
        const fuzzy = !exact && !partial && nameFields.some((field) => isSimilarContactName(normalizedTarget, normalizeContactName(field)))
        const value = candidateValue(item)
        return {
          label: contactLabel(item),
          value,
          type,
          hint: phoneHint(value, item?.number),
          score: exact ? 2 : (partial || fuzzy) ? 1 : 0,
        }
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)

  const preferExact = (items: ReturnType<typeof scoreItems>) => {
    const exact = items.filter((entry) => entry.score === 2)
    return exact.length > 0 ? exact : items
  }

  let scored = preferExact(scoreItems([
    ...contacts.map((item: any) => ({ item, type: "contact" as const })),
    ...groups.map((item: any) => ({ item, type: "group" as const })),
  ]))

  // Fall back to live chat names when the contact book has no match (e.g.
  // LID-only chats like newer WhatsApp contacts).
  if (scored.length === 0) {
    try {
      const chatMatches = await ct.getChats(sessionId, { limit: 80, q: trimmed, includeArchived: true })
      scored = preferExact(scoreItems(
        chatMatches.map((item: any) => ({ item, type: item?.isGroup ? ("group" as const) : ("contact" as const) })),
      ))
    } catch {}
  }

  const seen = new Set<string>()
  const unique = scored.filter((candidate) => {
    if (!candidate.value || seen.has(candidate.value)) return false
    seen.add(candidate.value)
    return true
  })
  const labelCounts = new Map<string, number>()
  for (const candidate of unique) {
    const key = normalizeContactName(candidate.label)
    labelCounts.set(key, (labelCounts.get(key) ?? 0) + 1)
  }
  return unique.map((candidate) => {
    const duplicateLabel = (labelCounts.get(normalizeContactName(candidate.label)) ?? 0) > 1
    return {
      label: duplicateLabel ? withPhoneHint(candidate.label, candidate.hint) : candidate.label,
      value: candidate.value,
      type: candidate.type,
      exact: candidate.score === 2,
    }
  })
}

async function resolveRecipientForTool(sessionId: string, target: string, action: string, payload: Record<string, any>): Promise<{ recipient: string; selection?: string }> {
  if (!target.trim() || directRecipient(target)) return { recipient: target }
  const candidates = await getRecipientCandidates(sessionId, target)
  if (candidates.length === 0) return { recipient: target }
  if (candidates.length === 1 && candidates[0]!.exact !== false) return { recipient: candidates[0]!.value }
  return {
    recipient: target,
    selection: JSON.stringify({
      needsSelection: true,
      action,
      target,
      sessionId,
      payload,
      confirmSingle: candidates.length === 1,
      candidates: candidates.slice(0, 8),
    }),
  }
}

function stripRouteLeadIn(value: string): string {
  let text = value.trim()
  for (let i = 0; i < 3; i += 1) {
    const next = text.replace(/^(?:(?:hey|hi|hello|okay|ok|so|well|um+|uh+|please|actually|i\s+thought|i\s+think|can\s+you|could\s+you|would\s+you|will\s+you|beatrice)[,\s]+)/i, "").trim()
    if (next === text) break
    text = next
  }
  return text
}

export function deterministicRoutes(query: string): Array<[string, string]> {
  const trimmed = stripRouteLeadIn(query).replace(/[?.!]+$/g, "").trim()
  if (!trimmed) return []
  const q = trimmed.toLowerCase()

  if (GREETING_START_PATTERN.test(trimmed)) return []

  // --- Time and date awareness routes ---
  const timezoneSetMatch = trimmed.match(/^(?:set|change)\s+(?:my\s+)?timezone\s+to\s+(.+)$/i)
    ?? trimmed.match(/^(?:my\s+)?timezone\s+is\s+(.+)$/i)
  if (timezoneSetMatch?.[1]) {
    const tz = resolveTimezoneFromText(timezoneSetMatch[1]) ?? timezoneSetMatch[1].trim()
    return [["setSetting", `USER_TIMEZONE|${tz}`]]
  }
  const dateQuestion = /^(?:what(?:'s| is)\s+(?:today(?:'s)?\s+)?(?:date|day)(?:\s+is\s+it)?(?:\s+today)?|what\s+(?:date|day)\s+is\s+(?:it|today)|today(?:'s)?\s+date|what\s+day\s+is\s+today|what\s+is\s+today)$/i
  if (dateQuestion.test(trimmed)) return [["time", ""]]
  const timeQuestion = trimmed.match(/^(?:what(?:'s| is)?\s+(?:the\s+)?(?:current\s+)?time(?:\s+is\s+it)?|what\s+time\s+is\s+it|current\s+time|time\s+now)(?:\s+(?:now|right\s+now))?(?:\s+in\s+(.+?))?$/i)
  if (timeQuestion) {
    const place = timeQuestion[1]?.replace(/[?.!]+$/g, "").trim()
    if (!place) return [["time", ""]]
    const tz = resolveTimezoneFromText(place)
    if (tz) return [["time", tz]]
  }

  // --- Routine memory routes ---
  const routineToday = /^(?:what(?:'s| is)\s+(?:on\s+)?my\s+schedule(?:\s+today)?|what(?:'s| is)\s+my\s+routine(?:\s+today)?|what\s+do\s+i\s+have\s+(?:on\s+)?today|when(?:'s| is)\s+my\s+next\s+routine|what(?:'s| is)\s+next\s+on\s+my\s+(?:routine|schedule)|(?:show|list)\s+(?:me\s+)?(?:my\s+)?routines?(?:\s+today|\s+for\s+today))$/i
  if (routineToday.test(trimmed)) return [["todayRoutines", ""]]
  const addRoutine = trimmed.match(/^(?:add|save|set)\s+(?:a\s+)?routine\s+(?:for\s+)?(.+?)\s+at\s+(\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?|\d{1,2}(?::\d{2})?\s*(?:in\s+the\s+)?(?:morning|afternoon|evening|night))\s+(?:on|every)\s+(.+)$/i)
    ?? trimmed.match(/^(?:add|save|set)\s+(?:my\s+)?(.+?)\s+routine\s+at\s+(\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?|\d{1,2}(?::\d{2})?\s*(?:in\s+the\s+)?(?:morning|afternoon|evening|night))\s+(?:on|every)\s+(.+)$/i)
  if (addRoutine?.[1] && addRoutine?.[2] && addRoutine?.[3]) {
    let daysPart = addRoutine[3].trim()
    let notes = ""
    const noteSplit = daysPart.match(/^(.+?)\s+(?:for|-|notes?:)\s+(.+)$/i)
    if (noteSplit?.[1] && noteSplit?.[2]) {
      daysPart = noteSplit[1].trim()
      notes = noteSplit[2].trim()
    }
    return [["saveRoutine", `${addRoutine[1].trim()}|${addRoutine[2].trim()}|${daysPart}|${notes}`]]
  }
  const delRoutine = trimmed.match(/^(?:delete|remove|cancel)\s+(?:my\s+)?routine\s+(?:for\s+)?(.+)$/i)
  if (delRoutine?.[1]) return [["deleteRoutine", delRoutine[1].replace(/[?.!]+$/g, "").trim()]]
  if (/^(?:list|show)(?:\s+me)?(?:\s+my)?\s+routines?$/i.test(trimmed)) return [["listRoutines", ""]]

  // --- Flight fare watcher routes ---
  const fareWatchRemove = trimmed.match(/^(?:remove|delete|cancel|stop|unwatch)\s+(?:my\s+)?(?:flight\s+)?(?:fare\s+)?(?:watch|alert)\s*(.*)$/i)
  if (fareWatchRemove) return [["removeFlightWatch", (fareWatchRemove[1] ?? "").replace(/[?.!]+$/g, "").trim()]]
  if (/^(?:list|show)(?:\s+me)?(?:\s+my)?\s+(?:flight\s+)?(?:fare\s+)?(?:watches|watch\s*list|alerts?)$/i.test(trimmed)) return [["listFlightWatches", ""]]
  const fareCommand = trimmed.match(/^(watch|track|monitor|check|find|show|get|compare)\b([\s\S]*\b(?:flights?|fares?|flight\s+prices?|tickets?|airfare)\b[\s\S]*)$/i)
  if (fareCommand?.[1]) {
    const parsed = parseFarePhrase(trimmed)
    // Garbled voice routes ("from here to the end") fall through to the model
    // so it can resolve them from context instead of watching a nonsense route.
    if (!resolveCity(parsed.from).code || !resolveCity(parsed.to).code) return []
    const isWatch = /^(?:watch|track|monitor)$/i.test(fareCommand[1])
    if (isWatch) {
      return [["watchFlightFare", `${parsed.from}|${parsed.to}|${parsed.date ?? ""}|${parsed.targetPrice ?? ""}`]]
    }
    return [["checkFlightFares", `${parsed.from}|${parsed.to}|${parsed.date ?? ""}`]]
  }

  const igProfileMatch = trimmed.match(/^(?:show\s+|get\s+|open\s+)?(?:the\s+)?instagram\s+profile\s+(?:of|for)\s+@?([A-Za-z0-9._]+)$/i)
    ?? trimmed.match(/^@?([A-Za-z0-9._]+)'?s?\s+instagram\s+profile$/i)
  if (igProfileMatch?.[1]) return [["igProfile", igProfileMatch[1]]]
  if (/^(?:my|open my|show my)\s+instagram\s+profile$/i.test(trimmed)) return [["igProfile", ""]]
  const igStoriesMatch = trimmed.match(/^instagram\s+stories\s+(?:of|for|from)\s+@?([A-Za-z0-9._]+)$/i)
  if (igStoriesMatch?.[1]) return [["igStories", igStoriesMatch[1]]]
  const igDlMatch = trimmed.match(/^(?:download|save)\s+(?:this\s+)?instagram\s+(?:post|reel|video|photo)?\s*(https?:\/\/\S+)$/i)
  if (igDlMatch?.[1]) return [["igDownloadMedia", igDlMatch[1]]]
  if (/^(?:show|list|open|check)\s+(?:my\s+)?instagram\s+(?:dms?|messages|inbox|threads?)$/i.test(trimmed)) return [["igDirectThreads", ""]]
  if (/^(?:check|show|get)\s+(?:my\s+)?(?:unread\s+)?(?:gmail|emails?|inbox)(?:\s+digest)?$/i.test(trimmed)) return [["gmailUnreadDigest", ""]]
  if (/^(?:what'?s\s+on\s+)?(?:my\s+)?calendar\s+today$|^what'?s\s+on\s+today$/i.test(trimmed)) return [["calendarToday", ""]]
  const driveSearchMatch = trimmed.match(/^(?:search|find|look\s+in)\s+(?:my\s+)?(?:google\s+)?drive\s+(?:for\s+)?(.+)$/i)
  if (driveSearchMatch?.[1]) return [["driveSearch", driveSearchMatch[1].replace(/[?.!]+$/g, "").trim()]]
  const deepMatch = trimmed.match(/^(?:deep search|do a deep search(?: on| for)?|deep research|research)\s+(.+)$/i)
  if (deepMatch?.[1] && deepMatch[1].trim().length >= 3) return [["deepSearch", deepMatch[1].trim()]]
  const downloadSummarizeMatch = trimmed.match(/^(?:download|fetch)\s+(?:and\s+)?summari[sz]e\s+(https?:\/\/\S+)$/i)
  if (downloadSummarizeMatch?.[1]) {
    return [["downloadFile", downloadSummarizeMatch[1].trim()], ["summarizeDocuments", "$1.path"]]
  }
  const downloadMatch = trimmed.match(/^(?:download|save)\s+(https?:\/\/\S+)$/i)
  if (downloadMatch?.[1]) return [["downloadFile", downloadMatch[1].trim()]]

  // --- Extended WhatsApp routes ---
  {
    const lower = trimmed.toLowerCase()
    if (/\b(?:what did i miss|whatsapp (?:digest|briefing)|brief me on (?:whatsapp|my messages)|catch me up on (?:whatsapp|messages)|unread digest)\b/i.test(trimmed)) {
      return [["unreadDigest", ""]]
    }
    const summarizeMatch = trimmed.match(/^(?:summari[sz]e|catch me up on)\s+(?:the\s+)?(?:group\s+|chat\s+(?:with\s+)?)?(.+?)(?:\s+(?:group|chat))?$/i)
    if (summarizeMatch?.[1] && /\b(?:group|chat|whatsapp)\b/i.test(trimmed)) {
      return [["summarizeChat", summarizeMatch[1].trim()]]
    }
    const scheduleMatch = trimmed.match(/^schedule\s+(?:a\s+)?(?:whatsapp\s+)?message\s+to\s+(.+?)\s+(in\s+\d+(?:\.\d+)?\s*(?:m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)|tomorrow(?:\s+at)?\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?|today(?:\s+at)?\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?|at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?|\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?)\s+(?:saying|with message|message|text)\s+(.+)$/i)
    if (scheduleMatch?.[1] && scheduleMatch?.[2] && scheduleMatch?.[3]) {
      return [["scheduleMessage", `${scheduleMatch[1].trim()}|${scheduleMatch[2].trim().replace(/^at\s+/i, "")}|${scheduleMatch[3].trim()}`]]
    }
    const transcribeMatch = trimmed.match(/\b(?:transcribe|read|listen to)\b.*\bvoice ?notes?\b(?:\s+(?:from|in|for|on)\s+(.+?))?(?:\s+(\d+)\s*(?:voice ?notes?|messages?))?$/i)
    if (transcribeMatch?.[1]) return [["transcribeVoiceNotes", transcribeMatch[2] ? `${transcribeMatch[1].replace(/[,.!?]+$/g, "").trim()}|${transcribeMatch[2]}` : transcribeMatch[1].replace(/[,.!?]+$/g, "").trim()]]
    const voiceSend = trimmed.match(/^\b(?:send|record)\b(?:\s+(?:a|an))?\s+voice (?:note|message)\s+to\s+(.+?)(?:\s+(?:saying|that says|with message|with)\s+(.+))?$/i)
    if (voiceSend?.[1]) return [["sendVoiceNote", `${voiceSend[1].trim()}|${(voiceSend[2] ?? "").trim()}`]]
    const searchMatch = trimmed.match(/^\b(?:search|find|look for)\b\s+(?:my\s+)?(?:whatsapp|messages?|chats?)\s+(?:for|about)\s+(.+)$/i)
    if (searchMatch?.[1]) return [["searchMessages", searchMatch[1].replace(/[?]+$/g, "").trim()]]
    const saveHit = trimmed.match(/^\b(?:save|remember|keep)\b\s+(?:the\s+)?(first|second|third|fourth|fifth|\d+(?:st|nd|rd|th)?)\b.*$/i)
    if (saveHit?.[1] && /\b(?:one|message|result|hit|it)\b/i.test(trimmed)) {
      const words: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 }
      const key = saveHit[1].toLowerCase()
      const index = (words[key] ?? parseInt(key, 10)) || 1
      return [["saveSearchResult", String(index)]]
    }
    if (/\b(?:focus mode|auto[- ]?reply|do not disturb)\b/i.test(lower) && /\b(?:on|enable|start|turn on)\b/i.test(lower)) return [["setAutoReply", "on"]]
    if (/\b(?:focus mode|auto[- ]?reply|do not disturb)\b/i.test(lower) && /\b(?:off|disable|stop|turn off)\b/i.test(lower)) return [["setAutoReply", "off"]]
    if (/\b(?:auto[- ]?reply|focus mode)\b.*\bstatus\b/i.test(lower)) return [["getAutoReplyStatus", ""]]
    if (/\b(?:forget|revoke|clear|remove)\b.*\bapprovals?\b/i.test(trimmed)) {
      const target = lower.includes("all") ? "all" : trimmed.replace(/\b(?:forget|revoke|clear|remove)\b/ig, "").replace(/\bapprovals?\b/gi, "").replace(/\b(?:for|of)\b/gi, "").trim()
      return [["revokeApproval", target || "all"]]
    }
    if (/\b(?:list|show)\b.*\b(?:approvals?|permissions?)\b/i.test(trimmed)) return [["listApprovals", ""]]
    if (/\b(?:list|show|pending)\b.*\b(?:scheduled|reminders?|jobs?)\b/i.test(trimmed)) return [["listScheduled", ""]]
    if (/\b(?:vip|vips)\b/i.test(lower)) {
      if (/\b(?:list|show|who)\b/i.test(lower)) return [["listVips", ""]]
      const add = trimmed.match(/\b(?:add|set|make)\s+(.+?)\s+(?:as\s+)?(?:a\s+)?vip\b/i)
      if (add?.[1]) return [["setVip", `add|${add[1].replace(/[,.!?]+$/g, "").trim()}`]]
      const remove = trimmed.match(/\b(?:remove|delete)\s+(.+?)\s+(?:from\s+)?vip/i)
      if (remove?.[1]) return [["setVip", `remove|${remove[1].replace(/[,.!?]+$/g, "").trim()}`]]
    }
    const templateSend = trimmed.match(/^\b(?:send|use)\b\s+(?:the\s+|my\s+)?(.+?)\s+template\s+to\s+(.+)$/i)
    if (templateSend?.[1] && templateSend?.[2]) return [["sendTemplate", `${templateSend[1].trim()}|${templateSend[2].replace(/[,.!?]+$/g, "").trim()}`]]
    const templateSave = trimmed.match(/^(?:save|add|create)\s+(?:a\s+)?template\s+(?:called\s+|named\s+)?(.+?)\s*(?:\||:|\bsaying\b|\bwith\s+(?:text|message)\b)\s*(.+)$/i)
    if (templateSave?.[1] && templateSave?.[2]) return [["saveTemplate", `${templateSave[1].trim()}|${templateSave[2].trim()}`]]
    if (/\b(?:list|show)\b.*\btemplates?\b/i.test(trimmed) && !/\bto\b/i.test(lower)) return [["listTemplates", ""]]
    if (/\b(?:list|show)\b.*\b(?:birthdays?)\b/i.test(trimmed)) return [["listBirthdays", ""]]
    if (/\b(?:list|show)\b.*\b(?:aliases|contact aliases)\b/i.test(trimmed)) return [["listContactAliases", ""]]
    if (/\b(?:list|show)\b.*\b(?:channels?)\b/i.test(trimmed)) return [["listChannels", ""]]
    if (/\b(?:list|show)\b.*\b(?:labels?)\b/i.test(trimmed)) return [["getLabels", ""]]
    const remindMatch = trimmed.match(/^\bremind me to reply to\s+(.+?)\s+(in\s+\d+(?:\.\d+)?\s*(?:m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)|tomorrow(?:\s+at)?\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?|today(?:\s+at)?\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?|at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)(?:\s+((?:about|saying|that)\s+.+))?$/i)
    if (remindMatch?.[1] && remindMatch?.[2]) {
      return [["remindToReply", `${remindMatch[1].trim()}|${remindMatch[2].trim().replace(/^at\s+/i, "")}|${(remindMatch[3] ?? "").trim()}`]]
    }
  }

  // --- Beatrice's own memory notes (Memory/beatrice) ---
  if (/^(?:list|show|open|view)\s+(?:all\s+)?(?:your\s+|my\s+)?(?:beatrice\s+)?memory(?:\s+notes?)?$|^what(?:'s| is)\s+in\s+(?:your|my)\s+memory(?:\s+notes?)?$/i.test(trimmed)) {
    return [["listMemoryNotes", ""]]
  }
  const memorySearch = trimmed.match(/^(?:search|check|look\s+in|find\s+in|search\s+in)\s+(?:your\s+|my\s+)?(?:beatrice\s+)?memory(?:\s+notes?)?\s+(?:for|about|on)?\s*(.+)$/i)
    ?? trimmed.match(/^what\s+do\s+you\s+(?:remember|know)\s+about\s+(.+)$/i)
  if (memorySearch?.[1]) {
    return [["searchMemoryNotes", memorySearch[1].replace(/[?.!]+$/g, "").trim()]]
  }
  const memoryUpdate = trimmed.match(/^(?:update|edit|change|correct)\s+(?:your\s+|my\s+|the\s+)?(?:beatrice\s+)?(?:memory(?:\s+note)?|note)\s+(?:about\s+|on\s+|for\s+)?(.+?)\s+(?:to|saying|with|as)\s+(.+)$/i)
  if (memoryUpdate?.[1] && memoryUpdate?.[2]) {
    return [["updateMemoryNote", `${memoryUpdate[1].trim()}|replace|${memoryUpdate[2].replace(/[?.!]+$/g, "").trim()}`]]
  }
  const memoryRemember = trimmed.match(/^(?:please\s+)?(?:remember\s+(?:that|this)|note\s+(?:that|this)|make\s+a\s+note(?:\s+that)?|keep\s+in\s+mind(?:\s+that)?)\b[:\s,-]*(.+)$/i)
    ?? trimmed.match(/^(?:save|store|add)\s+(?:this\s+|that\s+)?(?:to|in)\s+(?:your\s+|my\s+)?(?:beatrice\s+)?memory\b[:\s,-]*(.+)$/i)
  if (memoryRemember?.[1]?.trim()) {
    const content = memoryRemember[1].replace(/[?.!]+$/g, "").trim()
    return [["saveMemoryNote", `${inferMemoryTitle(content)}|${content}`]]
  }

  const voiceStyle = trimmed.match(/\b(?:voice|speech)\s+style\s+(?:to\s+)?(natural|brief|detailed)\b/i)
  if (voiceStyle?.[1]) return [["setSetting", `VOICE_STYLE|${voiceStyle[1].toLowerCase()}`]]

  if (/disable web search|turn off web search|do not search/i.test(trimmed)) {
    return [["setSetting", "ALLOW_WEB_SEARCH|false"]]
  }
  if (/enable web search|turn on web search|allow web search/i.test(trimmed)) {
    return [["setSetting", "ALLOW_WEB_SEARCH|true"]]
  }
  if (/disable tools|tool mode off/i.test(trimmed)) {
    return [["setSetting", "TOOL_MODE|off"]]
  }
  if (/enable tools|tool mode auto/i.test(trimmed)) {
    return [["setSetting", "TOOL_MODE|auto"]]
  }
  const defaultSession = trimmed.match(/(?:set|use).*(?:default )?(?:openwa |whatsapp )?session(?: id)?(?: to| as)?\s+([A-Za-z0-9_-]+)/i)
  if (defaultSession?.[1]) {
    return [["setSetting", `OPENWA_DEFAULT_SESSION_ID|${defaultSession[1]}`]]
  }

  const sendRequest = extractWhatsAppSendRequest(trimmed)
  if (sendRequest) {
    // Pronouns need conversation context ("send it to him") — leave those to
    // the model decision layer instead of sending to a literal "him".
    if (isPronounTarget(sendRequest.recipient)) return []
    return [["sendText", `${sendRequest.recipient}|${sendRequest.message}`]]
  }

  if (/\b(?:unread|recent|latest|new)\b.*\b(?:messages?|chats?|conversations?)\b|\b(?:who|what)\b.*\b(?:messaged|texted|sent me|message me)\b|\b(?:check|show|get|list|open|read)\b\s+(?:my\s+)?(?:whatsapp|openwa)\b/i.test(trimmed) && !/\b(?:from|about|saying|to)\b/i.test(trimmed)) {
    return [["getChats", /\bunread\b/i.test(trimmed) ? "unread" : ""]]
  }
  if (/\bmark\b.*\bas read\b/i.test(trimmed)) {
    const chat = trimmed
      .replace(/\bmark\b/i, "")
      .replace(/\b(?:as\s+)?read\b/i, "")
      .replace(/\b(?:whatsapp|chat|with|from|the)\b/gi, "")
      .trim()
    if (chat) return [["markChatRead", chat]]
  }
  const contactsMatch = trimmed.match(/\b(?:list|show|get|view|open|find|search)\b\s+(?:my\s+)?contacts?\b(?:\s+(?:called|named|matching|for)?\s*(.+))?$/i)
  if (contactsMatch) return [["getContacts", contactsMatch[1]?.trim() ?? ""]]
  const groupsMatch = trimmed.match(/\b(?:list|show|get|view|open|find|search)\b\s+(?:my\s+)?groups?\b(?:\s+(?:called|named|matching|for)?\s*(.+))?$/i)
  if (groupsMatch) return [["getGroups", groupsMatch[1]?.trim() ?? ""]]
  if (/\b(?:status overview|connection status|session status)\b/i.test(trimmed)) return [["getStatusOverview", ""]]
  if (/\b(?:show|get|list|read|fetch|check)\b.*\bmessages?\b/i.test(trimmed)) {
    const messageTarget = trimmed.match(/\b(?:from|for|with|of)\b\s+(.+)$/i)?.[1]?.trim() ?? ""
    if (isPronounTarget(messageTarget)) return []
    if (messageTarget) {
      const limit = trimmed.match(/\b(?:last|latest|recent)\s+(\d+)\b/i)?.[1]
      return [["getChatMessages", limit ? `${messageTarget}|${limit}` : messageTarget]]
    }
    return [["getChats", ""]]
  }
  if (/\b(?:check|verify|does|is)\b.*\bnumber\b/i.test(trimmed) || /\bcheck number\b/i.test(trimmed)) {
    const number = trimmed.match(/\b(\+?\d[\d\s-]{6,}\d)\b/)?.[1] ?? ""
    return [["checkNumber", number]]
  }

  if (isLocationQuery(trimmed)) return [["whereAmI", ""]]
  if (isWeatherQuery(trimmed) && /\b(here|my location|where am i|current location|this place|here)\b/i.test(trimmed)) {
    return [["whereAmI", ""], ["weather", ""]]
  }
  if (isDirectionsQuery(trimmed) && /\b(from here|from my location|from where i am|from current location)\b/i.test(trimmed)) {
    const destination = trimmed
      .replace(/\b(?:directions?|route|map|navigate|navigation|how do i get to|get to)\b/ig, "")
      .replace(/\b(?:from here|from my location|from where i am|from current location)\b/ig, "")
      .replace(/\bme\b/ig, "")
      .replace(/\bto\b/ig, "")
      .trim()
    return [["Directions", destination]]
  }

  if (/^https?:\/\//i.test(trimmed)) return [["getContents", trimmed]]
  if (/\b(define|definition of|meaning of)\b/i.test(trimmed)) {
    const term = trimmed
      .replace(/\b(?:what is the|what is|what's|what are the|meaning of|definition of|define)\b/ig, "")
      .replace(/[?.,!]+$/g, "")
      .trim()
    return [["getDictionary", term]]
  }
  if (looksLikeMath(trimmed)) return [["math", trimmed]]
  if (isWeatherQuery(trimmed)) {
    const place = trimmed
      .replace(/^.*?\bweather\b/i, " ")
      .replace(/\b(?:in|at|for|around|near|like|today|now|please|the|what'?s|what\s+is|how'?s|how\s+is)\b/gi, " ")
      .replace(/[?.!]+$/g, "")
      .replace(/\s+/g, " ")
      .trim()
    return [["weather", place]]
  }
  if (isDirectionsQuery(trimmed)) return [["Directions", trimmed.replace(/\bdirections?\b/ig, "").trim()]]
  if (/\bnearby places?\b|\bnear me\b/i.test(trimmed)) return [["nearbyPlaces", trimmed.replace(/\bnearby places?\b|\bnear me\b/ig, "").trim()]]
  if (/\b(stock|share price|market price)\b/i.test(trimmed)) return [["stock", trimmed.split(/\s+/).at(-1) ?? trimmed]]
  if (/\b(world cup|who scored|scored last|match result|score)\b/i.test(trimmed)) return [["search", trimmed]]
  if (/\b(search|look up|google|latest|current|today|news|who is|what is happening)\b/i.test(trimmed)) return [["search", trimmed]]
  if (/\bwikipedia\b/i.test(trimmed)) return [["wikipedia", trimmed.replace(/\bwikipedia\b/ig, "").trim()]]

  if (q.includes("list sessions")) return [["listSessions", ""]]
  if (q.includes("qr")) return [["getQRCode", ""]]
  if (q.includes("start session")) return [["startSession", ""]]
  if (q.includes("stop session")) return [["stopSession", ""]]
  if (q.includes("delete session") || q.includes("remove session")) return [["deleteSession", ""]]
  if (q.includes("create session") || q.includes("new session")) return [["createSession", trimmed.replace(/\b(create|new)\s+session\b/i, "").trim()]]
  if (looksLikeSchool(trimmed) && !looksLikeWhatsApp(trimmed)) return [["summarizeDocuments", trimmed]]
  if (looksLikeFiles(trimmed)) return [["findSimilarFiles", trimmed]]

  return []
}

export const TOOL_DEFS: Record<string, string> = {
  search: "web search for info",
  getContents: "fetch and read URL content (markdown extraction)",
  deepSearch: "multilayer web research: fan out across engines/categories, read top pages, and return a cited digest (args: question or topic)",
  downloadFile: "download a URL to local disk for summarization (args: http(s) URL)",
  getDictionary: "look up a word definition",
  math: "solve math or scientific problems",
  Directions: "get driving/cycling/walking directions (args: endLat,endLng|startLat,endLng|profile; start can be omitted to use current ip location)",
  wikipedia: "search Wikipedia",
  weather: "get weather forecast (args: lat,lng or a place name; place names and 'here' can resolve from current ip location)",
  time: "get current time for a timezone (args: timezone id)",
  currency: "get exchange rates (args: base currency code)",
  sports: "get sports scores (args: sport|league)",
  nearbyPlaces: "find nearby places (args: lat,lng|radiusKm|types; can use current ip location for lat,lng)",
  stock: "get stock price (args: symbol)",
  translate: "translate text (args: text|sourceLang|targetLang)",
  spellCheck: "check spelling (args: word)",
  convert: "unit conversion (args: value fromUnit toUnit)",
  getSettings: "get all local StudyBuddy settings",
  getSetting: "get one local StudyBuddy setting (args: key)",
  setSetting: "set one local StudyBuddy setting (args: key|value)",
  resetSettings: "reset local StudyBuddy settings to defaults",
  createSession: "create a WhatsApp session (args: name)",
  listSessions: "list WhatsApp sessions",
  getSession: "get session details (args: id or name)",
  startSession: "start a WhatsApp session (args: session id or name; empty uses default)",
  stopSession: "stop/disconnect a WhatsApp session (args: session id or name; empty uses default)",
  deleteSession: "delete a WhatsApp session (args: session id or name)",
  getQRCode: "get the QR code to link a WhatsApp session (args: session id or name)",
  sendText: "send message (args: sessionId|phone|message)",
  sendImage: "send image (args: sessionId|phone|imageUrl|caption)",
  sendDocument: "send document (args: sessionId|phone|docUrl|filename|caption)",
  sendAudio: "send audio (args: sessionId|phone|audioUrl)",
  sendLocation: "send location (args: sessionId|phone|lat|lng|name)",
  sendReaction: "react to a message (args: sessionId|phone|messageId|emoji)",
  replyToMessage: "reply to a message (args: sessionId|phone|text|messageId)",
  getChats: "list recent WhatsApp chats with unread counts and last message previews (args: optional 'unread' or a name to filter)",
  getChatMessages: "read recent messages in a WhatsApp chat, live from WhatsApp (args: chat name or id, optional |limit)",
  getMessages: "get stored WhatsApp message history; with no chat falls back to recent chats (args: optional chat name or id, optional |limit)",
  markChatRead: "mark a WhatsApp chat as read (args: chat name or id)",
  checkNumber: "check if a number exists (args: sessionId|number)",
  getContacts: "get contacts (args: sessionId)",
  getGroups: "get groups (args: sessionId)",
  getStatusOverview: "get status overview",
  igProfile: "get an Instagram profile summary (args: username, or empty for your own account)",
  igSearch: "search Instagram for accounts, hashtags, or posts (args: query|users|hashtags|media, optional |limit)",
  igUserPosts: "list an Instagram user's recent posts (args: username, optional |amount)",
  igFeed: "list your Instagram home feed (args: optional amount)",
  igStories: "list a user's active Instagram stories (args: username)",
  igDownloadMedia: "download an Instagram post or reel to local disk (args: post URL or media pk)",
  igDirectThreads: "list recent Instagram direct message threads (args: optional amount)",
  igDirectRead: "read messages in an Instagram direct thread (args: thread id, optional |amount)",
  igNotifications: "read recent Instagram notifications",
  gmailSearch: "search Gmail read-only (args: Gmail query like 'from:bank newer_than:7d')",
  gmailRead: "read one Gmail message by id (args: message id)",
  gmailUnreadDigest: "summarize unread Gmail from the last 3 days",
  calendarToday: "list today's Google Calendar events",
  calendarList: "list upcoming Google Calendar events (args: optional days|max)",
  driveSearch: "search Google Drive by file name (args: query)",
  driveRead: "read a Google Drive doc or download a file by id (args: file id)",
  unreadDigest: "summarise unread WhatsApp chats (no args)",
  transcribeVoiceNotes: "transcribe recent WhatsApp voice notes in a chat using local speech recognition (args: chat, optional |limit)",
  sendVoiceNote: "send a WhatsApp voice note using the local British voice (args: chat|message)",
  searchMessages: "search recent WhatsApp messages for a keyword (args: query, optionally |chat or 'query in chat')",
  saveSearchResult: "save a message from the last search results into memory notes (args: result number, optional |note)",
  remindToReply: "create a reminder to reply to someone (args: chat|when|optional note; when like 'tomorrow 9am' or 'in 2 hours')",
  saveTemplate: "save a WhatsApp reply template (args: name|text)",
  listTemplates: "list saved WhatsApp templates",
  deleteTemplate: "delete a WhatsApp template (args: name)",
  sendTemplate: "send a saved template to a chat (args: templateName|recipient)",
  scheduleMessage: "schedule a WhatsApp message to be sent later (args: recipient|when|message)",
  listScheduled: "list pending reminders and scheduled WhatsApp messages",
  cancelScheduled: "cancel a scheduled job/reminder (args: job id or list number)",
  setAutoReply: "configure focus-mode auto replies (args: on|off|message|<text>|whitelist|<names>|cooldown|<minutes>|status)",
  getAutoReplyStatus: "show focus-mode auto-reply status",
  setVip: "manage VIP contacts whose incoming messages get flagged (args: add|name, remove|name, list)",
  listVips: "list VIP contacts",
  broadcastMessage: "send the same WhatsApp message to several recipients (args: recipient1, recipient2|message; confirms first time)",
  forwardMessage: "forward a WhatsApp message to another chat (args: toChat|fromChat|messageId)",
  setContactAlias: "save an alias for a WhatsApp contact (args: alias|contact name or number)",
  listContactAliases: "list saved contact aliases",
  setBirthday: "save a contact birthday (args: contact|YYYY-MM-DD or MM-DD)",
  listBirthdays: "list saved birthdays with upcoming dates",
  groupInfo: "get WhatsApp group details (args: group name or id)",
  createGroup: "create a WhatsApp group (args: name|participant1, participant2; confirms first time)",
  groupAction: "manage a WhatsApp group (args: action|group|value; actions: add, remove, promote, demote, leave, rename, invite, revoke-invite)",
  summarizeChat: "summarise a chat or group's recent messages (args: chat or group, optional |limit)",
  getLabels: "list WhatsApp Business labels",
  labelChat: "add or remove a label on a chat (args: add|chat|label or remove|chat|label)",
  getChatsByLabel: "list recent chats with a given label (args: label name)",
  autoLabel: "apply a label to chats matching keywords (args: keyword1, keyword2|label name)",
  contactAction: "block, unblock, check a number, or fetch a contact profile picture (args: block|unblock|profile|check|contact)",
  listChannels: "list subscribed WhatsApp channels",
  readChannel: "read recent messages from a WhatsApp channel (args: channel name, optional |limit)",
  subscribeChannel: "subscribe to a WhatsApp channel by invite link or code (args: link or code)",
  unsubscribeChannel: "unsubscribe from a WhatsApp channel (args: channel name)",
  listApprovals: "list remembered WhatsApp send approvals",
  revokeApproval: "forget a remembered approval, or 'all' (args: keyword or all)",
  whereAmI: "get current ip-based location to use with weather, maps, directions, and nearby search",
  summarizeDocuments: "convert documents to markdown, chunk, summarize, and synthesize (args: file paths separated by |)",
  findSimilarFiles: "search common home folders for matching document names (args: filename)",
  shell: "run an allowlisted shell command (args: command)",
  saveRoutine: "save or update a weekly routine like tutoring, gym, or class (args: name|time|days|optional notes; days like weekdays, daily, or mon,wed,fri)",
  listRoutines: "list saved weekly routines",
  deleteRoutine: "remove a saved routine (args: routine name or id)",
  todayRoutines: "show today's routines and what is next up (no args)",
  watchFlightFare: "watch a flight route fare and alert on price drops or a target price (args: from|to|date|targetPrice; defaults Lagos|Abuja)",
  listFlightWatches: "list saved flight fare watches",
  removeFlightWatch: "remove a flight fare watch (args: id, number, or route)",
  checkFlightFares: "check current lowest flight fares for a route (args: from|to|date; defaults Lagos|Abuja)",
  saveMemoryNote: "save a durable fact, preference, decision, routine or correction to your own memory folder (args: title|content; appends to a matching existing note)",
  updateMemoryNote: "edit an existing note in your own memory folder (args: title|replace|content or title|append|content)",
  searchMemoryNotes: "search your own memory notes (args: query, optional |limit)",
  listMemoryNotes: "list notes in your own memory folder",
  readMemoryNote: "read a note from your own memory folder by title (args: title)",
}

function formatToolDefs(defs: Record<string, string>): string {
  return Object.entries(defs)
    .map(([name, desc]) => `  ${desc.includes("(args:") ? `${name} — ${desc}` : `${name} — ${desc} (args: N/A)`}`)
    .join("\n")
}

export let TOOL_LIST_STRING = formatToolDefs(TOOL_DEFS)

export function refreshToolListString(): void {
  TOOL_LIST_STRING = formatToolDefs(TOOL_DEFS)
}

export function getToolListString(enabledPacks?: string[] | null): string {
  if (!enabledPacks || enabledPacks.length === 0 || enabledPacks.includes("all")) return TOOL_LIST_STRING
  const filtered: Record<string, string> = {}
  for (const [name, desc] of Object.entries(TOOL_DEFS)) {
    if (isToolEnabledByPacks(name, enabledPacks)) filtered[name] = desc
  }
  return formatToolDefs(filtered)
}

export async function registerMcpTools(): Promise<void> {
  try {
    await initializeMcp()
    for (const [name, description] of Object.entries(getMcpToolDefs())) {
      TOOL_DEFS[name] = description
    }
    refreshToolListString()
  } catch (err) {
    console.warn("[mcp] tool registration failed:", err instanceof Error ? err.message : err)
  }
}

const TOOL_ARG_HINTS: Record<string, string> = {
  stock: "Which stock or ticker should I check? (e.g. AAPL, TSLA)",
  translate: "What text should I translate, and to which language? (format: text|from|to)",
  Directions: "Where are you headed? Give me a place or destination.",
  getDictionary: "Which word should I define?",
  currency: "Which base currency? (e.g. NGN, USD)",
  time: "Which timezone should I use?",
  spellCheck: "Which word should I check?",
  convert: "What should I convert? (format: value fromUnit toUnit)",
}

// Tools that are useless or unsafe with empty args — an empty argument turns
// into a clarifying question instead of a phantom call.
const REQUIRED_ARG_TOOLS = new Set([
  "search",
  "getContents",
  "deepSearch",
  "downloadFile",
  "getDictionary",
  "math",
  "stock",
  "translate",
  "spellCheck",
  "convert",
  "Directions",
  "findSimilarFiles",
  "summarizeDocuments",
  "shell",
])

// Guards against router hallucinations observed in production logs:
// template placeholders ("getMessages(<newSessionId>|recent|10)"), self-echo
// ("stock(stock)"), and tool descriptions passed as arguments.
export function sanitizeToolArgs(toolName: string, args: string): string | null {
  const trimmed = (args ?? "").trim()
  if (!trimmed) {
    if (REQUIRED_ARG_TOOLS.has(toolName)) {
      return TOOL_ARG_HINTS[toolName] ?? `What should I use for ${toolName}?`
    }
    return null
  }

  if (/<\s*[a-z][a-z0-9_. ]*\s*>/i.test(trimmed) || /\{\{?\s*[a-z0-9_. ]+\}?\}/i.test(trimmed)) {
    return TOOL_ARG_HINTS[toolName] ?? `I need concrete input for ${toolName} — what exactly should I use?`
  }

  // Observed prompt-leak shapes from production logs.
  const leakedHints: Array<[RegExp, string]> = [
    [/^search the web for\b/i, "search"],
    [/\bfrom one language to (an)?other\b/i, "translate"],
  ]
  for (const [pattern, hintTool] of leakedHints) {
    if (pattern.test(trimmed)) {
      return TOOL_ARG_HINTS[hintTool] ?? `I need concrete input for ${hintTool} — what exactly should I use?`
    }
  }

  const normalized = trimmed.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim()
  const description = TOOL_DEFS[toolName] ?? ""
  const normalizedDescription = description
    .replace(/\(args:.*$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()

  if (normalized === toolName.toLowerCase() || (normalizedDescription && normalized === normalizedDescription)) {
    return TOOL_ARG_HINTS[toolName] ?? `What should I pass to ${toolName}?`
  }

  return null
}

export type ToolCallRequest = { name: string; args: string; id?: string }

// Tool implementations return strings, objects, or arrays. Anything that is
// not a plain string must be JSON-serialized — String(object) yields the
// useless "[object Object]" (this previously broke search, wikipedia, spellCheck).
function toolResultToString(value: unknown): string {
  if (value === null || value === undefined) {
    return "No result found (the data source may be unavailable or rate-limited)."
  }
  if (typeof value === "string") return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

async function runToolWithStatus(
  toolName: string,
  args: string,
  index: number,
  onToolStatus?: ToolStatusHandler,
  options: ToolExecOptions = {},
): Promise<string | null> {
  const id = `tool_${Date.now()}_${index}_${toolName}`
  onToolStatus?.({ id, label: toolName, status: "running" })
  const progress = (detail: string) => onToolStatus?.({ id, label: toolName, status: "running", detail })
  const result = await toolCheck(toolName, args, { ...options, onProgress: progress })
  await logger(
    `toolResult: ${toolName}(${args}) -> ${(result ?? "null").replace(/\s+/g, " ").slice(0, 300)}`,
    "./log/agenticFunction.log",
  )
  if (result) {
    appendContextEvent({
      source: toolName === "search" || toolName === "deepSearch" || toolName === "getContents" ? "web" : "tool",
      kind: `tool:${toolName}`,
      actor: "Beatrice",
      text: `${toolName}(${args.slice(0, 120)}) -> ${String(result).replace(/\s+/g, " ").slice(0, 500)}`,
      refs: { tool: toolName, args: args.slice(0, 200) },
    })
  }
  onToolStatus?.({
    id,
    label: toolName,
    status: result?.startsWith("ERROR:") ? "error" : "complete",
  })
  return result
}

// Execute a validated list of tool calls in order and return the formatted
// result blocks consumed by memory.formatDirectToolReply / llm.chat.
function getByPath(value: any, path: string): any {
  let current = value
  for (const rawPart of path.split(".")) {
    if (current == null) return undefined
    const parts = rawPart.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean)
    for (const part of parts) {
      if (current == null) return undefined
      if (Array.isArray(current) && /^\d+$/.test(part)) current = current[Number(part)]
      else if (typeof current === "object") current = (current as Record<string, any>)[part]
      else return undefined
    }
  }
  return current
}

function substituteChainArgs(args: string, stepResults: Map<string, string>, stepNumber: number): { value: string; missing: string[] } {
  const missing: string[] = []
  const value = args.replace(/\$(\d+|[A-Za-z_][\w-]*)(?:\.([A-Za-z0-9_.[\]]+))?/g, (full, ref: string, path?: string) => {
    const isNumeric = /^\d+$/.test(ref)
    // Numeric refs must point at an earlier step (1-based); leave other $numbers (prices etc.) alone.
    if (isNumeric && Number(ref) >= stepNumber) return full
    if (!stepResults.has(ref)) return full
    const raw = stepResults.get(ref)!
    let parsed: any = raw
    try { parsed = JSON.parse(raw) } catch {}
    let resolved: any
    if (path) {
      resolved = getByPath(parsed, path)
    } else if (typeof parsed === "string") {
      resolved = parsed
    } else if (parsed && typeof parsed === "object") {
      resolved = JSON.stringify(parsed)
    } else {
      resolved = raw
    }
    if (resolved === undefined || resolved === null) {
      missing.push(full)
      return full
    }
    return typeof resolved === "object" ? JSON.stringify(resolved) : String(resolved)
  })
  return { value, missing }
}

export const SIDE_EFFECTING_TOOLS = new Set([
  "sendText", "sendImage", "sendDocument", "sendAudio", "sendLocation", "sendReaction",
  "replyToMessage", "sendVoiceNote", "sendTemplate", "scheduleMessage", "remindToReply",
  "broadcastMessage", "forwardMessage", "setAutoReply", "createGroup", "groupAction",
  "labelChat", "autoLabel", "contactAction", "subscribeChannel", "unsubscribeChannel",
  "createSession", "startSession", "stopSession", "deleteSession", "markChatRead", "shell",
])

export function isSideEffectingTool(name: string): boolean {
  return SIDE_EFFECTING_TOOLS.has(name)
}

export function chainApprovalKey(calls: ToolCallRequest[]): string {
  const raw = JSON.stringify(calls.map((c) => ({ n: c.name, a: c.args ?? "" })))
  let h = 0
  for (let i = 0; i < raw.length; i++) h = ((h << 5) - h + raw.charCodeAt(i)) | 0
  return `chain:${Math.abs(h).toString(36)}`
}

export function describeChain(calls: ToolCallRequest[]): string {
  return calls
    .map((call, index) => `${index + 1}. ${call.name}${call.args ? ` (${String(call.args).slice(0, 140)})` : ""}`)
    .join("\n")
}

// Execute validated tool calls in order. Later steps can reference earlier
// results via $<stepNumber>.<json.path> or $<stepId>.<json.path> args placeholders.
export async function executeToolCalls(
  calls: ToolCallRequest[],
  onToolStatus?: ToolStatusHandler,
  options: ToolExecOptions = {},
): Promise<string | null> {
  if (calls.length === 0) return null
  const results: string[] = []
  const stepResults = new Map<string, string>()
  for (const [index, call] of calls.entries()) {
    if (!(call.name in TOOL_DEFS)) continue
    let args = call.args ?? ""
    const stepNumber = index + 1
    if (index > 0 && args.includes("$")) {
      const substituted = substituteChainArgs(args, stepResults, stepNumber)
      if (substituted.missing.length > 0) {
        const message = `ERROR: could not resolve placeholder ${substituted.missing.join(", ")} from earlier steps`
        results.push(`[${call.name}]: ${message}`)
        break
      }
      args = substituted.value
    }
    const result = await runToolWithStatus(call.name, args, index, onToolStatus, options)
    const text = result ?? "no result"
    if (call.id) stepResults.set(call.id, text)
    stepResults.set(String(stepNumber), text)
    results.push(`[${call.name}]: ${text}`)
  }
  const outcome = results.length > 0 ? results.join("\n") : null
  if (outcome) {
    appendContextEvent({
      source: "system",
      kind: "chain",
      actor: "Beatrice",
      text: `Chain (${calls.map((c) => c.name).join(" -> ")}): ${outcome.replace(/\s+/g, " ").slice(0, 500)}`,
      refs: { tools: calls.map((c) => c.name) },
    })
  }
  return outcome
}

export const toolCheck = async (
  toolName: string,
  args: string,
  options: ToolExecOptions = {},
): Promise<string | null> => {
  await logger(`toolCheck: ${toolName}(${args})`, "./log/agenticFunction.log")
  const sanitized = sanitizeToolArgs(toolName, args)
  if (sanitized) {
    await logger(`toolCheck rejected bad args: ${toolName}(${args}) -> ${sanitized}`, "./log/agenticFunction.log")
    return sanitized
  }
  const settings = await Settings.create()
  const configuredPacks = await settings.get("ENABLED_TOOL_PACKS")
  const enabledPacks = Array.isArray(configuredPacks) ? configuredPacks.map(String) : []
  if (!isToolEnabledByPacks(toolName, enabledPacks)) {
    const pack = toolPackForTool(toolName)
    return `The ${toolName} tool is disabled in this installation (tool pack "${pack}" is off). Enable it in settings or rerun the installer.`
  }
  if (ONLINE_TOOLS.has(toolName) && toolName !== "time" && !await settings.getBoolean("ALLOW_WEB_SEARCH")) {
    return "Online tools are disabled. Set ALLOW_WEB_SEARCH=true to enable web/search/current-data tools."
  }

  if (INSTAGRAM_TOOLS.has(toolName)) {
    return await executeInstagramTool(toolName, args)
  }
  if (GOOGLE_TOOLS.has(toolName)) {
    return await executeGoogleTool(toolName, args)
  }
  if (LIFE_TOOLS.has(toolName)) {
    return await executeLifeTool(toolName, args, options)
  }
  if (MEMORY_TOOLS.has(toolName)) {
    return await executeMemoryTool(toolName, args)
  }
  if (CONNECTION_TOOLS.has(toolName) && !ct) ct = await ConnectionTools.create()
  //
  // 
  // 
  // Tool Calling switch case
  // 
  // 
  // 
  try {
    if (toolName.startsWith("mcp_")) {
      const meta = getMcpToolMeta(toolName)
      if (!meta) return `ERROR: Unknown MCP tool ${toolName}`
      if (!meta.readOnly && !options.approved && !isApproved(`mcp:${toolName}`)) {
        setPendingConfirmation({
          key: `mcp:${toolName}`,
          description: `use the MCP tool ${toolName} with args "${args.slice(0, 200)}"`,
          toolName,
          args,
        })
        return `Should I use the MCP tool "${toolName}" with: ${args || "(no args)"}?\nReply yes to allow this and remember it, or no to cancel.`
      }
      return await callMcpTool(toolName, args)
    }
    if (WHATSAPP_EXTRA_TOOLS.has(toolName)) {
      const extra = await executeWhatsAppExtraTool(toolName, args, ct!, options)
      if (extra != null) return extra
    }
    switch (toolName) {
      // --- IST tools ---
      case "search":
        options.onProgress?.("querying SearXNG")
        return toolResultToString(await ist.search(args))
      case "getContents":
        options.onProgress?.("reading the page")
        return toolResultToString(await ist.getContents(args))
      case "deepSearch":
        return await ist.deepSearch(args, options.onProgress)
      case "downloadFile":
        options.onProgress?.("downloading the file")
        return JSON.stringify(await ist.downloadFile(args))
      case "getDictionary":
        return toolResultToString(await ist.getDictionary(args))
      case "math":
        return toolResultToString(await ist.math(args))
      case "Directions": {
        const parts = splitArgs(args)
        const end = parseCoordsOrPlace(parts[0] ?? "")
        const startValue = parts[1]?.trim()
        const start = startValue ? parseCoordsOrPlace(startValue) : undefined
        const profile = (parts[2] ?? "driving") as "driving" | "cycling" | "walking"
        const result = await ist.Directions(end, start, profile)
        return result ? JSON.stringify(result) : "Directions are unavailable right now (destination not found or routing provider unreachable)."
      }
      case "wikipedia":
        return toolResultToString(await ist.wikipedia(args))
      case "weather": {
        const [lat, lng] = parseCoords(args)
        const result = await ist.weather(args.includes(",") ? lat : args, args.includes(",") ? lng : undefined)
        return result ? JSON.stringify(result) : "Weather data is unavailable right now (location not found or provider unreachable)."
      }
      case "whereAmI":
        return JSON.stringify(await ist.ipLocation())
      case "time":
        return JSON.stringify(await ist.time(args))
      case "currency":
        return JSON.stringify(await ist.currency(args || undefined))
      case "sports": {
        const [sport = "", league] = args.split("|").map((s) => s.trim())
        return JSON.stringify(await ist.sports(sport, league || undefined))
      }
      case "nearbyPlaces": {
        const parts = args.split("|")
        const maybeCoords = parseCoords(parts[0] ?? "")
        const radius = parseFloat(parts[1] ?? "5")
        const types = parts[2]?.trim()
        const result = await ist.nearbyPlaces((parts[0] ?? "").includes(",") ? maybeCoords[0] : (parts[0] ?? ""), (parts[0] ?? "").includes(",") ? maybeCoords[1] : undefined, radius, types)
        return result ? JSON.stringify(result) : "Nearby places are unavailable right now (providers unreachable or rate-limited)."
      }
      case "stock":
        return JSON.stringify(await ist.stock(args))
      case "translate": {
        const parts = args.split("|").map((s) => s.trim())
        return toolResultToString(await ist.translate(parts[0] ?? args, parts[1] || "auto", parts[2] || "en"))
      }
      case "spellCheck":
        return toolResultToString(await ist.spellCheck(args))
      case "convert": {
        const [value, fromUnit, toUnit] = parseConvert(args)
        return toolResultToString(await ist.convert(value, fromUnit, toUnit))
      }

      // --- Settings ---
      case "getSettings":
        return JSON.stringify(await settings.getAll())
      case "getSetting":
        return JSON.stringify({ [args]: await settings.get(args) })
      case "setSetting": {
        const [key, value] = parseSettingArgs(args)
        if (!key) return "ERROR: setting key is required"
        await settings.set(key, value)
        if (key.startsWith("OPENWA_")) ct = null
        return JSON.stringify({ [key]: await settings.get(key) })
      }
      case "resetSettings":
        await settings.reset()
        ct = null
        return JSON.stringify(await settings.getAll())

      // --- ConnectionTools ---
      case "createSession":
        return JSON.stringify(await ct!.createSession(args))
      case "listSessions":
        return JSON.stringify(await ct!.listSessions())
      case "getSession":
        return JSON.stringify(await ct!.getSession(args))
      case "startSession":
        return JSON.stringify(await ct!.startSession(args))
      case "stopSession":
        return JSON.stringify(await ct!.stopSession(args))
      case "deleteSession":
        return JSON.stringify(await ct!.deleteSession(args))
      case "getQRCode":
        return JSON.stringify(await ct!.getQRCode(args))
      case "sendText": {
        const parts = splitArgs(args)
        const [sid, to, text] = parts.length >= 3 ? parts : ["", parts[0], parts.slice(1).join("|")]
        const sessionId = sid || ""
        if (!to || !to.trim()) return "Who should I send the message to?"
        if (!text || !text.trim()) return `What should I send to ${to.trim()}?`
        const resolved = await resolveRecipientForTool(sessionId, to, "sendText", { message: text })
        if (resolved.selection) return resolved.selection
        try {
          await ct!.startSession(sessionId)
        } catch {}
        return JSON.stringify(await ct!.sendText(sessionId, resolved.recipient || "", text || ""))
      }
      case "sendImage": {
        const parts = splitArgs(args)
        const [sid, to, url, caption] = parts.length >= 4 ? parts : ["", parts[0], parts[1], parts[2]]
        const sessionId = sid || ""
        if (!to || !to.trim()) return "Who should I send the image to?"
        const resolved = await resolveRecipientForTool(sessionId, to, "sendImage", { imageUrl: url, caption })
        if (resolved.selection) return resolved.selection
        try {
          await ct!.startSession(sessionId)
        } catch {}
        return JSON.stringify(await ct!.sendImage(sessionId, resolved.recipient || "", url || "", caption))
      }
      case "sendDocument": {
        const [sid, to, docUrl, filename, caption] = splitArgs(args)
        const sessionId = sid || ""
        if (!to || !to.trim()) return "Who should I send the document to?"
        const resolved = await resolveRecipientForTool(sessionId, to, "sendDocument", { docUrl, filename, caption })
        if (resolved.selection) return resolved.selection
        try {
          await ct!.startSession(sessionId)
        } catch {}
        return JSON.stringify(await ct!.sendDocument(sessionId, resolved.recipient || "", docUrl || "", filename || "", caption))
      }
      case "sendAudio": {
        const parts = splitArgs(args)
        const [sid, to, audioUrl] = parts.length >= 3 ? parts : ["", parts[0], parts[1]]
        const sessionId = sid || ""
        if (!to || !to.trim()) return "Who should I send the audio to?"
        const resolved = await resolveRecipientForTool(sessionId, to, "sendAudio", { audioUrl })
        if (resolved.selection) return resolved.selection
        try {
          await ct!.startSession(sessionId)
        } catch {}
        return JSON.stringify(await ct!.sendAudio(sessionId, resolved.recipient || "", audioUrl || ""))
      }
      case "sendLocation": {
        const [sid, to, latStr, lngStr, name] = splitArgs(args)
        const sessionId = sid || ""
        if (!to || !to.trim()) return "Who should I send the location to?"
        const resolved = await resolveRecipientForTool(sessionId, to, "sendLocation", { latStr, lngStr, name })
        if (resolved.selection) return resolved.selection
        try {
          await ct!.startSession(sessionId)
        } catch {}
        return JSON.stringify(await ct!.sendLocation(sessionId, resolved.recipient || "", parseFloat(latStr ?? "") || 0, parseFloat(lngStr ?? "") || 0, name))
      }
      case "sendReaction": {
        const [sid, to, msgId, emoji] = splitArgs(args)
        const sessionId = sid || ""
        if (!to || !to.trim()) return "Who should I send the reaction to?"
        const resolved = await resolveRecipientForTool(sessionId, to, "sendReaction", { messageId: msgId, emoji })
        if (resolved.selection) return resolved.selection
        try {
          await ct!.startSession(sessionId)
        } catch {}
        return JSON.stringify(await ct!.sendReaction(sessionId, resolved.recipient || "", msgId || "", emoji || ""))
      }
      case "replyToMessage": {
        const [sid, to, text, msgId] = splitArgs(args)
        const sessionId = sid || ""
        if (!to || !to.trim()) return "Who should I reply to?"
        const resolved = await resolveRecipientForTool(sessionId, to, "replyToMessage", { text, messageId: msgId })
        if (resolved.selection) return resolved.selection
        try {
          await ct!.startSession(sessionId)
        } catch {}
        return JSON.stringify(await ct!.replyToMessage(sessionId, resolved.recipient || "", text || "", msgId || ""))
      }
      case "getChats": {
        const parts = splitArgs(args)
        let limit = 25
        let unread = false
        let query = ""
        for (const part of parts) {
          const value = part.trim()
          if (!value) continue
          if (/^\d+$/.test(value)) { limit = Math.min(Math.max(parseInt(value, 10), 1), 100); continue }
          if (/^(unread|unread only|only unread)$/i.test(value)) { unread = true; continue }
          if (/^(recent|latest|all)$/i.test(value)) continue
          query = query ? `${query} ${value}` : value
        }
        const chats = await ct!.getChats("", { limit, unread, q: query || undefined })
        return JSON.stringify({ chats })
      }
      case "getChatMessages": {
        const parts = splitArgs(args)
        let chat = ""
        let limit = 30
        for (const part of parts) {
          const value = part.trim()
          if (!value) continue
          const isSmallNumber = /^\d{1,3}$/.test(value) && parseInt(value, 10) <= 200
          if (isSmallNumber && (chat !== "" || parts.filter((item) => item.trim()).length > 1)) {
            limit = Math.min(Math.max(parseInt(value, 10), 1), 100)
            continue
          }
          if (!chat) chat = value
        }
        if (!chat) return "Which chat should I read?"
        const resolved = await resolveRecipientForTool("", chat, "getChatMessages", { limit })
        if (resolved.selection) return resolved.selection
        const messages = await ct!.getChatMessages("", resolved.recipient || chat, limit)
        return JSON.stringify({ chatId: resolved.recipient || chat, messages })
      }
      case "getMessages": {
        const parts = splitArgs(args)
        let chat = ""
        let limit = 30
        for (const part of parts) {
          const value = part.trim()
          if (!value) continue
          const isSmallNumber = /^\d{1,3}$/.test(value) && parseInt(value, 10) <= 200
          if (isSmallNumber && (chat !== "" || parts.filter((item) => item.trim()).length > 1)) {
            limit = Math.min(Math.max(parseInt(value, 10), 1), 100)
            continue
          }
          if (/^(recent|latest)$/i.test(value)) continue
          if (!chat) chat = value
        }
        if (chat) {
          const resolved = await resolveRecipientForTool("", chat, "getMessages", { limit })
          if (resolved.selection) return resolved.selection
          const live = await ct!.getChatMessages("", resolved.recipient || chat, limit).catch(() => [])
          if (Array.isArray(live) && live.length > 0) return JSON.stringify({ chatId: resolved.recipient || chat, messages: live })
          const stored = await ct!.getMessages("", resolved.recipient || chat, limit)
          const list = Array.isArray(stored) ? stored : stored?.data ?? stored?.messages ?? []
          return JSON.stringify({ chatId: resolved.recipient || chat, messages: list })
        }
        const chats = await ct!.getChats("", { limit: Math.min(limit, 25) })
        return JSON.stringify({ chats })
      }
      case "markChatRead": {
        const resolved = await resolveRecipientForTool("", args.trim(), "markChatRead", {})
        if (resolved.selection) return resolved.selection
        if (!resolved.recipient) return "Which chat should I mark as read?"
        return JSON.stringify(await ct!.markChatRead("", resolved.recipient))
      }
      case "checkNumber": {
        const parts = splitArgs(args)
        const [sid, number] = parts.length >= 2 ? parts : ["", parts[0]]
        return JSON.stringify(await ct!.checkNumber(sid || "", number || ""))
      }
      case "getContacts": {
        const query = args.trim()
        const all = /^all$/i.test(query)
        const contacts = await ct!.getContacts("", { saved: !all, q: !all && query && !/^(saved|my contacts?)$/i.test(query) ? query : undefined })
        return JSON.stringify({ contacts })
      }
      case "getGroups": {
        const parts = splitArgs(args)
        const sessionId = parts.length >= 2 ? parts[0] : ""
        return JSON.stringify(await ct!.getGroups(sessionId || ""))
      }
      case "getStatusOverview": {
        const parts = splitArgs(args)
        return JSON.stringify(await ct!.getStatusOverview(parts[0] || ""))
      }

      // --- School ---
      case "summarizeDocuments": {
        options.onProgress?.("reading the document")
        const rawPaths = args.split("|").map((part) => part.trim()).filter(Boolean)
        const existingPaths = rawPaths.filter((candidate) => existsSync(candidate))
        if (existingPaths.length > 0) {
          const result = await study.summarize(existingPaths)
          return [
            "# Document Summary",
            "## Files",
            ...existingPaths.map((file) => `- ${file}`),
            "## Combined Summary",
            result.combined || "No summary generated.",
          ].join("\n\n")
        }
        const result = await study.summarizeSearchQuery(args)
        return result.markdown
      }
      case "findSimilarFiles": {
        const results = await find_similar_files(args)
        return JSON.stringify(results)
      }

      // --- Shell ---
      case "shell": {
        const allowlistSetting = await settings.get("SHELL_ALLOWLIST")
        const parsed = parseAllowlist(allowlistSetting)
        const allowlist = parsed.length > 0 ? parsed : DEFAULT_SHELL_ALLOWLIST
        await logger(`shell: ${args.slice(0, 200)}`, "./log/agenticFunction.log")
        return await runAllowlistedShell(args, allowlist)
      }

      default:
        return null
    }
  } catch (err) {
    console.error(`toolCheck error (${toolName}):`, err)
    const message = err instanceof Error ? err.message : String(err)
    return `ERROR: ${message}`
  }
}
