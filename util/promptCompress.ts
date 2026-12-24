// Prompt compression backed by the Caveman NLP worker (spaCy via the TTS venv).
// Used only on verbose prose context blocks (web pages, document chunks), never
// on instructions, contact lists, message bodies, or confirmation prompts.
import { spawn, type Subprocess } from "bun"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { Settings } from "../model/Database"

let worker: Subprocess | null = null
let reader: any = null
let buffer = ""
let seq = 0
let starting: Promise<void> | null = null
const pending = new Map<string, { resolve: (text: string) => void; timer: ReturnType<typeof setTimeout> }>()
const cache = new Map<string, string>()
const CACHE_MAX = 200

function pythonPath(): string {
  const candidates = process.platform === "win32"
    ? ["tts/.venv/Scripts/python.exe", "tools/markitdown/.venv/Scripts/python.exe", "tools/instagram/.venv/Scripts/python.exe"]
    : ["tts/.venv/bin/python", "tools/markitdown/.venv/bin/python", "tools/instagram/.venv/bin/python"]
  for (const rel of candidates) {
    const candidate = join(process.cwd(), rel)
    if (existsSync(candidate)) return candidate
  }
  return process.platform === "win32" ? "python" : "python3"
}

function scriptPath(): string {
  return join(process.cwd(), "tools", "caveman-compression", "caveman_worker.py")
}

async function readLoop(proc: Subprocess, rdr: any): Promise<void> {
  try {
    while (true) {
      const { done, value } = await rdr.read()
      if (done) break
      buffer += new TextDecoder().decode(value, { stream: true })
      let newline = buffer.indexOf("\n")
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf("\n")
        if (!line) continue
        let msg: any
        try { msg = JSON.parse(line) } catch { continue }
        const waiter = pending.get(String(msg.id))
        if (!waiter) continue
        pending.delete(String(msg.id))
        clearTimeout(waiter.timer)
        waiter.resolve(typeof msg.text === "string" ? msg.text : "")
      }
    }
  } catch {}
  finally {
    if (worker === proc) { worker = null; reader = null }
  }
}

async function startWorker(): Promise<void> {
  if (worker && reader) return
  if (starting) return starting
  starting = (async () => {
    const proc = spawn([pythonPath(), "-u", scriptPath()], {
      cwd: process.cwd(),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    })
    worker = proc
    reader = (proc.stdout as ReadableStream<Uint8Array>).getReader()
    void readLoop(proc, reader)
  })()
  try { await starting } finally { starting = null }
}

async function enabled(): Promise<boolean> {
  try {
    const settings = await Settings.create()
    const mode = String(await settings.get("PROMPT_COMPRESSION") ?? "caveman").toLowerCase()
    return mode !== "off"
  } catch {
    return true
  }
}

async function workerCompress(text: string, timeoutMs = 15000): Promise<string> {
  await startWorker()
  if (!worker?.stdin) throw new Error("caveman worker unavailable")
  const id = `cav_${Date.now()}_${++seq}`
  return await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error("caveman compression timeout"))
    }, timeoutMs)
    pending.set(id, { resolve, timer })
    const payload = new TextEncoder().encode(JSON.stringify({ id, text }) + "\n")
    try {
      const stdin = worker!.stdin as any
      if (typeof stdin.write === "function") stdin.write(payload)
      else stdin.getWriter().then((w: any) => { w.write(payload); w.releaseLock() })
    } catch (err) {
      clearTimeout(timer)
      pending.delete(id)
      reject(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

export async function compressPrompt(text: string, options: { minChars?: number } = {}): Promise<string> {
  const clean = String(text ?? "")
  if (clean.length < (options.minChars ?? 240)) return clean
  if (!(await enabled())) return clean
  const cached = cache.get(clean)
  if (cached !== undefined) return cached
  try {
    const compressed = await workerCompress(clean)
    const result = compressed && compressed.length < clean.length ? compressed : clean
    if (cache.size >= CACHE_MAX) {
      const first = cache.keys().next().value
      if (first !== undefined) cache.delete(first)
    }
    cache.set(clean, result)
    return result
  } catch {
    return clean
  }
}

export function warmPromptCompress(): void {
  void (async () => {
    try {
      await workerCompress("The system is ready to process prompts efficiently.", 20000)
    } catch {}
  })()
}
