// MCP client bridge: connects configured MCP servers (stdio) and exposes their
// tools to Sorf as mcp_<server>_<tool>.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { homedir } from "node:os"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"

export type McpServerConfig = {
  name: string
  type: "stdio" | "http"
  command?: string[]
  url?: string
  env?: Record<string, string>
  enabled?: boolean
  readOnly?: boolean
}

export type McpToolMeta = {
  fullName: string
  server: string
  tool: string
  readOnly: boolean
  description: string
}

type Connection = {
  client: Client
  tools: any[]
}

const DATA_DIR = join(process.cwd(), "database")
const CONFIG_PATH = join(DATA_DIR, "mcp-servers.json")
const connections = new Map<string, Connection>()
const toolMeta = new Map<string, McpToolMeta>()
const toolSchemas = new Map<string, any>()

function defaultMcpServers(): McpServerConfig[] {
  const home = homedir()
  const uvxLocal = join(home, ".local", "bin", "uvx")
  return [
    {
      name: "memory",
      type: "stdio",
      command: ["python3", join(home, ".config", "opencode", "mcp", "memory-brain", "server.py")],
      enabled: true,
      readOnly: true,
    },
    {
      name: "markitdown",
      type: "stdio",
      command: [existsSync(uvxLocal) ? uvxLocal : "uvx", "markitdown-mcp"],
      enabled: true,
      readOnly: true,
    },
  ]
}

function loadConfig(): McpServerConfig[] {
  try {
    if (!existsSync(CONFIG_PATH)) {
      mkdirSync(DATA_DIR, { recursive: true })
      const defaults = defaultMcpServers()
      writeFileSync(CONFIG_PATH, JSON.stringify(defaults, null, 2))
      return defaults
    }
    const parsed = JSON.parse(readFileSync(CONFIG_PATH, "utf8"))
    if (Array.isArray(parsed)) return parsed as McpServerConfig[]
  } catch (err) {
    console.warn("[mcp] failed to read config:", err instanceof Error ? err.message : err)
  }
  return []
}

function sanitizeName(value: string): string {
  return value.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "")
}

async function connectOne(config: McpServerConfig): Promise<void> {
  if (config.type !== "stdio" || !config.command?.length) {
    console.warn(`[mcp] server "${config.name}" skipped (only stdio servers are supported)`)
    return
  }
  const [command, ...args] = config.command
  if (!command) return
  const resolveEnvRefs = (env: Record<string, string> | undefined): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(env ?? {})) {
      out[key] = String(value ?? "").replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => process.env[name] ?? "")
    }
    return out
  }
  const transport = new StdioClientTransport({
    command,
    args,
    env: { ...(process.env as Record<string, string>), ...resolveEnvRefs(config.env) },
    stderr: "pipe",
  })
  const client = new Client({ name: "sorf", version: "0.1.0" })
  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("connect timeout")), 12000))
  await Promise.race([client.connect(transport), timeout])
  const list = await Promise.race([client.listTools(), timeout]) as { tools?: any[] }
  const tools = Array.isArray(list?.tools) ? list.tools : []
  connections.set(config.name, { client, tools })
  for (const tool of tools) {
    const toolName = String(tool.name ?? "").trim()
    if (!toolName) continue
    const fullName = `mcp_${sanitizeName(config.name)}_${sanitizeName(toolName)}`
    const annotations = tool.annotations ?? {}
    const readOnly = config.readOnly === true || annotations.readOnlyHint === true
    const description = `[MCP:${config.name}] ${String(tool.description ?? toolName).replace(/\s+/g, " ").slice(0, 180)}`
    toolMeta.set(fullName, { fullName, server: config.name, tool: toolName, readOnly, description })
    toolSchemas.set(fullName, tool.inputSchema ?? {})
  }
  console.log(`[mcp] connected ${config.name} (${tools.length} tools)`)
}

let initPromise: Promise<void> | null = null
let lastError: string | null = null

export function initializeMcp(): Promise<void> {
  if (initPromise) return initPromise
  initPromise = (async () => {
    const servers = loadConfig().filter((server) => server.enabled !== false)
    await Promise.allSettled(
      servers.map(async (server) => {
        try {
          await connectOne(server)
        } catch (err) {
          lastError = `${server.name}: ${err instanceof Error ? err.message : String(err)}`
          console.warn(`[mcp] failed to connect ${server.name}:`, lastError)
        }
      }),
    )
  })()
  return initPromise
}

export function getMcpToolDefs(): Record<string, string> {
  const defs: Record<string, string> = {}
  for (const [fullName, meta] of toolMeta) defs[fullName] = meta.description
  return defs
}

export function getMcpToolMeta(fullName: string): McpToolMeta | undefined {
  return toolMeta.get(fullName)
}

export function mcpStatus(): { servers: Array<{ name: string; tools: number }>; error: string | null } {
  return {
    servers: [...connections.entries()].map(([name, conn]) => ({ name, tools: conn.tools.length })),
    error: lastError,
  }
}

function coerceValue(value: string, schemaType: unknown): unknown {
  if (schemaType === "number" || schemaType === "integer") {
    const n = Number(value)
    return Number.isFinite(n) ? n : value
  }
  if (schemaType === "boolean") return /^(true|1|yes)$/i.test(value)
  if (schemaType === "array") {
    try { return JSON.parse(value) } catch { return value.split(",").map((v) => v.trim()).filter(Boolean) }
  }
  if (schemaType === "object") {
    try { return JSON.parse(value) } catch { return { input: value } }
  }
  return value
}

function buildArguments(fullName: string, argsString: string): Record<string, unknown> {
  const trimmed = argsString.trim()
  if (!trimmed) return {}
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>
    } catch {}
  }
  const schema = toolSchemas.get(fullName) ?? {}
  const properties: Record<string, any> = schema.properties ?? {}
  const keys = Object.keys(properties)
  if (keys.length === 0) return { input: trimmed }
  if (keys.length === 1) {
    const key = keys[0]!
    return { [key]: coerceValue(trimmed, properties[key]?.type) }
  }
  const values = trimmed.split("|").map((v) => v.trim())
  const out: Record<string, unknown> = {}
  keys.forEach((key, index) => {
    if (index >= values.length) return
    const value = values[index]!
    if (value === "") return
    out[key] = coerceValue(value, properties[key]?.type)
  })
  return out
}

export async function callMcpTool(fullName: string, argsString: string): Promise<string> {
  await initializeMcp()
  const meta = toolMeta.get(fullName)
  if (!meta) return `ERROR: Unknown MCP tool ${fullName}`
  const connection = connections.get(meta.server)
  if (!connection) return `ERROR: MCP server ${meta.server} is not connected`
  try {
    const args = buildArguments(fullName, argsString)
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("MCP call timeout")), 60000))
    const result = await Promise.race([connection.client.callTool({ name: meta.tool, arguments: args }), timeout]) as any
    const parts: any[] = Array.isArray(result?.content) ? result.content : []
    const text = parts
      .map((part) => {
        if (part?.type === "text" && typeof part.text === "string") return part.text
        if (part?.type === "resource" && typeof part?.resource?.text === "string") return part.resource.text
        return ""
      })
      .filter(Boolean)
      .join("\n")
      .trim()
    if (result?.isError) return `ERROR: ${text || "MCP tool reported an error"}`
    return text || JSON.stringify(result ?? {}).slice(0, 4000)
  } catch (err) {
    return `ERROR: MCP call failed (${meta.server}/${meta.tool}): ${err instanceof Error ? err.message : String(err)}`
  }
}
