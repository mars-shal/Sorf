// Extended WhatsApp tools built on top of OpenWA: digests, voice notes,
// message search, templates, reminders/scheduling, auto-reply, VIP alerts,
// broadcasts, groups, labels, contact aliases/birthdays, channels, approvals.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ConnectionTools } from "./connectionTools"
import { synthesizeSpeech, transcribeAudio } from "../util/voiceBridge"
import { setContactAlias as writeGraphAlias, setContactBirthday as writeGraphBirthday } from "../util/contactGraph"
import { assistantMemoryDir } from "../util/beatriceMemory"
import {
  addJob,
  approve,
  cancelJob,
  clearPendingConfirmation,
  deleteTemplate,
  getAutoReplyConfig,
  getContactMeta,
  getPendingConfirmation,
  getSearchHits,
  getTemplate,
  isApproved,
  listApprovals,
  listJobs,
  listTemplates,
  listVips,
  revokeAllApprovals,
  revokeApproval,
  saveAutoReplyConfig,
  saveContactMeta,
  saveSearchHits,
  saveTemplate,
  saveVips,
  setPendingConfirmation,
  type SearchHit,
  type VipContact,
} from "../util/whatsappStore"

export const WHATSAPP_EXTRA_TOOLS = new Set([
  "unreadDigest",
  "transcribeVoiceNotes",
  "sendVoiceNote",
  "searchMessages",
  "saveSearchResult",
  "remindToReply",
  "saveTemplate",
  "listTemplates",
  "deleteTemplate",
  "sendTemplate",
  "scheduleMessage",
  "listScheduled",
  "cancelScheduled",
  "setAutoReply",
  "getAutoReplyStatus",
  "setVip",
  "listVips",
  "broadcastMessage",
  "forwardMessage",
  "setContactAlias",
  "listContactAliases",
  "setBirthday",
  "listBirthdays",
  "groupInfo",
  "createGroup",
  "groupAction",
  "summarizeChat",
  "getLabels",
  "labelChat",
  "getChatsByLabel",
  "autoLabel",
  "contactAction",
  "listChannels",
  "readChannel",
  "subscribeChannel",
  "unsubscribeChannel",
  "listApprovals",
  "revokeApproval",
])

export type ToolExecOptions = { approved?: boolean; onProgress?: (detail: string) => void }

function splitParts(args: string): string[] {
  return args.split("|").map((part) => part.trim())
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "")
}

function hash(value: string): string {
  let h = 0
  for (let i = 0; i < value.length; i++) h = ((h << 5) - h + value.charCodeAt(i)) | 0
  return Math.abs(h).toString(36)
}

function relativeTime(value: number): string {
  if (!value) return ""
  const ts = value < 1e12 ? value * 1000 : value
  const diff = Date.now() - ts
  if (diff < 60_000) return "just now"
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d ago`
  return new Date(ts).toLocaleDateString()
}

function formatWhen(ms: number): string {
  const date = new Date(ms)
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  const today = new Date()
  const sameDay = date.toDateString() === today.toDateString()
  const tomorrow = new Date(today.getTime() + 86_400_000)
  if (sameDay) return `today at ${time}`
  if (date.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`
  return `${date.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} at ${time}`
}

export function parseWhen(input: string, now = new Date()): number | null {
  const raw = input.trim().toLowerCase()
  if (!raw) return null

  const inMatch = raw.match(/^in\s+(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)$/)
  if (inMatch) {
    const amount = parseFloat(inMatch[1]!)
    const unit = inMatch[2]!
    const ms = unit.startsWith("d") ? 86_400_000 : unit.startsWith("h") ? 3_600_000 : 60_000
    return now.getTime() + amount * ms
  }

  let dayOffset: number | null = null
  let rest = raw
  if (/^tomorrow\b/.test(rest)) {
    dayOffset = 1
    rest = rest.replace(/^tomorrow\b/, "").trim()
  } else if (/^today\b/.test(rest)) {
    dayOffset = 0
    rest = rest.replace(/^today\b/, "").trim()
  } else if (/^tonight\b/.test(rest)) {
    dayOffset = 0
    rest = rest.replace(/^tonight\b/, "").trim()
    if (!rest) rest = "20:00"
  }

  if (rest === "noon") rest = "12:00"
  else if (rest === "midnight") rest = "23:59"
  else if (rest === "morning") rest = "09:00"
  else if (rest === "afternoon") rest = "14:00"
  else if (rest === "evening") rest = "18:00"
  rest = rest.replace(/^at\s+/, "").trim()

  // ISO-ish date: 2026-12-25 or 2026-12-25 09:00
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ t](\d{1,2}):(\d{2}))?$/)
  if (iso) {
    return new Date(
      Number(iso[1]),
      Number(iso[2]) - 1,
      Number(iso[3]),
      Number(iso[4] ?? 9),
      Number(iso[5] ?? 0),
    ).getTime()
  }

  const timeMatch = rest.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/)
  if (!timeMatch) return null
  let hours = Number(timeMatch[1])
  const minutes = Number(timeMatch[2] ?? 0)
  const meridiem = timeMatch[3]
  if (meridiem === "pm" && hours < 12) hours += 12
  if (meridiem === "am" && hours === 12) hours = 0
  if (hours > 23 || minutes > 59) return null

  const result = new Date(now)
  if (dayOffset !== null) {
    result.setDate(result.getDate() + dayOffset)
  }
  result.setHours(hours, minutes, 0, 0)
  if (dayOffset === null && result.getTime() <= now.getTime()) {
    result.setDate(result.getDate() + 1)
  }
  return result.getTime()
}

function approvalGate(
  toolName: string,
  args: string,
  key: string,
  description: string,
  options: ToolExecOptions,
): string | null {
  if (options.approved || isApproved(key)) return null
  setPendingConfirmation({ key, description, toolName, args })
  return `Should I ${description}?\nReply yes to allow this (I'll remember it for next time), or no to cancel.`
}

function formatChatLine(chat: any, index?: number): string {
  const name = String(chat?.name || chat?.id || "chat")
  const unread = Number(chat?.unreadCount || 0)
  const when = relativeTime(Number(chat?.timestamp || 0))
  const last = chat?.lastMessage
  const preview = last
    ? `${last.fromMe ? "You: " : ""}${String(last.body || (last.hasMedia ? "[media]" : "")).replace(/\s+/g, " ").slice(0, 90)}`
    : ""
  const meta = [unread > 0 ? `${unread} unread` : "", when].filter(Boolean).join(", ")
  return `${index != null ? `${index + 1}. ` : ""}${name}${meta ? ` (${meta})` : ""}${preview ? `: ${preview}` : ""}`
}

function senderName(message: any): string {
  if (message?.fromMe) return "You"
  return String(message?.pushName ?? message?.author ?? message?.from ?? "them").replace(/@[cg]\.us$/i, "").replace(/@lid$/i, "")
}

function formatMessages(messages: any[], limit = 10): string {
  return messages
    .slice(-limit)
    .map((message, index) => {
      const body = String(message?.body ?? "").trim() || (message?.hasMedia ? "[media]" : "[empty]")
      const when = relativeTime(Number(message?.timestamp || 0))
      return `${index + 1}. ${senderName(message)}${when ? ` (${when})` : ""}: ${String(body).replace(/\s+/g, " ").slice(0, 220)}`
    })
    .join("\n")
}

async function withConcurrency<T, R>(items: T[], limit: number, mapper: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const index = cursor++
      if (index >= items.length) return
      try {
        results[index] = await mapper(items[index]!)
      } catch {
        results[index] = undefined as unknown as R
      }
    }
  })
  await Promise.all(workers)
  return results
}

async function resolveChatOrThrow(ct: ConnectionTools, target: string): Promise<string> {
  const trimmed = target.trim()
  if (!trimmed) throw new Error("A chat name or number is required")
  return ct.resolveChatId("", trimmed)
}

function conversationStorePath(): string {
  return assistantMemoryDir()
}

function sanitizeFilePart(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "whatsapp"
}

// ---------- Individual tool handlers ----------

async function unreadDigest(ct: ConnectionTools): Promise<string> {
  const chats = await ct.getChats("", { unread: true, limit: 50 })
  if (chats.length === 0) return "No unread WhatsApp chats. You're all caught up."
  const top = chats.slice(0, 8)
  const lines: string[] = [`You have ${chats.length} unread chat${chats.length === 1 ? "" : "s"}.`]
  for (const chat of top) {
    const messages = await ct.getChatMessages("", chat.id, 12).catch(() => [])
    const incoming = messages.filter((m: any) => !m.fromMe)
    const latest = incoming.slice(-2).map((m: any) => String(m.body || (m.hasMedia ? "[media]" : "")).replace(/\s+/g, " ").slice(0, 120)).filter(Boolean)
    lines.push(`${chat.name} (${chat.unreadCount} unread): ${latest.length ? latest.join(" | ") : chat.lastMessage?.body || "new messages"}`)
  }
  if (chats.length > top.length) lines.push(`...and ${chats.length - top.length} more unread chats.`)
  return lines.join("\n")
}

async function transcribeVoiceNotes(ct: ConnectionTools, args: string, options: ToolExecOptions = {}): Promise<string> {
  const parts = splitParts(args)
  let chat = ""
  let limit = 30
  for (const part of parts) {
    if (!part) continue
    const isSmallNumber = /^\d{1,3}$/.test(part) && parseInt(part, 10) <= 200
    if (isSmallNumber && (chat !== "" || parts.filter((item) => item).length > 1)) limit = Math.min(Math.max(parseInt(part, 10), 1), 60)
    else if (!chat) chat = part
  }
  if (!chat) return "Which chat's voice notes should I transcribe?"
  const chatId = await resolveChatOrThrow(ct, chat)
  const messages = await ct.getChatMessages("", chatId, limit)
  const voiceNotes = messages
    .filter((m: any) => m.hasMedia && (m.type === "ptt" || m.type === "audio" || /audio|ogg|opus|mpeg|mp4|m4a/i.test(String(m.mediaMimetype || ""))))
    .slice(-3)
  if (voiceNotes.length === 0) return `No voice notes found in the recent messages from ${chat}.`

  const lines: string[] = []
  for (const [index, note] of voiceNotes.entries()) {
    options.onProgress?.(`transcribing voice note ${index + 1} of ${voiceNotes.length}`)
    try {
      const media = await ct.getMessageMedia("", chatId, note.id)
      if (!media?.data) {
        lines.push(`${index + 1}. ${senderName(note)}: could not download the audio.`)
        continue
      }
      const result = await transcribeAudio(String(media.data), `wa-voice-${Date.now()}-${index}`, String(media.mimetype || "audio/ogg"))
      if ("error" in result) {
        lines.push(`${index + 1}. ${senderName(note)}: transcription failed (${result.error}).`)
      } else {
        lines.push(`${index + 1}. ${senderName(note)} (${relativeTime(Number(note.timestamp || 0))}): "${result.text || "(silence)"}"`)
      }
    } catch (err) {
      lines.push(`${index + 1}. ${senderName(note)}: could not read the voice note (${err instanceof Error ? err.message : String(err)}).`)
    }
  }
  return `Voice notes from ${chat}:\n${lines.join("\n")}`
}

async function sendVoiceNote(ct: ConnectionTools, args: string): Promise<string> {
  const parts = splitParts(args)
  const chat = parts[0] ?? ""
  const text = parts.slice(1).join("|").trim()
  if (!chat) return "Who should I send the voice note to?"
  if (!text) return `What should the voice note to ${chat} say?`

  const chatId = await resolveChatOrThrow(ct, chat)
  const wav = await synthesizeSpeech(text, `wa-voice-${Date.now()}`)
  if (!wav || wav.byteLength === 0) return "I couldn't synthesize the voice note right now. Is local text to speech running?"

  const dir = "/tmp/opencode"
  mkdirSync(dir, { recursive: true })
  const base = `wa-voice-${Date.now()}`
  const wavPath = join(dir, `${base}.wav`)
  const oggPath = join(dir, `${base}.ogg`)
  try {
    writeFileSync(wavPath, Buffer.from(wav))
    const proc = Bun.spawnSync(
      ["ffmpeg", "-y", "-loglevel", "error", "-i", wavPath, "-c:a", "libopus", "-b:a", "32k", "-ar", "48000", "-ac", "1", oggPath],
      { stdout: "ignore", stderr: "pipe" },
    )
    if (proc.exitCode !== 0 || !existsSync(oggPath)) {
      return "I couldn't convert the voice note to WhatsApp's audio format (ffmpeg opus conversion failed)."
    }
    const base64 = readFileSync(oggPath).toString("base64")
    await ct.sendAudio("", chatId, base64, { base64: true, mimetype: "audio/ogg; codecs=opus", filename: "voice-note.ogg" })
    return `Voice note sent to ${chat}.`
  } finally {
    try { rmSync(wavPath, { force: true }) } catch {}
    try { rmSync(oggPath, { force: true }) } catch {}
  }
}

async function searchMessages(ct: ConnectionTools, args: string): Promise<string> {
  const parts = splitParts(args)
  const rawQuery = parts[0] ?? ""
  const chatFilter = parts[1] ?? ""
  if (!rawQuery) return "What should I search for in your WhatsApp messages?"
  // Support "query in <chat>" shorthand.
  let query = rawQuery
  let filter = chatFilter
  const inMatch = rawQuery.match(/^(.+?)\s+in\s+(.+)$/i)
  if (!filter && inMatch) {
    query = inMatch[1]!.trim()
    filter = inMatch[2]!.trim()
  }
  const needle = query.toLowerCase()
  let chats: any[]
  try {
    chats = await ct.getChats("", { limit: filter ? 80 : 25, q: filter || undefined, includeArchived: true })
  } catch (err) {
    // OpenWA getChats can fail; fall back to a direct chat target.
    if (filter) {
      const chatId = await resolveChatOrThrow(ct, filter)
      chats = [{ id: chatId, name: filter }]
    } else {
      throw err
    }
  }
  if (chats.length === 0) return `I couldn't find a chat matching "${filter || query}".`

  const perChat = await withConcurrency(chats.slice(0, filter ? 10 : 25), 4, async (chat) => {
    const messages = await ct.getChatMessages("", chat.id, 60)
    const hits: SearchHit[] = []
    for (const message of messages) {
      const body = String(message?.body ?? "")
      if (!body || !body.toLowerCase().includes(needle)) continue
      hits.push({
        chatId: chat.id,
        chatName: chat.name,
        messageId: message.id,
        sender: senderName(message),
        timestamp: Number(message.timestamp || 0),
        body,
      })
    }
    return hits
  })
  const hits = perChat.filter(Boolean).flat().sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)).slice(0, 10)
  if (hits.length === 0) return `No messages found matching "${query}"${filter ? ` in ${filter}` : ""}.`
  saveSearchHits(hits)
  const lines = hits.map((hit, index) => {
    const when = relativeTime(hit.timestamp || 0)
    return `${index + 1}. ${hit.chatName} - ${hit.sender}${when ? ` (${when})` : ""}: ${hit.body.replace(/\s+/g, " ").slice(0, 220)}`
  })
  return `Found ${hits.length} message${hits.length === 1 ? "" : "s"} matching "${query}":\n${lines.join("\n")}\nSay "save the first one" to keep a result in memory.`
}

async function saveSearchResult(args: string): Promise<string> {
  const parts = splitParts(args)
  const indexRaw = parts[0] ?? "1"
  const note = parts.slice(1).join("|").trim()
  const hits = getSearchHits()
  if (hits.length === 0) return "There are no recent message search results to save."
  const index = Number.parseInt(indexRaw, 10)
  const hit = hits[(Number.isFinite(index) ? index : 1) - 1]
  if (!hit) return `There are only ${hits.length} search results.`
  const dir = conversationStorePath()
  mkdirSync(dir, { recursive: true })
  const date = new Date()
  const stamp = date.toISOString().slice(0, 10)
  const fileName = `${stamp}-whatsapp-${sanitizeFilePart(hit.chatName)}-${sanitizeFilePart(String(hit.messageId).slice(-8))}.md`
  const path = join(dir, fileName)
  const content = [
    `# WhatsApp message from ${hit.chatName}`,
    "",
    `- **Chat:** ${hit.chatName} (\`${hit.chatId}\`)`,
    `- **Sender:** ${hit.sender}`,
    `- **When:** ${hit.timestamp ? new Date(hit.timestamp < 1e12 ? hit.timestamp * 1000 : hit.timestamp).toISOString() : "unknown"}`,
    `- **Message ID:** \`${hit.messageId}\``,
    note ? `- **Note:** ${note}` : "",
    "",
    "> " + hit.body.replace(/\n+/g, "\n> "),
    "",
  ].filter((line) => line !== undefined).join("\n")
  writeFileSync(path, content)
  return `Saved the message from ${hit.sender} in ${hit.chatName} to memory: ${path}`
}

async function remindToReply(ct: ConnectionTools, args: string): Promise<string> {
  const parts = splitParts(args)
  const chat = parts[0] ?? ""
  const when = parts[1] ?? ""
  const note = parts.slice(2).join("|").trim()
  if (!chat || !when) return "Tell me who to reply to and when, e.g. Teni|tomorrow 9am|about the project."
  const dueAt = parseWhen(when)
  if (!dueAt) return `I couldn't understand the time "${when}". Try "in 2 hours", "tomorrow 9am", or "2026-12-25 09:00".`
  let chatId = ""
  try { chatId = await resolveChatOrThrow(ct, chat) } catch {}
  const text = note
    ? /^(?:about|saying|that)\b/i.test(note) ? `Reply to ${chat} ${note}` : `Reply to ${chat}: ${note}`
    : `Reply to ${chat}`
  const job = addJob({ kind: "reminder", dueAt, text, recipient: chatId || chat })
  return `Okay, I'll remind you ${formatWhen(dueAt)} to ${text.charAt(0).toLowerCase()}${text.slice(1)}. (${job.id})`
}

function saveTemplateTool(args: string): string {
  const parts = splitParts(args)
  const name = (parts[0] ?? "").toLowerCase()
  const text = parts.slice(1).join("|").trim()
  if (!name || !text) return "Use: template name|message text"
  saveTemplate(name, text)
  return `Saved template "${name}".`
}

function listTemplatesTool(): string {
  const all = listTemplates()
  const names = Object.keys(all)
  if (names.length === 0) return "No message templates saved yet."
  return `Templates:\n${names.map((name, index) => `${index + 1}. ${name}: ${all[name]!.slice(0, 90)}`).join("\n")}`
}

function deleteTemplateTool(args: string): string {
  const name = args.trim().toLowerCase()
  if (!name) return "Which template should I delete?"
  return deleteTemplate(name) ? `Deleted template "${name}".` : `No template named "${name}".`
}

async function sendTemplateTool(ct: ConnectionTools, args: string, options: ToolExecOptions): Promise<string> {
  const parts = splitParts(args)
  const templateName = (parts[0] ?? "").toLowerCase()
  const recipient = parts.slice(1).join("|").trim()
  if (!templateName || !recipient) return "Use: template name|recipient"
  const text = getTemplate(templateName)
  if (!text) return `No template named "${templateName}".`
  const chatId = await resolveChatOrThrow(ct, recipient)
  const key = `template:${templateName}:${chatId}`
  const gate = approvalGate("sendTemplate", args, key, `send template "${templateName}" to ${recipient}: "${text.slice(0, 140)}"`, options)
  if (gate) return gate
  await ct.sendText("", chatId, text)
  return `Sent template "${templateName}" to ${recipient}.`
}

async function scheduleMessageTool(ct: ConnectionTools, args: string, options: ToolExecOptions): Promise<string> {
  const parts = splitParts(args)
  const recipient = parts[0] ?? ""
  const when = parts[1] ?? ""
  const message = parts.slice(2).join("|").trim()
  if (!recipient || !when || !message) return "Use: recipient|when|message"
  const dueAt = parseWhen(when)
  if (!dueAt) return `I couldn't understand the time "${when}". Try "in 2 hours", "tomorrow 9am", or "2026-12-25 09:00".`
  let chatId = ""
  try { chatId = await resolveChatOrThrow(ct, recipient) } catch {}
  const key = `schedule:${normalize(chatId || recipient)}`
  const gate = approvalGate(
    "scheduleMessage",
    args,
    key,
    `schedule a WhatsApp message to ${recipient} for ${formatWhen(dueAt)}: "${message.slice(0, 160)}"`,
    options,
  )
  if (gate) return gate
  const job = addJob({ kind: "schedule", dueAt, text: message, recipient: chatId || recipient })
  return `Scheduled for ${formatWhen(dueAt)} to ${recipient}. (${job.id})`
}

function listScheduledTool(): string {
  const jobs = listJobs().filter((job) => !job.firedAt)
  if (jobs.length === 0) return "Nothing is scheduled right now."
  return jobs
    .sort((a, b) => a.dueAt - b.dueAt)
    .map((job, index) => `${index + 1}. ${formatWhen(job.dueAt)} - ${job.kind === "reminder" ? job.text : `send to ${job.recipient}: ${job.text.slice(0, 90)}`} (${job.id})`)
    .join("\n")
}

function cancelScheduledTool(args: string): string {
  const target = args.trim()
  if (!target) return "Which job should I cancel? Give me the id or list them first."
  const jobs = listJobs().filter((job) => !job.firedAt)
  const match = jobs.find((job) => job.id.toLowerCase() === target.toLowerCase() || job.id.toLowerCase().startsWith(target.toLowerCase()))
    ?? (Number.isFinite(Number(target)) ? jobs.sort((a, b) => a.dueAt - b.dueAt)[Number(target) - 1] : undefined)
  if (!match) return "I couldn't find that scheduled job."
  cancelJob(match.id)
  return `Cancelled: ${match.kind === "reminder" ? match.text : `message to ${match.recipient}`}.`
}

function setAutoReplyTool(args: string, options: ToolExecOptions): string {
  const parts = splitParts(args)
  const action = (parts[0] ?? "").toLowerCase()
  const value = parts.slice(1).join("|").trim()
  const config = getAutoReplyConfig()

  if (/^(off|disable|stop|false)$/.test(action)) {
    config.enabled = false
    saveAutoReplyConfig(config)
    return "Auto-reply is off."
  }
  if (/^(on|enable|start|true)$/.test(action)) {
    const key = `autoReply:enable:${hash(`${config.message}|${config.whitelist.join(",")}`)}`
    const gate = approvalGate(
      "setAutoReply",
      args,
      key,
      `turn on auto-reply with "${config.message}"${config.whitelist.length ? ` (exceptions: ${config.whitelist.join(", ")})` : ""}`,
      options,
    )
    if (gate) return gate
    config.enabled = true
    saveAutoReplyConfig(config)
    return `Auto-reply is on: "${config.message}".`
  }
  if (action === "message") {
    if (!value) return "What should the auto-reply say?"
    config.message = value
    saveAutoReplyConfig(config)
    return `Auto-reply message set to: "${value}".${config.enabled ? " It's still on, so say 'enable auto-reply' to confirm the new message." : ""}`
  }
  if (action === "whitelist" || action === "exceptions") {
    config.whitelist = value ? value.split(/[,;]+/).map((item) => item.trim()).filter(Boolean) : []
    saveAutoReplyConfig(config)
    return config.whitelist.length ? `Auto-reply exceptions: ${config.whitelist.join(", ")}.` : "Auto-reply exceptions cleared."
  }
  if (action === "cooldown") {
    const minutes = parseInt(value, 10)
    if (!Number.isFinite(minutes) || minutes <= 0) return "Give the cooldown in minutes, e.g. cooldown|30."
    config.cooldownMinutes = minutes
    saveAutoReplyConfig(config)
    return `Auto-reply cooldown set to ${minutes} minutes per chat.`
  }
  if (action === "status") return autoReplyStatus()
  return "Use on/off, message|<text>, whitelist|names, cooldown|minutes, or status."
}

function autoReplyStatus(): string {
  const config = getAutoReplyConfig()
  if (!config.enabled) {
    return `Auto-reply is off. Message: "${config.message}".`
  }
  return `Auto-reply is on with "${config.message}"${config.whitelist.length ? `; exceptions: ${config.whitelist.join(", ")}` : ""}; replies at most once every ${config.cooldownMinutes} minutes per chat.`
}

function setVipTool(args: string): string {
  const parts = splitParts(args)
  const action = (parts[0] ?? "").toLowerCase()
  const name = parts.slice(1).join("|").trim()
  let vips = listVips()
  if (action === "list" || !action) {
    return vips.length ? `VIP alerts for: ${vips.map((vip) => vip.name).join(", ")}.` : "No VIP alerts set."
  }
  if (action === "add") {
    if (!name) return "Who should get VIP alerts?"
    if (!vips.some((vip) => vip.name.toLowerCase() === name.toLowerCase())) {
      vips.push({ name })
      saveVips(vips)
    }
    return `${name} is now a VIP: I'll flag their messages when they arrive.`
  }
  if (action === "remove" || action === "delete") {
    const next = vips.filter((vip) => !vip.name.toLowerCase().includes(name.toLowerCase()))
    saveVips(next)
    return next.length === vips.length ? `${name} wasn't on the VIP list.` : `Removed ${name} from VIP alerts.`
  }
  return "Use add|name, remove|name, or list."
}

function listVipsTool(): string {
  const vips = listVips()
  return vips.length ? `VIPs: ${vips.map((vip) => vip.name).join(", ")}.` : "No VIP alerts set."
}

async function broadcastTool(ct: ConnectionTools, args: string, options: ToolExecOptions): Promise<string> {
  const parts = splitParts(args)
  const rawRecipients = parts[0] ?? ""
  const message = parts.slice(1).join("|").trim()
  if (!rawRecipients || !message) return "Use: recipient1, recipient2|message"
  const names = rawRecipients.split(/[,;]+/).map((name) => name.trim()).filter(Boolean)
  if (names.length === 0) return "Who should receive the broadcast?"
  if (names.length > 40) return `That's ${names.length} recipients; broadcast is capped at 40 per send to protect your account.`
  const key = `broadcast:${hash(`${names.map(normalize).sort().join(",")}|${message}`)}`
  const gate = approvalGate(
    "broadcastMessage",
    args,
    key,
    `send this broadcast to ${names.length} recipient${names.length === 1 ? "" : "s"} (${names.join(", ")}): "${message.slice(0, 180)}"`,
    options,
  )
  if (gate) return gate

  const sent: string[] = []
  const failed: string[] = []
  for (const name of names) {
    try {
      const chatId = await resolveChatOrThrow(ct, name)
      await ct.sendText("", chatId, message)
      sent.push(name)
    } catch (err) {
      failed.push(`${name} (${err instanceof Error ? err.message : String(err)})`)
    }
    await new Promise((resolve) => setTimeout(resolve, 1400))
  }
  const summary = `Broadcast done: ${sent.length} sent${sent.length ? ` (${sent.join(", ")})` : ""}${failed.length ? `; ${failed.length} failed (${failed.join(", ")})` : ""}.`
  return summary
}

async function forwardMessageTool(ct: ConnectionTools, args: string): Promise<string> {
  const parts = splitParts(args)
  const toChat = parts[0] ?? ""
  const fromChat = parts[1] ?? ""
  const messageId = parts.slice(2).join("|").trim()
  if (!toChat || !fromChat || !messageId) return "Use: toChat|fromChat|messageId"
  const fromId = await resolveChatOrThrow(ct, fromChat)
  await ct.forwardMessage("", fromId, toChat, messageId)
  return `Forwarded the message to ${toChat}.`
}

async function setContactAlias(ct: ConnectionTools, args: string): Promise<string> {
  const parts = splitParts(args)
  const alias = (parts[0] ?? "").trim()
  const contact = parts.slice(1).join("|").trim()
  if (!alias || !contact) return "Use: alias|contact name or number"
  let chatId = contact
  try { chatId = await resolveChatOrThrow(ct, contact) } catch {}
  const meta = getContactMeta()
  meta.aliases[alias.toLowerCase()] = chatId
  saveContactMeta(meta)
  writeGraphAlias(alias, chatId, contact)
  return `Okay, "${alias}" now refers to ${contact}.`
}

function listContactAliases(): string {
  const aliases = Object.entries(getContactMeta().aliases)
  if (aliases.length === 0) return "No contact aliases saved."
  return `Contact aliases:\n${aliases.map(([alias, target], index) => `${index + 1}. ${alias} = ${target}`).join("\n")}`
}

function setBirthdayTool(args: string): string {
  const parts = splitParts(args)
  const contact = (parts[0] ?? "").trim()
  const rawDate = parts.slice(1).join("|").trim()
  if (!contact || !rawDate) return "Use: contact|YYYY-MM-DD (or MM-DD)"
  let monthDay = ""
  const iso = rawDate.match(/(\d{4})-(\d{2})-(\d{2})/)
  const md = rawDate.match(/^(\d{1,2})[-/](\d{1,2})$/)
  if (iso) monthDay = `${iso[2]}-${iso[3]}`
  else if (md) monthDay = `${md[1]!.padStart(2, "0")}-${md[2]!.padStart(2, "0")}`
  else {
    const parsed = new Date(rawDate)
    if (Number.isNaN(parsed.getTime())) return `I couldn't read the date "${rawDate}". Use YYYY-MM-DD or MM-DD.`
    monthDay = `${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(parsed.getDate()).padStart(2, "0")}`
  }
  const meta = getContactMeta()
  meta.birthdays[contact.toLowerCase()] = monthDay
  saveContactMeta(meta)
  writeGraphBirthday(contact, monthDay)
  return `Saved ${contact}'s birthday as ${monthDay}.`
}

function listBirthdaysTool(): string {
  const birthdays = Object.entries(getContactMeta().birthdays)
  if (birthdays.length === 0) return "No birthdays saved yet."
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const sorted = birthdays
    .map(([name, md]) => {
      const [month, day] = md.split("-").map(Number)
      let next = new Date(today.getFullYear(), (month || 1) - 1, day || 1)
      if (next.getTime() < today.getTime()) next = new Date(today.getFullYear() + 1, (month || 1) - 1, day || 1)
      const days = Math.round((next.getTime() - today.getTime()) / 86_400_000)
      return { name, md, days }
    })
    .sort((a, b) => a.days - b.days)
  return `Birthdays:\n${sorted
    .map((item, index) => `${index + 1}. ${item.name} - ${item.md}${item.days === 0 ? " (today!)" : item.days <= 30 ? ` (in ${item.days} day${item.days === 1 ? "" : "s"})` : ""}`)
    .join("\n")}`
}

async function groupInfoTool(ct: ConnectionTools, args: string): Promise<string> {
  const groupId = await resolveChatOrThrow(ct, args)
  const info = await ct.getGroupInfo("", groupId)
  if (!info) return "I couldn't find that group."
  const admins = (info.participants ?? []).filter((p: any) => p.isAdmin || p.isSuperAdmin).map((p: any) => p.name || p.number)
  return [
    `Group: ${info.name}`,
    info.description ? `Description: ${String(info.description).slice(0, 400)}` : "",
    `${info.participants?.length ?? 0} participants${admins.length ? `; admins: ${admins.slice(0, 6).join(", ")}` : ""}.`,
  ].filter(Boolean).join("\n")
}

async function createGroupTool(ct: ConnectionTools, args: string, options: ToolExecOptions): Promise<string> {
  const parts = splitParts(args)
  const name = parts[0] ?? ""
  const rawParticipants = parts.slice(1).join("|")
  if (!name || !rawParticipants) return "Use: group name|participant1, participant2"
  const names = rawParticipants.split(/[,;]+/).map((item) => item.trim()).filter(Boolean)
  const key = `group:create:${normalize(name)}`
  const gate = approvalGate("createGroup", args, key, `create a WhatsApp group "${name}" with ${names.join(", ")}`, options)
  if (gate) return gate
  const participants: string[] = []
  for (const participant of names) {
    participants.push(await resolveChatOrThrow(ct, participant))
  }
  const group = await ct.createGroup("", name, participants)
  return `Created group "${name}" (${group?.id ?? "ok"}).`
}

async function groupActionTool(ct: ConnectionTools, args: string, options: ToolExecOptions): Promise<string> {
  const parts = splitParts(args)
  const action = (parts[0] ?? "").toLowerCase()
  const groupTarget = parts[1] ?? ""
  const value = parts.slice(2).join("|").trim()
  if (!action || !groupTarget) return "Use: action|group|value (actions: add, remove, promote, demote, leave, rename, invite, revoke-invite)"
  const groupId = await resolveChatOrThrow(ct, groupTarget)

  if (action === "invite") {
    try {
      const result = await ct.getGroupInviteCode("", groupId)
      return `Invite link for ${groupTarget}: ${result?.inviteLink || `https://chat.whatsapp.com/${result?.inviteCode ?? ""}`}`
    } catch {
      return `I couldn't fetch an invite link for ${groupTarget}. WhatsApp Web doesn't expose group invite links in this build, so that action isn't available right now.`
    }
  }

  const mutating = ["add", "remove", "promote", "demote", "leave", "rename", "revoke-invite"].includes(action)
  if (!mutating) return `Unknown group action "${action}".`
  const key = `group:${action}:${groupId}`
  const description =
    action === "leave" ? `leave the group "${groupTarget}"`
      : action === "rename" ? `rename the group "${groupTarget}" to "${value}"`
      : action === "revoke-invite" ? `revoke the invite link for "${groupTarget}"`
      : `${action} ${value} in the group "${groupTarget}"`
  const gate = approvalGate("groupAction", args, key, description, options)
  if (gate) return gate

  if (action === "leave") {
    await ct.groupLeave("", groupId)
    return `Left the group ${groupTarget}.`
  }
  if (action === "rename") {
    await ct.setGroupSubject("", groupId, value)
    return `Renamed the group to "${value}".`
  }
  if (action === "revoke-invite") {
    const result = await ct.revokeGroupInviteCode("", groupId)
    return `Invite link revoked. New link: ${result?.inviteLink ?? ""}`
  }
  const names = value.split(/[,;]+/).map((item) => item.trim()).filter(Boolean)
  if (names.length === 0) return `Who should I ${action} in ${groupTarget}?`
  const participants: string[] = []
  for (const name of names) participants.push(await resolveChatOrThrow(ct, name))
  await ct.groupParticipants("", groupId, action as "add" | "remove" | "promote" | "demote", participants)
  const past = action === "add" ? "Added" : action === "remove" ? "Removed" : action === "promote" ? "Promoted" : "Demoted"
  return `${past} ${names.join(", ")} in ${groupTarget}.`
}

async function summarizeChatTool(ct: ConnectionTools, args: string): Promise<string> {
  const parts = splitParts(args)
  let chat = ""
  let limit = 30
  for (const part of parts) {
    if (!part) continue
    const isSmallNumber = /^\d{1,3}$/.test(part) && parseInt(part, 10) <= 200
    if (isSmallNumber && (chat !== "" || parts.filter((item) => item).length > 1)) limit = Math.min(Math.max(parseInt(part, 10), 1), 100)
    else if (!chat) chat = part
  }
  if (!chat) return "Which chat or group should I summarize?"
  const chatId = await resolveChatOrThrow(ct, chat)
  const messages = await ct.getChatMessages("", chatId, limit)
  if (messages.length === 0) return `No recent messages in ${chat}.`
  const participants = Array.from(new Set(messages.filter((m: any) => !m.fromMe).map((m: any) => senderName(m)))).slice(0, 8)
  const preview = formatMessages(messages, 12)
  return `Summary of ${chat} (last ${messages.length} messages${participants.length ? `; participants: ${participants.join(", ")}` : ""}):\n${preview}`
}

async function getLabelsTool(ct: ConnectionTools): Promise<string> {
  try {
    const labels = await ct.getLabels("")
    if (!Array.isArray(labels) || labels.length === 0) return "No WhatsApp labels found. Labels are only available on WhatsApp Business accounts."
    return `Labels:\n${labels.map((label: any, index: number) => `${index + 1}. ${label.name}`).join("\n")}`
  } catch (err) {
    return `Labels aren't available for this WhatsApp account (they need WhatsApp Business): ${err instanceof Error ? err.message : String(err)}`
  }
}

async function labelChatTool(ct: ConnectionTools, args: string, options: ToolExecOptions): Promise<string> {
  const parts = splitParts(args)
  const action = (parts[0] ?? "").toLowerCase()
  const chat = parts[1] ?? ""
  const labelName = parts.slice(2).join("|").trim()
  if (!["add", "remove"].includes(action) || !chat || !labelName) return "Use: add|chat|label or remove|chat|label"
  let labels: any[] = []
  try {
    labels = await ct.getLabels("")
  } catch (err) {
    return `Labels aren't available for this account: ${err instanceof Error ? err.message : String(err)}`
  }
  const label = (Array.isArray(labels) ? labels : []).find((item: any) => normalize(String(item?.name)) === normalize(labelName))
  if (!label) return `No label named "${labelName}".`
  const chatId = await resolveChatOrThrow(ct, chat)
  const key = `label:${action}:${chatId}:${label.id}`
  const gate = approvalGate("labelChat", args, key, `${action} the label "${label.name}" ${action === "add" ? "to" : "from"} ${chat}`, options)
  if (gate) return gate
  if (action === "add") await ct.addLabelToChat("", chatId, String(label.id))
  else await ct.removeLabelFromChat("", chatId, String(label.id))
  return `${action === "add" ? "Added" : "Removed"} label "${label.name}" ${action === "add" ? "to" : "from"} ${chat}.`
}

async function getChatsByLabelTool(ct: ConnectionTools, args: string): Promise<string> {
  const labelName = args.trim()
  if (!labelName) return "Which label should I filter by?"
  let labels: any[] = []
  try {
    labels = await ct.getLabels("")
  } catch (err) {
    return `Labels aren't available for this account: ${err instanceof Error ? err.message : String(err)}`
  }
  const label = (Array.isArray(labels) ? labels : []).find((item: any) => normalize(String(item?.name)) === normalize(labelName))
  if (!label) return `No label named "${labelName}".`
  const chats = await ct.getChats("", { limit: 40, includeArchived: true })
  const matches = await withConcurrency(chats, 4, async (chat) => {
    const chatLabels = await ct.getChatLabels("", chat.id)
    const has = Array.isArray(chatLabels) && chatLabels.some((item: any) => String(item?.id) === String(label.id))
    return has ? chat : null
  })
  const found = matches.filter(Boolean)
  if (found.length === 0) return `No recent chats have the label "${labelName}".`
  return `Chats labelled "${labelName}":\n${found.map((chat: any, index: number) => formatChatLine(chat, index)).join("\n")}`
}

async function autoLabelTool(ct: ConnectionTools, args: string, options: ToolExecOptions): Promise<string> {
  const parts = splitParts(args)
  const keywords = (parts[0] ?? "").split(/[,;]+/).map((item) => item.trim().toLowerCase()).filter(Boolean)
  const labelName = parts.slice(1).join("|").trim()
  if (keywords.length === 0 || !labelName) return "Use: keywords (comma separated)|label name"
  let labels: any[] = []
  try {
    labels = await ct.getLabels("")
  } catch (err) {
    return `Labels aren't available for this account: ${err instanceof Error ? err.message : String(err)}`
  }
  const label = (Array.isArray(labels) ? labels : []).find((item: any) => normalize(String(item?.name)) === normalize(labelName))
  if (!label) return `No label named "${labelName}".`
  const chats = await ct.getChats("", { limit: 60, includeArchived: true })
  const targets = chats.filter((chat) => keywords.some((keyword) => chat.name.toLowerCase().includes(keyword)))
  if (targets.length === 0) return `No recent chats match those keywords.`
  const key = `autoLabel:${hash(`${keywords.join(",")}|${labelName}`)}`
  const gate = approvalGate(
    "autoLabel",
    args,
    key,
    `apply the label "${label.name}" to ${targets.length} chat${targets.length === 1 ? "" : "s"} (${targets.slice(0, 6).map((chat) => chat.name).join(", ")}${targets.length > 6 ? ", ..." : ""})`,
    options,
  )
  if (gate) return gate
  let applied = 0
  for (const chat of targets.slice(0, 25)) {
    try {
      await ct.addLabelToChat("", chat.id, String(label.id))
      applied++
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  return `Applied the label "${label.name}" to ${applied} chat${applied === 1 ? "" : "s"}.`
}

async function contactActionTool(ct: ConnectionTools, args: string, options: ToolExecOptions): Promise<string> {
  const parts = splitParts(args)
  const action = (parts[0] ?? "").toLowerCase()
  const target = parts.slice(1).join("|").trim()
  if (!action || !target) return "Use: action|contact (actions: block, unblock, profile, check)"
  if (action === "check") {
    const digits = target.replace(/[^\d]/g, "")
    if (!digits) return "Give me a phone number to check."
    const result = await ct.checkNumber("", digits)
    return result?.exists ? `${digits} is on WhatsApp.` : `${digits} is not on WhatsApp.`
  }
  const chatId = await resolveChatOrThrow(ct, target)
  if (action === "profile") {
    const result = await ct.getProfilePicture("", chatId)
    return result?.url ? `Profile picture for ${target}: ${result.url}` : `${target} has no profile picture or it is hidden.`
  }
  if (action === "block" || action === "unblock") {
    const key = `contact:${action}:${chatId}`
    const gate = approvalGate("contactAction", args, key, `${action} ${target} on WhatsApp`, options)
    if (gate) return gate
    if (action === "block") await ct.blockContact("", chatId)
    else await ct.unblockContact("", chatId)
    return `${target} is now ${action === "block" ? "blocked" : "unblocked"}.`
  }
  return `Unknown contact action "${action}".`
}

async function listChannelsTool(ct: ConnectionTools): Promise<string> {
  const channels = await ct.getChannels("")
  const list = Array.isArray(channels) ? channels : []
  if (list.length === 0) return "You're not subscribed to any WhatsApp channels."
  return `Subscribed channels:\n${list.map((channel: any, index: number) => `${index + 1}. ${channel.name}${channel.subscriberCount ? ` (${channel.subscriberCount} subscribers)` : ""}`).join("\n")}`
}

async function readChannelTool(ct: ConnectionTools, args: string): Promise<string> {
  const parts = splitParts(args)
  const name = parts[0] ?? ""
  const limit = parseInt(parts[1] ?? "10", 10) || 10
  if (!name) return "Which channel should I read?"
  const channels = await ct.getChannels("")
  const list = Array.isArray(channels) ? channels : []
  const channel = list.find((item: any) => normalize(String(item?.name || "")) === normalize(name))
    ?? list.find((item: any) => normalize(String(item?.name || "")).includes(normalize(name)))
  if (!channel) return `I couldn't find a subscribed channel called "${name}".`
  const messages = await ct.getChannelMessages("", String(channel.id), Math.min(Math.max(limit, 1), 30))
  const list2 = Array.isArray(messages) ? messages : []
  if (list2.length === 0) return `No recent messages in ${channel.name}.`
  return `${channel.name}:\n${list2
    .map((message: any, index: number) => `${index + 1}. ${relativeTime(Number(message.timestamp || 0))}: ${String(message.body || "[media]").replace(/\s+/g, " ").slice(0, 220)}`)
    .join("\n")}`
}

async function subscribeChannelTool(ct: ConnectionTools, args: string, options: ToolExecOptions): Promise<string> {
  let code = args.trim()
  if (!code) return "Give me the channel invite link or code."
  const link = code.match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i)
  if (link) code = link[1]!
  const key = `channel:subscribe:${code}`
  const gate = approvalGate("subscribeChannel", args, key, `subscribe to the WhatsApp channel with code ${code}`, options)
  if (gate) return gate
  const channel = await ct.subscribeChannel("", code)
  return `Subscribed to ${channel?.name || "the channel"}.`
}

async function unsubscribeChannelTool(ct: ConnectionTools, args: string, options: ToolExecOptions): Promise<string> {
  const name = args.trim()
  if (!name) return "Which channel should I unsubscribe from?"
  const channels = await ct.getChannels("")
  const list = Array.isArray(channels) ? channels : []
  const channel = list.find((item: any) => normalize(String(item?.name || "")) === normalize(name))
    ?? list.find((item: any) => normalize(String(item?.name || "")).includes(normalize(name)))
  if (!channel) return `I couldn't find a subscribed channel called "${name}".`
  const key = `channel:unsubscribe:${channel.id}`
  const gate = approvalGate("unsubscribeChannel", args, key, `unsubscribe from the channel "${channel.name}"`, options)
  if (gate) return gate
  await ct.unsubscribeChannel("", String(channel.id))
  return `Unsubscribed from ${channel.name}.`
}

// ---------- Dispatcher ----------

export async function executeWhatsAppExtraTool(
  toolName: string,
  args: string,
  ct: ConnectionTools,
  options: ToolExecOptions = {},
): Promise<string | null> {
  switch (toolName) {
    case "unreadDigest":
      return unreadDigest(ct)
    case "transcribeVoiceNotes":
      return transcribeVoiceNotes(ct, args, options)
    case "sendVoiceNote":
      return sendVoiceNote(ct, args)
    case "searchMessages":
      return searchMessages(ct, args)
    case "saveSearchResult":
      return saveSearchResult(args)
    case "remindToReply":
      return remindToReply(ct, args)
    case "saveTemplate":
      return saveTemplateTool(args)
    case "listTemplates":
      return listTemplatesTool()
    case "deleteTemplate":
      return deleteTemplateTool(args)
    case "sendTemplate":
      return sendTemplateTool(ct, args, options)
    case "scheduleMessage":
      return scheduleMessageTool(ct, args, options)
    case "listScheduled":
      return listScheduledTool()
    case "cancelScheduled":
      return cancelScheduledTool(args)
    case "setAutoReply":
      return setAutoReplyTool(args, options)
    case "getAutoReplyStatus":
      return autoReplyStatus()
    case "setVip":
      return setVipTool(args)
    case "listVips":
      return listVipsTool()
    case "broadcastMessage":
      return broadcastTool(ct, args, options)
    case "forwardMessage":
      return forwardMessageTool(ct, args)
    case "setContactAlias":
      return setContactAlias(ct, args)
    case "listContactAliases":
      return listContactAliases()
    case "setBirthday":
      return setBirthdayTool(args)
    case "listBirthdays":
      return listBirthdaysTool()
    case "groupInfo":
      return groupInfoTool(ct, args)
    case "createGroup":
      return createGroupTool(ct, args, options)
    case "groupAction":
      return groupActionTool(ct, args, options)
    case "summarizeChat":
      return summarizeChatTool(ct, args)
    case "getLabels":
      return getLabelsTool(ct)
    case "labelChat":
      return labelChatTool(ct, args, options)
    case "getChatsByLabel":
      return getChatsByLabelTool(ct, args)
    case "autoLabel":
      return autoLabelTool(ct, args, options)
    case "contactAction":
      return contactActionTool(ct, args, options)
    case "listChannels":
      return listChannelsTool(ct)
    case "readChannel":
      return readChannelTool(ct, args)
    case "subscribeChannel":
      return subscribeChannelTool(ct, args, options)
    case "unsubscribeChannel":
      return unsubscribeChannelTool(ct, args, options)
    case "listApprovals": {
      const approvals = listApprovals()
      return approvals.length ? `Remembered approvals:\n${approvals.map((item, index) => `${index + 1}. ${item}`).join("\n")}` : "No remembered approvals."
    }
    case "revokeApproval": {
      const target = args.trim()
      if (!target) return "Which approval should I forget? Use 'all' to clear everything."
      if (/^all$/i.test(target)) return `Cleared ${revokeAllApprovals()} remembered approvals.`
      const matches = listApprovals().filter((key) => key.toLowerCase().includes(target.toLowerCase()))
      if (matches.length === 0) return `No remembered approval matches "${target}".`
      for (const key of matches) revokeApproval(key)
      return `Forgot ${matches.length} approval${matches.length === 1 ? "" : "s"} matching "${target}".`
    }
    default:
      return null
  }
}

// Re-exported for the confirmation flow in memory.ts.
export { clearPendingConfirmation, getPendingConfirmation, approve }
