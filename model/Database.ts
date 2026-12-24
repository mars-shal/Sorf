
import { JSONFilePreset } from "lowdb/node"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { embed } from "../util/embedding"
import { cosineSimilarity } from "../util/vectorSearch"

export type Node = {
  id: string
  name: string
  content: string
  parent: string | null
  children: string[]
  vector_id: number[] | null
  chronological_ids: string[]
  similarity_id: string[]
  keyword: string
  keyword_vector_id: number[] | null
  createdAt: string
}

type MemorySchema = {
  nodes: Node[]
  node?: Node[]
}

const SIMILARITY_THRESHOLD = 0.75
const SEMANTIC_LIMIT = 8
const EXPANSION_LIMIT = 4
const RETRIEVAL_LIMIT = 8
const RRF_K = 60
const DATABASE_DIR = join(process.cwd(), "database")
const MEMORY_PATH = join(DATABASE_DIR, "memory.json")
const SETTINGS_PATH = join(DATABASE_DIR, "settings.json")

export class Memory {
  private db!: Awaited<ReturnType<typeof JSONFilePreset<MemorySchema>>>
  private constructor() { }
  
  static async create(): Promise<Memory> {
    const instance = new Memory()
    instance.db = await JSONFilePreset<MemorySchema>(MEMORY_PATH, { nodes: [] })
    await instance.ensureSchema()
    return instance
  }

  private async ensureSchema(): Promise<void> {
    await this.db.read()
    let changed = false

    if (!Array.isArray(this.db.data.nodes)) {
      this.db.data.nodes = Array.isArray(this.db.data.node) ? this.db.data.node : []
      changed = true
    }

    if ("node" in this.db.data) {
      delete this.db.data.node
      changed = true
    }

    if (changed) await this.db.write()
  }

  async upsert(node: Node): Promise<void> {
    await this.db.read()
    await this.ensureSchema()
    const index = this.db.data.nodes.findIndex(n => n.id === node.id)
    if (index >= 0) {
      this.db.data.nodes[index] = node
    } else {
      this.db.data.nodes.push(node)
    }
    await this.db.write()
  }

  private dedupe(nodes: Node[]): Node[] {
    const seen = new Set<string>()
    return nodes.filter(node => {
      if (seen.has(node.id)) return false
      seen.add(node.id)
      return true
    })
  }

  private rrf(lists: Node[][], limit = RETRIEVAL_LIMIT): Node[] {
    const scores = new Map<string, { node: Node; score: number }>()

    for (const list of lists) {
      list.forEach((node, index) => {
        const current = scores.get(node.id) ?? { node, score: 0 }
        current.score += 1 / (RRF_K + index + 1)
        scores.set(node.id, current)
      })
    }

    return [...scores.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(entry => entry.node)
  }

  private async semantic_search(nodes: Node[], queryVector: number[], limit = SEMANTIC_LIMIT): Promise<Node[]> {
    const scored = nodes
      .filter(n => n.vector_id)
      .map(n => ({
        node: n,
        score: cosineSimilarity(queryVector, n.vector_id!)
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(entry => entry.node)
   
    return scored
  }

  private tokenize(value: string): string[] {
    return value
      .toLowerCase()
      .split(/[^a-z0-9@._+-]+/i)
      .map(token => token.trim())
      .filter(token => token.length > 2)
  }

  private lexical_search(nodes: Node[], query: string, limit = SEMANTIC_LIMIT): Node[] {
    const queryTerms = new Set(this.tokenize(query))
    if (queryTerms.size === 0) return []

    return nodes
      .map(node => {
        const haystack = `${node.name} ${node.keyword} ${node.content}`.toLowerCase()
        let score = 0
        for (const term of queryTerms) {
          if (haystack.includes(term)) score += term.includes("@") ? 3 : 1
        }
        return { node, score }
      })
      .filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score || Date.parse(b.node.createdAt) - Date.parse(a.node.createdAt))
      .slice(0, limit)
      .map(entry => entry.node)
  }

  private async chronological_search(nodes: Node[], node: Node, limit = EXPANSION_LIMIT): Promise<Node[]> {
    const chronologicalNodes = node.chronological_ids
      .map(id => nodes.find(n => n.id === id))
      .filter((n): n is Node => n !== undefined)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, limit)
    return chronologicalNodes
  }

  private async semantic_neighborhood(nodes: Node[], node: Node, limit = EXPANSION_LIMIT): Promise<Node[]> {
    const neighboringNodes = node.similarity_id
      .map(id => nodes.find(n => n.id === id))
      .filter((n): n is Node => n !== undefined)
      .slice(0, limit)
    return neighboringNodes
  }

  async recent(limit = EXPANSION_LIMIT): Promise<Node[]> {
    await this.db.read()
    await this.ensureSchema()
    return [...this.db.data.nodes]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, limit)
  }
  
  
  async retrieve(query: string): Promise<Node[]> {
    await this.db.read()
    await this.ensureSchema()
    const nodes = this.db.data.nodes
    let semantic: Node[] = []
    try {
      const queryVector = await embed(query)
      semantic = await this.semantic_search(nodes, queryVector)
    } catch (err) {
      console.error("[MemoryDB] semantic retrieval failed:", err)
    }
    const lexical = this.lexical_search(nodes, query)
    const recent = await this.recent(EXPANSION_LIMIT)
    const chronological = this.dedupe(
      (await Promise.all(semantic.map(node => this.chronological_search(nodes, node)))).flat()
    )
    const neighborhood = this.dedupe(
      (await Promise.all(semantic.map(node => this.semantic_neighborhood(nodes, node)))).flat()
    )

    return this.rrf([lexical, semantic, chronological, neighborhood, recent])
  }

  async grow(): Promise<void> {
    await this.db.read()
    await this.ensureSchema()
    const nodes = this.db.data.nodes.filter((n): n is Node & { vector_id: number[]; keyword_vector_id: number[] } =>
      n.vector_id !== null && n.keyword_vector_id !== null
    )
    if (nodes.length === 0) return

    // Precompute norms once: the Cauchy–Schwarz upper bound on the combined
    // cosine lets us skip the 768-dim dot product for most pairs.
    const norms = new Map<string, { normA: number; normK: number; normC: number }>()
    for (const node of nodes) {
      let normA = 0, normK = 0
      for (const value of node.vector_id) normA += value * value
      for (const value of node.keyword_vector_id) normK += value * value
      norms.set(node.id, {
        normA: Math.sqrt(normA),
        normK: Math.sqrt(normK),
        normC: Math.sqrt(normA + normK),
      })
    }

    const links = new Map<string, Set<string>>(
      nodes.map((node) => [node.id, new Set(node.similarity_id)])
    )
    let changed = false

    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i]!
      const na = norms.get(a.id)!
      const seenA = links.get(a.id)!
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j]!
        if (seenA.has(b.id)) continue
        const nb = norms.get(b.id)!
        const bound = (na.normA * nb.normA + na.normK * nb.normK) / (na.normC * nb.normC)
        if (bound <= SIMILARITY_THRESHOLD) continue

        const totalSim = cosineSimilarity([...a.vector_id, ...a.keyword_vector_id], [...b.vector_id, ...b.keyword_vector_id])
        if (totalSim > SIMILARITY_THRESHOLD) {
          seenA.add(b.id)
          links.get(b.id)!.add(a.id)
          changed = true
        }
      }
    }

    if (changed) {
      for (const node of nodes) {
        node.similarity_id = [...links.get(node.id)!]
      }
      await this.db.write()
    }
  }
}

export type ToolMode = "auto" | "off" | "manual"

export type SettingsData = {
  OPENWA_ID: string | null
  OPENWA_API_URL: string
  OPENWA_API_KEY: string | null
  OPENWA_DEFAULT_SESSION_ID: string | null
  OPENWA_DEFAULT_CHAT_ID: string | null
  OPENWA_PENDING_SELECTION: string | null
  OPENWA_CONNECTED: boolean
  OPENWA_SESSION_STATUS: string | null
  OPENWA_QR_PATH: string | null
  OPENWA_QR_CODE: string | null
  TOOL_MODE: ToolMode
  ALLOW_WEB_SEARCH: boolean
  ALLOW_SHELL: boolean
  SEARCH_RESULT_LIMIT: number
  SEARXNG_URL: string
  SHELL_ALLOWLIST: string[]
  TOKEN_MODE: "trim" | "normal"
  VOICE_STYLE: "natural" | "brief" | "detailed"
  PROMPT_COMPRESSION: "caveman" | "off"
  USER_TIMEZONE: string
  ENABLED_TOOL_PACKS: string[]
}

type SettingsSchema = {
  settings: SettingsData & Record<string, any>
}

const DEFAULT_SETTINGS: SettingsData = {
  OPENWA_ID: null,
  OPENWA_API_URL: "http://localhost:2785/api",
  OPENWA_API_KEY: null,
  OPENWA_DEFAULT_SESSION_ID: null,
  OPENWA_DEFAULT_CHAT_ID: null,
  OPENWA_PENDING_SELECTION: null,
  OPENWA_CONNECTED: false,
  OPENWA_SESSION_STATUS: null,
  OPENWA_QR_PATH: null,
  OPENWA_QR_CODE: null,
  TOOL_MODE: "auto",
  ALLOW_WEB_SEARCH: false,
  ALLOW_SHELL: false,
  SEARCH_RESULT_LIMIT: 3,
  SEARXNG_URL: "http://127.0.0.1:8080",
  SHELL_ALLOWLIST: ["git status", "git log", "git diff", "git branch", "ls", "pwd", "wc", "head", "tail", "ffprobe"],
  TOKEN_MODE: "trim",
  VOICE_STYLE: "natural",
  PROMPT_COMPRESSION: "caveman",
  USER_TIMEZONE: "Africa/Lagos",
  ENABLED_TOOL_PACKS: [],
}

function normalizeSettingValue(value: any): any {
  if (typeof value !== "string") return value
  const trimmed = value.trim()
  if (trimmed === "true") return true
  if (trimmed === "false") return false
  if (trimmed === "null") return null
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed)
  return value
}

export class Settings {
  private static instance: Promise<Settings> | null = null
  private db!: Awaited<ReturnType<typeof JSONFilePreset<SettingsSchema>>>
  private writeQueue: Promise<void> = Promise.resolve()
  private constructor() { }

  static async create(): Promise<Settings> {
    if (Settings.instance) return Settings.instance
    Settings.instance = Settings.createInstance()
    return Settings.instance
  }

  private static async createInstance(): Promise<Settings> {
    const instance = new Settings()
    const defaultData: SettingsSchema = { settings: { ...DEFAULT_SETTINGS } }
    await mkdir(DATABASE_DIR, { recursive: true })
    try {
      instance.db = await JSONFilePreset<SettingsSchema>(SETTINGS_PATH, defaultData)
    } catch {
      console.warn("[Settings] file corrupted or empty — reinitializing with defaults")
      await writeFile(SETTINGS_PATH, JSON.stringify(defaultData, null, 2))
      instance.db = await JSONFilePreset<SettingsSchema>(SETTINGS_PATH, defaultData)
    }
    await instance.ensureDefaults()
    return instance
  }

  private async write(): Promise<void> {
    this.writeQueue = this.writeQueue
      .catch(() => {})
      .then(() => this.db.write())
    return this.writeQueue
  }

  private async ensureDefaults(): Promise<void> {
    await this.db.read()
    const before = JSON.stringify(this.db.data.settings ?? {})
    this.db.data.settings = {
      ...DEFAULT_SETTINGS,
      ...(this.db.data.settings ?? {}),
    }
    if (JSON.stringify(this.db.data.settings) !== before) await this.write()
  }

  async get<K extends keyof SettingsData>(key: K): Promise<SettingsData[K]>
  async get(key: string): Promise<any>
  async get(key: string): Promise<any> {
    await this.db.read()
    return this.db.data.settings[key]
  }

  async set(key: string, value: any): Promise<void> {
    await this.db.read()
    this.db.data.settings[key] = normalizeSettingValue(value)
    await this.write()
  }

  async setMany(values: Record<string, any>): Promise<void> {
    await this.db.read()
    for (const [key, value] of Object.entries(values)) {
      this.db.data.settings[key] = normalizeSettingValue(value)
    }
    await this.write()
  }

  async getString(key: string, fallback = ""): Promise<string> {
    const value = await this.get(key)
    return typeof value === "string" ? value : fallback
  }

  async getBoolean(key: string, fallback = false): Promise<boolean> {
    const value = await this.get(key)
    return typeof value === "boolean" ? value : fallback
  }

  async reset(): Promise<void> {
    await this.db.read()
    this.db.data.settings = { ...DEFAULT_SETTINGS }
    await this.write()
  }

  async getAll(): Promise<Record<string, any>> {
    await this.db.read()
    return this.db.data.settings
  }
}
