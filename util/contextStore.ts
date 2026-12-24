// Shared cross-app context log. Every turn, tool result, WhatsApp/Instagram
// event and reminder lands here as one append-only JSONL record so retrieval
// can span apps.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, appendFileSync } from "node:fs"
import { join } from "node:path"

export type ContextSource = "beatrice" | "whatsapp" | "instagram" | "web" | "file" | "system" | "tool"

export type ContextEvent = {
  id: string
  ts: number
  source: ContextSource
  kind: string
  threadId?: string
  actor?: string
  direction?: "in" | "out"
  text: string
  refs?: Record<string, unknown>
  taskId?: string
}

const DATA_DIR = join(process.cwd(), "database")
const EVENTS_PATH = join(DATA_DIR, "context-events.jsonl")
const MAX_FILE_BYTES = 2 * 1024 * 1024
const MAX_TEXT_CHARS = 600

function ensureFile(): void {
  mkdirSync(DATA_DIR, { recursive: true })
  if (!existsSync(EVENTS_PATH)) writeFileSync(EVENTS_PATH, "")
}

function compactText(text: string, max = MAX_TEXT_CHARS): string {
  return String(text ?? "").replace(/\s+/g, " ").trim().slice(0, max)
}

function rotateIfNeeded(): void {
  try {
    if (statSync(EVENTS_PATH).size < MAX_FILE_BYTES) return
    const lines = readFileSync(EVENTS_PATH, "utf8").split("\n").filter(Boolean)
    writeFileSync(EVENTS_PATH, lines.slice(-1500).join("\n") + "\n")
  } catch {}
}

export function appendContextEvent(
  event: Omit<ContextEvent, "id" | "ts"> & { ts?: number },
): ContextEvent {
  ensureFile()
  const record: ContextEvent = {
    id: `evt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    ts: event.ts ?? Date.now(),
    source: event.source,
    kind: event.kind,
    threadId: event.threadId,
    actor: event.actor,
    direction: event.direction,
    text: compactText(event.text),
    refs: event.refs,
    taskId: event.taskId,
  }
  try {
    rotateIfNeeded()
    appendFileSync(EVENTS_PATH, JSON.stringify(record) + "\n")
  } catch (err) {
    console.warn("[contextStore] append failed:", err instanceof Error ? err.message : err)
  }
  return record
}

export function readAllContextEvents(): ContextEvent[] {
  ensureFile()
  try {
    const raw = readFileSync(EVENTS_PATH, "utf8")
    const events: ContextEvent[] = []
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue
      try {
        const parsed = JSON.parse(line) as ContextEvent
        if (parsed && typeof parsed.text === "string" && parsed.ts) events.push(parsed)
      } catch {}
    }
    return events
  } catch {
    return []
  }
}

export function recentContextEvents(limit = 20, sources?: ContextSource[]): ContextEvent[] {
  const all = readAllContextEvents()
  const filtered = sources?.length ? all.filter((e) => sources.includes(e.source)) : all
  return filtered.slice(-limit)
}

export function searchContextEvents(query: string, limit = 10): ContextEvent[] {
  const terms = Array.from(
    new Set(
      String(query ?? "")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3),
    ),
  )
  const all = readAllContextEvents()
  if (all.length === 0) return []
  if (terms.length === 0) return all.slice(-limit)
  const now = Date.now()
  const scored = all
    .map((event) => {
      const haystack = `${event.source} ${event.kind} ${event.actor ?? ""} ${event.text}`.toLowerCase()
      let score = 0
      for (const term of terms) {
        if (haystack.includes(term)) score += 3
      }
      if (score === 0) return null
      const ageHours = Math.max(0, (now - event.ts) / 3_600_000)
      score -= Math.min(ageHours / 24, 10) * 0.15
      return { event, score }
    })
    .filter((item): item is { event: ContextEvent; score: number } => Boolean(item))
    .sort((a, b) => b.score - a.score || b.event.ts - a.event.ts)
  return scored.slice(0, limit).map((item) => item.event)
}

export function describeEvent(event: ContextEvent): string {
  const when = new Date(event.ts).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
  const who = event.actor ? `${event.actor}: ` : ""
  const where = event.threadId ? `[${event.threadId}] ` : ""
  return `${where}${who}${event.text} (${event.source}, ${when})`
}
