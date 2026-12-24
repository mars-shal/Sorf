#!/usr/bin/env bun
// Portable installer wizard for the assistant.
// Interactive in a terminal; fully non-interactive with --config <file> or flags.
// Writes database/profile.json, database/settings.json, database/mcp-servers.json,
// .env, beatrice/public/profile.json, memory directory, and cross-platform launchers.
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, copyFileSync, statSync } from "node:fs"
import { homedir, userInfo, platform as osPlatform } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { spawn, spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import {
  ALL_TOOL_PACK_IDS,
  TOOL_PACKS,
  normalizePackIds,
} from "../util/toolPacks"
import {
  DEFAULT_ABOUT_USER,
  DEFAULT_PERSONALITY,
  DEFAULT_PROFILE,
  SORF_PERSONALITY,
  defaultMemoryFolder,
  expandHome,
  pcFolderName,
  slugifyAssistantName,
  type AssistantProfile,
  type VoiceStyle,
} from "../util/assistantProfile"

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT_DEFAULT = resolve(SCRIPT_DIR, "..")

type McpServer = {
  name: string
  type: "stdio"
  command: string[]
  env?: Record<string, string>
  readOnly?: boolean
  enabled?: boolean
}

type ProviderModel = { id: string; name?: string }
type ProviderConfig = {
  id: string
  name?: string
  npm?: string
  baseURL?: string
  apiKeyEnv?: string
  apiKey?: string
  models: ProviderModel[]
}

type ProviderPreset = {
  id: string
  label: string
  npm: string
  baseURL?: string
  apiKeyEnv?: string
  needsKey: boolean
  description: string
  models: string[]
}

type McpPreset = {
  id: string
  label: string
  description: string
  requires: string
  readOnly: boolean
  command: string[] | ((askFn: (q: string, d?: string) => Promise<string>) => Promise<string[] | null>)
  env?: Record<string, string>
  promptEnv?: string
  promptSecret?: { envName: string; question: string }
}

type InstallerConfig = {
  name: string
  slug: string
  tagline: string
  userName: string
  personality: string
  aboutUser: string
  voiceStyle: VoiceStyle
  timezone: string
  memoryFolder: string
  theme: { preset: string; motion: boolean }
  tools: { packs: string[] }
  providers: ProviderConfig[]
  envSecrets: Record<string, string>
  models: {
    default: string
    reasoning: string
    subagent: string
    serverUrl: string
    serverPassword: string
    timeoutMs: number
    cliTimeoutMs: number
  }
  urls: {
    searxng: string
    openwaApiUrl: string
    openwaApiKey: string
  }
  social: {
    whatsapp: boolean
    openwaSessionId: string
    instagram: { enabled: boolean; username: string; password: string }
    google: { enabled: boolean; clientSecretPath: string }
  }
  voice: { localEnabled: boolean; ttsKey: string }
  mcps: McpServer[] | null
  autostart: boolean
  startNow: boolean
  launchers: boolean
  forceLaunchers: boolean
}

type CliArgs = {
  root: string
  help: boolean
  version?: boolean
  listTools: boolean
  listThemes: boolean
  listProviders: boolean
  printConfig: boolean
  dryRun: boolean
  nonInteractive: boolean
  skipDeps: boolean
  configPath?: string
  flags: Record<string, string | boolean>
}

const THEMES = [
  { id: "midnight", label: "Midnight monochrome", description: "Default dark monochrome HUD with soft silver orb." },
  { id: "oled", label: "OLED black", description: "True-black surfaces with crisp white accents." },
  { id: "iris", label: "Iris glow", description: "Deep indigo surfaces with a violet/blue orb glow." },
  { id: "ember", label: "Ember warm", description: "Warm dark bronze surfaces with an amber orb." },
  { id: "forest", label: "Forest", description: "Deep green surfaces with a jade orb glow." },
]

const PERSONALITY_PRESETS = [
  {
    id: "warm",
    label: "Warm companion",
    description: "Warm, direct personal assistant with natural conversational flow and light dry wit.",
    personality:
      "a warm, direct personal assistant and companion with natural conversational flow, practical focus, and light dry wit. You are concise, loyal, and technically sharp, and your replies are read aloud by TTS.",
  },
  {
    id: "beatrice",
    label: "Nigerian-British companion (Beatle-style)",
    description: "Original Beatrice voice: British structure with natural Nigerian warmth.",
    personality: DEFAULT_PERSONALITY,
  },
  {
    id: "professional",
    label: "Concise professional",
    description: "Sharp, efficient, low-filler assistant for work and tasks.",
    personality:
      "a sharp, concise professional assistant. You are efficient, accurate, calm, and direct, with no filler and a clean spoken style because your replies are read aloud by TTS.",
  },
  {
    id: "playful",
    label: "Playful sidekick",
    description: "Upbeat, friendly and witty while still helpful.",
    personality:
      "an upbeat, friendly, witty personal assistant and sidekick. You keep replies short and natural, bring light humour when it fits, and stay genuinely helpful and practical because your replies are read aloud by TTS.",
  },
  {
    id: "mentor",
    label: "Calm mentor",
    description: "Patient, thoughtful and explanatory.",
    personality:
      "a patient, calm mentor and assistant who explains clearly, asks useful questions, and gives grounded practical guidance in short spoken sentences because your replies are read aloud by TTS.",
  },
  {
    id: "custom",
    label: "Custom personality",
    description: "Describe the personality and speaking style in your own words.",
    personality: "",
  },
]

const MODEL_PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "openai",
    label: "OpenAI",
    npm: "@ai-sdk/openai",
    baseURL: "https://api.openai.com/v1",
    apiKeyEnv: "OPENAI_API_KEY",
    needsKey: true,
    description: "GPT models (gpt-4o, gpt-4o-mini, o-series)",
    models: ["gpt-4o", "gpt-4o-mini", "o3-mini"],
  },
  {
    id: "anthropic",
    label: "Anthropic",
    npm: "@ai-sdk/anthropic",
    apiKeyEnv: "ANTHROPIC_API_KEY",
    needsKey: true,
    description: "Claude models (Sonnet, Haiku, Opus)",
    models: ["claude-sonnet-4-5", "claude-haiku-4-5", "claude-opus-4-1"],
  },
  {
    id: "google",
    label: "Google Gemini",
    npm: "@ai-sdk/google",
    apiKeyEnv: "GEMINI_API_KEY",
    needsKey: true,
    description: "Gemini models (Pro, Flash)",
    models: ["gemini-2.5-pro", "gemini-2.5-flash"],
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    npm: "@ai-sdk/openai-compatible",
    baseURL: "https://openrouter.ai/api/v1",
    apiKeyEnv: "OPENROUTER_API_KEY",
    needsKey: true,
    description: "Hundreds of models through one API key",
    models: ["openai/gpt-4o-mini", "anthropic/claude-sonnet-4.5", "google/gemini-2.5-flash"],
  },
  {
    id: "groq",
    label: "Groq",
    npm: "@ai-sdk/openai-compatible",
    baseURL: "https://api.groq.com/openai/v1",
    apiKeyEnv: "GROQ_API_KEY",
    needsKey: true,
    description: "Fast hosted open models",
    models: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"],
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    npm: "@ai-sdk/openai-compatible",
    baseURL: "https://api.deepseek.com/v1",
    apiKeyEnv: "DEEPSEEK_API_KEY",
    needsKey: true,
    description: "DeepSeek chat/reasoner models",
    models: ["deepseek-chat", "deepseek-reasoner"],
  },
  {
    id: "ollama",
    label: "Ollama (local)",
    npm: "@ai-sdk/openai-compatible",
    baseURL: "http://127.0.0.1:11434/v1",
    needsKey: false,
    description: "Local models served by Ollama",
    models: ["qwen2.5-coder:1.5b", "llama3.2:1b", "gemma3:1b"],
  },
  {
    id: "custom",
    label: "Custom OpenAI-compatible",
    npm: "@ai-sdk/openai-compatible",
    needsKey: true,
    description: "Any OpenAI-compatible endpoint (LM Studio, vLLM, LiteLLM, etc.)",
    models: [],
  },
]

const MCP_CATALOG: McpPreset[] = [
  {
    id: "filesystem",
    label: "Filesystem",
    description: "Read and write files inside folders you choose",
    requires: "npx",
    readOnly: false,
    command: async (askFn) => {
      const dir = await askFn("Folder to expose to the filesystem MCP", join(homedir(), "Documents"))
      if (!dir.trim()) return null
      return ["npx", "-y", "@modelcontextprotocol/server-filesystem", expandHome(dir.trim())]
    },
  },
  {
    id: "memory",
    label: "Memory graph",
    description: "Knowledge-graph notes MCP server (optional; built-in memory notes already exist)",
    requires: "npx",
    readOnly: false,
    command: ["npx", "-y", "@modelcontextprotocol/server-memory"],
  },
  {
    id: "sequential-thinking",
    label: "Sequential thinking",
    description: "Structured step-by-step reasoning helper",
    requires: "npx",
    readOnly: true,
    command: ["npx", "-y", "@modelcontextprotocol/server-sequential-thinking"],
  },
  {
    id: "fetch",
    label: "Fetch",
    description: "Fetch web pages and convert them to markdown",
    requires: "uvx",
    readOnly: true,
    command: ["uvx", "mcp-server-fetch"],
  },
  {
    id: "markitdown",
    label: "MarkItDown",
    description: "Convert PDFs, Office docs and images to markdown",
    requires: "uvx",
    readOnly: true,
    command: ["uvx", "markitdown-mcp"],
  },
  {
    id: "github",
    label: "GitHub",
    description: "Repos, issues, pull requests and code search (token recommended)",
    requires: "npx",
    readOnly: false,
    command: ["npx", "-y", "@modelcontextprotocol/server-github"],
    promptSecret: { envName: "GITHUB_PERSONAL_ACCESS_TOKEN", question: "GitHub personal access token (leave blank to use existing env or anonymous)" },
    env: { GITHUB_PERSONAL_ACCESS_TOKEN: "${GITHUB_PERSONAL_ACCESS_TOKEN}" },
  },
  {
    id: "sqlite",
    label: "SQLite",
    description: "Inspect and query a local SQLite database file",
    requires: "uvx",
    readOnly: false,
    command: async (askFn) => {
      const dbPath = await askFn("SQLite database path", join(homedir(), "database.sqlite"))
      if (!dbPath.trim()) return null
      return ["uvx", "mcp-server-sqlite", "--db-path", expandHome(dbPath.trim())]
    },
  },
  {
    id: "time",
    label: "Time & timezone",
    description: "Time conversion and timezone helpers",
    requires: "uvx",
    readOnly: true,
    command: ["uvx", "mcp-server-time"],
  },
]

function printHelp(): void {
  console.log(`
Sorf installer — interactive wizard or agent-friendly non-interactive setup

Usage:
  ./install.sh [options]                     Linux / macOS / WSL installer
  ./install.sh --config my-config.json       Non-interactive from JSON config
  ./install.sh --yes                         Accept defaults non-interactively
  ./install.sh --print-config                Show current config (with --config)
  ./install.sh --dry-run                     Show what would be written
  ./install.sh --list-tools                  List selectable tool packs
  ./install.sh --list-themes                 List theme presets
  ./install.sh --list-providers              List model provider presets

Identity & style:
  --name <name>                Assistant name (default: Sorf)
  --user-name <name>           What the assistant calls you
  --tagline <text>             Short UI tagline
  --personality <preset|text>  Personality preset id or custom text
  --about-user <text>          Optional notes about you for the persona
  --voice-style <natural|brief|detailed>
  --timezone <IANA zone>       e.g. Africa/Lagos, Europe/London
  --theme <midnight|oled|iris|ember|forest>
  --motion <on|off>            UI motion preference
  --memory-folder <path>       Memory directory (default: ~/Documents/<your-pc-name>/Memory/<slug>)

Tools:
  --tools <pack1,pack2|all>    Tool packs to enable (see --list-tools)

Models, providers & URLs:
  --providers <json-file|json> Configure model providers (array of {id, npm, baseURL, apiKeyEnv, apiKey, models})
  --model <provider/model>     Optional chat model assignment (blank = let OpenCode choose)
  --reasoning-model <ref>      Optional decision/reasoning model assignment
  --subagent-model <ref>       Optional subagent model assignment
  --opencode-server-url <url>  Optional shared OpenCode server URL
  --opencode-server-password <secret>
  --searxng-url <url>          SearXNG base URL (default http://127.0.0.1:8080)
  --openwa-url <url>           OpenWA API URL (default http://localhost:2785/api)
  --openwa-key <secret>        OpenWA admin/API key
  --openwa-session <id>        Default WhatsApp session id
  --mcps <json-file|json>      MCP servers JSON array (overrides config file; interactive mode offers a catalog + manual add)

Social & voice:
  --with-whatsapp / --no-whatsapp
  --ig-username <user> --ig-password <secret>
  --google-client-secret <path-to-client_secret.json>
  --voice-local <on|off>       Use local Kokoro/Whisper voice subprocesses
  --tts-key <secret>           Optional YarngPT TTS fallback key

Install options:
  --config <file>              JSON config file (implies non-interactive unless --interactive)
  --interactive                Force prompts even with --config
  --root <dir>                 Target project root (advanced/testing)
  --autostart                  Install login autostart entry for the current OS
  --start / --no-start         Start the assistant after install (default: no)
  --launchers / --no-launchers Generate platform launchers (default: yes)
  --force-launchers            Overwrite existing root launcher scripts
  --skip-deps                  Skip dependency installation (handled by install.sh)
  --dry-run                    Do not write files
  -h, --help

Installer UI environment:
  SORF_NO_GUM=1                Force plain readline prompts (no Charm gum TUI)
  SORF_FORCE_GUM=1             Install/use gum even outside a TTY (CI/testing)
`)
}

function takeValue(args: string[], index: number, flag: string): { value: string; next: number } {
  const value = args[index + 1]
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`Missing value for ${flag}`)
  }
  return { value, next: index + 1 }
}

function parseArgs(argv: string[]): CliArgs {
  const out: CliArgs = {
    root: REPO_ROOT_DEFAULT,
    help: false,
    listTools: false,
    listThemes: false,
    listProviders: false,
    printConfig: false,
    dryRun: false,
    nonInteractive: false,
    skipDeps: false,
    flags: {},
  }
  const boolFlags = new Set([
    "help", "list-tools", "list-themes", "list-providers", "print-config", "dry-run", "non-interactive", "yes", "y",
    "skip-deps", "autostart", "start", "no-start", "launchers", "no-launchers", "force-launchers",
    "with-whatsapp", "no-whatsapp", "interactive",
  ])
  const valueFlags = new Set([
    "config", "root", "name", "user-name", "tagline", "personality", "about-user", "voice-style",
    "timezone", "theme", "motion", "memory-folder", "tools", "tool-packs", "model", "reasoning-model",
    "subagent-model", "opencode-server-url", "opencode-server-password", "searxng-url", "openwa-url",
    "openwa-key", "openwa-session", "mcps", "ig-username", "ig-password", "google-client-secret",
    "voice-local", "tts-key", "timeout-ms", "cli-timeout-ms", "providers",
  ])
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === "-h") { out.help = true; continue }
    if (!arg.startsWith("--")) throw new Error(`Unexpected argument: ${arg}`)
    const eq = arg.indexOf("=")
    const name = arg.slice(2, eq >= 0 ? eq : undefined)
    let value: string | boolean = true
    if (eq >= 0) {
      value = arg.slice(eq + 1)
    } else if (valueFlags.has(name)) {
      const taken = takeValue(argv, i, `--${name}`)
      value = taken.value
      i = taken.next
    } else if (!boolFlags.has(name)) {
      throw new Error(`Unknown option: --${name}`)
    }
    if (name === "config") out.configPath = String(value)
    else if (name === "root") out.root = resolve(String(value))
    else if (name === "help") out.help = true
    else if (name === "list-tools") out.listTools = true
    else if (name === "list-themes") out.listThemes = true
    else if (name === "list-providers") out.listProviders = true
    else if (name === "print-config") out.printConfig = true
    else if (name === "dry-run") out.dryRun = true
    else if (name === "non-interactive" || name === "yes" || name === "y") out.nonInteractive = true
    else if (name === "skip-deps") out.skipDeps = true
    else out.flags[name] = value
  }
  return out
}

function readJson<T>(path: string, fallback: T): T {
  try {
    if (!existsSync(path)) return fallback
    const raw = readFileSync(path, "utf8").trim()
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function parseEnvFile(path: string): Record<string, string> {
  const values: Record<string, string> = {}
  if (!existsSync(path)) return values
  try {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith("#")) continue
      const idx = trimmed.indexOf("=")
      if (idx <= 0) continue
      const key = trimmed.slice(0, idx).trim()
      let value = trimmed.slice(idx + 1).trim()
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1)
      }
      values[key] = value
    }
  } catch {}
  return values
}

function upsertEnvFile(path: string, updates: Record<string, string | undefined>): void {
  const entries = Object.entries(updates).filter(([, value]) => value !== undefined) as Array<[string, string]>
  if (entries.length === 0) return
  mkdirSync(dirname(path), { recursive: true })
  const existing = existsSync(path) ? readFileSync(path, "utf8") : ""
  const lines = existing ? existing.replace(/\r\n/g, "\n").split("\n") : []
  const handled = new Set<string>()
  const nextLines = lines.map((line) => {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/)
    if (!match) return line
    const key = match[1]!
    if (!(key in updates)) return line
    handled.add(key)
    const value = updates[key]
    if (value === undefined) return line
    return `${key}=${JSON.stringify(value)}`
  })
  for (const [key, value] of entries) {
    if (handled.has(key)) continue
    nextLines.push(`${key}=${JSON.stringify(value)}`)
  }
  while (nextLines.length > 0 && nextLines[nextLines.length - 1] === "") nextLines.pop()
  writeFileSync(path, nextLines.join("\n") + "\n")
  try { chmodSync(path, 0o600) } catch {}
}

function detectTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (tz) return tz
  } catch {}
  return "Africa/Lagos"
}

function looksLikeExistingMichaelSetup(root: string): boolean {
  const ghostMe = join(homedir(), "Documents", "Ghost", "Memory", "Me.md")
  try {
    if (!existsSync(ghostMe)) return false
    const head = readFileSync(ghostMe, "utf8").slice(0, 600).toLowerCase()
    return head.includes("michael") && existsSync(join(root, "database", "memory.json"))
  } catch {
    return false
  }
}

function defaultConfig(root: string): InstallerConfig {
  const profileFile = join(root, "database", "profile.json")
  const hasProfile = existsSync(profileFile)
  const existingProfile = readJson<Partial<AssistantProfile> & { tools?: { enabledPacks?: string[] }; theme?: { preset?: string; motion?: boolean } }>(profileFile, {})
  const settings = readJson<{ settings?: Record<string, any> }>(join(root, "database", "settings.json"), { settings: {} }).settings ?? {}
  const env = parseEnvFile(join(root, ".env"))
  const freshLikeMichael = !hasProfile && looksLikeExistingMichaelSetup(root)

  const name = hasProfile && existingProfile.name ? existingProfile.name : freshLikeMichael ? "Beatrice" : DEFAULT_PROFILE.name
  const slug = hasProfile && existingProfile.slug ? existingProfile.slug : slugifyAssistantName(name)
  const userName = hasProfile && existingProfile.userName
    ? existingProfile.userName
    : freshLikeMichael
      ? "Michael"
      : userInfo().username.replace(/^./, (c) => c.toUpperCase())
  const existingPacksRaw = hasProfile ? existingProfile.tools?.enabledPacks : settings.ENABLED_TOOL_PACKS
  const existingPacks = Array.isArray(existingPacksRaw) && existingPacksRaw.length > 0 ? normalizePackIds(existingPacksRaw) : null
  const toolPacks = existingPacks && existingPacks.length > 0
    ? existingPacks
    : TOOL_PACKS.filter((pack) => pack.defaultEnabled).map((pack) => pack.id)
  const memoryFolder = hasProfile && existingProfile.memoryFolder
    ? existingProfile.memoryFolder
    : freshLikeMichael
      ? "~/Documents/Ghost/Memory/beatrice"
      : defaultMemoryFolder(slug)
  const existingMcps = readJson<McpServer[] | null>(join(root, "database", "mcp-servers.json"), null)
  const existingProviders = normalizeProviders(readJson<unknown>(join(root, "database", "providers.json"), []))

  return {
    name,
    slug,
    tagline: hasProfile && existingProfile.tagline ? existingProfile.tagline : `Personal voice assistant`,
    userName,
    personality: hasProfile && existingProfile.personality
      ? existingProfile.personality
      : freshLikeMichael
        ? DEFAULT_PERSONALITY
        : SORF_PERSONALITY,
    aboutUser: hasProfile ? (existingProfile.aboutUser ?? "") : freshLikeMichael ? DEFAULT_ABOUT_USER : "",
    voiceStyle: (hasProfile && existingProfile.voiceStyle) || (["natural", "brief", "detailed"].includes(String(settings.VOICE_STYLE)) ? settings.VOICE_STYLE : "natural") as VoiceStyle,
    timezone: String(settings.USER_TIMEZONE || detectTimezone()),
    memoryFolder,
    theme: {
      preset: String(existingProfile.theme?.preset ?? "midnight"),
      motion: existingProfile.theme?.motion !== false,
    },
    tools: { packs: toolPacks },
    providers: existingProviders,
    envSecrets: {},
    models: {
      default: existingProfile.models?.default ?? env.OPENCODE_MODEL ?? "",
      reasoning: existingProfile.models?.reasoning ?? env.OPENCODE_REASONING_MODEL ?? "",
      subagent: existingProfile.models?.subagent ?? env.OPENCODE_SUBAGENT_MODEL ?? "",
      serverUrl: env.OPENCODE_SERVER_URL ?? "",
      serverPassword: env.OPENCODE_SERVER_PASSWORD ?? "",
      timeoutMs: Number(env.OPENCODE_TIMEOUT_MS ?? 60000) || 60000,
      cliTimeoutMs: Number(env.OPENCODE_CLI_TIMEOUT_MS ?? 45000) || 45000,
    },
    urls: {
      searxng: String(settings.SEARXNG_URL ?? "http://127.0.0.1:8080"),
      openwaApiUrl: String(settings.OPENWA_API_URL ?? "http://localhost:2785/api"),
      openwaApiKey: String(settings.OPENWA_API_KEY ?? env.OPENWA_API_KEY ?? ""),
    },
    social: {
      whatsapp: Boolean(settings.OPENWA_CONNECTED || settings.OPENWA_API_URL || toolPacks.includes("whatsapp")),
      openwaSessionId: String(settings.OPENWA_DEFAULT_SESSION_ID ?? ""),
      instagram: {
        enabled: toolPacks.includes("instagram") || Boolean(env.IG_USERNAME),
        username: env.IG_USERNAME ?? "",
        password: env.IG_PASSWORD ?? "",
      },
      google: {
        enabled: toolPacks.includes("google") || existsSync(join(root, "database", "client_secret.json")),
        clientSecretPath: existsSync(join(root, "database", "client_secret.json")) ? "database/client_secret.json" : "",
      },
    },
    voice: {
      localEnabled: env.TTS_LOCAL_ENABLED !== "0" && env.STT_LOCAL_ENABLED !== "0",
      ttsKey: env.TTS_KEY ?? "",
    },
    mcps: existingMcps,
    autostart: false,
    startNow: false,
    launchers: true,
    forceLaunchers: false,
  }
}

function parseBool(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value
  if (typeof value === "number") return value !== 0
  if (typeof value === "string") {
    const v = value.trim().toLowerCase()
    if (["1", "true", "yes", "y", "on", "enable", "enabled"].includes(v)) return true
    if (["0", "false", "no", "n", "off", "disable", "disabled"].includes(v)) return false
  }
  return fallback
}

function normalizeMcpList(raw: unknown): McpServer[] | null {
  if (!Array.isArray(raw)) return null
  const out: McpServer[] = []
  for (const item of raw) {
    if (!item || typeof item !== "object") continue
    const entry = item as any
    const name = String(entry.name ?? "").trim()
    if (!name) continue
    if (Array.isArray(entry.command) && entry.command.length > 0) {
      out.push({
        name,
        type: "stdio",
        command: entry.command.map(String),
        ...(entry.env && typeof entry.env === "object" ? { env: entry.env } : {}),
        ...(entry.readOnly !== undefined ? { readOnly: parseBool(entry.readOnly, true) } : {}),
        enabled: entry.enabled !== false,
      })
    } else if (typeof entry.command === "string" && entry.command.trim()) {
      // Split a simple shell-ish command line.
      const parts = entry.command.trim().split(/\s+/)
      out.push({
        name,
        type: "stdio",
        command: parts,
        ...(entry.env && typeof entry.env === "object" ? { env: entry.env } : {}),
        ...(entry.readOnly !== undefined ? { readOnly: parseBool(entry.readOnly, true) } : {}),
        enabled: entry.enabled !== false,
      })
    }
  }
  return out
}

function normalizeProviders(raw: unknown): ProviderConfig[] {
  if (!Array.isArray(raw)) return []
  const out: ProviderConfig[] = []
  for (const item of raw) {
    if (!item || typeof item !== "object") continue
    const entry = item as any
    const id = slugifyAssistantName(String(entry.id ?? entry.provider ?? "").trim())
    if (!id) continue
    const preset = MODEL_PROVIDER_PRESETS.find((p) => p.id === id)
    const rawModels = Array.isArray(entry.models) ? entry.models : []
    const models: ProviderModel[] = []
    for (const model of rawModels) {
      if (typeof model === "string" && model.trim()) models.push({ id: model.trim() })
      else if (model && typeof model === "object" && model.id) {
        models.push({ id: String(model.id).trim(), ...(model.name ? { name: String(model.name).trim() } : {}) })
      }
    }
    const apiKey = typeof entry.apiKey === "string" && entry.apiKey && entry.apiKey !== "***" ? entry.apiKey : undefined
    const derivedEnv = `${id.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`
    const apiKeyEnv = String(
      entry.apiKeyEnv
      ?? preset?.apiKeyEnv
      ?? (preset && preset.needsKey === false && !apiKey ? "" : derivedEnv),
    ).trim()
    const normalized: ProviderConfig = {
      id,
      name: String(entry.name ?? preset?.label ?? id).trim(),
      npm: String(entry.npm ?? preset?.npm ?? "@ai-sdk/openai-compatible").trim(),
      ...(entry.baseURL || preset?.baseURL ? { baseURL: String(entry.baseURL ?? preset?.baseURL ?? "").trim() } : {}),
      ...(apiKeyEnv ? { apiKeyEnv } : {}),
      ...(apiKey ? { apiKey } : {}),
      models,
    }
    const existingIdx = out.findIndex((p) => p.id === id)
    if (existingIdx >= 0) out[existingIdx] = normalized
    else out.push(normalized)
  }
  return out
}

function providerModelRefs(providers: ProviderConfig[]): string[] {
  const refs: string[] = []
  for (const provider of providers) {
    for (const model of provider.models) refs.push(`${provider.id}/${model.id}`)
  }
  return refs
}

function applyRawConfig(target: InstallerConfig, raw: any): void {
  if (!raw || typeof raw !== "object") return
  const cfg = raw as Record<string, any>
  if (typeof cfg.name === "string" && cfg.name.trim()) {
    target.name = cfg.name.trim()
    target.slug = typeof cfg.slug === "string" && cfg.slug.trim() ? slugifyAssistantName(cfg.slug) : slugifyAssistantName(target.name)
  }
  if (cfg.slug) target.slug = slugifyAssistantName(String(cfg.slug))
  if (typeof cfg.tagline === "string") target.tagline = cfg.tagline.trim()
  if (typeof cfg.userName === "string" && cfg.userName.trim()) target.userName = cfg.userName.trim()
  if (typeof cfg.user_name === "string" && cfg.user_name.trim()) target.userName = cfg.user_name.trim()
  if (typeof cfg.personality === "string") {
    const preset = PERSONALITY_PRESETS.find((item) => item.id === cfg.personality.trim().toLowerCase())
    target.personality = preset && preset.id !== "custom" ? preset.personality : cfg.personality.trim() || target.personality
  }
  if (typeof cfg.aboutUser === "string") target.aboutUser = cfg.aboutUser
  if (cfg.voiceStyle && ["natural", "brief", "detailed"].includes(String(cfg.voiceStyle))) target.voiceStyle = cfg.voiceStyle
  if (cfg.voice_style && ["natural", "brief", "detailed"].includes(String(cfg.voice_style))) target.voiceStyle = cfg.voice_style
  if (typeof cfg.timezone === "string" && cfg.timezone.trim()) target.timezone = cfg.timezone.trim()
  if (typeof cfg.memoryFolder === "string" && cfg.memoryFolder.trim()) target.memoryFolder = cfg.memoryFolder.trim()
  if (typeof cfg.memoryDirectory === "string" && cfg.memoryDirectory.trim()) target.memoryFolder = cfg.memoryDirectory.trim()
  if (typeof cfg.theme === "string") target.theme.preset = cfg.theme.trim()
  else if (cfg.theme && typeof cfg.theme === "object") {
    if (cfg.theme.preset) target.theme.preset = String(cfg.theme.preset)
    if (cfg.theme.motion !== undefined) target.theme.motion = parseBool(cfg.theme.motion, true)
  }
  if (cfg.motion !== undefined) target.theme.motion = parseBool(cfg.motion, true)
  if (Array.isArray(cfg.tools)) {
    const packs = normalizePackIds(cfg.tools)
    if (packs) target.tools.packs = packs
  } else if (cfg.tools && typeof cfg.tools === "object" && Array.isArray(cfg.tools.packs)) {
    const packs = normalizePackIds(cfg.tools.packs)
    if (packs) target.tools.packs = packs
  } else if (Array.isArray(cfg.toolPacks)) {
    const packs = normalizePackIds(cfg.toolPacks)
    if (packs) target.tools.packs = packs
  }
  if (cfg.models && typeof cfg.models === "object") {
    const models = cfg.models
    if (models.default !== undefined) target.models.default = String(models.default ?? "")
    if (models.reasoning !== undefined) target.models.reasoning = String(models.reasoning ?? "")
    if (models.subagent !== undefined) target.models.subagent = String(models.subagent ?? "")
    if (models.serverUrl !== undefined) target.models.serverUrl = String(models.serverUrl ?? "")
    if (models.serverPassword !== undefined) target.models.serverPassword = String(models.serverPassword ?? "")
    if (models.timeoutMs !== undefined) target.models.timeoutMs = Number(models.timeoutMs) || target.models.timeoutMs
    if (models.cliTimeoutMs !== undefined) target.models.cliTimeoutMs = Number(models.cliTimeoutMs) || target.models.cliTimeoutMs
  }
  if (cfg.urls && typeof cfg.urls === "object") {
    if (cfg.urls.searxng !== undefined) target.urls.searxng = String(cfg.urls.searxng ?? "")
    if (cfg.urls.openwaApiUrl !== undefined) target.urls.openwaApiUrl = String(cfg.urls.openwaApiUrl ?? "")
    if (cfg.urls.openwaApiKey !== undefined && String(cfg.urls.openwaApiKey)) target.urls.openwaApiKey = String(cfg.urls.openwaApiKey)
  }
  if (cfg.searxngUrl) target.urls.searxng = String(cfg.searxngUrl)
  if (cfg.openwaUrl) target.urls.openwaApiUrl = String(cfg.openwaUrl)
  if (cfg.openwaKey) target.urls.openwaApiKey = String(cfg.openwaKey)
  if (cfg.social && typeof cfg.social === "object") {
    const social = cfg.social
    if (social.whatsapp !== undefined) target.social.whatsapp = parseBool(social.whatsapp, target.social.whatsapp)
    if (social.openwaSessionId !== undefined) target.social.openwaSessionId = String(social.openwaSessionId ?? "")
    if (social.instagram && typeof social.instagram === "object") {
      const ig = social.instagram
      if (ig.enabled !== undefined) target.social.instagram.enabled = parseBool(ig.enabled, false)
      if (ig.username !== undefined) target.social.instagram.username = String(ig.username ?? "")
      if (ig.password !== undefined && String(ig.password)) target.social.instagram.password = String(ig.password)
    }
    if (social.google && typeof social.google === "object") {
      if (social.google.enabled !== undefined) target.social.google.enabled = parseBool(social.google.enabled, false)
      if (social.google.clientSecretPath !== undefined) target.social.google.clientSecretPath = String(social.google.clientSecretPath ?? "")
    }
  }
  if (cfg.instagram && typeof cfg.instagram === "object") {
    if (cfg.instagram.enabled !== undefined) target.social.instagram.enabled = parseBool(cfg.instagram.enabled, false)
    if (cfg.instagram.username !== undefined) target.social.instagram.username = String(cfg.instagram.username ?? "")
    if (cfg.instagram.password !== undefined && String(cfg.instagram.password)) target.social.instagram.password = String(cfg.instagram.password)
  }
  if (cfg.google && typeof cfg.google === "object") {
    if (cfg.google.enabled !== undefined) target.social.google.enabled = parseBool(cfg.google.enabled, false)
    if (cfg.google.clientSecretPath !== undefined) target.social.google.clientSecretPath = String(cfg.google.clientSecretPath ?? "")
  }
  if (cfg.voice && typeof cfg.voice === "object") {
    if (cfg.voice.localEnabled !== undefined) target.voice.localEnabled = parseBool(cfg.voice.localEnabled, true)
    if (cfg.voice.ttsKey !== undefined && String(cfg.voice.ttsKey)) target.voice.ttsKey = String(cfg.voice.ttsKey)
  }
  if (cfg.voiceLocal !== undefined) target.voice.localEnabled = parseBool(cfg.voiceLocal, true)
  if (cfg.localVoice !== undefined) target.voice.localEnabled = parseBool(cfg.localVoice, true)
  if (cfg.mcps !== undefined) {
    const normalized = normalizeMcpList(cfg.mcps)
    if (normalized) target.mcps = normalized
  }
  if (cfg.providers !== undefined) {
    const normalized = normalizeProviders(cfg.providers)
    target.providers = normalized
  }
  if (cfg.envSecrets && typeof cfg.envSecrets === "object") {
    for (const [key, value] of Object.entries(cfg.envSecrets)) {
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof value === "string" && value) {
        target.envSecrets[key] = value
      }
    }
  }
  if (cfg.autostart !== undefined) target.autostart = parseBool(cfg.autostart, false)
  if (cfg.startNow !== undefined) target.startNow = parseBool(cfg.startNow, false)
  if (cfg.start !== undefined) target.startNow = parseBool(cfg.start, false)
  if (cfg.launchers !== undefined) target.launchers = parseBool(cfg.launchers, true)
  if (cfg.forceLaunchers !== undefined) target.forceLaunchers = parseBool(cfg.forceLaunchers, false)
  // Flat aliases
  if (cfg.model) target.models.default = String(cfg.model)
  if (cfg.reasoningModel) target.models.reasoning = String(cfg.reasoningModel)
  if (cfg.subagentModel) target.models.subagent = String(cfg.subagentModel)
  if (cfg.searxng) target.urls.searxng = String(cfg.searxng)
  if (cfg.openwaApiUrl) target.urls.openwaApiUrl = String(cfg.openwaApiUrl)
  if (cfg.openwaSessionId) target.social.openwaSessionId = String(cfg.openwaSessionId)
  if (cfg.whatsapp !== undefined) target.social.whatsapp = parseBool(cfg.whatsapp, target.social.whatsapp)
  if (cfg.igUsername) target.social.instagram.username = String(cfg.igUsername)
  if (cfg.igPassword) target.social.instagram.password = String(cfg.igPassword)
  if (cfg.googleClientSecret) target.social.google.clientSecretPath = String(cfg.googleClientSecret)
}

function applyFlags(target: InstallerConfig, flags: Record<string, string | boolean>): void {
  const get = (key: string): string | undefined => (flags[key] === undefined ? undefined : String(flags[key]))
  const name = get("name")
  if (name) {
    target.name = name.trim()
    target.slug = slugifyAssistantName(name)
  }
  if (get("user-name")) target.userName = get("user-name")!.trim()
  if (get("tagline")) target.tagline = get("tagline")!
  const personality = get("personality")
  if (personality) {
    const preset = PERSONALITY_PRESETS.find((item) => item.id === personality.toLowerCase())
    target.personality = preset && preset.id !== "custom" ? preset.personality : personality
  }
  if (get("about-user") !== undefined) target.aboutUser = get("about-user")!
  if (get("voice-style")) target.voiceStyle = get("voice-style") as VoiceStyle
  if (get("timezone")) target.timezone = get("timezone")!
  if (get("theme")) target.theme.preset = get("theme")!
  if (get("motion")) target.theme.motion = parseBool(get("motion"), true)
  if (get("memory-folder")) target.memoryFolder = get("memory-folder")!
  const toolsValue = get("tools") ?? get("tool-packs")
  if (toolsValue) {
    const packs = toolsValue.trim().toLowerCase() === "all"
      ? [...ALL_TOOL_PACK_IDS]
      : normalizePackIds(toolsValue.split(","))
    if (!packs || packs.length === 0) throw new Error(`No valid tool packs in "${toolsValue}". Use --list-tools.`)
    target.tools.packs = packs
  }
  if (get("model") !== undefined) target.models.default = get("model")!
  if (get("reasoning-model") !== undefined) target.models.reasoning = get("reasoning-model")!
  if (get("subagent-model") !== undefined) target.models.subagent = get("subagent-model")!
  if (get("opencode-server-url") !== undefined) target.models.serverUrl = get("opencode-server-url")!
  if (get("opencode-server-password")) target.models.serverPassword = get("opencode-server-password")!
  if (get("timeout-ms")) target.models.timeoutMs = Number(get("timeout-ms")) || target.models.timeoutMs
  if (get("cli-timeout-ms")) target.models.cliTimeoutMs = Number(get("cli-timeout-ms")) || target.models.cliTimeoutMs
  if (get("searxng-url") !== undefined) target.urls.searxng = get("searxng-url")!
  if (get("openwa-url") !== undefined) target.urls.openwaApiUrl = get("openwa-url")!
  if (get("openwa-key")) target.urls.openwaApiKey = get("openwa-key")!
  if (get("openwa-session") !== undefined) target.social.openwaSessionId = get("openwa-session")!
  if (flags["with-whatsapp"] === true) target.social.whatsapp = true
  if (flags["no-whatsapp"] === true) target.social.whatsapp = false
  if (get("ig-username") !== undefined) {
    target.social.instagram.username = get("ig-username")!
    target.social.instagram.enabled = Boolean(target.social.instagram.username)
  }
  if (get("ig-password")) {
    target.social.instagram.password = get("ig-password")!
    target.social.instagram.enabled = true
  }
  if (get("google-client-secret") !== undefined) {
    target.social.google.clientSecretPath = get("google-client-secret")!
    target.social.google.enabled = Boolean(target.social.google.clientSecretPath)
  }
  if (get("voice-local")) target.voice.localEnabled = parseBool(get("voice-local"), true)
  if (get("tts-key")) target.voice.ttsKey = get("tts-key")!
  if (get("providers") !== undefined) {
    const value = get("providers")!
    let parsed: any
    try {
      parsed = value.trim().startsWith("[") || value.trim().startsWith("{")
        ? JSON.parse(value)
        : JSON.parse(readFileSync(resolve(value), "utf8"))
    } catch (err) {
      throw new Error(`Could not parse --providers value: ${err instanceof Error ? err.message : String(err)}`)
    }
    const normalized = normalizeProviders(Array.isArray(parsed) ? parsed : parsed?.providers)
    if (normalized.length === 0) throw new Error("--providers must be a JSON array of provider objects")
    target.providers = normalized
  }
  if (get("mcps") !== undefined) {
    const value = get("mcps")!
    let parsed: any
    try {
      parsed = value.trim().startsWith("[") || value.trim().startsWith("{")
        ? JSON.parse(value)
        : JSON.parse(readFileSync(resolve(value), "utf8"))
    } catch (err) {
      throw new Error(`Could not parse --mcps value: ${err instanceof Error ? err.message : String(err)}`)
    }
    const normalized = normalizeMcpList(Array.isArray(parsed) ? parsed : parsed?.mcps)
    if (!normalized) throw new Error("--mcps must be a JSON array of {name, command, ...}")
    target.mcps = normalized
  }
  if (flags["autostart"] === true) target.autostart = true
  if (flags["start"] === true) target.startNow = true
  if (flags["no-start"] === true) target.startNow = false
  if (flags["launchers"] === true) target.launchers = true
  if (flags["no-launchers"] === true) target.launchers = false
  if (flags["force-launchers"] === true) target.forceLaunchers = true
}

let rl: ReturnType<typeof createInterface> | null = null
let lineQueue: string[] = []
let lineWaiters: Array<(line: string) => void> = []
let stdinClosed = false

function ensureReadline(): ReturnType<typeof createInterface> {
  if (rl) return rl
  rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY })
  rl.on("line", (line) => {
    const waiter = lineWaiters.shift()
    if (waiter) waiter(line)
    else lineQueue.push(line)
  })
  rl.on("close", () => {
    stdinClosed = true
    while (lineWaiters.length > 0) lineWaiters.shift()!("")
  })
  return rl
}

async function readLine(): Promise<string> {
  if (lineQueue.length > 0) return lineQueue.shift()!
  if (stdinClosed) return ""
  ensureReadline()
  return await new Promise<string>((resolveLine) => lineWaiters.push(resolveLine))
}

async function askPlain(question: string, defaultValue = ""): Promise<string> {
  const suffix = defaultValue ? ` [${defaultValue}]` : ""
  process.stdout.write(`${question}${suffix}: `)
  const answer = (await readLine()).trim()
  return answer || defaultValue
}

async function askYesNoPlain(question: string, defaultValue = true): Promise<boolean> {
  const suffix = defaultValue ? " [Y/n]" : " [y/N]"
  process.stdout.write(`${question}${suffix}: `)
  const answer = (await readLine()).trim().toLowerCase()
  if (!answer) return defaultValue
  return ["y", "yes", "1", "true", "on"].includes(answer)
}

async function askHiddenPlain(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    process.stdout.write(`${question} (visible): `)
    return (await readLine()).trim()
  }
  const iface = ensureReadline()
  iface.pause()
  process.stdout.write(`${question}: `)
  return await new Promise<string>((resolveAnswer) => {
    const stdin = process.stdin
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding("utf8")
    let value = ""
    const cleanup = () => {
      stdin.removeListener("data", onData)
      try { stdin.setRawMode(false) } catch {}
      stdin.pause()
      iface.resume()
    }
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          cleanup()
          process.stdout.write("\n")
          resolveAnswer(value.trim())
          return
        }
        if (ch === "\u0003") {
          cleanup()
          process.stdout.write("\n")
          process.exit(130)
        }
        if (ch === "\u007f" || ch === "\b") {
          value = value.slice(0, -1)
        } else if (ch >= " ") {
          value += ch
        }
      }
    }
    stdin.on("data", onData)
  })
}

// ---------- Charm gum styled terminal UI (interactive TTY only) ----------
const USE_GUM = Boolean((Bun as any).which?.("gum"))
  && Boolean(process.stdin.isTTY)
  && Boolean(process.stdout.isTTY)
  && process.env.SORF_NO_GUM !== "1"
const GUM_ACCENT = "212"
const GUM_ACCENT_2 = "141"
const GUM_MUTED = "245"
const GUM_BORDER = "240"
const GUM_SEP = "  —  "

function gumRun(args: string[]): { status: number | null; stdout: string } {
  const res = spawnSync("gum", args, {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "inherit"],
    env: { ...process.env, GUM_CHOOSE_HEIGHT: "12" },
  })
  return { status: res.status, stdout: typeof res.stdout === "string" ? res.stdout : "" }
}

function gumPrint(args: string[]): void {
  if (!USE_GUM) return
  spawnSync("gum", args, { stdio: "inherit", env: process.env })
}

function gumBanner(): void {
  if (!USE_GUM) {
    console.log("\n=== Sorf installer ===")
    console.log("Press Enter to accept defaults. Everything is saved to database/profile.json and can be re-run later.\n")
    return
  }
  gumPrint([
    "style", "--foreground", GUM_ACCENT, "--border", "double", "--border-foreground", GUM_ACCENT,
    "--padding", "1 4", "--margin", "1 2", "--width", "68", "--align", "center",
    "S O R F", "Local-first desktop assistant", "Installer",
  ])
  gumPrint([
    "style", "--foreground", GUM_MUTED, "--margin", "0 0 1 2",
    "Arrows / Tab move  ·  Space toggles  ·  Enter confirms  ·  Esc cancels",
  ])
}

function gumSection(title: string): void {
  if (!USE_GUM) {
    console.log("-- " + title + " ----")
    return
  }
  console.log("")
  gumPrint(["style", "--foreground", GUM_ACCENT, "--bold", "--padding", "0 0", "◆  " + title])
}

function gumNotice(text: string, color = GUM_MUTED): void {
  if (!USE_GUM) {
    console.log(text)
    return
  }
  gumPrint(["style", "--foreground", color, "--padding", "0 0", text])
}

function gumSuccess(name: string, lines: string[]): void {
  if (!USE_GUM) return
  console.log("")
  gumPrint([
    "style", "--foreground", GUM_ACCENT, "--border", "rounded", "--border-foreground", GUM_ACCENT,
    "--padding", "1 3", "--margin", "1 2", "--width", "68",
    `${name} is ready`,
    ...lines,
  ])
}

function gumCleanOption(value: string): string {
  return value.replace(/,/g, " ·").replace(/\s+/g, " ").trim()
}

async function gumChoose(
  header: string,
  options: Array<{ id: string; label: string }>,
  selectedIds: string[] = [],
  multiple = false,
): Promise<string[] | null> {
  if (!USE_GUM || options.length === 0) return null
  const args = [
    "choose",
    "--header", header,
    "--height", String(Math.min(Math.max(options.length + 1, 4), 14)),
    "--cursor.foreground", GUM_ACCENT,
    "--header.foreground", GUM_ACCENT_2,
    "--item.foreground", "252",
    "--selected.foreground", GUM_ACCENT,
    "--cursor-prefix", "> ",
    "--selected-prefix", "◉ ",
    "--unselected-prefix", "○ ",
    ...(multiple ? ["--no-limit"] : ["--limit", "1"]),
  ]
  const texts = options.map((opt) => `${opt.id}${GUM_SEP}${gumCleanOption(opt.label)}`)
  if (selectedIds.length > 0) {
    const selected = options
      .filter((opt) => selectedIds.includes(opt.id))
      .map((opt) => `${opt.id}${GUM_SEP}${gumCleanOption(opt.label)}`)
    if (selected.length > 0) args.push("--selected", selected.join(","))
  }
  args.push(...texts)
  const res = gumRun(args)
  if (res.status !== 0) return null
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.split(GUM_SEP)[0]!.trim())
    .filter(Boolean)
}

async function ask(question: string, defaultValue = ""): Promise<string> {
  if (!USE_GUM) return await askPlain(question, defaultValue)
  const args = [
    "input", "--header", question,
    "--placeholder", defaultValue ? defaultValue : "Type here…",
    "--prompt", "> ",
    "--prompt.foreground", GUM_ACCENT,
    "--cursor.foreground", GUM_ACCENT_2,
    "--header.foreground", GUM_ACCENT_2,
    "--placeholder.foreground", "240",
    "--width", "72",
  ]
  if (defaultValue) args.push("--value", defaultValue)
  const res = gumRun(args)
  if (res.status !== 0) return defaultValue
  return res.stdout.trim() || defaultValue
}

async function askHidden(question: string): Promise<string> {
  if (!USE_GUM) return await askHiddenPlain(question)
  const args = [
    "input", "--password", "--header", question,
    "--placeholder", "Leave blank to keep existing / skip",
    "--prompt", "> ",
    "--prompt.foreground", GUM_ACCENT,
    "--cursor.foreground", GUM_ACCENT,
    "--header.foreground", GUM_ACCENT_2,
    "--width", "72",
  ]
  const res = gumRun(args)
  if (res.status !== 0) return ""
  return res.stdout.trim()
}

async function askYesNo(question: string, defaultValue = true): Promise<boolean> {
  if (!USE_GUM) return await askYesNoPlain(question, defaultValue)
  const res = gumRun([
    "choose", "--header", question, "--height", "3", "--limit", "1",
    "--cursor.foreground", GUM_ACCENT, "--header.foreground", GUM_ACCENT_2,
    "--selected.foreground", GUM_ACCENT,
    "--selected", defaultValue ? "Yes" : "No",
    "Yes", "No",
  ])
  if (res.status !== 0) return defaultValue
  return res.stdout.trim().toLowerCase().startsWith("yes")
}

async function askList(question: string, defaultValue: string): Promise<string> {
  return await ask(question, defaultValue)
}

async function runInteractive(cfg: InstallerConfig, root: string): Promise<void> {
  gumBanner()

  gumSection("Identity")
  const initialSlug = cfg.slug
  cfg.name = await ask("What should your assistant be called?", cfg.name)
  const derivedSlug = slugifyAssistantName(cfg.name)
  if (cfg.slug === slugifyAssistantName(defaultConfig(root).name) || !cfg.slug) cfg.slug = derivedSlug
  cfg.slug = slugifyAssistantName(await ask("Folder/launcher slug (letters, numbers, dashes)", cfg.slug || derivedSlug))
  cfg.userName = await ask("What should it call you?", cfg.userName)
  cfg.tagline = await ask("Short tagline", cfg.tagline)
  const memoryDefault = cfg.slug !== initialSlug && (cfg.memoryFolder === defaultMemoryFolder(initialSlug) || !cfg.memoryFolder)
    ? defaultMemoryFolder(cfg.slug)
    : (cfg.memoryFolder || defaultMemoryFolder(cfg.slug))
  cfg.memoryFolder = await ask("Memory directory for this assistant (default matches your PC name)", memoryDefault)
  cfg.timezone = await ask("Your timezone (IANA)", cfg.timezone)
  console.log("")

  gumSection("Personality & voice")
  const currentPresetIdx = PERSONALITY_PRESETS.findIndex((p) => p.personality === cfg.personality)
  let presetIdx = Math.max(0, currentPresetIdx >= 0 ? currentPresetIdx : 5)
  if (USE_GUM) {
    const picked = await gumChoose(
      "Pick a personality",
      PERSONALITY_PRESETS.map((p, i) => ({ id: String(i), label: `${p.label} — ${p.description}` })),
      [String(presetIdx)],
      false,
    )
    if (picked?.[0]) {
      const n = parseInt(picked[0], 10)
      if (Number.isFinite(n) && n >= 0 && n < PERSONALITY_PRESETS.length) presetIdx = n
    }
  } else {
    console.log("Personality presets:")
    PERSONALITY_PRESETS.forEach((preset, index) => {
      console.log(`  ${index + 1}. ${preset.label} — ${preset.description}`)
    })
    const presetDefault = currentPresetIdx >= 0 ? String(currentPresetIdx + 1) : "6"
    const presetChoice = await ask("Pick a personality (1-6)", presetDefault)
    presetIdx = Math.max(0, Math.min(PERSONALITY_PRESETS.length - 1, (parseInt(presetChoice, 10) || 1) - 1))
  }
  const preset = PERSONALITY_PRESETS[presetIdx]!
  if (preset.id === "custom") {
    cfg.personality = await ask("Describe the personality and speaking style", cfg.personality || DEFAULT_PERSONALITY)
  } else {
    cfg.personality = preset.personality
  }
  const existingAboutUser = cfg.aboutUser
  const aboutAnswer = await ask("Anything about you it should remember? (optional, one line)", existingAboutUser ? "(keep existing)" : "")
  cfg.aboutUser = aboutAnswer === "(keep existing)" ? existingAboutUser : aboutAnswer
  if (USE_GUM) {
    const pickedVoice = await gumChoose("Voice style", [
      { id: "natural", label: "Natural — balanced, conversational replies" },
      { id: "brief", label: "Brief — one or two crisp sentences" },
      { id: "detailed", label: "Detailed — a little more context" },
    ], [cfg.voiceStyle], false)
    if (pickedVoice?.[0] && ["natural", "brief", "detailed"].includes(pickedVoice[0])) cfg.voiceStyle = pickedVoice[0] as VoiceStyle
  } else {
    cfg.voiceStyle = (await ask("Voice style (natural/brief/detailed)", cfg.voiceStyle)) as VoiceStyle
  }
  if (!["natural", "brief", "detailed"].includes(cfg.voiceStyle)) cfg.voiceStyle = "natural"
  console.log("")

  gumSection("Theme & style")
  if (USE_GUM) {
    const pickedTheme = await gumChoose(
      "Pick a theme",
      THEMES.map((t) => ({ id: t.id, label: `${t.label} — ${t.description}` })),
      [cfg.theme.preset],
      false,
    )
    if (pickedTheme?.[0] && THEMES.some((t) => t.id === pickedTheme[0])) cfg.theme.preset = pickedTheme[0]
  } else {
    THEMES.forEach((theme, index) => console.log(`  ${index + 1}. ${theme.label} — ${theme.description}`))
    const currentThemeIdx = THEMES.findIndex((t) => t.id === cfg.theme.preset)
    const themeChoice = await ask("Pick a theme (1-5)", String(currentThemeIdx >= 0 ? currentThemeIdx + 1 : 1))
    const themeIdx = Math.max(0, Math.min(THEMES.length - 1, (parseInt(themeChoice, 10) || 1) - 1))
    cfg.theme.preset = THEMES[themeIdx]!.id
  }
  cfg.theme.motion = await askYesNo("Enable UI animations and motion?", cfg.theme.motion)
  console.log("")

  gumSection("Tools")
  if (USE_GUM) {
    const pickedPacks = await gumChoose(
      "Select tool packs (Space toggles, Enter confirms)",
      TOOL_PACKS.map((pack) => ({ id: pack.id, label: `${pack.label} — ${pack.description}` })),
      cfg.tools.packs,
      true,
    )
    if (pickedPacks && pickedPacks.length > 0) {
      cfg.tools.packs = Array.from(new Set(pickedPacks.filter((id) => ALL_TOOL_PACK_IDS.includes(id as any))))
    }
  } else {
    console.log("Tool packs (comma-separated numbers or ids, or 'all'):")
    TOOL_PACKS.forEach((pack, index) => {
      const on = cfg.tools.packs.includes(pack.id) ? "x" : " "
      console.log(`  [${on}] ${index + 1}. ${pack.label} (${pack.id}) — ${pack.description}`)
    })
    const currentPackSelection = TOOL_PACKS.map((pack, index) => cfg.tools.packs.includes(pack.id) ? index + 1 : null).filter(Boolean).join(",")
    const packsInput = await ask("Select tool packs", currentPackSelection || "default")
    if (packsInput !== "default") {
      const raw = packsInput.split(",").map((item) => item.trim()).filter(Boolean)
      const selected: string[] = []
      for (const item of raw) {
        if (item.toLowerCase() === "all") { selected.push(...ALL_TOOL_PACK_IDS); break }
        const num = parseInt(item, 10)
        if (Number.isFinite(num) && num >= 1 && num <= TOOL_PACKS.length) selected.push(TOOL_PACKS[num - 1]!.id)
        else if (ALL_TOOL_PACK_IDS.includes(item as any)) selected.push(item)
      }
      if (selected.length > 0) cfg.tools.packs = Array.from(new Set(selected))
    }
  }
  console.log("")

  gumSection("Model providers & models")
  gumNotice("Configure any providers you use. Every configured provider/model is written to OpenCode, so all of them work.")
  if (cfg.providers.length > 0) {
    gumNotice(`Configured: ${cfg.providers.map((provider) => `${provider.id} (${provider.models.map((m) => m.id).join(", ") || "no models"})`).join(" · ")}`)
  }
  let chosenProviderIds: string[] = []
  if (USE_GUM) {
    const pickedProviders = await gumChoose(
      "Pick providers to configure (existing providers are kept)",
      MODEL_PROVIDER_PRESETS.map((p) => ({
        id: p.id,
        label: `${p.label}${p.needsKey ? "" : " (no key needed)"} — ${p.description}`,
      })),
      [],
      true,
    )
    chosenProviderIds = pickedProviders ?? []
  } else {
    MODEL_PROVIDER_PRESETS.forEach((preset, index) => {
      const unavailable = preset.needsKey ? "" : " — no API key needed"
      console.log(`  ${index + 1}. ${preset.label} (${preset.id})${unavailable} — ${preset.description}`)
    })
    console.log("  0. Skip / keep existing providers")
    const providerChoice = await ask("Pick providers to configure (numbers comma-separated, or 0 to skip)", "0")
    chosenProviderIds = Array.from(new Set(
      providerChoice.split(",")
        .map((item) => parseInt(item.trim(), 10))
        .filter((n) => Number.isFinite(n) && n >= 1 && n <= MODEL_PROVIDER_PRESETS.length)
        .map((n) => MODEL_PROVIDER_PRESETS[n - 1]!.id),
    ))
  }
  for (const presetId of Array.from(new Set(chosenProviderIds))) {
    const preset = MODEL_PROVIDER_PRESETS.find((p) => p.id === presetId)
    if (!preset) continue
    console.log(`\nConfiguring ${preset.label}...`)
    let id = preset.id
    let name = preset.label
    let npm = preset.npm
    let baseURL = preset.baseURL ?? ""
    let apiKeyEnv = preset.apiKeyEnv ?? `${preset.id.toUpperCase()}_API_KEY`
    let models = preset.models
    if (preset.id === "custom") {
      id = slugifyAssistantName(await ask("Provider id (used in model refs, e.g. my-provider)", "custom"))
      name = await ask("Display name", id)
      npm = await ask("AI SDK npm package", "@ai-sdk/openai-compatible")
      baseURL = await ask("Base URL (OpenAI-compatible endpoint)", "http://127.0.0.1:8000/v1")
      apiKeyEnv = await ask("API key environment variable name", `${id.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`)
      models = []
    } else if (preset.baseURL) {
      baseURL = await ask("Base URL", baseURL)
    }
    const defaultModels = (preset.id === "custom"
      ? ""
      : preset.models.join(","))
    const modelsInput = await ask("Models to add (comma-separated ids)", defaultModels)
    const modelList = modelsInput.split(",").map((s) => s.trim()).filter(Boolean)
    let existingModels: ProviderModel[] = []
    if (preset.id !== "custom") {
      existingModels = cfg.providers.find((p) => p.id === preset.id)?.models ?? []
    }
    const mergedModels: ProviderModel[] = []
    for (const modelId of [...modelList, ...existingModels.map((m) => m.id)]) {
      if (!mergedModels.some((m) => m.id === modelId)) mergedModels.push({ id: modelId })
    }
    let apiKey = cfg.providers.find((p) => p.id === preset.id)?.apiKey ?? ""
    if (preset.needsKey) {
      const key = await askHidden(`${preset.label} API key (leave blank to keep existing / use env ${apiKeyEnv})`)
      if (key) apiKey = key
    }
    const provider: ProviderConfig = {
      id,
      name,
      npm,
      ...(baseURL ? { baseURL } : {}),
      apiKeyEnv,
      ...(apiKey ? { apiKey } : {}),
      models: mergedModels,
    }
    const at = cfg.providers.findIndex((p) => p.id === id)
    if (at >= 0) cfg.providers[at] = provider
    else cfg.providers.push(provider)
  }

  const allModelRefs = providerModelRefs(cfg.providers)
  console.log("")
  if (allModelRefs.length > 0) {
    console.log("Available model refs from your configured providers:")
    allModelRefs.forEach((ref, index) => console.log(`  ${index + 1}. ${ref}`))
    console.log("Leave any assignment blank to let OpenCode choose automatically; every configured model still works.")
    const pickModel = async (question: string, current: string): Promise<string> => {
      if (USE_GUM) {
        const picked = await gumChoose(
          question,
          [{ id: "__auto__", label: "Auto — let OpenCode choose (all models stay available)" }, ...allModelRefs.map((ref) => ({ id: ref, label: ref }))],
          [current && allModelRefs.includes(current) ? current : "__auto__"],
          false,
        )
        const value = picked?.[0] || "__auto__"
        return value === "__auto__" ? "" : value
      }
      const currentIdx = allModelRefs.indexOf(current)
      const def = currentIdx >= 0 ? String(currentIdx + 1) : ""
      const answer = await ask(question, def)
      if (!answer.trim()) return ""
      if (/^\d+$/.test(answer.trim())) {
        const idx = parseInt(answer.trim(), 10) - 1
        return allModelRefs[idx] ?? ""
      }
      return answer.trim()
    }
    cfg.models.default = await pickModel("Model for normal chat (number or ref, blank = OpenCode chooses)", cfg.models.default)
    cfg.models.reasoning = await pickModel("Model for decisions/reasoning (number or ref, blank = OpenCode chooses)", cfg.models.reasoning)
    cfg.models.subagent = await pickModel("Model for sub-agents (number or ref, blank = OpenCode chooses)", cfg.models.subagent)
  } else {
    console.log("No providers configured yet; OpenCode's built-in providers/models remain available.")
    cfg.models.default = await ask("Optional chat model ref (provider/model, blank = OpenCode chooses)", cfg.models.default)
    cfg.models.reasoning = await ask("Optional reasoning model ref (blank = OpenCode chooses)", cfg.models.reasoning)
    cfg.models.subagent = await ask("Optional subagent model ref (blank = OpenCode chooses)", cfg.models.subagent)
  }
  cfg.models.serverUrl = await ask("Shared OpenCode server URL (blank = auto-discover)", cfg.models.serverUrl)
  if (await askYesNo("Set a shared OpenCode server password now? (stored in .env)", false)) {
    const pw = await askHidden("OpenCode server password (leave blank to keep existing)")
    if (pw) cfg.models.serverPassword = pw
  }
  console.log("")

  gumSection("URLs & search")
  cfg.urls.searxng = await ask("SearXNG URL", cfg.urls.searxng)
  console.log("")

  gumSection("MCP servers (stdio commands)")
  const existingMcps = cfg.mcps ?? []
  console.log(`Current MCP servers: ${existingMcps.length === 0 ? "(none)" : existingMcps.map((m) => m.name).join(", ")}`)
  let workingMcps: McpServer[] = existingMcps.map((m) => ({ ...m, command: [...m.command] }))
  if (existingMcps.length > 0 && !(await askYesNo("Keep current MCP servers?", true))) {
    if (await askYesNo("Clear all existing MCP servers?", false)) workingMcps = []
  }
  let chosenMcpIds: string[] = []
  if (USE_GUM) {
    const pickedMcp = await gumChoose(
      "Pick MCP servers to add (Space toggles, Enter confirms)",
      MCP_CATALOG.map((preset) => {
        const cmd = Array.isArray(preset.command) ? preset.command[0] ?? "" : preset.requires
        const available = Boolean((Bun as any).which?.(cmd))
        return { id: preset.id, label: `${preset.label}${available ? "" : ` (needs ${cmd})`} — ${preset.description}` }
      }),
      [],
      true,
    )
    chosenMcpIds = pickedMcp ?? []
  } else {
    console.log("Available MCP presets:")
    MCP_CATALOG.forEach((preset, index) => {
      const cmd = Array.isArray(preset.command) ? preset.command[0] ?? "" : preset.requires
      const available = Boolean((Bun as any).which?.(cmd))
      console.log(`  ${index + 1}. ${preset.label} (${preset.id})${available ? "" : ` — needs ${cmd} on PATH`} — ${preset.description}`)
    })
    const mcpSelection = await ask("Select MCP presets to add (comma-separated numbers, or none)", "")
    chosenMcpIds = Array.from(new Set(
      mcpSelection.split(",")
        .map((item) => parseInt(item.trim(), 10))
        .filter((n) => Number.isFinite(n) && n >= 1 && n <= MCP_CATALOG.length)
        .map((n) => MCP_CATALOG[n - 1]!.id),
    ))
  }
  for (const presetId of chosenMcpIds) {
    const preset = MCP_CATALOG.find((m) => m.id === presetId)
    if (!preset) continue
    const cmd = Array.isArray(preset.command) ? preset.command : await preset.command(ask)
    if (!cmd || cmd.length === 0) continue
    const env: Record<string, string> = preset.env ? { ...preset.env } : {}
    if (preset.promptSecret) {
      const token = await askHidden(preset.promptSecret.question)
      if (token) cfg.envSecrets[preset.promptSecret.envName] = token
      else if (process.env[preset.promptSecret.envName]) cfg.envSecrets[preset.promptSecret.envName] = process.env[preset.promptSecret.envName]!
    }
    const server: McpServer = {
      name: preset.id,
      type: "stdio",
      command: cmd,
      readOnly: preset.readOnly,
      enabled: true,
      ...(Object.keys(env).length > 0 ? { env } : {}),
    }
    const at = workingMcps.findIndex((m) => m.name === server.name)
    if (at >= 0) workingMcps[at] = server
    else workingMcps.push(server)
  }
  const addCustomMcp = await askYesNo("Add a custom MCP server manually?", false)
  if (addCustomMcp) {
    let addMore = true
    while (addMore) {
      const name = await ask("MCP server name (blank to stop)", "")
      if (!name) break
      const commandLine = await ask("Command to launch server (e.g. npx -y @modelcontextprotocol/server-filesystem /path)", "")
      if (!commandLine.trim()) { console.log("Skipped: command is required."); continue }
      const command = commandLine.trim().split(/\s+/)
      const readOnly = await askYesNo("Treat as read-only (no approval prompts)?", true)
      const envLine = await ask("Environment variables (optional, comma-separated KEY=VALUE)", "")
      const env: Record<string, string> = {}
      for (const pair of envLine.split(",").map((p) => p.trim()).filter(Boolean)) {
        const eq = pair.indexOf("=")
        if (eq > 0) env[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim()
      }
      const server: McpServer = { name, type: "stdio", command, readOnly, enabled: true, ...(Object.keys(env).length ? { env } : {}) }
      const at = workingMcps.findIndex((m) => m.name === name)
      if (at >= 0) workingMcps[at] = server
      else workingMcps.push(server)
      addMore = await askYesNo("Add another custom MCP server?", false)
    }
  }
  cfg.mcps = workingMcps
  console.log("")

  gumSection("Social setup")
  cfg.social.whatsapp = await askYesNo("Enable WhatsApp via OpenWA?", cfg.social.whatsapp)
  if (cfg.social.whatsapp) {
    cfg.urls.openwaApiUrl = await ask("OpenWA API URL", cfg.urls.openwaApiUrl)
    const key = await askHidden("OpenWA API key (leave blank to keep existing)")
    if (key) cfg.urls.openwaApiKey = key
    cfg.social.openwaSessionId = await ask("OpenWA default session id (blank to auto-detect)", cfg.social.openwaSessionId)
  }
  cfg.social.instagram.enabled = await askYesNo("Enable Instagram read-only integration?", cfg.social.instagram.enabled)
  if (cfg.social.instagram.enabled) {
    cfg.social.instagram.username = await ask("Instagram username", cfg.social.instagram.username)
    const pw = await askHidden("Instagram password (leave blank to keep existing)")
    if (pw) cfg.social.instagram.password = pw
  }
  cfg.social.google.enabled = await askYesNo("Enable Google read-only (Gmail/Calendar/Drive)?", cfg.social.google.enabled)
  if (cfg.social.google.enabled) {
    cfg.social.google.clientSecretPath = await ask(
      "Path to Google OAuth desktop client JSON (optional; can add later to database/client_secret.json)",
      cfg.social.google.clientSecretPath,
    )
  }
  console.log("")

  gumSection("Voice")
  cfg.voice.localEnabled = await askYesNo("Use local Kokoro/Whisper voice when available? (off = API/silent)", cfg.voice.localEnabled)
  if (await askYesNo("Set a fallback TTS API key (YarngPT) now?", false)) {
    const key = await askHidden("TTS API key (leave blank to keep existing)")
    if (key) cfg.voice.ttsKey = key
  }
  console.log("")

  // Keep tool packs in sync with the social choices just made.
  if (cfg.social.whatsapp) { if (!cfg.tools.packs.includes("whatsapp")) cfg.tools.packs.push("whatsapp") }
  else cfg.tools.packs = cfg.tools.packs.filter((pack) => pack !== "whatsapp")
  if (cfg.social.instagram.enabled) { if (!cfg.tools.packs.includes("instagram")) cfg.tools.packs.push("instagram") }
  else cfg.tools.packs = cfg.tools.packs.filter((pack) => pack !== "instagram")
  if (cfg.social.google.enabled) { if (!cfg.tools.packs.includes("google")) cfg.tools.packs.push("google") }
  else cfg.tools.packs = cfg.tools.packs.filter((pack) => pack !== "google")
  console.log("")

  gumSection("Install options")
  cfg.autostart = await askYesNo("Start automatically on login?", cfg.autostart)
  cfg.startNow = await askYesNo("Start now after installing?", cfg.startNow)
  console.log("")
}

function writeJson(path: string, value: unknown, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n")
  if (mode) { try { chmodSync(path, mode) } catch {} }
}

function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function launcherStartSh(root: string, slug: string, name: string): string {
  return `#!/bin/sh
# Start ${name} in the background and exit immediately.
export PATH="$HOME/.bun/bin:$HOME/.local/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  [ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh"
fi
ROOT=${shQuote(root)}
UI_DIR="$ROOT/beatrice"
LOG="\${TMPDIR:-/tmp}/${slug}-autostart.log"
LOCK="\${TMPDIR:-/tmp}/${slug}-start.lock"
mkdir -p "\${TMPDIR:-/tmp}"

if command -v flock >/dev/null 2>&1; then
  exec 9>"$LOCK"
  flock -n 9 || exit 0
fi

if pgrep -f "$UI_DIR/node_modules/electron" >/dev/null 2>&1; then
  echo "[$(date '+%Y-%m-%dT%H:%M:%S')] start-${slug}: already running" >>"$LOG"
  exit 0
fi

cd "$UI_DIR" || exit 1
if command -v setsid >/dev/null 2>&1; then
  setsid nohup npm run dev >>"$LOG" 2>&1 </dev/null &
else
  nohup npm run dev >>"$LOG" 2>&1 </dev/null &
fi
echo "[$(date '+%Y-%m-%dT%H:%M:%S')] start-${slug}: launched pid $!" >>"$LOG"
exit 0
`
}

function launcherAwakeSh(root: string, slug: string, name: string): string {
  return `#!/bin/sh
# Wake / open ${name}. If already running, ask the existing Electron window to wake.
export PATH="$HOME/.bun/bin:$HOME/.local/bin:/usr/local/bin:$PATH"
ROOT=${shQuote(root)}
UI_DIR="$ROOT/beatrice"
LOG="\${TMPDIR:-/tmp}/${slug}-awake.log"
mkdir -p "\${TMPDIR:-/tmp}"
echo "[$(date '+%Y-%m-%dT%H:%M:%S')] awake-${slug} called" >>"$LOG"

MAIN_PID=$(pgrep -f "$UI_DIR/node_modules/electron" | head -n 1)
if [ -n "$MAIN_PID" ]; then
  cd "$UI_DIR" || exit 1
  "$UI_DIR/node_modules/.bin/electron" --no-sandbox . >>"$LOG" 2>&1 &
  exit 0
fi

"$ROOT/bin/start-${slug}.sh"
exit 0
`
}

function launcherStartPs1(slug: string, name: string, rootMode: "bin" | "root"): string {
  const rootExpr = rootMode === "bin" ? "(Split-Path -Parent $PSScriptRoot)" : "$PSScriptRoot"
  return `# Start ${name} in the background (Windows PowerShell)
$ErrorActionPreference = "SilentlyContinue"
$Root = ${rootExpr}
$UiDir = Join-Path $Root "beatrice"
$Log = Join-Path $env:TEMP "${slug}-autostart.log"
$env:PATH = "$env:USERPROFILE\\.bun\\bin;$env:PATH"
$existing = Get-CimInstance Win32_Process -Filter "name='electron.exe'" | Where-Object { $_.CommandLine -like "*$UiDir*" }
if ($existing) {
  Write-Host "${name.replace(/"/g, '`"')} is already running"
  exit 0
}
Start-Process -FilePath "cmd.exe" -ArgumentList "/c", "npm run dev >> \`"$Log\`" 2>&1" -WorkingDirectory $UiDir -WindowStyle Hidden
Write-Host "Launched ${name.replace(/"/g, '`"')}"
`
}

function launcherAwakePs1(slug: string, name: string, rootMode: "bin" | "root"): string {
  const rootExpr = rootMode === "bin" ? "(Split-Path -Parent $PSScriptRoot)" : "$PSScriptRoot"
  return `# Wake / open ${name} (Windows PowerShell)
$ErrorActionPreference = "SilentlyContinue"
$Root = ${rootExpr}
$UiDir = Join-Path $Root "beatrice"
$Electron = Join-Path $UiDir "node_modules\\electron\\dist\\electron.exe"
$running = Get-CimInstance Win32_Process -Filter "name='electron.exe'" | Where-Object { $_.CommandLine -like "*$UiDir*" }
if ($running -and (Test-Path $Electron)) {
  Start-Process -FilePath $Electron -ArgumentList "." -WorkingDirectory $UiDir
  exit 0
}
$startScript = Join-Path $Root "bin\\start-${slug}.ps1"
& $startScript
`
}

function launcherCmd(kind: "start" | "awake", slug: string): string {
  const binPs1 = `%~dp0bin\\${kind}-${slug}.ps1`
  return `@echo off\r\npowershell -NoProfile -ExecutionPolicy Bypass -File "${binPs1}" %*\r\n`
}

function writeLaunchers(root: string, cfg: InstallerConfig): string[] {
  const written: string[] = []
  const binDir = join(root, "bin")
  mkdirSync(binDir, { recursive: true })
  const write = (path: string, content: string, mode?: number) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
    if (mode) { try { chmodSync(path, mode) } catch {} }
    written.push(path)
  }
  const name = cfg.name
  const slug = cfg.slug
  const startSh = launcherStartSh(root, slug, name)
  const awakeSh = launcherAwakeSh(root, slug, name)
  const startPs1Bin = launcherStartPs1(slug, name, "bin")
  const awakePs1Bin = launcherAwakePs1(slug, name, "bin")

  // bin/ scripts for every OS
  write(join(binDir, `start-${slug}.sh`), startSh, 0o755)
  write(join(binDir, `awake-${slug}.sh`), awakeSh, 0o755)
  write(join(binDir, `start-${slug}.command`), `#!/bin/bash\nexec "$(dirname "$0")/start-${slug}.sh" "$@"\n`, 0o755)
  write(join(binDir, `awake-${slug}.command`), `#!/bin/bash\nexec "$(dirname "$0")/awake-${slug}.sh" "$@"\n`, 0o755)
  write(join(binDir, `start-${slug}.ps1`), startPs1Bin)
  write(join(binDir, `awake-${slug}.ps1`), awakePs1Bin)
  write(join(binDir, `start-${slug}.cmd`), `@echo off\r\npowershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-${slug}.ps1" %*\r\n`)
  write(join(binDir, `awake-${slug}.cmd`), `@echo off\r\npowershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0awake-${slug}.ps1" %*\r\n`)

  // Root launchers for the chosen slug (do not clobber existing unless forced)
  const rootFiles: Array<[string, string, number?]> = [
    [`start-${slug}.sh`, startSh, 0o755],
    [`awake-${slug}.sh`, awakeSh, 0o755],
    [`start-${slug}.command`, `#!/bin/bash\nexec "$(dirname "$0")/bin/start-${slug}.sh" "$@"\n`, 0o755],
    [`awake-${slug}.command`, `#!/bin/bash\nexec "$(dirname "$0")/bin/awake-${slug}.sh" "$@"\n`, 0o755],
    [`start-${slug}.ps1`, `$script = Join-Path $PSScriptRoot "bin\\start-${slug}.ps1"\n& $script @args\n`],
    [`awake-${slug}.ps1`, `$script = Join-Path $PSScriptRoot "bin\\awake-${slug}.ps1"\n& $script @args\n`],
    [`start-${slug}.cmd`, launcherCmd("start", slug)],
    [`awake-${slug}.cmd`, launcherCmd("awake", slug)],
  ]
  for (const [file, content, mode] of rootFiles) {
    const path = join(root, file)
    if (existsSync(path) && !cfg.forceLaunchers) continue
    write(path, content, mode)
  }
  return written
}

function installAutostart(cfg: InstallerConfig, root: string): string | null {
  if (!cfg.autostart) return null
  const slug = cfg.slug
  const startScript = join(root, "bin", `start-${slug}.sh`)
  if (osPlatform() === "darwin") {
    const dir = join(homedir(), "Library", "LaunchAgents")
    mkdirSync(dir, { recursive: true })
    const plistPath = join(dir, `com.${slug}.assistant.plist`)
    const escaped = startScript.replace(/&/g, "&amp;")
    writeFileSync(plistPath, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.${slug}.assistant</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>${escaped}</string></array>
  <key>RunAtLoad</key><true/>
</dict></plist>
`)
    return plistPath
  }
  if (osPlatform() === "win32") {
    const dir = join(homedir(), "AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs", "Startup")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${cfg.slug}-assistant.cmd`)
    writeFileSync(file, `@echo off\r\npowershell -NoProfile -ExecutionPolicy Bypass -File "${join(root, "bin", `start-${slug}.ps1`)}"\r\n`)
    return file
  }
  const dir = join(homedir(), ".config", "autostart")
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${slug}.desktop`)
  writeFileSync(file, `[Desktop Entry]
Type=Application
Name=${cfg.name}
Comment=Start ${cfg.name} assistant
Exec=${startScript}
Terminal=false
X-GNOME-Autostart-enabled=true
`)
  return file
}

function redactConfig(cfg: InstallerConfig): Record<string, any> {
  const redact = (value: string) => (value ? "***" : "")
  return {
    ...cfg,
    models: { ...cfg.models, serverPassword: redact(cfg.models.serverPassword) },
    providers: cfg.providers.map((provider) => ({ ...provider, apiKey: redact(provider.apiKey ?? "") })),
    envSecrets: Object.fromEntries(Object.entries(cfg.envSecrets).map(([key, value]) => [key, redact(value)])),
    urls: { ...cfg.urls, openwaApiKey: redact(cfg.urls.openwaApiKey) },
    social: {
      ...cfg.social,
      instagram: { ...cfg.social.instagram, password: redact(cfg.social.instagram.password) },
    },
    voice: { ...cfg.voice, ttsKey: redact(cfg.voice.ttsKey) },
  }
}

function stripJsonComments(input: string): string {
  let out = ""
  let inString = false
  let quote = ""
  let inLine = false
  let inBlock = false
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!
    const next = input[i + 1]
    if (inLine) {
      if (ch === "\n") { inLine = false; out += ch }
      continue
    }
    if (inBlock) {
      if (ch === "*" && next === "/") { inBlock = false; i += 1 }
      continue
    }
    if (inString) {
      out += ch
      if (ch === "\\") { out += next ?? ""; i += 1; continue }
      if (ch === quote) inString = false
      continue
    }
    if (ch === "\"" || ch === "'") { inString = true; quote = ch; out += ch; continue }
    if (ch === "/" && next === "/") { inLine = true; i += 1; continue }
    if (ch === "/" && next === "*") { inBlock = true; i += 1; continue }
    out += ch
  }
  return out.replace(/,\s*([}\]])/g, "$1")
}

function syncOpenCodeProviders(providers: ProviderConfig[]): { path: string | null; envPath: string | null } {
  const configured = providers.filter((provider) => provider.models.length > 0)
  if (configured.length === 0) return { path: null, envPath: null }
  const dir = join(homedir(), ".config", "opencode")
  mkdirSync(dir, { recursive: true })
  const jsoncPath = join(dir, "opencode.jsonc")
  const jsonPath = join(dir, "opencode.json")
  const targetPath = existsSync(jsoncPath) ? jsoncPath : existsSync(jsonPath) ? jsonPath : jsonPath
  let doc: any = {}
  if (existsSync(targetPath)) {
    try {
      const raw = readFileSync(targetPath, "utf8")
      doc = JSON.parse(stripJsonComments(raw))
      if (!doc || typeof doc !== "object") doc = {}
    } catch (err) {
      console.warn(`Could not parse ${targetPath}: ${err instanceof Error ? err.message : String(err)} — provider entries kept in database/providers.json only.`)
      return { path: null, envPath: null }
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, "-")
    try { writeFileSync(`${targetPath}.backup-${stamp}`, readFileSync(targetPath, "utf8")) } catch {}
  }
  doc.$schema = doc.$schema ?? "https://opencode.ai/config.json"
  doc.provider = doc.provider && typeof doc.provider === "object" ? doc.provider : {}
  const envUpdates: Record<string, string | undefined> = {}
  for (const provider of configured) {
    const options: Record<string, any> = {}
    if (provider.baseURL) options.baseURL = provider.baseURL
    if (provider.apiKeyEnv) options.apiKey = `{env:${provider.apiKeyEnv}}`
    doc.provider[provider.id] = {
      name: provider.name || provider.id,
      npm: provider.npm || "@ai-sdk/openai-compatible",
      ...(Object.keys(options).length > 0 ? { options } : {}),
      models: Object.fromEntries(provider.models.map((model) => [model.id, { name: model.name || model.id }])),
    }
    if (provider.apiKey && provider.apiKey !== "***" && provider.apiKeyEnv) {
      envUpdates[provider.apiKeyEnv] = provider.apiKey
    }
  }
  writeFileSync(targetPath, JSON.stringify(doc, null, 2) + "\n")
  const opencodeEnv = join(dir, ".env")
  let envPath: string | null = null
  if (Object.keys(envUpdates).length > 0) {
    upsertEnvFile(opencodeEnv, envUpdates)
    envPath = opencodeEnv
  }
  return { path: targetPath, envPath }
}

function validateConfig(cfg: InstallerConfig): string[] {
  const errors: string[] = []
  if (!cfg.name.trim()) errors.push("Assistant name is required.")
  if (!/^[a-z0-9][a-z0-9-]*$/.test(cfg.slug)) errors.push(`Invalid slug "${cfg.slug}" (use lowercase letters, numbers, dashes).`)
  if (!["natural", "brief", "detailed"].includes(cfg.voiceStyle)) errors.push(`Invalid voiceStyle "${cfg.voiceStyle}".`)
  if (!THEMES.some((theme) => theme.id === cfg.theme.preset)) {
    errors.push(`Unknown theme "${cfg.theme.preset}". Valid themes: ${THEMES.map((t) => t.id).join(", ")}`)
  }
  if (cfg.tools.packs.length === 0) errors.push("Select at least one tool pack.")
  if (cfg.tools.packs.includes("shell") && !cfg.tools.packs.includes("core")) errors.push("The core pack is required alongside shell.")
  if (!/^[A-Za-z_+\-/]+$/.test(cfg.timezone)) errors.push(`Invalid timezone "${cfg.timezone}".`)
  return errors
}

function planWrites(cfg: InstallerConfig, root: string): string[] {
  const out: string[] = []
  out.push(`Profile: ${join(root, "database", "profile.json")}`)
  out.push(`Providers: ${join(root, "database", "providers.json")}${cfg.providers.length ? ` (${cfg.providers.map((p) => p.id).join(", ")})` : " (none configured)"}`)
  if (cfg.providers.length > 0) out.push("OpenCode config: merge configured providers into ~/.config/opencode/opencode.jsonc|json")
  out.push(`Settings: ${join(root, "database", "settings.json")}`)
  out.push(`MCP servers: ${join(root, "database", "mcp-servers.json")}${cfg.mcps ? " (replace)" : " (keep existing / defaults)"}`)
  out.push(`Environment: ${join(root, ".env")}`)
  out.push(`UI profile: ${join(root, "beatrice", "public", "profile.json")}`)
  out.push(`Memory directory: ${expandHome(cfg.memoryFolder)}`)
  if (cfg.social.google.enabled && cfg.social.google.clientSecretPath) {
    out.push(`Google client secret: copy ${cfg.social.google.clientSecretPath} -> database/client_secret.json`)
  }
  if (cfg.launchers) {
    out.push(`Launchers: bin/start-${cfg.slug}.{sh,command,ps1,cmd}, bin/awake-${cfg.slug}.{sh,command,ps1,cmd}, plus root wrappers`)
  }
  if (cfg.autostart) out.push(`Autostart entry for ${osPlatform()}`)
  if (cfg.startNow) out.push(`Start ${cfg.name} after install`)
  return out
}

function applyInstall(cfg: InstallerConfig, root: string): void {
  const now = new Date().toISOString()
  const memoryDir = expandHome(cfg.memoryFolder)

  // 1. Profile
  const profilePath = join(root, "database", "profile.json")
  const existingProfile = readJson<any>(profilePath, {})
  const profile: AssistantProfile & Record<string, any> = {
    ...existingProfile,
    name: cfg.name,
    slug: cfg.slug,
    tagline: cfg.tagline,
    userName: cfg.userName,
    personality: cfg.personality,
    aboutUser: cfg.aboutUser,
    voiceStyle: cfg.voiceStyle,
    theme: { preset: cfg.theme.preset, motion: cfg.theme.motion },
    tools: { enabledPacks: cfg.tools.packs },
    models: {
      default: cfg.models.default || undefined,
      reasoning: cfg.models.reasoning || undefined,
      subagent: cfg.models.subagent || undefined,
    },
    memoryFolder: cfg.memoryFolder,
    createdAt: existingProfile.createdAt || now,
    updatedAt: now,
    installedBy: "installer/wizard.ts",
  }
  writeJson(profilePath, profile)

  // 2. Settings merge
  const settingsPath = join(root, "database", "settings.json")
  const settingsDoc = readJson<{ settings?: Record<string, any> }>(settingsPath, { settings: {} })
  const currentSettings = { ...(settingsDoc.settings ?? {}) }
  const envPath = join(root, ".env")
  const existingEnv = parseEnvFile(envPath)
  currentSettings.USER_TIMEZONE = cfg.timezone
  currentSettings.VOICE_STYLE = cfg.voiceStyle
  currentSettings.ENABLED_TOOL_PACKS = cfg.tools.packs
  currentSettings.ALLOW_WEB_SEARCH = cfg.tools.packs.includes("web")
  currentSettings.ALLOW_SHELL = cfg.tools.packs.includes("shell")
  currentSettings.SEARXNG_URL = cfg.urls.searxng || "http://127.0.0.1:8080"
  if (cfg.urls.openwaApiUrl) currentSettings.OPENWA_API_URL = cfg.urls.openwaApiUrl
  if (cfg.urls.openwaApiKey && cfg.urls.openwaApiKey !== "***") currentSettings.OPENWA_API_KEY = cfg.urls.openwaApiKey
  else if (cfg.urls.openwaApiKey === "" && currentSettings.OPENWA_API_KEY === undefined) currentSettings.OPENWA_API_KEY = null
  if (cfg.social.openwaSessionId) currentSettings.OPENWA_DEFAULT_SESSION_ID = cfg.social.openwaSessionId
  writeJson(settingsPath, { ...settingsDoc, settings: currentSettings })

  // 3. MCP servers
  const mcpPath = join(root, "database", "mcp-servers.json")
  if (cfg.mcps !== null) writeJson(mcpPath, cfg.mcps)
  else if (!existsSync(mcpPath)) writeJson(mcpPath, [])

  // 3b. Providers config (secrets stay in .env; provider entries merged into OpenCode config)
  const providersPath = join(root, "database", "providers.json")
  writeJson(providersPath, cfg.providers.map((provider) => ({
    id: provider.id,
    name: provider.name,
    npm: provider.npm,
    ...(provider.baseURL ? { baseURL: provider.baseURL } : {}),
    apiKeyEnv: provider.apiKeyEnv,
    models: provider.models,
  })))

  // 4. .env merge (preserve unrelated keys; keep existing secrets when blank)
  const envUpdates: Record<string, string | undefined> = {
    OPENCODE_MODEL: cfg.models.default,
    OPENCODE_REASONING_MODEL: cfg.models.reasoning,
    OPENCODE_SUBAGENT_MODEL: cfg.models.subagent,
    OPENCODE_TIMEOUT_MS: String(cfg.models.timeoutMs),
    OPENCODE_CLI_TIMEOUT_MS: String(cfg.models.cliTimeoutMs),
    OPENCODE_SERVER_URL: cfg.models.serverUrl || undefined,
    SEARXNG_URL: cfg.urls.searxng || "http://127.0.0.1:8080",
    TTS_LOCAL_ENABLED: cfg.voice.localEnabled ? "1" : "0",
    STT_LOCAL_ENABLED: cfg.voice.localEnabled ? "1" : "0",
  }
  for (const [key, value] of Object.entries(cfg.envSecrets)) {
    if (value && value !== "***") envUpdates[key] = value
  }
  for (const provider of cfg.providers) {
    if (provider.apiKey && provider.apiKey !== "***" && provider.apiKeyEnv) {
      envUpdates[provider.apiKeyEnv] = provider.apiKey
    }
  }
  if (cfg.models.serverPassword && cfg.models.serverPassword !== "***") envUpdates.OPENCODE_SERVER_PASSWORD = cfg.models.serverPassword
  if (cfg.voice.ttsKey && cfg.voice.ttsKey !== "***") envUpdates.TTS_KEY = cfg.voice.ttsKey
  if (cfg.social.instagram.username) envUpdates.IG_USERNAME = cfg.social.instagram.username
  if (cfg.social.instagram.password && cfg.social.instagram.password !== "***") envUpdates.IG_PASSWORD = cfg.social.instagram.password
  if (cfg.social.instagram.enabled && !envUpdates.IG_USERNAME && existingEnv.IG_USERNAME) envUpdates.IG_USERNAME = existingEnv.IG_USERNAME
  upsertEnvFile(envPath, envUpdates)

  // 5. UI-safe profile copy
  writeJson(join(root, "beatrice", "public", "profile.json"), {
    name: cfg.name,
    slug: cfg.slug,
    tagline: cfg.tagline,
    userName: cfg.userName,
    personality: cfg.personality,
    voiceStyle: cfg.voiceStyle,
    theme: cfg.theme,
    tools: cfg.tools,
    models: { default: cfg.models.default, reasoning: cfg.models.reasoning, subagent: cfg.models.subagent },
    memoryFolder: cfg.memoryFolder,
  })

  // 6. Memory directory for the user/assistant
  mkdirSync(memoryDir, { recursive: true })
  const readmePath = join(memoryDir, "README.md")
  if (!existsSync(readmePath)) {
    writeFileSync(
      readmePath,
      [
        "---",
        `title: "${cfg.name} Memory"`,
        `created: "${now.slice(0, 16).replace("T", " ")} UTC"`,
        `updated: "${now.slice(0, 16).replace("T", " ")} UTC"`,
        `tags: ["${cfg.slug}", "memory"]`,
        "---",
        `# ${cfg.name} Memory`,
        "",
        `${cfg.name}'s own memory folder. Notes here are added and edited automatically during conversations.`,
        "",
      ].join("\n"),
    )
  }

  // 7. Google client secret copy
  if (cfg.social.google.enabled && cfg.social.google.clientSecretPath) {
    const src = resolve(root, expandHome(cfg.social.google.clientSecretPath))
    const dest = join(root, "database", "client_secret.json")
    if (existsSync(src) && resolve(src) !== resolve(dest)) {
      copyFileSync(src, dest)
      try { chmodSync(dest, 0o600) } catch {}
    }
  }

  // 7b. Sync providers into OpenCode config (backup kept; no-op when no providers configured)
  let opencodeSync: { path: string | null; envPath: string | null } = { path: null, envPath: null }
  try {
    opencodeSync = syncOpenCodeProviders(cfg.providers)
  } catch (err) {
    console.warn(`Warning: could not sync providers to OpenCode config: ${err instanceof Error ? err.message : String(err)}`)
  }

  // 8. Launchers + autostart
  if (cfg.launchers) writeLaunchers(root, cfg)
  const autostartPath = installAutostart(cfg, root)

  // 9. Summary
  console.log("\n=== Installed ===")
  console.log(`Assistant: ${cfg.name} (${cfg.slug})`)
  console.log(`User: ${cfg.userName}`)
  console.log(`Personality: ${cfg.personality.slice(0, 90)}${cfg.personality.length > 90 ? "…" : ""}`)
  console.log(`Voice style: ${cfg.voiceStyle} | Theme: ${cfg.theme.preset} (motion ${cfg.theme.motion ? "on" : "off"})`)
  console.log(`Tool packs: ${cfg.tools.packs.join(", ")}`)
  console.log(`Providers: ${cfg.providers.length === 0 ? "none configured (OpenCode providers untouched)" : cfg.providers.map((p) => `${p.id}[${p.models.map((m) => m.id).join(", ")}]`).join("; ")}`)
  if (opencodeSync.path) {
    console.log(`OpenCode config updated: ${opencodeSync.path} (backup saved next to it) — restart OpenCode/app to load new providers.`)
    if (opencodeSync.envPath) console.log(`Provider keys saved: ${opencodeSync.envPath}`)
  }
  console.log(`Memory directory: ${memoryDir}`)
  console.log(`Profile: database/profile.json`)
  console.log(`MCP servers: ${cfg.mcps === null ? "kept existing" : `${cfg.mcps.length} configured`}`)
  if (autostartPath) console.log(`Autostart: ${autostartPath}`)
  if (cfg.launchers) {
    const startHint = osPlatform() === "win32"
      ? `bin\\awake-${cfg.slug}.cmd`
      : osPlatform() === "darwin"
        ? `bin/start-${cfg.slug}.command (or bin/awake-${cfg.slug}.sh)`
        : `bin/start-${cfg.slug}.sh (wake: bin/awake-${cfg.slug}.sh)`
    console.log(`Start: ${startHint}`)
  }
  if (cfg.social.whatsapp) {
    console.log("WhatsApp: start the stack, then scan the QR code in the app window (OpenWA).")
  }
  if (cfg.social.instagram.enabled) {
    console.log(`Instagram: credentials saved${cfg.social.instagram.username ? ` for ${cfg.social.instagram.username}` : ""}. Requires tools/instagram/.venv with instagrapi.`)
  }
  if (cfg.social.google.enabled) {
    if (!existsSync(join(root, "database", "client_secret.json"))) {
      console.log("Google: add your OAuth desktop client JSON to database/client_secret.json, then run: bun run util/googleAuth.ts")
    } else if (!existsSync(join(root, "database", "google-token.json"))) {
      console.log("Google: client secret found. Finish connecting with: bun run util/googleAuth.ts")
    } else {
      console.log("Google: already authorized.")
    }
  }
  console.log("")

  // 10. Optional start
  if (cfg.startNow) {
    console.log(`Starting ${cfg.name}...`)
    if (osPlatform() === "win32") {
      const script = join(root, "bin", `start-${cfg.slug}.ps1`)
      const child = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], { detached: true, stdio: "ignore" })
      child.unref()
    } else {
      const script = join(root, "bin", `start-${cfg.slug}.sh`)
      const child = spawn("/bin/sh", [script], { detached: true, stdio: "ignore" })
      child.unref()
    }
  }
}

async function main(): Promise<void> {
  let cli: CliArgs
  try {
    cli = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`)
    console.error("Run ./install.sh --help for usage.")
    process.exit(1)
  }
  if (cli.help) { printHelp(); return }
  if (cli.listTools) {
    console.log("\nTool packs:")
    for (const pack of TOOL_PACKS) {
      console.log(`  ${pack.id.padEnd(12)} ${pack.label}${pack.defaultEnabled ? " (default)" : ""}`)
      console.log(`               ${pack.description}`)
    }
    console.log("")
    return
  }
  if (cli.listThemes) {
    console.log("\nThemes:")
    for (const theme of THEMES) console.log(`  ${theme.id.padEnd(10)} ${theme.label} — ${theme.description}`)
    console.log("")
    return
  }
  if (cli.listProviders) {
    console.log("\nModel provider presets:")
    for (const provider of MODEL_PROVIDER_PRESETS) {
      console.log(`  ${provider.id.padEnd(12)} ${provider.label} — ${provider.description}`)
      console.log(`               npm: ${provider.npm}${provider.baseURL ? ` | baseURL: ${provider.baseURL}` : ""}${provider.apiKeyEnv ? ` | key env: ${provider.apiKeyEnv}` : " | no key"}`)
      if (provider.models.length) console.log(`               models: ${provider.models.join(", ")}`)
    }
    console.log("\nMCP catalog:")
    for (const mcp of MCP_CATALOG) {
      console.log(`  ${mcp.id.padEnd(20)} ${mcp.label} — ${mcp.description} (needs ${mcp.requires})`)
    }
    console.log("")
    return
  }

  const root = cli.root
  const cfg = defaultConfig(root)

  let rawFileConfig: any = null
  if (cli.configPath) {
    const configPath = resolve(root, cli.configPath)
    if (!existsSync(configPath)) {
      console.error(`Config file not found: ${configPath}`)
      process.exit(1)
    }
    try {
      rawFileConfig = JSON.parse(readFileSync(configPath, "utf8"))
      applyRawConfig(cfg, rawFileConfig)
    } catch (err) {
      console.error(`Could not read config ${configPath}: ${err instanceof Error ? err.message : String(err)}`)
      process.exit(1)
    }
  }
  applyFlags(cfg, cli.flags)
  // Re-normalize slug and defaults after flags/config.
  cfg.slug = slugifyAssistantName(cfg.slug || cfg.name)
  const priorConfig = defaultConfig(root)
  const explicitMemoryFolder = Boolean(
    (rawFileConfig && (rawFileConfig.memoryFolder || rawFileConfig.memoryDirectory))
    || cli.flags["memory-folder"] !== undefined,
  )
  if (!explicitMemoryFolder) {
    const oldDefault = defaultMemoryFolder(priorConfig.slug)
    if (!cfg.memoryFolder.trim() || (cfg.slug !== priorConfig.slug && (cfg.memoryFolder === priorConfig.memoryFolder || cfg.memoryFolder === oldDefault))) {
      cfg.memoryFolder = defaultMemoryFolder(cfg.slug)
    }
  }
  if (!cfg.memoryFolder.trim()) cfg.memoryFolder = defaultMemoryFolder(cfg.slug)

  const forceInteractive = cli.flags.interactive === true
  const interactive = !cli.nonInteractive
    && !cli.dryRun
    && !cli.printConfig
    && (forceInteractive || (!cli.configPath && Boolean(process.stdin.isTTY)))

  if (cli.printConfig) {
    console.log(JSON.stringify(redactConfig(cfg), null, 2))
    return
  }

  if (interactive) {
    await runInteractive(cfg, root)
  } else if (!cli.nonInteractive && !cli.configPath && !cli.dryRun) {
    console.log("Non-interactive terminal detected — using defaults (pass --config or run in a TTY to configure).")
  }

  // Post-interactive normalization.
  cfg.slug = slugifyAssistantName(cfg.slug || cfg.name)
  if (!cfg.memoryFolder.trim()) cfg.memoryFolder = defaultMemoryFolder(cfg.slug)
  if (cfg.social.instagram.enabled && !cfg.tools.packs.includes("instagram")) cfg.tools.packs.push("instagram")
  if (cfg.social.google.enabled && !cfg.tools.packs.includes("google")) cfg.tools.packs.push("google")
  if (cfg.social.whatsapp && !cfg.tools.packs.includes("whatsapp")) cfg.tools.packs.push("whatsapp")

  const errors = validateConfig(cfg)
  if (errors.length > 0) {
    console.error("\nConfiguration errors:")
    for (const err of errors) console.error(`  - ${err}`)
    process.exit(1)
  }

  if (cli.dryRun) {
    console.log("\nDry run — no files written. Planned changes:")
    for (const line of planWrites(cfg, root)) console.log(`  - ${line}`)
    console.log("\nResolved config:")
    console.log(JSON.stringify(redactConfig(cfg), null, 2))
    return
  }

  applyInstall(cfg, root)
  if (USE_GUM) {
    const startHint = osPlatform() === "win32"
      ? `bin\\start-${cfg.slug}.ps1  ·  wake: Alt+B`
      : osPlatform() === "darwin"
        ? `bin/start-${cfg.slug}.command  ·  wake: Alt+B`
        : `bin/start-${cfg.slug}.sh  ·  wake: Alt+B`
    gumSuccess(cfg.name, [
      `Start: ${startHint}`,
      `Memory: ${expandHome(cfg.memoryFolder)}`,
      `Edit later: rerun ./install.sh or update database/profile.json`,
    ])
  }
  if (rl) rl.close()
}

main().catch((err) => {
  console.error(`Installer failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`)
  if (rl) rl.close()
  process.exit(1)
})
