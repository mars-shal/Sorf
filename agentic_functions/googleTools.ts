// Read-only Google tools: Gmail, Calendar, Drive. Requires one-time setup:
// database/client_secret.json + `bun run util/googleAuth.ts`.
import { mkdir, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { google } from "googleapis"
import { getGoogleAuthClient, googleConfigured } from "../util/googleAuth"

export const GOOGLE_TOOLS = new Set([
  "gmailSearch",
  "gmailRead",
  "gmailUnreadDigest",
  "calendarToday",
  "calendarList",
  "driveSearch",
  "driveRead",
])

const SETUP_HINT = "Google isn't connected yet. Save your OAuth desktop client JSON as database/client_secret.json, then run `bun run util/googleAuth.ts` once."

function decodeBase64Url(data: string): string {
  try {
    return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")
  } catch {
    return ""
  }
}

function headerValue(headers: any[] | undefined, name: string): string {
  const hit = (headers ?? []).find((h: any) => String(h?.name ?? "").toLowerCase() === name.toLowerCase())
  return String(hit?.value ?? "")
}

function extractGmailBody(payload: any): string {
  if (!payload) return ""
  const chunks: string[] = []
  const walk = (part: any) => {
    if (!part) return
    const mime = String(part.mimeType ?? "")
    if (part.body?.data && (mime === "text/plain" || mime === "text/html" || !mime)) {
      const text = decodeBase64Url(String(part.body.data))
      if (mime === "text/html") {
        chunks.push(text.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())
      } else {
        chunks.push(text)
      }
    }
    for (const child of part.parts ?? []) walk(child)
  }
  walk(payload)
  return chunks.join("\n\n").trim()
}

function fmtEventTime(value: any): string {
  const raw = value?.dateTime ?? value?.date
  if (!raw) return "all day"
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return String(raw)
  return value?.dateTime ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "all day"
}

async function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
  return await fn()
}

export async function executeGoogleTool(toolName: string, args: string): Promise<string> {
  const state = googleConfigured()
  if (!state.client || !state.token) return `ERROR: ${SETUP_HINT}`

  try {
    return await runSerialized(async () => {
      const auth = await getGoogleAuthClient()
      const gmail = google.gmail({ version: "v1", auth })
      const calendar = google.calendar({ version: "v3", auth })
      const drive = google.drive({ version: "v3", auth })

      if (toolName === "gmailSearch") {
        const query = args.trim()
        if (!query) return "What should I search in Gmail for?"
        const list = await gmail.users.messages.list({ userId: "me", q: query, maxResults: 10 })
        const ids = list.data.messages ?? []
        if (ids.length === 0) return `No emails found for "${query}".`
        const lines: string[] = []
        for (const item of ids.slice(0, 10)) {
          const msg = await gmail.users.messages.get({
            userId: "me", id: String(item.id), format: "metadata",
            metadataHeaders: ["From", "Subject", "Date"],
          })
          const h = msg.data.payload?.headers
          lines.push(`${lines.length + 1}. [${String(item.id)}] ${fmtDate(h ? headerValue(h, "Date") : "")} — ${headerValue(h, "From")}: ${headerValue(h, "Subject") || "(no subject)"}`)
        }
        return `Gmail results for "${query}":\n${lines.join("\n")}`
      }

      if (toolName === "gmailRead") {
        const id = args.trim()
        if (!id) return "Which email id should I read?"
        const msg = await gmail.users.messages.get({ userId: "me", id, format: "full" })
        const h = msg.data.payload?.headers
        const body = extractGmailBody(msg.data.payload)
        return [
          `Subject: ${headerValue(h, "Subject")}`,
          `From: ${headerValue(h, "From")}`,
          `Date: ${fmtDate(headerValue(h, "Date"))}`,
          "",
          body.slice(0, 5000) || "(no readable body)",
        ].join("\n")
      }

      if (toolName === "gmailUnreadDigest") {
        const list = await gmail.users.messages.list({ userId: "me", q: "is:unread newer_than:3d", maxResults: 15 })
        const ids = list.data.messages ?? []
        if (ids.length === 0) return "No unread Gmail messages in the last 3 days."
        const lines: string[] = []
        for (const item of ids.slice(0, 15)) {
          const msg = await gmail.users.messages.get({
            userId: "me", id: String(item.id), format: "metadata",
            metadataHeaders: ["From", "Subject", "Date"],
          })
          const h = msg.data.payload?.headers
          lines.push(`${lines.length + 1}. ${headerValue(h, "From")} — ${headerValue(h, "Subject") || "(no subject)"} (${fmtDate(headerValue(h, "Date"))}) [id ${item.id}]`)
        }
        return `Unread Gmail (last 3 days):\n${lines.join("\n")}`
      }

      if (toolName === "calendarToday" || toolName === "calendarList") {
        const now = new Date()
        let start = new Date(now.getFullYear(), now.getMonth(), now.getDate())
        let end: Date
        if (toolName === "calendarToday") {
          end = new Date(start.getTime() + 86_400_000)
        } else {
          const parts = args.split("|").map((p) => p.trim())
          const days = Math.max(1, Math.min(Number(parts[0]) || 7, 60))
          const max = Math.max(1, Math.min(Number(parts[1]) || 30, 100))
          end = new Date(start.getTime() + days * 86_400_000)
        }
        const res = await calendar.events.list({
          calendarId: "primary", timeMin: start.toISOString(), timeMax: end.toISOString(),
          singleEvents: true, orderBy: "startTime", maxResults: 50,
        })
        const events = res.data.items ?? []
        if (events.length === 0) return toolName === "calendarToday" ? "Nothing on your Google Calendar today." : "No upcoming Google Calendar events in that window."
        const lines = events.slice(0, 40).map((ev: any, i: number) => {
          const start = fmtEventTime(ev.start)
          const end = fmtEventTime(ev.end)
          const when = ev.start?.date ? "all day" : `${start}–${end}`
          const datePrefix = toolName === "calendarList" ? `${new Date(ev.start?.dateTime ?? ev.start?.date).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} ` : ""
          return `${i + 1}. ${datePrefix}${when}: ${ev.summary || "(no title)"}${ev.location ? ` @ ${ev.location}` : ""}`
        })
        return `${toolName === "calendarToday" ? "Today's calendar" : "Upcoming calendar"}:\n${lines.join("\n")}`
      }

      if (toolName === "driveSearch") {
        const query = args.trim()
        if (!query) return "What should I search Google Drive for?"
        const escaped = query.replace(/'/g, "\\'")
        const res = await drive.files.list({
          q: `name contains '${escaped}' and trashed = false`,
          fields: "files(id,name,mimeType,modifiedTime,size,webViewLink)",
          pageSize: 10,
        })
        const files = res.data.files ?? []
        if (files.length === 0) return `No Drive files found matching "${query}".`
        return `Drive files matching "${query}":\n${files.map((f: any, i: number) => `${i + 1}. [${f.id}] ${f.name} (${f.mimeType ?? "file"}${f.modifiedTime ? `, ${String(f.modifiedTime).slice(0, 10)}` : ""})`).join("\n")}`
      }

      if (toolName === "driveRead") {
        const fileId = args.trim()
        if (!fileId) return "Which Drive file id should I read?"
        const meta = await drive.files.get({ fileId, fields: "id,name,mimeType" })
        const mime = String(meta.data.mimeType ?? "")
        if (mime.startsWith("application/vnd.google-apps.")) {
          const exported = await drive.files.export({ fileId, mimeType: "text/plain" }, { responseType: "text" })
          const text = String(exported.data ?? "").trim()
          return `Drive file "${meta.data.name}":\n${text.slice(0, 6000) || "(empty)"}`
        }
        const dir = join(process.cwd(), "tmp", "downloads")
        await mkdir(dir, { recursive: true })
        const binary = await drive.files.get({ fileId, alt: "media" }, { responseType: "arraybuffer" })
        const safeName = String(meta.data.name ?? fileId).replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80)
        const path = join(dir, `${Date.now()}-${safeName}`)
        await writeFile(path, Buffer.from(binary.data as ArrayBuffer))
        return `Downloaded Drive file "${meta.data.name}" to ${path} (${mime || "binary"}). Summarize it with summarizeDocuments if you want the contents.`
      }

      return `ERROR: Unknown Google tool ${toolName}`
    })
  } catch (err) {
    return `ERROR: Google request failed: ${err instanceof Error ? err.message : String(err)}`
  }
}

function fmtDate(value: string): string {
  if (!value) return ""
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
}
