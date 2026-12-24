// Background WhatsApp automation: due reminders/scheduled messages, VIP
// alerts, focus-mode auto replies, and birthday pings. Runs on an interval
// from server.ts and announces events through the same reply+TTS pipeline.
import { ConnectionTools } from "../agentic_functions/connectionTools"
import {
  getAutoReplyConfig,
  getContactMeta,
  getPollerState,
  listVips,
  markJobFired,
  pendingJobs,
  savePollerState,
} from "./whatsappStore"
import { appendContextEvent } from "./contextStore"

export type Announce = (text: string, id: string) => void

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "")
}

async function processJobs(announce: Announce): Promise<void> {
  const due = pendingJobs()
  for (const job of due) {
    try {
      if (job.kind === "reminder") {
        appendContextEvent({ source: "system", kind: "reminder", actor: "Beatrice", text: job.text, taskId: job.id })
        announce(job.text, `rem_${job.id}`)
        markJobFired(job.id)
        continue
      }
      if (job.kind === "schedule") {
        const ct = await ConnectionTools.create()
        const chatId = await ct.resolveChatId("", job.recipient || "")
        await ct.sendText("", chatId, job.text)
        markJobFired(job.id)
        const label = String(job.recipient || "the chat").replace(/@[cg]\.us$|@lid$/i, "")
        announce(`Scheduled message sent to ${label}.`, `sch_${job.id}`)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      markJobFired(job.id, message)
      announce(`I couldn't complete a scheduled WhatsApp job for ${job.recipient || "you"}: ${message}`, `joberr_${job.id}`)
    }
  }
}

async function pollChats(announce: Announce): Promise<void> {
  const ct = await ConnectionTools.create()
  const chats = await ct.getChats("", { limit: 25 })
  const state = getPollerState()
  const autoReply = getAutoReplyConfig()
  const vips = listVips()

  if (!state.initialized) {
    // First run: remember where we are without reacting to old messages.
    for (const chat of chats) {
      if (chat.lastMessage?.id) state.seen[chat.id] = chat.lastMessage.id
    }
    state.initialized = true
    savePollerState(state)
    return
  }

  let dirty = false
  const activeIds = new Set(chats.map((chat) => chat.id))
  for (const chatId of Object.keys(state.seen)) {
    if (!activeIds.has(chatId)) {
      delete state.seen[chatId]
      dirty = true
    }
  }

  for (const chat of chats) {
    const last = chat.lastMessage
    if (!last?.id) continue
    if (state.seen[chat.id] === last.id) continue
    state.seen[chat.id] = last.id
    dirty = true
    if (last.fromMe) continue

    const body = String(last.body || (last.hasMedia ? "[media]" : "")).replace(/\s+/g, " ").slice(0, 220)
    const isVip = vips.some((vip) => {
      if (vip.id && vip.id === chat.id) return true
      return normalize(vip.name) === normalize(chat.name) || normalize(chat.name).includes(normalize(vip.name))
    })
    appendContextEvent({
      source: "whatsapp",
      kind: "message",
      direction: "in",
      actor: chat.name,
      threadId: chat.id,
      text: body || "new message",
      refs: { chatId: chat.id, messageId: last.id, unread: chat.unreadCount },
    })
    if (isVip) {
      announce(`New WhatsApp message from ${chat.name}: ${body || "new message"}`, `vip_${last.id}`)
    }

    if (autoReply.enabled) {
      const isGroupBlocked = autoReply.ignoreGroups && chat.isGroup
      const whitelisted = autoReply.whitelist.some(
        (name) => normalize(name) === normalize(chat.name) || (name.includes("@") && chat.id === name),
      )
      const lastReply = Number(state.lastReplies[chat.id] || 0)
      const cooledDown = Date.now() - lastReply > autoReply.cooldownMinutes * 60_000
      if (!isGroupBlocked && !whitelisted && cooledDown) {
        try {
          await ct.sendText("", chat.id, autoReply.message)
          state.lastReplies[chat.id] = Date.now()
          dirty = true
        } catch (err) {
          console.warn(`[whatsapp] auto-reply failed for ${chat.name}:`, err instanceof Error ? err.message : err)
        }
      }
    }
  }

  // Birthday pings (once per day per contact).
  const meta = getContactMeta()
  const now = new Date()
  const todayKey = `${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
  const ymd = now.toISOString().slice(0, 10)
  for (const [name, md] of Object.entries(meta.birthdays)) {
    if (md !== todayKey) continue
    if (state.birthdaysFired[name] === ymd) continue
    state.birthdaysFired[name] = ymd
    dirty = true
    announce(`Today is ${name}'s birthday.`, `bday_${normalize(name)}_${ymd}`)
  }

  if (dirty) savePollerState(state)
}

let running = false

export async function processWhatsAppAutomation(announce: Announce): Promise<void> {
  if (running) return
  running = true
  try {
    await processJobs(announce)
    await pollChats(announce)
  } catch (err) {
    console.warn("[whatsapp] automation poll failed:", err instanceof Error ? err.message : err)
  } finally {
    running = false
  }
}
