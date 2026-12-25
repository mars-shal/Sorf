const EMBEDDING_SIZE = 384

// LRU cache: the same queries/turns get embedded repeatedly across
// retrieval, routing, and background processing. Keyed by exact text.
const EMBED_CACHE_MAX = 512
const embedCache = new Map<string, number[]>()

function cacheGet(text: string): number[] | undefined {
  const cached = embedCache.get(text)
  if (!cached) return undefined
  // Refresh recency for LRU behavior.
  embedCache.delete(text)
  embedCache.set(text, cached)
  return cached
}

function cacheSet(text: string, vector: number[]): void {
  if (embedCache.size >= EMBED_CACHE_MAX) {
    const oldest = embedCache.keys().next().value
    if (oldest !== undefined) embedCache.delete(oldest)
  }
  embedCache.set(text, vector)
}

let pipe: any = null
let initError: Error | null = null
let fallbackWarningShown = false

function fallbackEmbedding(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_SIZE).fill(0)
  let hash = 2166136261

  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
    const slot = index % EMBEDDING_SIZE
    vector[slot] = (vector[slot] ?? 0) + ((hash >>> 0) / 4294967295) * 2 - 1
  }

  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1
  return vector.map((value) => value / norm)
}

export const embed = async (text: string): Promise<number[]> => {
  const cached = cacheGet(text)
  if (cached) return cached

  const vector = await computeEmbedding(text)
  cacheSet(text, vector)
  return vector
}

// Transformers.js routes through a blob-backed ONNX worker that crashes under
// Bun; run the model inside a Node subprocess instead and only fall back to
// deterministic vectors if the worker cannot start.
import { spawn } from "bun"
import { existsSync } from "node:fs"
import { join } from "node:path"

let embeddingWorker: any = null
let embeddingReader: any = null
let embeddingBuffer = ""
let embeddingSeq = 0
const embeddingPending = new Map<string, { resolve: (value: number[]) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>()

function nodeBinary(): string {
  const configured = process.env.NODE_BINARY?.trim()
  if (configured && existsSync(configured)) return configured
  const discovered = (globalThis as any).Bun?.which?.("node")
  if (discovered) return String(discovered)
  return "node"
}

async function readEmbeddingLoop(proc: any, reader: any): Promise<void> {
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      embeddingBuffer += new TextDecoder().decode(value, { stream: true })
      let newline = embeddingBuffer.indexOf("\n")
      while (newline >= 0) {
        const line = embeddingBuffer.slice(0, newline).trim()
        embeddingBuffer = embeddingBuffer.slice(newline + 1)
        newline = embeddingBuffer.indexOf("\n")
        if (!line) continue
        let msg: any
        try { msg = JSON.parse(line) } catch { continue }
        const waiter = embeddingPending.get(String(msg.id))
        if (!waiter) continue
        embeddingPending.delete(String(msg.id))
        clearTimeout(waiter.timer)
        if (Array.isArray(msg.vector)) waiter.resolve(msg.vector.map(Number))
        else waiter.reject(new Error(String(msg.error ?? "embedding worker error")))
      }
    }
  } catch {
    // handled by individual request timeouts
  } finally {
    if (embeddingWorker === proc) {
      embeddingWorker = null
      embeddingReader = null
    }
  }
}

function ensureEmbeddingWorker(): void {
  if (embeddingWorker) return
  const script = join(process.cwd(), "util", "embeddingWorker.mjs")
  const proc = spawn([nodeBinary(), script], {
    cwd: process.cwd(),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  })
  embeddingWorker = proc
  embeddingReader = (proc.stdout as ReadableStream<Uint8Array>).getReader()
  void readEmbeddingLoop(proc, embeddingReader)
}

async function workerEmbedding(text: string): Promise<number[]> {
  ensureEmbeddingWorker()
  if (!embeddingWorker?.stdin) throw new Error("embedding worker stdin unavailable")
  const id = `emb_${Date.now()}_${++embeddingSeq}`
  return await new Promise<number[]>((resolve, reject) => {
    const timer = setTimeout(() => {
      embeddingPending.delete(id)
      reject(new Error("embedding worker timeout"))
    }, 20000)
    embeddingPending.set(id, { resolve, reject, timer })
    const stdin = embeddingWorker!.stdin as any
    const payload = new TextEncoder().encode(JSON.stringify({ id, text }) + "\n")
    try {
      if (typeof stdin.write === "function") stdin.write(payload)
      else stdin.getWriter().then((w: any) => { w.write(payload); w.releaseLock() })
    } catch (err) {
      clearTimeout(timer)
      embeddingPending.delete(id)
      reject(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

async function computeEmbedding(text: string): Promise<number[]> {
  if (typeof Bun !== "undefined") {
    try {
      return await workerEmbedding(text)
    } catch (err) {
      if (!fallbackWarningShown) {
        console.warn("[embedding] worker unavailable, using deterministic fallback embeddings:", err instanceof Error ? err.message : err)
        fallbackWarningShown = true
      }
      return fallbackEmbedding(text)
    }
  }

  if (initError) throw initError
  if (!pipe) {
    try {
      const { pipeline } = await import("@xenova/transformers")
      pipe = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2")
    } catch (err) {
      initError = err instanceof Error ? err : new Error(String(err))
      throw initError
    }
  }

  const output = await pipe(text, { pooling: "mean", normalize: true })
  return Array.from(output.data)
}
