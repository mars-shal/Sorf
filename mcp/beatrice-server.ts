// Beatrice MCP server: exposes Beatrice's tools to OpenCode (and any MCP client)
// over stdio by forwarding tool calls to the running backend WebSocket.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { z } from "zod"
import { saveMemoryNote, readMemoryNote, searchMemoryNotes, formatMemoryList } from "../util/beatriceMemory"

const BACKEND_WS = process.env.BEATRICE_WS_URL ?? "ws://localhost:9876"

let socket: WebSocket | null = null
let sequence = 0

async function ensureSocket(): Promise<WebSocket> {
  if (socket && socket.readyState === WebSocket.OPEN) return socket
  socket = new WebSocket(BACKEND_WS)
  socket.binaryType = "arraybuffer"
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("backend WebSocket connect timeout")), 8000)
    socket!.addEventListener("open", () => {
      clearTimeout(timer)
      resolve()
    })
    socket!.addEventListener("error", () => {
      clearTimeout(timer)
      reject(new Error(`cannot connect to Beatrice backend at ${BACKEND_WS}`))
    })
  })
  return socket
}

async function runBeatriceTool(toolName: string, args: string, timeoutMs = 120000): Promise<string> {
  const ws = await ensureSocket()
  const id = `mcp_${Date.now()}_${++sequence}`
  return await new Promise<string>((resolve) => {
    const onMessage = (event: MessageEvent) => {
      if (event.data instanceof ArrayBuffer) return
      let msg: any
      try {
        msg = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (msg.id !== id) return
      if (msg.type === "tool-result") {
        ws.removeEventListener("message", onMessage)
        resolve(String(msg.result ?? ""))
      }
      if (msg.type === "error") {
        ws.removeEventListener("message", onMessage)
        resolve(`ERROR: ${msg.error ?? msg.text ?? "unknown error"}`)
      }
    }
    ws.addEventListener("message", onMessage)
    ws.send(JSON.stringify({ type: "tool", toolName, args, id }))
    setTimeout(() => {
      ws.removeEventListener("message", onMessage)
      resolve(`ERROR: ${toolName} timed out`)
    }, timeoutMs)
  })
}

const server = new McpServer({ name: "beatrice", version: "0.1.0" })

const text = (value: string) => ({ content: [{ type: "text" as const, text: value || "(empty)" }] })

server.registerTool(
  "send_whatsapp_text",
  {
    description: "Send a WhatsApp text message from Beatrice (default session).",
    inputSchema: { recipient: z.string().describe("Contact name or phone number"), message: z.string() },
  },
  async ({ recipient, message }) => text(await runBeatriceTool("sendText", `${recipient}|${message}`)),
)

server.registerTool(
  "read_whatsapp_chats",
  {
    description: "List recent WhatsApp chats with unread counts and last message previews.",
    inputSchema: { filter: z.string().optional().describe("'unread' or a chat name filter") },
  },
  async ({ filter }) => text(await runBeatriceTool("getChats", filter ?? "")),
)

server.registerTool(
  "read_whatsapp_messages",
  {
    description: "Read recent messages from a WhatsApp chat.",
    inputSchema: {
      chat: z.string().describe("Chat name or id"),
      limit: z.number().int().min(1).max(100).optional(),
    },
  },
  async ({ chat, limit }) => text(await runBeatriceTool("getChatMessages", `${chat}|${limit ?? 20}`)),
)

server.registerTool(
  "unread_whatsapp_digest",
  { description: "Summarize unread WhatsApp chats.", inputSchema: {} },
  async () => text(await runBeatriceTool("unreadDigest", "")),
)

server.registerTool(
  "search_web",
  {
    description: "Quick web search via local SearXNG.",
    inputSchema: { query: z.string() },
  },
  async ({ query }) => text(await runBeatriceTool("search", query)),
)

server.registerTool(
  "deep_search",
  {
    description: "Multilayer web research: fan out, read top pages, return a cited digest.",
    inputSchema: { question: z.string() },
  },
  async ({ question }) => text(await runBeatriceTool("deepSearch", question)),
)

server.registerTool(
  "transcribe_whatsapp_voice_notes",
  {
    description: "Transcribe recent WhatsApp voice notes in a chat using local Whisper.",
    inputSchema: {
      chat: z.string(),
      limit: z.number().int().min(1).max(100).optional(),
    },
  },
  async ({ chat, limit }) => text(await runBeatriceTool("transcribeVoiceNotes", `${chat}|${limit ?? 30}`)),
)

server.registerTool(
  "list_reminders",
  { description: "List pending reminders and scheduled WhatsApp messages.", inputSchema: {} },
  async () => text(await runBeatriceTool("listScheduled", "")),
)

server.registerTool(
  "remember_note",
  {
    description: "Save or append a note in Beatrice's own Obsidian memory folder (Memory/beatrice).",
    inputSchema: { title: z.string(), content: z.string(), tags: z.array(z.string()).optional() },
  },
  async ({ title, content, tags }) => {
    const result = saveMemoryNote({ title, content, tags })
    return text(`Memory ${result.action}: ${result.relativePath} (title: ${result.title})`)
  },
)

server.registerTool(
  "update_note",
  {
    description: "Edit an existing note in Beatrice's own memory folder (Memory/beatrice).",
    inputSchema: {
      title: z.string(),
      content: z.string(),
      mode: z.enum(["append", "replace"]).optional(),
    },
  },
  async ({ title, content, mode }) => {
    const result = saveMemoryNote({ title, content, mode: mode ?? "replace" })
    return text(`Memory ${result.action}: ${result.relativePath} (title: ${result.title})`)
  },
)

server.registerTool(
  "read_note",
  {
    description: "Read a note from Beatrice's own memory folder by title.",
    inputSchema: { title: z.string() },
  },
  async ({ title }) => {
    const found = readMemoryNote(title)
    if (!found) return text(`No note matching "${title}" in Memory/beatrice.`)
    return text(`${found.note.title} (${found.note.relativePath}):\n${found.body || "(empty)"}`)
  },
)

server.registerTool(
  "search_notes",
  {
    description: "Search Beatrice's own memory notes in Memory/beatrice.",
    inputSchema: { query: z.string(), limit: z.number().int().min(1).max(40).optional() },
  },
  async ({ query, limit }) => text(searchMemoryNotes(query, limit ?? 12)),
)

server.registerTool(
  "list_notes",
  {
    description: "List notes in Beatrice's own memory folder (Memory/beatrice).",
    inputSchema: {},
  },
  async () => text(formatMemoryList()),
)

await server.connect(new StdioServerTransport())
console.error("[beatrice-mcp] ready on stdio")
