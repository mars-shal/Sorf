// Instagram read-only tools backed by the local instagrapi Python worker.
import { existsSync } from "node:fs"
import { join } from "node:path"
import { spawn, type Subprocess } from "bun"
import { existsSync as fsExists, readFileSync, writeFileSync } from "node:fs"
import { appendContextEvent } from "../util/contextStore"
import { listVips } from "../util/whatsappStore"

export const INSTAGRAM_TOOLS = new Set([
  "igProfile",
  "igSearch",
  "igUserPosts",
  "igFeed",
  "igStories",
  "igDownloadMedia",
  "igDirectThreads",
  "igDirectRead",
  "igNotifications",
])

type Pending = { resolve: (value: any) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }

let worker: Subprocess | null = null
let reader: any = null
let buffer = ""
const pending = new Map<string, Pending>()
let queue: Promise<any> = Promise.resolve()
let seq = 0
let starting: Promise<void> | null = null
let lastLog: string[] = []

function pythonPath(): string {
  const venv = join(process.cwd(), "tools", "instagram", ".venv", "bin", "python")
  return existsSync(venv) ? venv : "python3"
}

function scriptPath(): string {
  return join(process.cwd(), "tools", "instagram", "instagrapi_server.py")
}

async function readLoop(): Promise<void> {
  if (!reader) return
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += new TextDecoder().decode(value, { stream: true })
      let newline = buffer.indexOf("\n")
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf("\n")
        if (!line) continue
        let msg: any
        try {
          msg = JSON.parse(line)
        } catch {
          continue
        }
        if (msg.type === "ready") continue
        const id = String(msg.id ?? "")
        const waiter = pending.get(id)
        if (!waiter) continue
        pending.delete(id)
        clearTimeout(waiter.timer)
        if (msg.type === "result" && msg.ok !== false) waiter.resolve(msg.data)
        else waiter.reject(new Error(String(msg.error ?? "Instagram worker error")))
      }
    }
  } catch (err) {
    lastLog.push(String(err))
  }
}

async function startWorker(): Promise<void> {
  if (worker && reader) return
  if (starting) return starting
  starting = (async () => {
    worker = spawn([pythonPath(), "-u", scriptPath()], {
      cwd: process.cwd(),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    })
    reader = (worker.stdout as ReadableStream<Uint8Array>).getReader()
    void readLoop()
    // Drain stderr so the process never blocks on logging.
    ;(async () => {
      try {
        const dec = new TextDecoder()
        const errReader = (worker!.stderr as ReadableStream<Uint8Array>).getReader()
        while (true) {
          const { done, value } = await errReader.read()
          if (done) break
          const text = dec.decode(value, { stream: true }).trim()
          if (text) {
            lastLog.push(text)
            if (lastLog.length > 50) lastLog.shift()
          }
        }
      } catch {}
    })()
  })()
  try {
    await starting
  } finally {
    starting = null
  }
}

async function callWorker(action: string, params: Record<string, any>, timeoutMs = 60000): Promise<any> {
  await startWorker()
  if (!worker?.stdin) throw new Error("Instagram worker stdin unavailable")
  const id = `ig_${Date.now()}_${++seq}`
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`Instagram request timed out (${action})`))
    }, timeoutMs)
    pending.set(id, { resolve, reject, timer })
    const stdin = worker!.stdin as any
    const payload = new TextEncoder().encode(JSON.stringify({ id, action, params }) + "\n")
    try {
      if (typeof stdin.write === "function") stdin.write(payload)
      else stdin.getWriter().then((w: any) => { w.write(payload); w.releaseLock() })
    } catch (err) {
      clearTimeout(timer)
      pending.delete(id)
      reject(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn)
  queue = next.catch(() => {})
  return next
}

function fmtDate(value: any): string {
  const ts = Number(value)
  if (!Number.isFinite(ts) || ts <= 0) return ""
  const ms = ts < 1e12 ? ts * 1000 : ts
  return new Date(ms).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
}

function formatMediaList(posts: any[], header: string): string {
  if (!Array.isArray(posts) || posts.length === 0) return `${header}: no posts found.`
  const lines = posts.map((post, index) => {
    const caption = String(post.caption || "").replace(/\s+/g, " ").slice(0, 120)
    const stats = [post.like_count != null ? `${post.like_count} likes` : "", post.comment_count != null ? `${post.comment_count} comments` : ""].filter(Boolean).join(", ")
    const when = fmtDate(post.taken_at)
    return `${index + 1}. ${post.url || post.code || post.pk}${when ? ` (${when})` : ""}: ${caption || "[no caption]"}${stats ? ` [${stats}]` : ""}`
  })
  return `${header}:\n${lines.join("\n")}`
}

function asText(value: any): string {
  if (value == null) return ""
  if (typeof value === "string") return value.trim()
  return JSON.stringify(value).slice(0, 4000)
}

export async function executeInstagramTool(toolName: string, args: string): Promise<string> {
  const parts = args.split("|").map((part) => part.trim())
  try {
    switch (toolName) {
      case "igProfile": {
        const username = parts[0] ?? ""
        const data = await runSerialized(() => callWorker("profile", { username }))
        if (!data) return "No Instagram profile found."
        const stats = [
          data.follower_count != null ? `${data.follower_count} followers` : "",
          data.following_count != null ? `${data.following_count} following` : "",
          data.media_count != null ? `${data.media_count} posts` : "",
        ].filter(Boolean).join(", ")
        return `Instagram @${data.username}${data.full_name ? ` (${data.full_name})` : ""}${data.is_private ? " [private]" : ""}${data.is_verified ? " [verified]" : ""}. ${stats}.${data.biography ? ` Bio: ${data.biography}` : ""}`
      }
      case "igSearch": {
        const query = parts[0] ?? ""
        const kind = parts[1] || "users"
        const limit = Number(parts[2]) || 10
        if (!query) return "What should I search on Instagram?"
        const data = await runSerialized(() => callWorker("search", { query, kind, limit }))
        const results = Array.isArray(data?.results) ? data.results : []
        if (results.length === 0) return `No Instagram ${kind} found for "${query}".`
        if (kind === "users" || kind === "accounts") {
          return `Instagram accounts matching "${query}":\n${results.map((u: any, i: number) => `${i + 1}. @${u.username}${u.full_name ? ` (${u.full_name})` : ""}${u.is_private ? " [private]" : ""}`).join("\n")}`
        }
        if (kind === "hashtags" || kind === "tags") {
          return `Instagram hashtags matching "${query}":\n${results.map((t: any, i: number) => `${i + 1}. #${t.name}${t.media_count != null ? ` (${t.media_count} posts)` : ""}`).join("\n")}`
        }
        return formatMediaList(results, `Instagram posts matching "${query}"`)
      }
      case "igUserPosts": {
        const username = parts[0] ?? ""
        const amount = Number(parts[1]) || 12
        if (!username) return "Which Instagram account should I check?"
        const data = await runSerialized(() => callWorker("user_posts", { username, amount }))
        return formatMediaList(data?.posts, `Latest Instagram posts from @${data?.username || username}`)
      }
      case "igFeed": {
        const amount = Number(parts[0]) || 12
        const data = await runSerialized(() => callWorker("feed", { amount }))
        return formatMediaList(data?.posts, "Your Instagram feed")
      }
      case "igStories": {
        const username = parts[0] ?? ""
        if (!username) return "Whose Instagram stories should I check?"
        const data = await runSerialized(() => callWorker("stories", { username }))
        const stories = Array.isArray(data?.stories) ? data.stories : []
        if (stories.length === 0) return `No active Instagram stories for @${username}.`
        return `Active Instagram stories for @${username}:\n${stories.map((s: any, i: number) => `${i + 1}. ${s.product_type || s.media_type}${s.taken_at ? ` (${fmtDate(s.taken_at)})` : ""}${s.caption ? `: ${s.caption}` : ""}`).join("\n")}`
      }
      case "igDownloadMedia": {
        const target = parts[0] ?? ""
        if (!target) return "Give me the Instagram post/reel URL to download."
        const params = target.startsWith("http") ? { url: target } : { media_pk: target }
        const data = await runSerialized(() => callWorker("download_media", params, 120000))
        return `Downloaded Instagram media to ${data.path}${data.caption ? ` — caption: ${String(data.caption).slice(0, 200)}` : ""}`
      }
      case "igDirectThreads": {
        const amount = Number(parts[0]) || 15
        const data = await runSerialized(() => callWorker("direct_threads", { amount }))
        const threads = Array.isArray(data?.threads) ? data.threads : []
        if (threads.length === 0) return "No Instagram direct threads found."
        return `Instagram direct threads:\n${threads.map((t: any, i: number) => {
          const who = (t.users || []).length ? (t.users || []).join(", ") : t.title || "unknown"
          const last = t.last_message?.text ? `: ${t.last_message.text}` : ""
          const unread = t.unread_count ? ` (${t.unread_count} unread)` : ""
          return `${i + 1}. [id ${t.id}] ${who}${unread}${last}`
        }).join("\n")}`
      }
      case "igDirectRead": {
        const threadId = parts[0] ?? ""
        const amount = Number(parts[1]) || 20
        if (!threadId) return "Which Instagram thread should I read? Give me the thread id from the thread list."
        const data = await runSerialized(() => callWorker("direct_read", { thread_id: threadId, amount }))
        const messages = Array.isArray(data?.messages) ? data.messages : []
        if (messages.length === 0) return "No messages in that Instagram thread."
        return `Instagram thread ${threadId}:\n${messages.map((m: any, i: number) => `${i + 1}. user ${m.user_id}${m.timestamp ? ` (${fmtDate(m.timestamp)})` : ""}: ${m.text || `[${m.item_type}]`}`).join("\n")}`
      }
      case "igNotifications": {
        const data = await runSerialized(() => callWorker("notifications", {}))
        return `Instagram notifications: ${asText(data)}`
      }
      default:
        return `ERROR: Unknown Instagram tool ${toolName}`
    }
  } catch (err) {
    return `ERROR: ${err instanceof Error ? err.message : String(err)}`
  }
}

export async function instagramHealth(): Promise<{ ready: boolean; configured: boolean; error?: string }> {
  try {
    const data = await runSerialized(() => callWorker("health", {}, 15000))
    return { ready: true, configured: Boolean(data?.configured) }
  } catch (err) {
    return { ready: false, configured: false, error: err instanceof Error ? err.message : String(err) }
  }
}


const IG_STATE_PATH = join(process.cwd(), "database", "instagram-state.json")
const SESSION_PATH = join(process.cwd(), "database", "instagram-session.json")

type IgState = { initialized: boolean; seen: Record<string, string> }

function loadIgState(): IgState {
  try {
    if (!fsExists(IG_STATE_PATH)) return { initialized: false, seen: {} }
    const parsed = JSON.parse(readFileSync(IG_STATE_PATH, "utf8"))
    return { initialized: Boolean(parsed?.initialized), seen: parsed?.seen && typeof parsed.seen === "object" ? parsed.seen : {} }
  } catch {
    return { initialized: false, seen: {} }
  }
}

function saveIgState(state: IgState): void {
  try {
    writeFileSync(IG_STATE_PATH, JSON.stringify(state, null, 2))
  } catch {}
}

export async function pollInstagramInbox(announce: (text: string, id: string) => void): Promise<void> {
  if (!process.env.IG_USERNAME || !process.env.IG_PASSWORD) return
  // Only poll once a session has been established (setup/login succeeded);
  // otherwise every poll retries login and spams failure logs.
  if (!fsExists(SESSION_PATH)) return
  let data: any
  try {
    data = await runSerialized(() => callWorker("direct_threads", { amount: 10 }, 45000))
  } catch (err) {
    console.warn("[instagram] poll failed:", err instanceof Error ? err.message : err)
    return
  }
  const threads = Array.isArray(data?.threads) ? data.threads : []
  const state = loadIgState()
  if (!state.initialized) {
    for (const thread of threads) {
      if (thread?.id && thread?.last_message?.id) state.seen[String(thread.id)] = String(thread.last_message.id)
    }
    state.initialized = true
    saveIgState(state)
    return
  }
  const vips = listVips()
  let changed = false
  for (const thread of threads) {
    const threadId = String(thread?.id ?? "")
    const last = thread?.last_message
    if (!threadId || !last?.id) continue
    if (state.seen[threadId] === String(last.id)) continue
    state.seen[threadId] = String(last.id)
    changed = true
    const actor = (thread.users ?? []).join(", ") || thread.title || "Instagram"
    const text = String(last.text || `[${last.item_type || "media"}]`).slice(0, 300)
    appendContextEvent({
      source: "instagram",
      kind: "message",
      direction: "in",
      actor,
      threadId,
      text,
      refs: { threadId, messageId: last.id, users: thread.users },
    })
    const isVip = vips.some((vip) => {
      const name = vip.name.toLowerCase()
      return actor.toLowerCase().includes(name) || name.includes(actor.toLowerCase())
    })
    if (isVip) announce(`New Instagram message from ${actor}: ${text}`, `igvip_${last.id}`)
  }
  if (changed) saveIgState(state)
}
