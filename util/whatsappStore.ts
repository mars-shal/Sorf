// Small JSON-file stores for WhatsApp automation state: approvals, pending
// confirmations, templates, scheduled jobs, auto-reply/focus config, VIPs,
// contact aliases/birthdays and the poller's seen-message state.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

const DATA_DIR = join(process.cwd(), "database")

function filePath(name: string): string {
  return join(DATA_DIR, name)
}

function readJson<T>(name: string, fallback: T): T {
  const path = filePath(name)
  try {
    if (!existsSync(path)) return fallback
    const raw = readFileSync(path, "utf8").trim()
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function writeJson(name: string, value: unknown): void {
  const path = filePath(name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2))
}

// ---------- Approvals ----------
const APPROVALS_FILE = "whatsapp-approvals.json"

export function listApprovals(): string[] {
  const data = readJson<{ approved?: string[] }>(APPROVALS_FILE, { approved: [] })
  return Array.isArray(data.approved) ? data.approved : []
}

export function isApproved(key: string): boolean {
  return listApprovals().includes(key)
}

export function approve(key: string): void {
  const current = listApprovals()
  if (!current.includes(key)) {
    current.push(key)
    writeJson(APPROVALS_FILE, { approved: current })
  }
}

export function revokeApproval(key: string): boolean {
  const current = listApprovals()
  const next = current.filter((item) => item !== key)
  if (next.length === current.length) return false
  writeJson(APPROVALS_FILE, { approved: next })
  return true
}

export function revokeAllApprovals(): number {
  const current = listApprovals()
  writeJson(APPROVALS_FILE, { approved: [] })
  return current.length
}

// ---------- Pending confirmation ----------
export type PendingConfirmation = {
  key: string
  description: string
  toolName: string
  args: string
  createdAt: number
}

const PENDING_FILE = "whatsapp-pending.json"

export function getPendingConfirmation(): PendingConfirmation | null {
  const data = readJson<PendingConfirmation | null>(PENDING_FILE, null)
  if (!data || typeof data !== "object" || !data.toolName) return null
  // Expire stale confirmations after 15 minutes.
  if (Date.now() - Number(data.createdAt || 0) > 15 * 60 * 1000) {
    clearPendingConfirmation()
    return null
  }
  return data
}

export function setPendingConfirmation(value: Omit<PendingConfirmation, "createdAt">): void {
  writeJson(PENDING_FILE, { ...value, createdAt: Date.now() })
}

export function clearPendingConfirmation(): void {
  writeJson(PENDING_FILE, null)
}

// ---------- Templates ----------
const TEMPLATES_FILE = "whatsapp-templates.json"

export function listTemplates(): Record<string, string> {
  return readJson<Record<string, string>>(TEMPLATES_FILE, {})
}

export function saveTemplate(name: string, text: string): void {
  const all = listTemplates()
  all[name] = text
  writeJson(TEMPLATES_FILE, all)
}

export function deleteTemplate(name: string): boolean {
  const all = listTemplates()
  if (!(name in all)) return false
  delete all[name]
  writeJson(TEMPLATES_FILE, all)
  return true
}

export function getTemplate(name: string): string | null {
  const all = listTemplates()
  const exact = all[name]
  if (exact) return exact
  const target = name.trim().toLowerCase()
  const key = Object.keys(all).find((item) => item.toLowerCase() === target)
  if (key) return all[key]!
  // Tolerate transcription drift and loose wording: compare normalized names,
  // then fall back to a unique partial match.
  const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "")
  const wanted = norm(target)
  if (!wanted) return null
  const keys = Object.keys(all)
  const normalized = keys.find((item) => norm(item) === wanted)
  if (normalized) return all[normalized]!
  const partial = keys.filter((item) => {
    const candidate = norm(item)
    return candidate.length >= 3 && wanted.length >= 3 && (candidate.includes(wanted) || wanted.includes(candidate))
  })
  return partial.length === 1 ? all[partial[0]!]! : null
}

// ---------- Scheduled jobs (reminders + scheduled messages) ----------
export type WhatsAppJob = {
  id: string
  kind: "reminder" | "schedule"
  dueAt: number
  createdAt: number
  text: string
  recipient?: string
  firedAt?: number
  error?: string
}

const JOBS_FILE = "whatsapp-jobs.json"

export function listJobs(): WhatsAppJob[] {
  const jobs = readJson<WhatsAppJob[]>(JOBS_FILE, [])
  return Array.isArray(jobs) ? jobs : []
}

export function addJob(job: Omit<WhatsAppJob, "id" | "createdAt">): WhatsAppJob {
  const stored: WhatsAppJob = {
    ...job,
    id: `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
  }
  const jobs = listJobs()
  jobs.push(stored)
  writeJson(JOBS_FILE, jobs)
  return stored
}

export function cancelJob(idOrPrefix: string): WhatsAppJob | null {
  const jobs = listJobs()
  const target = idOrPrefix.trim().toLowerCase()
  const index = jobs.findIndex(
    (job) => job.id.toLowerCase() === target || job.id.toLowerCase().startsWith(target),
  )
  if (index < 0) return null
  const [removed] = jobs.splice(index, 1)
  writeJson(JOBS_FILE, jobs)
  return removed ?? null
}

export function pendingJobs(now = Date.now()): WhatsAppJob[] {
  return listJobs().filter((job) => !job.firedAt && Number(job.dueAt) > 0 && job.dueAt <= now)
}

export function markJobFired(id: string, error?: string): void {
  const jobs = listJobs()
  const job = jobs.find((item) => item.id === id)
  if (!job) return
  job.firedAt = Date.now()
  if (error) job.error = error
  writeJson(JOBS_FILE, jobs)
}

// ---------- Auto-reply / focus mode ----------
export type AutoReplyConfig = {
  enabled: boolean
  message: string
  whitelist: string[]
  ignoreGroups: boolean
  cooldownMinutes: number
}

const DEFAULT_AUTOREPLY: AutoReplyConfig = {
  enabled: false,
  message: "I'm focusing right now and will get back to you soon.",
  whitelist: [],
  ignoreGroups: true,
  cooldownMinutes: 30,
}

const AUTOREPLY_FILE = "whatsapp-autoreply.json"

export function getAutoReplyConfig(): AutoReplyConfig {
  const stored = readJson<Partial<AutoReplyConfig>>(AUTOREPLY_FILE, {})
  return {
    enabled: Boolean(stored.enabled),
    message: typeof stored.message === "string" && stored.message.trim() ? stored.message : DEFAULT_AUTOREPLY.message,
    whitelist: Array.isArray(stored.whitelist) ? stored.whitelist.map(String) : [],
    ignoreGroups: stored.ignoreGroups !== false,
    cooldownMinutes: Number(stored.cooldownMinutes) > 0 ? Number(stored.cooldownMinutes) : DEFAULT_AUTOREPLY.cooldownMinutes,
  }
}

export function saveAutoReplyConfig(config: AutoReplyConfig): void {
  writeJson(AUTOREPLY_FILE, config)
}

// ---------- VIPs ----------
export type VipContact = { id?: string; name: string }

const VIPS_FILE = "whatsapp-vips.json"

export function listVips(): VipContact[] {
  const data = readJson<VipContact[]>(VIPS_FILE, [])
  return Array.isArray(data) ? data : []
}

export function saveVips(vips: VipContact[]): void {
  writeJson(VIPS_FILE, vips)
}

// ---------- Aliases + birthdays ----------
export type ContactMeta = {
  aliases: Record<string, string> // aliasLower -> chatId (or canonical name)
  birthdays: Record<string, string> // contact lower/chatId -> MM-DD
}

const CONTACTS_FILE = "whatsapp-contacts.json"

export function getContactMeta(): ContactMeta {
  const data = readJson<Partial<ContactMeta>>(CONTACTS_FILE, {})
  return {
    aliases: data.aliases && typeof data.aliases === "object" ? data.aliases : {},
    birthdays: data.birthdays && typeof data.birthdays === "object" ? data.birthdays : {},
  }
}

export function saveContactMeta(meta: ContactMeta): void {
  writeJson(CONTACTS_FILE, meta)
}

// ---------- Poller state ----------
export type WhatsAppPollerState = {
  initialized: boolean
  seen: Record<string, string> // chatId -> last processed message id
  lastReplies: Record<string, number> // chatId -> timestamp
  birthdaysFired: Record<string, string> // name -> YYYY-MM-DD
  labelsByChat?: Record<string, string[]>
}

const STATE_FILE = "whatsapp-state.json"

export function getPollerState(): WhatsAppPollerState {
  const data = readJson<Partial<WhatsAppPollerState>>(STATE_FILE, {})
  return {
    initialized: Boolean(data.initialized),
    seen: data.seen && typeof data.seen === "object" ? data.seen : {},
    lastReplies: data.lastReplies && typeof data.lastReplies === "object" ? data.lastReplies : {},
    birthdaysFired: data.birthdaysFired && typeof data.birthdaysFired === "object" ? data.birthdaysFired : {},
    labelsByChat: data.labelsByChat && typeof data.labelsByChat === "object" ? data.labelsByChat : {},
  }
}

export function savePollerState(state: WhatsAppPollerState): void {
  writeJson(STATE_FILE, state)
}

// ---------- Last message search results (for "save the first one") ----------
export type SearchHit = {
  chatId: string
  chatName: string
  messageId: string
  sender: string
  timestamp?: number
  body: string
}

const SEARCH_FILE = "whatsapp-last-search.json"

export function saveSearchHits(hits: SearchHit[]): void {
  writeJson(SEARCH_FILE, hits.slice(0, 20))
}

export function getSearchHits(): SearchHit[] {
  const data = readJson<SearchHit[]>(SEARCH_FILE, [])
  return Array.isArray(data) ? data : []
}
