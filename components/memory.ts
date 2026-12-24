import { Memory as MemoryModel, type Node } from "../model/Database"
import { LLm } from "../model/LLm"
import { Settings } from "../model/Database"
import { ConnectionTools } from "../agentic_functions/connectionTools"
import { embed } from "../util/embedding"
import { keywordGenerator } from "../util/keywordGeneration"
import {
  directRecipient,
  executeToolCalls,
  extractWhatsAppSendRequest,
  getRecipientCandidates,
  isPronounTarget,
  toolCheck,
  isSideEffectingTool,
  chainApprovalKey,
  describeChain,
  type ToolCallRequest,
  type ToolStatusEvent,
} from "./agenticFunction"
import { WHATSAPP_EXTRA_TOOLS } from "../agentic_functions/whatsappTools"
import { INSTAGRAM_TOOLS } from "../agentic_functions/instagramTools"
import { GOOGLE_TOOLS } from "../agentic_functions/googleTools"
import { LIFE_TOOLS } from "../agentic_functions/lifeTools"
import { MEMORY_TOOLS } from "../agentic_functions/memoryTools"
import { DEFAULT_TIMEZONE, formatDateSentence, formatTimeSentence, getZonedTime } from "../util/timeContext"
import { loadProfile } from "../util/assistantProfile"
import { approve, clearPendingConfirmation, getPendingConfirmation, isApproved, setPendingConfirmation } from "../util/whatsappStore"
import { decideTurn } from "./decision"
import { sanitizeReplyText } from "../util/text"
import { logger } from "../util/logger"
import { appendContextEvent, searchContextEvents, recentContextEvents, describeEvent, type ContextEvent } from "../util/contextStore"
import { isTrimMode, trimForQuery, trimToolResultForPrompt, estimateTokens } from "../util/contextTrim"

type PendingSelection = {
  kind: "whatsappSelection"
  action: "sendText" | "sendImage" | "sendDocument" | "sendAudio" | "sendLocation" | "sendReaction" | "replyToMessage" | "getMessages"
  sessionId: string
  target: string
  message?: string
  payload?: Record<string, any>
  candidates: Array<{ label: string; value: string; type: "contact" | "group" }>
}

type ReplyRequest = {
  mode: "replyToMessage"
  sessionId: string
  target: string
  text: string
  messageId?: string
}

export type MemoryResponse = {
  reply: string
  followUps: string[]
}

const WEATHER_CODES: Record<number, string> = {
  0: "clear sky", 1: "mainly clear", 2: "partly cloudy", 3: "overcast",
  45: "foggy", 48: "freezing fog", 51: "light drizzle", 53: "drizzle", 55: "heavy drizzle",
  61: "light rain", 63: "rain", 65: "heavy rain", 66: "freezing rain", 67: "heavy freezing rain",
  71: "light snow", 73: "snow", 75: "heavy snow", 77: "snow grains",
  80: "light rain showers", 81: "rain showers", 82: "violent rain showers",
  85: "snow showers", 86: "heavy snow showers", 95: "thunderstorm", 96: "thunderstorm with hail", 99: "thunderstorm with heavy hail",
}

export class Memory {
  private db!: MemoryModel
  private llm!: LLm
  private recentTurnBuffer: Node[] = []

  private constructor() {}

  static async create(): Promise<Memory> {
    const instance = new Memory()
    instance.db = await MemoryModel.create()
    instance.llm = new LLm()
    return instance
  }

  private async settings() {
    return Settings.create()
  }

  private rememberImmediateTurn(userMessage: string, reply: string): Node {
    const node: Node = {
      id: `turn-${crypto.randomUUID()}`,
      name: userMessage.slice(0, 60),
      content: `User: ${userMessage}\n\nAssistant: ${reply}`,
      parent: null,
      children: [],
      vector_id: null,
      chronological_ids: [],
      similarity_id: [],
      keyword: "",
      keyword_vector_id: null,
      createdAt: new Date().toISOString(),
    }
    this.recentTurnBuffer = [node, ...this.recentTurnBuffer].slice(0, 8)
    return node
  }

  private finishImmediateResponse(userMessage: string, reply: string, similarNodes: Node[] = [], followUps?: string[], manner?: string): MemoryResponse {
    const cleanReply = sanitizeReplyText(reply)
    appendContextEvent({
      source: "beatrice",
      kind: "message",
      direction: "out",
      actor: "Beatrice",
      threadId: "beatrice",
      text: cleanReply,
    })
    const cleanFollowUps = followUps?.map((item) => sanitizeReplyText(item)).filter(Boolean)
    this.rememberImmediateTurn(userMessage, cleanReply)
    const content = `User: ${userMessage}\n\nAssistant: ${cleanReply}`
    this.processInBackground(userMessage, cleanReply, content, similarNodes, manner)
      .catch(err => console.error("Background processing failed:", err))
    return {
      reply: cleanReply,
      followUps: cleanFollowUps ?? this.fallbackFollowUps(userMessage, cleanReply),
    }
  }

  private extractChatId(userMessage: string): string | null {
    const directChatId = userMessage.match(/\b(\d+@(?:c|g)\.us)\b/i)?.[1]
    if (directChatId) return directChatId

    const phone = userMessage.match(/\b(?:\+?\d[\d\s-]{6,}\d)\b/)?.[0]
    if (phone) {
      const normalized = phone.replace(/[^\d]/g, "")
      if (normalized.length >= 8) return `${normalized}@c.us`
    }

    return null
  }

  private relativeTime(value: any): string {
    if (!value) return ""
    let ts = Number(value)
    if (!Number.isFinite(ts)) {
      const parsed = Date.parse(String(value))
      if (!Number.isFinite(parsed)) return ""
      ts = parsed
    }
    if (ts < 1e12) ts *= 1000
    const diff = Date.now() - ts
    if (diff < 60_000) return "just now"
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
    if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d ago`
    return new Date(ts).toLocaleDateString()
  }

  private senderLabel(message: any): string {
    if (message?.fromMe || String(message?.direction ?? "").toLowerCase() === "outgoing") return "You"
    return String(
      message?.pushName ?? message?.senderName ?? message?.name ?? message?.author ?? message?.from ?? message?.chatId ?? "unknown",
    )
      .replace(/@[cg]\.us$/i, "")
  }

  private formatWhatsAppMessages(messages: any[]): string {
    return messages
      .slice(-10)
      .map((message, index) => {
        const rawBody = String(message?.body ?? message?.text ?? message?.message ?? "").trim()
        const body = rawBody || (message?.hasMedia ? "[media]" : "[empty message]")
        const sender = this.senderLabel(message)
        const when = this.relativeTime(message?.timestamp ?? message?.waTimestamp ?? message?.createdAt)
        return `${index + 1}. ${sender}${when ? ` (${when})` : ""}: ${body.replace(/\s+/g, " ").slice(0, 300)}`
      })
      .join("\n")
  }

  private formatChatList(chats: any[]): string {
    const list = (Array.isArray(chats) ? chats : []).slice(0, 12)
    if (list.length === 0) return "No WhatsApp chats found."
    return list
      .map((chat, index) => {
        const name = String(chat?.name || chat?.id || "chat")
        const unread = Number(chat?.unreadCount || 0)
        const when = this.relativeTime(chat?.timestamp)
        const last = chat?.lastMessage
        const preview = last
          ? `${last.fromMe ? "You: " : ""}${String(last.body || (last.hasMedia ? "[media]" : "")).replace(/\s+/g, " ").slice(0, 90)}`
          : ""
        const meta = [unread > 0 ? `${unread} unread` : "", when].filter(Boolean).join(", ")
        return `${index + 1}. ${name}${meta ? ` (${meta})` : ""}${preview ? `: ${preview}` : ""}`
      })
      .join("\n")
  }

  private formatStatusOverview(parsed: any): string {
    const session = parsed?.session ?? {}
    const stats = parsed?.messages ?? {}
    const status = session.status || "unknown"
    const name = session.name || session.id || "WhatsApp"
    const sent = Number(stats.sent ?? 0)
    const received = Number(stats.received ?? 0)
    const today = Number(stats.today ?? 0)
    return `WhatsApp session ${name} is ${status}. Stored history: ${sent} sent, ${received} received, ${today} today.`
  }

  private safeJson(value: string): any {
    try {
      return JSON.parse(value)
    } catch {
      return null
    }
  }

  private asList(value: any, keys: string[] = []): any[] {
    if (Array.isArray(value)) return value
    for (const key of keys) {
      if (Array.isArray(value?.[key])) return value[key]
    }
    if (Array.isArray(value?.data)) return value.data
    if (Array.isArray(value?.items)) return value.items
    return []
  }

  private itemLabel(item: any): string {
    return String(item?.name ?? item?.pushName ?? item?.shortName ?? item?.subject ?? item?.title ?? item?.id ?? item?.chatId ?? item?.number ?? "unknown")
  }

  private filterListForUserMessage(userMessage: string, list: any[], noun: "contacts" | "groups"): any[] {
    const pattern = noun === "contacts" ? /\bcontacts?\b(?:\s+(?:called|named|matching|for)?\s*(.+))?$/i : /\bgroups?\b(?:\s+(?:called|named|matching|for)?\s*(.+))?$/i
    const target = userMessage.match(pattern)?.[1]?.trim()
    if (!target) return list
    const normalizedTarget = this.normalizeText(target)
    if (!normalizedTarget) return list
    return list.filter((item) => {
      const fields = [item?.name, item?.pushName, item?.shortName, item?.subject, item?.title, item?.id, item?.chatId, item?.number]
        .filter(Boolean)
        .map(String)
      return fields.some((field) => this.normalizeText(field).includes(normalizedTarget))
    })
  }

  private normalizeText(value: string): string {
    return value.toLowerCase().replace(/[^a-z0-9]+/g, "")
  }

  private isSelectionReply(userMessage: string): boolean {
    return /^\s*(\d+(?:\).*)?|(?:the\s+)?(?:first|second|third|fourth|fifth|one|two|three|four|five|won|to|too|tree|free|for|fore)(?:\s+one)?)\s*$/i.test(userMessage.trim())
  }

  private selectionIndex(value: string): number | null {
    const choice = value.trim().toLowerCase().replace(/[.!?,]+$/g, "")
    const numeric = Number.parseInt(choice, 10)
    if (Number.isFinite(numeric) && numeric > 0) return numeric - 1
    // Accept word numbers and common voice-transcription homophones
    // ("won" -> one, "to" -> two, "tree"/"free" -> three, "for" -> four).
    const ordinals: Record<string, number> = {
      first: 0, one: 0, won: 0,
      second: 1, two: 1, to: 1, too: 1,
      third: 2, three: 2, tree: 2, free: 2,
      fourth: 3, four: 3, for: 3, fore: 3,
      fifth: 4, five: 4,
    }
    const ordinal = choice.match(/(?:the\s+)?(first|second|third|fourth|fifth|one|two|three|four|five|won|to|too|tree|free|for|fore)(?:\s+one)?/)?.[1]
    return ordinal ? ordinals[ordinal] ?? null : null
  }

  private parseReplyRequest(userMessage: string): ReplyRequest | null {
    const normalized = userMessage.trim().replace(/\s+/g, " ")
    if (!/^reply\b/i.test(normalized) && !/^respond\b/i.test(normalized)) return null

    const replySplit = normalized.match(/^\b(?:reply|respond)\b(?:\s+to\s+(.+?))?(?:\s+(?:with|say|saying|message|text|telling(?:\s+\w+)?)\s+(.+))?$/i)
    const target = (replySplit?.[1] ?? "").trim().replace(/[,.!?]+$/g, "")
    const text = (replySplit?.[2] ?? "").trim().replace(/^['"“”]+|['"“”]+$/g, "")

    if (!text && !target) return null
    // Plain-English instructions like "Reply with one short sentence about X"
    // are not WhatsApp replies unless they mention a chat/message/WhatsApp.
    const mentionsWhatsApp = /\b(whatsapp|chat|message|text|dm|him|her|them)\b/i.test(normalized)
    if (!target && !mentionsWhatsApp) return null
    return { mode: "replyToMessage", sessionId: "", target, text, messageId: undefined }
  }

  private async getLatestIncomingMessageId(sessionId: string, chatId?: string): Promise<string | null> {
    const settings = await this.settings()
    const ct = await ConnectionTools.create()
    const resolvedChatId = chatId?.trim() || String(await settings.get("OPENWA_DEFAULT_CHAT_ID") ?? "").trim()
    if (!resolvedChatId) return null

    try {
      const isIncoming = (message: any) =>
        message?.fromMe === false || String(message?.direction ?? "").toLowerCase() === "incoming"
      const messageIdOf = (message: any) =>
        String(message?.waMessageId ?? message?.id ?? message?.messageId ?? "").trim()
      const messages = await ct.getMessages(sessionId, resolvedChatId, 20)
      let list = Array.isArray(messages) ? messages : messages?.data ?? messages?.messages ?? []
      let lastIncoming = [...list].reverse().find((message: any) => isIncoming(message) && messageIdOf(message))
      if (!lastIncoming) {
        list = await ct.getChatMessages(sessionId, resolvedChatId, 20).catch(() => [])
        lastIncoming = [...list].reverse().find((message: any) => isIncoming(message) && messageIdOf(message))
      }
      return lastIncoming ? messageIdOf(lastIncoming) : null
    } catch {
      return null
    }
  }

  private async loadPendingSelection(): Promise<PendingSelection | null> {
    const settings = await this.settings()
    const raw = await settings.get("OPENWA_PENDING_SELECTION")
    if (!raw) return null
    try {
      return JSON.parse(String(raw)) as PendingSelection
    } catch {
      await settings.set("OPENWA_PENDING_SELECTION", null)
      return null
    }
  }

  private async savePendingSelection(value: PendingSelection | null): Promise<void> {
    const settings = await this.settings()
    await settings.set("OPENWA_PENDING_SELECTION", value ? JSON.stringify(value) : null)
  }

  private selectionFollowUps(candidates: PendingSelection["candidates"]): string[] {
    return candidates.slice(0, 5).map((candidate, index) => `${index + 1}) ${candidate.label}`)
  }

  private async handleSelectionReply(userMessage: string, pending: PendingSelection): Promise<string | null> {
    const choice = userMessage.trim().toLowerCase()
    const index = this.selectionIndex(choice)
    let selected = index !== null ? pending.candidates[index] : null
    if (!selected) {
      selected = pending.candidates.find((candidate) => this.normalizeText(candidate.label) === this.normalizeText(choice)) ?? null
    }
    if (!selected) {
      return `Pick one by number or exact name: ${pending.candidates.map((c, i) => `${i + 1}) ${c.label}`).join(", ")}`
    }
    await this.savePendingSelection(null)
    const payload = pending.payload ?? {}
    if (pending.action === "sendText") {
      const ct = await ConnectionTools.create()
      await ct.sendText(pending.sessionId, selected.value, pending.message ?? payload.message ?? "")
      return `Message sent to ${selected.label}.`
    }
    if (pending.action === "sendImage") {
      const ct = await ConnectionTools.create()
      await ct.sendImage(pending.sessionId, selected.value, String(payload.imageUrl ?? ""), payload.caption)
      return `Image sent to ${selected.label}.`
    }
    if (pending.action === "sendDocument") {
      const ct = await ConnectionTools.create()
      await ct.sendDocument(pending.sessionId, selected.value, String(payload.docUrl ?? ""), String(payload.filename ?? ""), payload.caption)
      return `Document sent to ${selected.label}.`
    }
    if (pending.action === "sendAudio") {
      const ct = await ConnectionTools.create()
      await ct.sendAudio(pending.sessionId, selected.value, String(payload.audioUrl ?? ""))
      return `Audio sent to ${selected.label}.`
    }
    if (pending.action === "sendLocation") {
      const ct = await ConnectionTools.create()
      await ct.sendLocation(pending.sessionId, selected.value, parseFloat(String(payload.latStr ?? "")) || 0, parseFloat(String(payload.lngStr ?? "")) || 0, payload.name)
      return `Location sent to ${selected.label}.`
    }
    if (pending.action === "sendReaction") {
      const ct = await ConnectionTools.create()
      await ct.sendReaction(pending.sessionId, selected.value, String(payload.messageId ?? ""), String(payload.emoji ?? ""))
      return `Reaction sent to ${selected.label}.`
    }
    if (pending.action === "replyToMessage") {
      const ct = await ConnectionTools.create()
      let msgId = String(payload.messageId ?? "")
      if (!msgId && payload.latest) {
        msgId = (await this.getLatestIncomingMessageId(pending.sessionId, selected.value)) || ""
      }
      if (!msgId) return `I couldn't find a recent incoming message from ${selected.label} to reply to.`
      await ct.replyToMessage(pending.sessionId, selected.value, String(payload.text ?? ""), msgId)
      return `Reply sent to ${selected.label}.`
    }
    if (pending.action === "getMessages") {
      const ct = await ConnectionTools.create()
      let list = await ct.getChatMessages(pending.sessionId, selected.value, Number(payload.limit) || 50).catch(() => [])
      if (!Array.isArray(list) || list.length === 0) {
        const messages = await ct.getMessages(pending.sessionId, selected.value, Number(payload.limit) || 50)
        list = Array.isArray(messages) ? messages : messages?.data ?? messages?.messages ?? []
      }
      if (!Array.isArray(list) || list.length === 0) return `I could not find recent messages for ${selected.label}.`
      return `Recent messages for ${selected.label}:\n${this.formatWhatsAppMessages(list.slice(-10))}`
    }
    return null
  }

  private async handleWhatsAppSend(userMessage: string, origin: "text" | "voice" = "text"): Promise<string | null> {
    // Voice notes, templates, scheduled sends and reminders have their own
    // tools; don't let the generic "send ... to ..." parser hijack them.
    if (/\b(?:voice (?:note|message)|template|schedule[d]?|remind(?:er)?)\b/i.test(userMessage)) return null
    // Single shared parser with agenticFunction.extractWhatsAppSendRequest.
    const parsed = extractWhatsAppSendRequest(userMessage)
    if (!parsed) return null
    if (!parsed.message.trim()) return null
    // Pronouns ("send it to him") need context — defer to the model decision.
    if (isPronounTarget(parsed.recipient)) return null
    const settings = await this.settings()
    const sessionId = String(await settings.get("OPENWA_DEFAULT_SESSION_ID") ?? "").trim()
    if (!sessionId) return "OpenWA session is not configured. Set OPENWA_DEFAULT_SESSION_ID first."

    if (directRecipient(parsed.recipient)) {
      if (origin === "voice") {
        // Spoken phone numbers can be misheard; confirm before sending.
        await this.savePendingSelection({
          kind: "whatsappSelection",
          action: "sendText",
          sessionId,
          target: parsed.recipient,
          message: parsed.message,
          candidates: [{ label: parsed.recipient, value: parsed.recipient, type: "contact" }],
        })
        return `Send "${parsed.message}" to ${parsed.recipient}? Reply 1 to confirm, or no to cancel.`
      }
      const ct = await ConnectionTools.create()
      await ct.sendText(sessionId, parsed.recipient, parsed.message)
      return `Message sent to ${parsed.recipient}.`
    }

    const candidates = await getRecipientCandidates(sessionId, parsed.recipient)
    if (candidates.length === 0) return `I could not find a contact or group matching "${parsed.recipient}".`
    if (candidates.length === 1 && candidates[0]!.exact !== false && origin !== "voice") {
      const ct = await ConnectionTools.create()
      await ct.sendText(sessionId, candidates[0]!.value, parsed.message)
      return `Message sent to ${candidates[0]!.label}.`
    }

    await this.savePendingSelection({
      kind: "whatsappSelection",
      action: "sendText",
      sessionId,
      target: parsed.recipient,
      message: parsed.message,
      candidates: candidates.slice(0, 8),
    })
    if (candidates.length === 1) {
      return `Did you mean ${candidates[0]!.label}? Reply 1 to confirm, or no to cancel.`
    }
    return `Which one do you mean? ${candidates.map((c, i) => `${i + 1}) ${c.label}`).join("  ")}`
  }

  private parseMessageLookupRequest(userMessage: string): string | null {
    const normalized = userMessage.trim().replace(/\s+/g, " ")
    if (!/\b(?:show|get|list|read|fetch|pull up|open)\b.*\b(?:messages?|message history|chat|conversation)\b/i.test(normalized)) return null
    return normalized.match(/\b(?:from|for|with|of|chat with|conversation with)\b\s+(.+)$/i)?.[1]?.trim() ?? ""
  }

  private async handleWhatsAppMessageLookup(userMessage: string): Promise<string | null> {
    const target = this.parseMessageLookupRequest(userMessage)
    if (target === null) return null

    const settings = await this.settings()
    const sessionId = String(await settings.get("OPENWA_DEFAULT_SESSION_ID") ?? "").trim()
    if (!sessionId) return "OpenWA session is not configured. Set OPENWA_DEFAULT_SESSION_ID first."

    const cleanedTarget = target.replace(/[,.!?]+$/g, "").trim()
    const requestedCount = Number(userMessage.match(/\b(?:last|latest|recent)\s+(\d+)\b/i)?.[1] ?? 10)
    const takeCount = Math.min(Math.max(Number.isFinite(requestedCount) ? requestedCount : 10, 1), 25)
    if (cleanedTarget && isPronounTarget(cleanedTarget)) return null
    if (!cleanedTarget) {
      const defaultChatId = String(await settings.get("OPENWA_DEFAULT_CHAT_ID") ?? "").trim()
      if (!defaultChatId) return null
      const ct = await ConnectionTools.create()
      let list = await ct.getChatMessages(sessionId, defaultChatId, 50).catch(() => [])
      if (!Array.isArray(list) || list.length === 0) {
        const messages = await ct.getMessages(sessionId, defaultChatId, 50)
        list = Array.isArray(messages) ? messages : messages?.data ?? messages?.messages ?? []
      }
      if (!Array.isArray(list) || list.length === 0) return "I could not find recent messages for the default chat."
      return `Recent messages:\n${this.formatWhatsAppMessages(list.slice(-takeCount))}`
    }

    const candidates = await getRecipientCandidates(sessionId, cleanedTarget)
    if (candidates.length === 0) return `I could not find a contact or group matching "${cleanedTarget}".`
    if (candidates.length === 1 && candidates[0]!.exact !== false) {
      const ct = await ConnectionTools.create()
      let list = await ct.getChatMessages(sessionId, candidates[0]!.value, 50).catch(() => [])
      if (!Array.isArray(list) || list.length === 0) {
        const messages = await ct.getMessages(sessionId, candidates[0]!.value, 50)
        list = Array.isArray(messages) ? messages : messages?.data ?? messages?.messages ?? []
      }
      if (!Array.isArray(list) || list.length === 0) return `I could not find recent messages for ${candidates[0]!.label}.`
      return `Recent messages for ${candidates[0]!.label}:\n${this.formatWhatsAppMessages(list.slice(-takeCount))}`
    }

    await this.savePendingSelection({
      kind: "whatsappSelection",
      action: "getMessages",
      sessionId,
      target: cleanedTarget,
      candidates: candidates.slice(0, 8),
    })
    if (candidates.length === 1) {
      return `Did you mean ${candidates[0]!.label}? Reply 1 to confirm, or no to cancel.`
    }
    return `Which contact do you mean? ${candidates.map((c, i) => `${i + 1}) ${c.label}`).join("  ")}`
  }

  private async handleReplyRequest(userMessage: string, origin: "text" | "voice" = "text"): Promise<string | null> {
    const parsed = this.parseReplyRequest(userMessage)
    if (!parsed) return null

    const settings = await this.settings()
    const sessionId = String(await settings.get("OPENWA_DEFAULT_SESSION_ID") ?? "").trim()
    if (!sessionId) return "OpenWA session is not configured. Set OPENWA_DEFAULT_SESSION_ID first."

    const explicitTarget = parsed.target.trim()
    if (explicitTarget && isPronounTarget(explicitTarget)) return null
    let chatId = String(await settings.get("OPENWA_DEFAULT_CHAT_ID") ?? "").trim()
    if (explicitTarget) {
      if (directRecipient(explicitTarget)) {
        if (origin === "voice") {
          const replyText = parsed.text || userMessage.replace(/^reply\s*/i, "").trim()
          await this.savePendingSelection({
            kind: "whatsappSelection",
            action: "replyToMessage",
            sessionId,
            target: explicitTarget,
            message: replyText,
            payload: { text: replyText, latest: true },
            candidates: [{ label: explicitTarget, value: explicitTarget, type: "contact" }],
          })
          return `Reply to ${explicitTarget} with "${replyText}"? Reply 1 to confirm, or no to cancel.`
        }
        chatId = explicitTarget
      } else {
        const candidates = await getRecipientCandidates(sessionId, explicitTarget)
        if (candidates.length === 0) return `I couldn't find a contact or group matching "${explicitTarget}".`
        if (candidates.length > 1 || candidates[0]!.exact === false || origin === "voice") {
          const replyText = parsed.text || userMessage.replace(/^reply\s*/i, "").trim()
          await this.savePendingSelection({
            kind: "whatsappSelection",
            action: "replyToMessage",
            sessionId,
            target: explicitTarget,
            message: replyText,
            payload: { text: replyText, latest: true },
            candidates: candidates.slice(0, 8),
          })
          if (candidates.length === 1) {
            return `Did you mean ${candidates[0]!.label}? Reply 1 to confirm, or no to cancel.`
          }
          return `Which one do you mean? ${candidates.map((c, i) => `${i + 1}) ${c.label}`).join("  ")}`
        }
        chatId = candidates[0]!.value
      }
    }
    if (!chatId) return "I need a chat target or recent message context to reply."

    const messageId = parsed.messageId || await this.getLatestIncomingMessageId(sessionId, chatId)
    if (!messageId) return "I could not find a recent incoming message to reply to."

    const ct = await ConnectionTools.create()
    try {
      await ct.replyToMessage(sessionId, chatId, parsed.text || userMessage.replace(/^reply\s*/i, "").trim(), messageId)
      return "Reply sent."
    } catch (err) {
      return `I couldn't send that reply: ${err instanceof Error ? err.message : String(err)}`
    }
  }

  private parseToolBlocks(toolResult: string): Array<{ toolName: string; payload: string }> {
    return Array.from(toolResult.matchAll(/\[([^\]]+)\]:\s*([\s\S]*?)(?=\n\[[^\]]+\]:|$)/g))
      .map((match) => ({ toolName: match[1] ?? "", payload: (match[2] ?? "").trim() }))
      .filter((block) => block.toolName)
  }

  private isDirectToolResult(toolResult: string): boolean {
    return this.parseToolBlocks(toolResult).some((block) =>
      /^(sendText|sendImage|sendDocument|sendAudio|sendLocation|sendReaction|replyToMessage|getMessages|getChats|getChatMessages|markChatRead|getContacts|getGroups|getStatusOverview|checkNumber|whereAmI|weather|time|Directions|nearbyPlaces|findSimilarFiles|summarizeDocuments|deepSearch)$/.test(block.toolName)
      || WHATSAPP_EXTRA_TOOLS.has(block.toolName)
      || INSTAGRAM_TOOLS.has(block.toolName)
      || GOOGLE_TOOLS.has(block.toolName)
      || LIFE_TOOLS.has(block.toolName)
      || MEMORY_TOOLS.has(block.toolName),
    )
  }

  private async formatDirectToolReply(userMessage: string, toolResult: string): Promise<string> {
    const blocks = this.parseToolBlocks(toolResult)
    if (blocks.length > 1) {
      const replies = await Promise.all(blocks.map((block) => this.formatSingleToolReply(userMessage, block.toolName, block.payload)))
      return replies.filter(Boolean).join("\n\n")
    }
    const first = blocks[0]
    return this.formatSingleToolReply(userMessage, first?.toolName ?? "", first?.payload ?? toolResult)
  }

  private async formatSingleToolReply(userMessage: string, toolName: string, payload: string): Promise<string> {
    const parsed = this.safeJson(payload)

    if (/^ERROR:/i.test(payload)) return `Something went wrong: ${payload.replace(/^ERROR:\s*/i, "")}`

    if (parsed?.needsSelection && Array.isArray(parsed.candidates)) {
      await this.savePendingSelection({
        kind: "whatsappSelection",
        action: parsed.action,
        sessionId: String(parsed.sessionId ?? ""),
        target: String(parsed.target ?? ""),
        message: parsed.payload?.message,
        payload: parsed.payload ?? {},
        candidates: parsed.candidates.slice(0, 8),
      } as PendingSelection)
      const labelOf = (candidate: any) => String(candidate?.label ?? this.itemLabel(candidate))
      if (parsed.candidates.length === 1 || parsed.confirmSingle) {
        return `Did you mean ${labelOf(parsed.candidates[0])}? Reply 1 to confirm, or no to cancel.`
      }
      const candidates = parsed.candidates.slice(0, 8).map((candidate: any, index: number) => `${index + 1}) ${labelOf(candidate)}`)
      return `Which one do you mean? ${candidates.join("  ")}`
    }

    switch (toolName) {
      case "sendText":
        if (!payload || /^[{\[]/.test(payload)) return "Message sent."
        return payload
      case "sendImage":
        return "Image sent."
      case "sendDocument":
        return "Document sent."
      case "sendAudio":
        return "Audio sent."
      case "sendLocation":
        return "Location sent."
      case "sendReaction":
        return "Reaction sent."
      case "replyToMessage":
        return "Reply sent."
      case "getChats": {
        const chats = this.asList(parsed, ["chats"])
        if (chats.length === 0) return parsed?.unread ? "No unread WhatsApp chats." : "No recent WhatsApp chats found."
        const unread = chats.reduce((sum: number, chat: any) => sum + Number(chat?.unreadCount || 0), 0)
        const header = unread > 0 ? `Recent chats (${unread} unread):` : "Recent chats:"
        return `${header}\n${this.formatChatList(chats)}`
      }
      case "getChatMessages": {
        const messages = this.asList(parsed, ["messages"])
        if (messages.length === 0) return "No messages found for that chat."
        const label = String(parsed?.chatId ?? "").replace(/@[cg]\.us$/i, "") || "that chat"
        return `Recent messages (${label}):\n${this.formatWhatsAppMessages(messages)}`
      }
      case "getMessages": {
        if (parsed && Array.isArray(parsed.chats)) {
          if (parsed.chats.length === 0) return "No recent WhatsApp chats found."
          return `Recent chats:\n${this.formatChatList(parsed.chats)}`
        }
        const messages = this.asList(parsed, ["messages"])
        if (messages.length === 0) {
          return "I could not find recent messages for that chat. Give me a contact or group name, or set OPENWA_DEFAULT_CHAT_ID."
        }
        const label = String(parsed?.chatId ?? "").replace(/@[cg]\.us$/i, "") || "that chat"
        return `Recent messages (${label}):\n${this.formatWhatsAppMessages(messages)}`
      }
      case "markChatRead":
        return "Marked as read."
      case "getContacts": {
        const contacts = this.filterListForUserMessage(userMessage, this.asList(parsed, ["contacts"]), "contacts")
        if (contacts.length === 0) return "I could not find matching contacts."
        const shown = contacts.slice(0, 20).map((item, index) => `${index + 1}. ${this.itemLabel(item)}`)
        const suffix = contacts.length > shown.length ? `\n...and ${contacts.length - shown.length} more.` : ""
        return `Contacts:\n${shown.join("\n")}${suffix}`
      }
      case "getGroups": {
        const groups = this.filterListForUserMessage(userMessage, this.asList(parsed, ["groups"]), "groups")
        if (groups.length === 0) return "I could not find matching groups."
        const shown = groups.slice(0, 20).map((item, index) => `${index + 1}. ${this.itemLabel(item)}`)
        const suffix = groups.length > shown.length ? `\n...and ${groups.length - shown.length} more.` : ""
        return `Groups:\n${shown.join("\n")}${suffix}`
      }
      case "getStatusOverview":
        return parsed ? this.formatStatusOverview(parsed) : payload
      case "checkNumber":
        return parsed ? `Number check:\n${JSON.stringify(parsed, null, 2)}` : payload
      case "whereAmI": {
        if (!parsed || typeof parsed !== "object") return payload
        const city = parsed.city ?? parsed.town ?? parsed.regionName ?? parsed.region ?? ""
        const country = parsed.country ?? parsed.countryCode ?? ""
        const lat = parsed.lat ?? parsed.latitude
        const lng = parsed.lon ?? parsed.lng ?? parsed.longitude
        return `Approximate IP location: ${[city, country].filter(Boolean).join(", ") || "unknown"}${lat && lng ? ` (${lat}, ${lng})` : ""}.`
      }
      case "weather": {
        if (!parsed) return payload
        const cw = parsed.current_weather ?? parsed
        const units = parsed.current_weather_units ?? {}
        const temp = Number(cw.temperature)
        if (!Number.isFinite(temp)) return payload
        const code = Number(cw.weathercode ?? cw.weather_code)
        const desc = WEATHER_CODES[code] ?? ""
        const wind = Number(cw.windspeed)
        const unitTemp = String(units.temperature ?? "°C").replace("°C", "").trim() || "°C"
        const windUnit = String(units.windspeed ?? "km/h")
        const bits = [`${temp}${unitTemp}${desc ? `, ${desc}` : ""}`]
        if (Number.isFinite(wind)) bits.push(`wind around ${Math.round(wind)} ${windUnit}`)
        return `${bits.join(". ")}.`
      }
      case "time": {
        const tz = String(parsed?.timezone || DEFAULT_TIMEZONE)
        const z = getZonedTime(new Date(), tz)
        const asksDate = /what\s+(?:day|date)|today'?s?\s+(?:date|day)|what(?:'s| is)\s+(?:the\s+)?date|what\s+is\s+today/i.test(userMessage)
          && !/\btime\b/i.test(userMessage)
        return asksDate ? formatDateSentence(z) : formatTimeSentence(z, tz)
      }
      case "Directions":
        return parsed ? `Directions:\n${JSON.stringify(parsed, null, 2)}` : payload
      case "nearbyPlaces":
        return parsed ? `Nearby places:\n${JSON.stringify(parsed, null, 2)}` : payload
      case "findSimilarFiles": {
        const files = this.asList(parsed)
        if (files.length === 0) return "I could not find matching files."
        return `Matching files:\n${files.slice(0, 20).map((file, index) => `${index + 1}. ${String(file?.path ?? file?.file ?? file)}`).join("\n")}`
      }
      case "summarizeDocuments":
        return payload || "I could not summarize those documents."
      default:
        return payload
    }
  }

  private mergeNodes(...groups: Node[][]): Node[] {
    const seen = new Set<string>()
    const merged: Node[] = []
    for (const node of groups.flat()) {
      if (seen.has(node.id)) continue
      seen.add(node.id)
      merged.push(node)
    }
    return merged
  }

  private formatChatInput(userMessage: string, toolResult: string | null, whatsappContext: string): string {
    return [
      whatsappContext ? `[WhatsApp Context]\n${whatsappContext}` : null,
      toolResult ? `[Tool Results]\n${toolResult}` : null,
      `[Current User Message]\n${userMessage}`,
    ].filter(Boolean).join("\n\n")
  }

  private async fetchWhatsAppContext(userMessage: string): Promise<string> {
    const settings = await Settings.create()
    const sessionId = await settings.get("OPENWA_DEFAULT_SESSION_ID")
    if (!sessionId) return ""

    const chatId = this.extractChatId(userMessage) ?? await settings.get("OPENWA_DEFAULT_CHAT_ID")
    if (!chatId) return ""

    try {
      const connectionTools = await ConnectionTools.create()
      const messages = await connectionTools.getMessages(String(sessionId), String(chatId), 10)
      let list = Array.isArray(messages) ? messages : messages?.data ?? messages?.messages ?? []
      if (!Array.isArray(list) || list.length === 0) {
        list = await connectionTools.getChatMessages(String(sessionId), String(chatId), 10).catch(() => [])
      }
      if (!Array.isArray(list) || list.length === 0) return ""

      return [
        "Here is relevant WhatsApp message history:",
        this.formatWhatsAppMessages(list),
      ].join("\n")
    } catch (err) {
      console.error("[memory] WhatsApp context fetch failed:", err)
      return ""
    }
  }

  private fallbackFollowUps(userMessage: string, reply: string): string[] {
    const scope = `${userMessage} ${reply}`.toLowerCase()
    if (/\b(whatsapp|message|contact|group|reply|sent)\b/.test(scope)) {
      return ["Show recent messages", "Open my contacts", "Reply to the latest one"]
    }
    if (/\b(file|document|pdf|notes|summary)\b/.test(scope)) {
      return ["Find related files", "Summarize another document", "Search my notes"]
    }
    if (/\b(weather|location|directions|map|route)\b/.test(scope)) {
      return ["Weather near me", "Directions from here", "Where am I?"]
    }
    return ["Tell me more", "What should I do next?", "Summarize that"]
  }

  private async buildFollowUps(userMessage: string, reply: string, context: Node[], suggested: string[] = []): Promise<string[]> {
    if (suggested.length > 0) return suggested.slice(0, 4)
    // Follow-up generation is an extra model spawn per turn; only pay for it
    // when explicitly enabled, otherwise use the deterministic suggestions.
    if (process.env.FRIDAY_LLM_FOLLOWUPS === "1") {
      const generated = await this.llm.followUps(userMessage, reply, context)
      const clean = generated
        .map((item) => item.trim())
        .filter((item, index, list) => item && list.indexOf(item) === index)
        .filter((item) => item.length <= 90)
        .slice(0, 4)
      if (clean.length > 0) return clean
    }
    return this.fallbackFollowUps(userMessage, reply)
  }

  private readonly HUMANIZE_TOOLS = new Set([
    "getChats",
    "getChatMessages",
    "getMessages",
    "getContacts",
    "getGroups",
    "getStatusOverview",
    "unreadDigest",
    "searchMessages",
    "transcribeVoiceNotes",
    "summarizeChat",
    "groupInfo",
    "getLabels",
    "getChatsByLabel",
    "listChannels",
    "readChannel",
    "listTemplates",
    "listBirthdays",
    "listVips",
    "listScheduled",
    "listApprovals",
    "listContactAliases",
    "igProfile",
    "igSearch",
    "igUserPosts",
    "igFeed",
    "igStories",
    "igDirectThreads",
    "igDirectRead",
    "igNotifications",
    "gmailSearch",
    "gmailRead",
    "gmailUnreadDigest",
    "calendarToday",
    "calendarList",
    "driveSearch",
    "driveRead",
    "wikipedia",
    "getDictionary",
    "translate",
    "currency",
    "stock",
    "sports",
    "nearbyPlaces",
    "Directions",
    "math",
    "checkNumber",
  ])

  private shouldHumanizeWhatsAppResult(toolResult: string): boolean {
    return this.parseToolBlocks(toolResult).some((block) => this.HUMANIZE_TOOLS.has(block.toolName))
  }

  private shouldSkipHumanize(draftReply: string): boolean {
    const text = draftReply.trim()
    if (!text) return true
    if (text.length > 170) return false
    return /^(?:Message sent|Voice note sent|Sent template|Marked as read|Scheduled for|Okay, cancelled|Auto-reply is|Saved template|Deleted template|Template|Cancelled:|Forwarded|Image sent|Document sent|Location sent|Reaction sent|Reply sent|Cleared \d+ remembered|No .* found|Nothing is scheduled|You've got no)/i.test(text)
  }

  private styleRule(style: string): string {
    if (style === "brief") return "Speech style: brief. One or two short sentences at most; skip extras."
    if (style === "detailed") return "Speech style: detailed. A little more context is welcome, still conversational and never a report."
    return "Speech style: natural. Usually one to three sentences; shorter when one sentence is enough."
  }

  private async withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        promise,
        new Promise<T>((resolve) => {
          timer = setTimeout(() => resolve(fallback), ms)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  private async humanizeWhatsAppReply(
    userMessage: string,
    toolResult: string,
    draftReply: string,
    contextNodes: Node[],
    recentNodes: Node[],
  ): Promise<string> {
    if (/^(?:ERROR:|Something went wrong)/i.test(draftReply.trim())) return draftReply
    try {
      const trimMode = await isTrimMode()
      const promptDraft = trimMode ? trimForQuery(draftReply, userMessage, 3500) : draftReply
      let style = "natural"
      try {
        const settings = await Settings.create()
        style = String(await settings.get("VOICE_STYLE") ?? "natural").toLowerCase()
      } catch {}
      const profile = loadProfile()
      const prompt = [
        `You are ${profile.name}, speaking out loud to ${profile.userName}. Decide what to say from the information below — do not rewrite it as a report.`,
        "",
        "Hard rules:",
        "- Start with the answer or useful detail. Never open with 'Here's…', 'Right…', 'Okay…', 'Sure thing', 'Great question', 'So…', or by announcing what you are about to do.",
        "- Never put his name at the start of a reply, and don't use it every turn.",
        "- Write for the ear: short sentences ending with full stops. No markdown, no bullet symbols, no colon-led lists, and no spoken 'one, two, three' unless he asked for a list.",
        "- If he asked to see a list (contacts, chats, messages, groups, labels, channels, templates, etc.), open with one short natural sentence and give the key items plainly with exact names and counts; don't read out every field.",
        "- If he asked a general question (like what did I miss), lead with the one or two things that matter in your own words, skip obvious noise and say so plainly ('Mostly advert spam, honestly'), and mention only what's useful.",
        "- A direct lookup gets one straight sentence. Length matches the ask; usually one to three sentences.",
        "- Personality: warm, direct Nigerian-British friend. Honest reactions and light dry humour when natural. No customer-service sign-offs, no 'anything else?' endings. At most one useful question.",
        "- Keep all names, numbers, dates, counts and quoted messages exact. Never invent or round. No emojis. Avoid em dashes unless truly needed.",
        "- If the information is mostly noise or trivial, say that plainly and briefly.",
        "- If the draft ends with a short next-step hint (like how to save a search result), keep it in natural wording.",
        this.styleRule(style),
        "",
        "Information:",
        promptDraft,
        "",
        "User asked:",
        userMessage,
      ].join("\n")
      const natural = await this.withTimeout(this.llm.chat(prompt, contextNodes, recentNodes), 6500, "")
      const cleaned = natural.replace(/^Bot:\s*/i, "").trim()
      if (!cleaned) {
        console.warn("[memory] humanize timed out — using draft reply")
        return draftReply
      }
      return cleaned
    } catch (err) {
      console.error("[memory] humanize reply failed:", err)
      return draftReply
    }
  }

  private contextEventsToNodes(userMessage: string): Node[] {
    const seen = new Set<string>()
    const events: ContextEvent[] = []
    for (const event of [...searchContextEvents(userMessage, 8), ...recentContextEvents(10)]) {
      if (seen.has(event.id)) continue
      seen.add(event.id)
      events.push(event)
    }
    return events
      .sort((a, b) => a.ts - b.ts)
      .map((event) => ({
        id: event.id,
        name: `${event.source}${event.actor ? `: ${event.actor}` : ""}${event.threadId ? ` [${event.threadId}]` : ""}`,
        content: describeEvent(event),
        parent: null,
        children: [],
        vector_id: null,
        chronological_ids: [],
        similarity_id: [],
        keyword: event.source,
        keyword_vector_id: null,
        createdAt: new Date(event.ts).toISOString(),
      }))
  }

  async processMessage(
    userMessage: string,
    onToolStatus?: (event: ToolStatusEvent) => void,
    options: { origin?: string } = {},
  ): Promise<MemoryResponse> {
    const origin: "text" | "voice" = options.origin === "voice" ? "voice" : "text"
    appendContextEvent({
      source: "beatrice",
      kind: "message",
      direction: "in",
      actor: origin === "voice" ? "User (voice)" : "User",
      threadId: "beatrice",
      text: userMessage,
      refs: { origin },
    })
    // Confirmation for side-effecting tools (broadcast, auto-reply, groups...).
    const pendingConfirm = getPendingConfirmation()
    if (pendingConfirm) {
      const answer = userMessage.trim().toLowerCase()
      const yes = /^(y|yes|yeah|yep|sure|ok|okay|do it|go ahead|confirm|allow|approve)\b/i.test(answer)
      const no = /^(n|no|nah|nope|cancel|stop|don't|do not|deny)\b/i.test(answer)
      if (yes || no) {
        clearPendingConfirmation()
        if (no) {
          return this.finishImmediateResponse(userMessage, "Okay, cancelled.", [], undefined, "Request")
        }
        approve(pendingConfirm.key)
        if (pendingConfirm.toolName === "__chain__") {
          let calls: ToolCallRequest[] = []
          try {
            const parsed = JSON.parse(pendingConfirm.args)
            if (Array.isArray(parsed)) calls = parsed
          } catch {}
          if (calls.length === 0) {
            return this.finishImmediateResponse(userMessage, "I couldn't restore that chain.", [], undefined, "Request")
          }
          const chainResult = await executeToolCalls(calls, undefined, { approved: true })
          if (!chainResult) {
            return this.finishImmediateResponse(userMessage, "I couldn't run that chain.", [], undefined, "Request")
          }
          const reply = await this.formatDirectToolReply(userMessage, chainResult)
          return this.finishImmediateResponse(userMessage, reply, [], undefined, "Request")
        }
        const result = await toolCheck(pendingConfirm.toolName, pendingConfirm.args, { approved: true })
        const toolResult = `[${pendingConfirm.toolName}]: ${result ?? "no result"}`
        const reply = await this.formatDirectToolReply(userMessage, toolResult)
        return this.finishImmediateResponse(userMessage, reply, [], undefined, "Request")
      }
      // A different request supersedes the pending confirmation.
      clearPendingConfirmation()
    }

    const pending = await this.loadPendingSelection()
    if (pending && /^(?:no|nope|nah|cancel|never\s*mind|stop|don'?t|do not|none|neither)(?:\s+(?:thanks?|thank you))?$/i.test(userMessage.trim())) {
      await this.savePendingSelection(null)
      return this.finishImmediateResponse(userMessage, "Okay, cancelled. Nothing sent.", [], undefined, "Request")
    }
    if (pending && this.isSelectionReply(userMessage)) {
      const reply = await this.handleSelectionReply(userMessage, pending)
      if (reply) {
        const stillPending = await this.loadPendingSelection()
        return this.finishImmediateResponse(
          userMessage,
          reply,
          [],
          stillPending ? this.selectionFollowUps(stillPending.candidates) : undefined,
          "Request",
        )
      }
    }
    // Any unrelated message supersedes a stale "which contact?" prompt, so
    // follow-up chips don't leak onto every later reply.
    if (pending) await this.savePendingSelection(null)

    // Unambiguous WhatsApp actions handled locally (no model spawn). Pronouns
    // and missing targets are skipped here so the decision layer resolves them
    // from context instead of treating "him" as a contact name.
    const selectionReply = await this.handleWhatsAppSend(userMessage, origin)
    if (selectionReply) {
      const pendingSelection = await this.loadPendingSelection()
      return this.finishImmediateResponse(
        userMessage,
        selectionReply,
        [],
        pendingSelection ? this.selectionFollowUps(pendingSelection.candidates) : undefined,
        "Request",
      )
    }

    const messageLookupReply = await this.handleWhatsAppMessageLookup(userMessage)
    if (messageLookupReply) {
      const pendingSelection = await this.loadPendingSelection()
      let reply = messageLookupReply
      if (!pendingSelection && /^(?:Recent messages|Recent messages for )/i.test(messageLookupReply)) {
        reply = await this.humanizeWhatsAppReply(userMessage, messageLookupReply, messageLookupReply, [], this.recentTurnBuffer)
      }
      return this.finishImmediateResponse(
        userMessage,
        reply,
        [],
        pendingSelection ? this.selectionFollowUps(pendingSelection.candidates) : undefined,
        "Request",
      )
    }

    const replyRequest = await this.handleReplyRequest(userMessage, origin)
    if (replyRequest) return this.finishImmediateResponse(userMessage, replyRequest, [], undefined, "Request")

    const [contextNodes, storedRecentNodes] = await Promise.all([
      this.db.retrieve(userMessage),
      this.db.recent(8),
    ])
    const contextEventNodes = this.contextEventsToNodes(userMessage)
    const recentNodes = this.mergeNodes(this.recentTurnBuffer, contextEventNodes, storedRecentNodes)

    // One decision layer: deterministic exact commands, otherwise the model
    // decides lane + manner + tools (or writes the companion reply itself).
    const decision = await decideTurn({ message: userMessage, recent: recentNodes, memory: contextNodes, inputOrigin: origin })

    if (decision.lane === "tool" && decision.tools.length > 0) {
      const sideEffectingChain = decision.tools.length > 1 && decision.tools.some((call) => isSideEffectingTool(call.name))
      if (sideEffectingChain) {
        const chainKey = chainApprovalKey(decision.tools)
        if (!isApproved(chainKey)) {
          const description = describeChain(decision.tools)
          setPendingConfirmation({
            key: chainKey,
            description,
            toolName: "__chain__",
            args: JSON.stringify(decision.tools),
          })
          return this.finishImmediateResponse(
            userMessage,
            `Should I run this chain?\n${description}\nReply yes to allow this and remember it, or no to cancel.`,
            contextNodes,
            ["Yes", "No"],
            "Request",
          )
        }
      }
      const toolResult = await executeToolCalls(decision.tools, onToolStatus, { approved: sideEffectingChain })
      if (toolResult && this.isDirectToolResult(toolResult)) {
        let reply = await this.formatDirectToolReply(userMessage, toolResult)
        const pendingSelection = await this.loadPendingSelection()
        const pendingConfirmAfterTool = getPendingConfirmation()
        if (
          !pendingConfirmAfterTool
          && !pendingSelection
          && this.shouldHumanizeWhatsAppResult(toolResult)
          && !this.shouldSkipHumanize(reply)
        ) {
          reply = await this.humanizeWhatsAppReply(userMessage, toolResult, reply, contextNodes, recentNodes)
        }
        return this.finishImmediateResponse(
          userMessage,
          reply,
          contextNodes,
          pendingConfirmAfterTool
            ? ["Yes", "No"]
            : pendingSelection
              ? this.selectionFollowUps(pendingSelection.candidates)
              : (decision.followUps.length > 0 ? decision.followUps : undefined),
          decision.manner,
        )
      }

      const whatsappContext = await this.fetchWhatsAppContext(userMessage)
      const trimMode = await isTrimMode()
      const promptToolResult = trimMode ? trimToolResultForPrompt(toolResult ?? "", userMessage, 6000) : (toolResult ?? "")
      const promptWhatsAppContext = trimMode ? trimForQuery(whatsappContext, userMessage, 3000) : whatsappContext
      if (trimMode) {
        await logger(
          `tokens tool-prompt in=${estimateTokens(promptToolResult) + estimateTokens(promptWhatsAppContext)} raw=${estimateTokens(toolResult ?? "") + estimateTokens(whatsappContext)}`,
          "./log/agenticFunction.log",
        )
      }
      const augmentedMessage = this.formatChatInput(userMessage, promptToolResult, promptWhatsAppContext)
      const similarNodes = await this.db.retrieve(augmentedMessage)
      const reply = await this.llm.chat(augmentedMessage, similarNodes, recentNodes)
      const followUps = await this.buildFollowUps(userMessage, reply, similarNodes, decision.followUps)
      return this.finishImmediateResponse(userMessage, reply, similarNodes, followUps, decision.manner)
    }

    if (decision.lane === "clarify") {
      const reply = decision.ask || "Could you give me a bit more detail so I know what to do?"
      return this.finishImmediateResponse(userMessage, reply, contextNodes, decision.followUps, decision.manner)
    }

    // Companion lane: the decision pass usually wrote the reply already.
    const reply = decision.reply || await this.llm.chat(userMessage, contextNodes, recentNodes)
    const followUps = await this.buildFollowUps(userMessage, reply, contextNodes, decision.followUps)
    return this.finishImmediateResponse(userMessage, reply, contextNodes, followUps, decision.manner)
  }

  private async processInBackground(
    userMessage: string,
    reply: string,
    content: string,
    similarNodes: Node[],
    manner?: string
  ): Promise<void> {
    // Reuse the decision layer's manner label as the stored keyword when we
    // have one — that avoids a dedicated keyword-generation model spawn.
    const keywordPromise = manner && manner.trim()
      ? Promise.resolve(manner.trim())
      : keywordGenerator(userMessage, 5, reply)
    const [keyword, vectorId, recentNodes] = await Promise.all([
      keywordPromise,
      embed(content),
      this.db.recent(4)
    ])
    let keywordVectorId: number[] | null = null
    try { keywordVectorId = await embed(keyword) } catch (e) { console.error("keyword embedding failed:", e) }

    const node: Node = {
      id: crypto.randomUUID(),
      name: userMessage.slice(0, 60),
      content,
      parent: null,
      children: [],
      vector_id: vectorId,
      chronological_ids: recentNodes.map(n => n.id),
      similarity_id: similarNodes.map(n => n.id),
      keyword,
      keyword_vector_id: keywordVectorId,
      createdAt: new Date().toISOString(),
    }
    await this.db.upsert(node)
    await this.db.grow()
  }
}
