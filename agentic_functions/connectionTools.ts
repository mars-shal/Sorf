import { Settings } from "../model/Database"
import { isSimilarContactName, normalizeContactName, phoneHint, withPhoneHint } from "../util/contactMatch"
import { findContactByAlias } from "../util/contactGraph"
import { getContactMeta } from "../util/whatsappStore"

type ChatSummary = {
  id: string
  name: string
  isGroup: boolean
  unreadCount: number
  timestamp: number
  archived?: boolean
  lastMessage?: { id: string; body: string; from: string; fromMe: boolean; type: string; timestamp: number; hasMedia: boolean }
}

type ContactRecord = {
  id?: string
  name?: string
  pushName?: string
  shortName?: string
  number?: string
  isMyContact?: boolean
  isBlocked?: boolean
}

export class ConnectionTools {
  private apiUrl: string
  private apiKey: string | null
  private defaultSessionId: string | null
  private listCache = new Map<string, { ts: number; value: any }>()
  private readyCache = new Map<string, { ts: number; value: any }>()

  private cached<T>(key: string, ttlMs = 45000): T | null {
    const entry = this.listCache.get(key)
    if (!entry) return null
    if (Date.now() - entry.ts > ttlMs) {
      this.listCache.delete(key)
      return null
    }
    return entry.value as T
  }

  private remember(key: string, value: any): any {
    this.listCache.set(key, { ts: Date.now(), value })
    return value
  }

  constructor(apiUrl = "http://localhost:2785/api", apiKey: string | null = null, defaultSessionId: string | null = null) {
    this.apiUrl = apiUrl.replace(/\/+$/, "")
    this.apiKey = apiKey ?? "dev-admin-key"
    this.defaultSessionId = defaultSessionId
  }

  static async create(apiUrl?: string): Promise<ConnectionTools> {
    const settings = await Settings.create()
    const configuredApiUrl = apiUrl ?? await settings.get("OPENWA_API_URL")
    const apiKey = await settings.get("OPENWA_API_KEY")
    const defaultSessionId = await settings.get("OPENWA_DEFAULT_SESSION_ID")
    return new ConnectionTools(configuredApiUrl, apiKey, defaultSessionId)
  }

  private sessionId(sessionId?: string): string {
    const id = sessionId?.trim() || this.defaultSessionId || ""
    if (!id) throw new Error("OpenWA session id missing. Set OPENWA_DEFAULT_SESSION_ID or pass a session id.")
    return id
  }

  private isSessionReady(session: any): boolean {
    if (!session || typeof session !== "object") return false
    const status = String(session.status ?? session.state ?? session.connectionState ?? session.phase ?? "").toLowerCase()
    if (!status) {
      return Boolean(session.started ?? session.ready ?? session.connected ?? session.online)
    }
    return ["started", "ready", "online", "connected", "authenticated", "running"].includes(status)
  }

  private normalizeContactRecords(payload: any): ContactRecord[] {
    if (Array.isArray(payload)) return payload
    if (Array.isArray(payload?.data)) return payload.data
    if (Array.isArray(payload?.contacts)) return payload.contacts
    return []
  }

  private normalizeText(value: string): string {
    return value.toLowerCase().replace(/[^a-z0-9]+/g, "")
  }

  private contactLabel(contact: ContactRecord): string {
    return contact.name?.trim()
      || contact.pushName?.trim()
      || contact.shortName?.trim()
      || contact.number?.trim()
      || contact.id?.trim()
      || "contact"
  }

  private buildChatId(value: string): string {
    const trimmed = value.trim()
    if (!trimmed) return ""
    if (/@[cg]\.us$/i.test(trimmed)) return trimmed
    const digits = trimmed.replace(/[^\d]/g, "")
    return digits ? `${digits}@c.us` : trimmed
  }

  async resolveChatId(sessionId: string, target: string): Promise<string> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    const query = target.trim()
    const looksDirect = /@[cg]\.us$/i.test(query) || /@lid$/i.test(query) || query.replace(/[^\d]/g, "").length >= 8

    if (!looksDirect && query) {
      // Saved aliases win outright.
      const graphTarget = findContactByAlias(query)?.whatsappChatId
      if (graphTarget) return graphTarget
      const aliasTarget = getContactMeta().aliases[query.toLowerCase()]
      if (aliasTarget) return aliasTarget

      // Exact live-chat name match (handles LID chats whose contact-book id differs).
      let exactChats: ChatSummary[] = []
      try {
        const chats = await this.getChats(id, { limit: 100, q: query, includeArchived: true })
        const normalized = normalizeContactName(query)
        exactChats = chats.filter((chat) => normalizeContactName(chat.name) === normalized)
      } catch {}
      if (exactChats.length === 1) return exactChats[0]!.id
      if (exactChats.length > 1) {
        const labels = exactChats.slice(0, 5).map((chat) => `${chat.name} (…${phoneHint(chat.id)})`).join(", ")
        throw new Error(`Chat name "${query}" matches multiple chats: ${labels}. Ask the user which one they mean, or use a phone number or alias.`)
      }
    }

    try {
      return await this.resolveRecipient(id, query)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      // Never auto-pick a merely similar chat name; surface the closest matches instead.
      if (query && !message.includes("ambiguous") && !message.includes("No exact match")) {
        try {
          const chats = await this.getChats(id, { limit: 100, q: query, includeArchived: true })
          const normalized = normalizeContactName(query)
          const similar = chats.filter((chat) => isSimilarContactName(normalized, normalizeContactName(chat.name)))
          if (similar.length > 0) {
            const labels = similar.slice(0, 5).map((chat) => `${chat.name} (…${phoneHint(chat.id)})`).join(", ")
            throw new Error(`No exact match for "${query}". Similar chats: ${labels}. Confirm with the user before sending.`)
          }
        } catch (inner) {
          if (inner instanceof Error && inner.message.includes("No exact match")) throw inner
        }
      }
      throw err
    }
  }

  private async resolveRecipient(sessionId: string, recipient: string): Promise<string> {
    const rawRecipient = recipient.trim()
    if (!rawRecipient) throw new Error("Recipient is required")

    const directChatId = rawRecipient.match(/\b(\d+@(?:c|g)\.us|\d+@lid)\b/i)?.[1]
    if (directChatId) return directChatId

    const digits = rawRecipient.replace(/[^\d]/g, "")
    if (/^\+?\d[\d\s-]{6,}\d$/.test(rawRecipient) || digits.length >= 8) {
      return this.buildChatId(rawRecipient)
    }

    const contactsPayload = await this.getContacts(sessionId)
    const contacts = this.normalizeContactRecords(contactsPayload)
    if (contacts.length === 0) {
      throw new Error(`No contacts were returned for session ${sessionId}`)
    }

    const target = normalizeContactName(rawRecipient)
    const scored = contacts
      .map((contact) => {
        const candidates = [
          contact.id,
          contact.name,
          contact.pushName,
          contact.shortName,
          contact.number,
        ].filter((value): value is string => Boolean(value))
        const exact = candidates.some((value) => normalizeContactName(value) === target)
        const partial = !exact && candidates.some((value) => {
          const normalized = normalizeContactName(value)
          return normalized.length >= 3 && target.length >= 3 && (normalized.includes(target) || target.includes(normalized))
        })
        const fuzzy = !exact && !partial && [contact.name, contact.pushName, contact.shortName]
          .filter(Boolean)
          .some((value) => isSimilarContactName(target, normalizeContactName(String(value))))
        return {
          contact,
          score: exact ? 2 : (partial || fuzzy) ? 1 : 0,
        }
      })
      .filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score)
    const exactMatches = scored.filter((entry) => entry.score === 2)
    const preferred = exactMatches.length > 0 ? exactMatches : scored
    const describe = (entry: (typeof scored)[number]) =>
      withPhoneHint(this.contactLabel(entry.contact), phoneHint(entry.contact.id || "", entry.contact.number))

    if (preferred.length === 1) {
      const chosen = preferred[0]!
      if (chosen.score !== 2) {
        throw new Error(`No exact contact match for "${rawRecipient}". Closest: ${describe(chosen)}. Ask the user to confirm or use a phone number/alias.`)
      }
      const match = chosen.contact
      if (match.id && /@lid$/i.test(match.id) && match.number) {
        return this.buildChatId(match.number)
      }
      return match.id || this.buildChatId(match.number || "")
    }

    if (preferred.length > 1) {
      const candidateLabels = preferred.slice(0, 5).map(describe).join(", ")
      throw new Error(`Contact "${rawRecipient}" is ambiguous. Matches: ${candidateLabels}. Ask the user which one they mean.`)
    }

    throw new Error(`Contact "${rawRecipient}" not found`)
  }

  async ensureSessionReady(sessionId?: string, attempts = 10, delayMs = 1000): Promise<any> {
    const id = this.sessionId(sessionId)
    const cached = this.readyCache.get(id)
    if (cached && this.isSessionReady(cached.value) && Date.now() - cached.ts < 30000) {
      return cached.value
    }

    let lastError: unknown = null
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const session = await this.getSession(id)
        if (this.isSessionReady(session)) {
          this.readyCache.set(id, { ts: Date.now(), value: session })
          return session
        }
      } catch (err) {
        lastError = err
      }

      try {
        await this.startSession(id)
      } catch (err) {
        lastError = err
      }

      try {
        const session = await this.getSession(id)
        if (this.isSessionReady(session)) {
          this.readyCache.set(id, { ts: Date.now(), value: session })
          return session
        }
      } catch (err) {
        lastError = err
      }

      if (attempt < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, delayMs))
      }
    }

    if (lastError instanceof Error) throw lastError
    throw new Error(`OpenWA session ${id} did not become ready`)
  }

  private async request<T>(
    path: string,
    options: RequestInit = {}
  ): Promise<T> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(options.headers as Record<string, string>),
    }
    if (this.apiKey) {
      headers["X-API-Key"] = this.apiKey
    }
    const timeoutMs = Number(process.env.OPENWA_REQUEST_TIMEOUT_MS ?? 25000)
    let res: Response | undefined
    const maxAttempts = 4
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        res = await fetch(`${this.apiUrl}${path}`, {
          ...options,
          headers,
          signal: options.signal ?? AbortSignal.timeout(timeoutMs),
        })
      } catch (err) {
        const name = (err as any)?.name
        if (name === "TimeoutError" || name === "AbortError") {
          throw new Error(`OpenWA request timed out after ${timeoutMs}ms (${path.split("?")[0]})`)
        }
        throw err
      }
      // OpenWA's throttler allows ~10 requests/second; retry with backoff so
      // short bursts (searches, digests) don't fail mid-way.
      if (res.status === 429 && attempt < maxAttempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)))
        continue
      }
      break
    }
    if (!res) throw new Error(`OpenWA request failed (${path.split("?")[0]})`)
    if (!res.ok) {
      const text = await res.text()
      throw new Error(`OpenWA ${res.status}: ${text}`)
    }
    const text = await res.text()
    return (text ? JSON.parse(text) : null) as T
  }

  async createSession(name: string): Promise<any> {
    return this.request("/sessions", {
      method: "POST",
      body: JSON.stringify({ name }),
    })
  }

  async listSessions(): Promise<any> {
    return this.request("/sessions")
  }

  async getSession(id: string): Promise<any> {
    return this.request(`/sessions/${this.sessionId(id)}`)
  }

  async startSession(id: string): Promise<any> {
    const sessionId = this.sessionId(id)
    try {
      const result = await this.request(`/sessions/${sessionId}/start`, { method: "POST" })
      this.readyCache.delete(sessionId)
      return result
    } catch (err) {
      // OpenWA answers 400 "Session is already started" once a session is up.
      // That is a successful state, not an error.
      const message = err instanceof Error ? err.message : String(err)
      if (/already started|already running|already connected/i.test(message)) {
        return { status: "started" }
      }
      throw err
    }
  }

  async stopSession(id: string): Promise<any> {
    const sessionId = this.sessionId(id)
    this.readyCache.delete(sessionId)
    return this.request(`/sessions/${sessionId}/stop`, { method: "POST" })
  }

  async deleteSession(id: string): Promise<any> {
    const sessionId = this.sessionId(id)
    this.readyCache.delete(sessionId)
    return this.request(`/sessions/${sessionId}`, { method: "DELETE" })
  }

  async getChats(
    sessionId: string,
    options: { limit?: number; unread?: boolean; q?: string; includeArchived?: boolean } = {},
  ): Promise<ChatSummary[]> {
    const id = this.sessionId(sessionId)
    const cacheKey = `chats:${id}:${JSON.stringify(options)}`
    const cached = this.cached<ChatSummary[]>(cacheKey, 15000)
    if (cached) return cached
    await this.ensureSessionReady(id)
    const params = new URLSearchParams()
    if (options.limit) params.set("limit", String(options.limit))
    if (options.unread) params.set("unread", "1")
    if (options.q) params.set("q", options.q)
    if (options.includeArchived) params.set("includeArchived", "1")
    const query = params.toString()
    const result = await this.request<ChatSummary[] | { data?: ChatSummary[] }>(
      `/sessions/${id}/chats${query ? `?${query}` : ""}`,
    )
    return this.remember(cacheKey, Array.isArray(result) ? result : result?.data ?? [])
  }

  async getChatMessages(sessionId: string, chatId: string, limit = 50): Promise<any[]> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    const target = await this.resolveRecipient(id, chatId)
    const result = await this.request<any>(
      `/sessions/${id}/chats/${encodeURIComponent(target)}/messages?limit=${limit}`,
    )
    return Array.isArray(result) ? result : result?.messages ?? []
  }

  async getMessageMedia(sessionId: string, chatId: string, messageId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/media`)
  }

  async markChatRead(sessionId: string, chatId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    const target = await this.resolveRecipient(id, chatId)
    return this.request(`/sessions/${id}/chats/${encodeURIComponent(target)}/read`, { method: "POST" })
  }

  async getQRCode(id: string): Promise<any> {
    const sessionId = this.sessionId(id)
    return this.request(`/sessions/${sessionId}/qr`)
  }

  async sendText(sessionId: string, to: string, text: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    const message = text.trim()
    if (!message) {
      throw new Error(`Message text is required to send to ${to.trim() || "the selected contact"}`)
    }
    const chatId = await this.resolveRecipient(id, to)
    return this.request(`/sessions/${id}/messages/send-text`, {
      method: "POST",
      body: JSON.stringify({ chatId, text: message }),
    })
  }

  async sendImage(sessionId: string, to: string, imageUrl: string, caption?: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    const chatId = await this.resolveRecipient(id, to)
    return this.request(`/sessions/${id}/messages/send-image`, {
      method: "POST",
      body: JSON.stringify({ chatId, url: imageUrl, caption }),
    })
  }

  async sendDocument(sessionId: string, to: string, documentUrl: string, filename: string, caption?: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    const chatId = await this.resolveRecipient(id, to)
    return this.request(`/sessions/${id}/messages/send-document`, {
      method: "POST",
      body: JSON.stringify({ chatId, url: documentUrl, filename, caption }),
    })
  }

  async sendAudio(
    sessionId: string,
    to: string,
    audioUrlOrBase64: string,
    options: { base64?: boolean; mimetype?: string; filename?: string } = {},
  ): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    const chatId = await this.resolveRecipient(id, to)
    const body = options.base64
      ? { chatId, base64: audioUrlOrBase64, mimetype: options.mimetype ?? "audio/ogg; codecs=opus", filename: options.filename ?? "voice-note.ogg" }
      : { chatId, url: audioUrlOrBase64 }
    return this.request(`/sessions/${id}/messages/send-audio`, {
      method: "POST",
      body: JSON.stringify(body),
    })
  }

  async forwardMessage(sessionId: string, fromChatId: string, toChatId: string, messageId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    const to = await this.resolveRecipient(id, toChatId)
    return this.request(`/sessions/${id}/messages/forward`, {
      method: "POST",
      body: JSON.stringify({ fromChatId, toChatId: to, messageId: messageId.trim() }),
    })
  }

  async blockContact(sessionId: string, contactId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/contacts/${encodeURIComponent(contactId)}/block`, { method: "POST" })
  }

  async unblockContact(sessionId: string, contactId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/contacts/${encodeURIComponent(contactId)}/block`, { method: "DELETE" })
  }

  async getProfilePicture(sessionId: string, contactId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/contacts/${encodeURIComponent(contactId)}/profile-picture`)
  }

  // --- Groups ---
  async getGroupInfo(sessionId: string, groupId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/groups/${encodeURIComponent(groupId)}`)
  }

  async createGroup(sessionId: string, name: string, participants: string[]): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/groups`, { method: "POST", body: JSON.stringify({ name, participants }) })
  }

  async groupParticipants(sessionId: string, groupId: string, action: "add" | "remove" | "promote" | "demote", participants: string[]): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    const base = `/sessions/${id}/groups/${encodeURIComponent(groupId)}`
    if (action === "add") return this.request(`${base}/participants`, { method: "POST", body: JSON.stringify({ participants }) })
    if (action === "remove") return this.request(`${base}/participants`, { method: "DELETE", body: JSON.stringify({ participants }) })
    return this.request(`${base}/participants/${action}`, { method: "POST", body: JSON.stringify({ participants }) })
  }

  async groupLeave(sessionId: string, groupId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/groups/${encodeURIComponent(groupId)}/leave`, { method: "POST" })
  }

  async setGroupSubject(sessionId: string, groupId: string, subject: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/groups/${encodeURIComponent(groupId)}/subject`, { method: "PUT", body: JSON.stringify({ subject }) })
  }

  async getGroupInviteCode(sessionId: string, groupId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/groups/${encodeURIComponent(groupId)}/invite-code`)
  }

  async revokeGroupInviteCode(sessionId: string, groupId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/groups/${encodeURIComponent(groupId)}/invite-code/revoke`, { method: "POST" })
  }

  // --- Labels ---
  async getLabels(sessionId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/labels`)
  }

  async getChatLabels(sessionId: string, chatId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/labels/chat/${encodeURIComponent(chatId)}`)
  }

  async addLabelToChat(sessionId: string, chatId: string, labelId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/labels/chat/${encodeURIComponent(chatId)}`, { method: "POST", body: JSON.stringify({ labelId }) })
  }

  async removeLabelFromChat(sessionId: string, chatId: string, labelId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/labels/chat/${encodeURIComponent(chatId)}/${encodeURIComponent(labelId)}`, { method: "DELETE" })
  }

  // --- Channels ---
  async getChannels(sessionId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/channels`)
  }

  async getChannelMessages(sessionId: string, channelId: string, limit = 20): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/channels/${encodeURIComponent(channelId)}/messages?limit=${limit}`)
  }

  async subscribeChannel(sessionId: string, inviteCode: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/channels/subscribe`, { method: "POST", body: JSON.stringify({ inviteCode }) })
  }

  async unsubscribeChannel(sessionId: string, channelId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/channels/${encodeURIComponent(channelId)}`, { method: "DELETE" })
  }

  async sendLocation(sessionId: string, to: string, lat: number, lng: number, name?: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    const chatId = await this.resolveRecipient(id, to)
    return this.request(`/sessions/${id}/messages/send-location`, {
      method: "POST",
      body: JSON.stringify({ chatId, latitude: lat, longitude: lng, description: name }),
    })
  }

  async sendReaction(sessionId: string, to: string, messageId: string, emoji: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    const chatId = await this.resolveRecipient(id, to)
    return this.request(`/sessions/${id}/messages/react`, {
      method: "POST",
      body: JSON.stringify({ chatId, messageId, emoji }),
    })
  }

  async replyToMessage(sessionId: string, to: string, text: string, messageId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    const chatId = await this.resolveRecipient(id, to)
    const replyTo = messageId.trim()
    if (!replyTo) {
      throw new Error("Reply message id is required. Ask for recent messages first or pass the quoted message id.")
    }
    return this.request(`/sessions/${id}/messages/reply`, {
      method: "POST",
      body: JSON.stringify({ chatId, text, quotedMessageId: replyTo }),
    })
  }

  async getMessages(sessionId: string, chatId: string, limit = 50, offset = 0): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    const target = chatId.trim()
    if (!target) {
      const settings = await Settings.create()
      const defaultChatId = String(await settings.get("OPENWA_DEFAULT_CHAT_ID") ?? "").trim()
      if (!defaultChatId) {
        return []
      }
      return this.request(`/sessions/${id}/messages?chatId=${encodeURIComponent(defaultChatId)}&limit=${limit}&offset=${offset}`)
    }
    const resolvedChatId = await this.resolveRecipient(id, target)
    return this.request(`/sessions/${id}/messages?chatId=${encodeURIComponent(resolvedChatId)}&limit=${limit}&offset=${offset}`)
  }

  async checkNumber(sessionId: string, number: string): Promise<any> {
    const id = this.sessionId(sessionId)
    await this.ensureSessionReady(id)
    return this.request(`/sessions/${id}/contacts/check/${encodeURIComponent(number)}`)
  }

  async getContacts(sessionId: string, options: { saved?: boolean; q?: string } = {}): Promise<any> {
    const id = this.sessionId(sessionId)
    const params = new URLSearchParams()
    if (options.saved) params.set("saved", "1")
    if (options.q) params.set("q", options.q)
    const query = params.toString()
    // Contacts payload is large and slow to build; cache briefly so recipient
    // resolution doesn't refetch it on every message.
    const cacheKey = `contacts:${id}:${query}`
    const cached = this.cached<any>(cacheKey)
    if (cached) return cached
    await this.ensureSessionReady(id)
    return this.remember(cacheKey, await this.request(`/sessions/${id}/contacts${query ? `?${query}` : ""}`))
  }

  async getGroups(sessionId: string): Promise<any> {
    const id = this.sessionId(sessionId)
    const cacheKey = `groups:${id}`
    const cached = this.cached<any>(cacheKey)
    if (cached) return cached
    await this.ensureSessionReady(id)
    return this.remember(cacheKey, await this.request(`/sessions/${id}/groups`))
  }

  async getStatusOverview(sessionId: string): Promise<any> {
    const id = sessionId?.trim() || this.defaultSessionId || ""
    if (id) {
      return this.request(`/stats/sessions/${encodeURIComponent(id)}`)
    }
    return this.request("/stats/overview")
  }
}
