// Beatrice's own Obsidian memory folder: ~/Documents/Ghost/Memory/beatrice
// Notes are plain markdown with frontmatter, auto-created and edited by
// Beatrice (new facts appended, corrections replace the body while keeping
// created date and tags). Watson's memory tools already walk Memory/ so these
// notes stay searchable across agents.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, relative, sep } from "node:path"
import { assistantMemoryPath, loadProfile, memoryFolderDisplay } from "./assistantProfile"

export function assistantMemoryDir(): string {
  return assistantMemoryPath(loadProfile())
}

// Legacy export kept for any external scripts; resolves the default profile.
export const BEATRICE_MEMORY_DIR = assistantMemoryDir()
const README_FILE = "README.md"

function memoryRelativePath(file: string): string {
  const dir = assistantMemoryDir()
  const marker = `${sep}Memory${sep}`
  const idx = dir.lastIndexOf(marker)
  if (idx >= 0) {
    return `${dir.slice(idx + 1).split(sep).join("/")}/${file}`
  }
  const home = homedir()
  const shownDir = dir.startsWith(home) ? join("~", relative(home, dir)) : dir
  return `${shownDir.replace(/\\/g, "/")}/${file}`
}

export type MemoryAction = "created" | "appended" | "replaced"

export type MemorySaveResult = {
  action: MemoryAction
  title: string
  path: string
  relativePath: string
  file: string
}

export type MemoryNoteSummary = {
  file: string
  relativePath: string
  title: string
  tags: string[]
  created: string
  updated: string
  mtime: number
  path: string
}

function timestamp(): string {
  const now = new Date()
  const iso = now.toISOString()
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
}

function normalizeTitle(value: string): string {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
}

export function slugifyTitle(value: string): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "") || "note"
}

export function inferMemoryTitle(content: string): string {
  const clean = String(content ?? "")
    .replace(/\s+/g, " ")
    .replace(/^[,:;\-\s]+/, "")
    .trim()
  if (!clean) return "Memory note"
  const words = clean.split(" ").slice(0, 7).join(" ")
  const trimmed = words.replace(/[.,;:!?]+$/, "")
  return (trimmed.charAt(0).toUpperCase() + trimmed.slice(1)).slice(0, 60)
}

function ensureDir(): void {
  const dir = assistantMemoryDir()
  const profile = loadProfile()
  mkdirSync(dir, { recursive: true })
  const readme = join(dir, README_FILE)
  if (!existsSync(readme)) {
    const folderName = basename(dir)
    const name = profile.name || "Assistant"
    writeFileSync(
      readme,
      [
        "---",
        `title: "${name} Memory"`,
        `created: "${timestamp()}"`,
        `updated: "${timestamp()}"`,
        `tags: ["${profile.slug || folderName}", "memory"]`,
        "---",
        `# ${name} Memory`,
        "",
        `${name}'s own memory folder. Notes here are added and edited automatically during conversations.`,
        "Because it lives under the memory tree, other memory tools can search it too.",
        "",
      ].join("\n"),
    )
  }
}

function safeTags(tags?: string[]): string[] {
  const list = Array.isArray(tags) ? tags : []
  const cleaned = list
    .map((tag) => String(tag).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-"))
    .filter(Boolean)
  return Array.from(new Set(["beatrice", "memory", ...cleaned]))
}

function parseFrontmatter(raw: string): { title: string; tags: string[]; created: string; updated: string; body: string } {
  if (raw.startsWith("---")) {
    const end = raw.indexOf("\n---", 3)
    if (end >= 0) {
      const head = raw.slice(3, end)
      const body = raw.slice(end + 4).replace(/^\r?\n/, "")
      const titleMatch = head.match(/^title:\s*"?([^"\n]+)"?\s*$/m)
      const createdMatch = head.match(/^created:\s*"?([^"\n]+)"?\s*$/m)
      const updatedMatch = head.match(/^updated:\s*"?([^"\n]+)"?\s*$/m)
      const tagsMatch = head.match(/^tags:\s*\[([^\]]*)\]\s*$/m)
      const tags = tagsMatch?.[1]
        ? tagsMatch[1].split(",").map((item) => item.trim().replace(/^["']|["']$/g, "")).filter(Boolean)
        : []
      const heading = body.match(/^#\s+(.+)$/m)?.[1]?.trim()
      return {
        title: (titleMatch?.[1] ?? heading ?? "").trim(),
        tags,
        created: (createdMatch?.[1] ?? "").trim(),
        updated: (updatedMatch?.[1] ?? "").trim(),
        body,
      }
    }
  }
  const heading = raw.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? ""
  return { title: heading, tags: [], created: "", updated: "", body: raw }
}

function stripLeadingHeading(text: string): string {
  return String(text ?? "").replace(/^#\s+[^\n]*\r?\n+/, "").trim()
}

function renderNote(title: string, content: string, tags: string[], created: string, updated: string): string {
  const tagLine = safeTags(tags).map((tag) => `"${tag}"`).join(", ")
  const body = stripLeadingHeading(content)
  return [
    "---",
    `title: "${title.replace(/"/g, "'")}"`,
    `created: "${created || updated}"`,
    `updated: "${updated}"`,
    `tags: [${tagLine}]`,
    "---",
    `# ${title}`,
    "",
    body,
    "",
  ].join("\n")
}

function listNoteFiles(excludeReadme = true): string[] {
  const dir = assistantMemoryDir()
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith(".md"))
    .filter((name) => !excludeReadme || name.toLowerCase() !== README_FILE.toLowerCase())
}

function summarizeFile(file: string): MemoryNoteSummary {
  const path = join(assistantMemoryDir(), file)
  const raw = readFileSync(path, "utf8")
  const parsed = parseFrontmatter(raw)
  const stem = file.replace(/\.md$/i, "").replace(/-\d{4}-\d{2}-\d{2}$/, "")
  const fallbackTitle = stem.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
  let mtime = 0
  try { mtime = statSync(path).mtimeMs } catch {}
  return {
    file,
    relativePath: memoryRelativePath(file),
    title: parsed.title || fallbackTitle,
    tags: parsed.tags,
    created: parsed.created,
    updated: parsed.updated,
    mtime,
    path,
  }
}

export function listMemoryNotes(limit = 20): MemoryNoteSummary[] {
  ensureDir()
  return listNoteFiles()
    .map(summarizeFile)
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, Math.max(1, limit))
}

export function findMemoryNote(query: string): MemoryNoteSummary | null {
  ensureDir()
  const wanted = normalizeTitle(query)
  if (!wanted) return null
  const notes = listNoteFiles().map(summarizeFile)
  const scored: Array<{ score: number; note: MemoryNoteSummary }> = []
  for (const note of notes) {
    const title = normalizeTitle(note.title)
    const stem = normalizeTitle(note.file.replace(/\.md$/i, ""))
    let score = -1
    if (title === wanted || stem === wanted) score = 0
    else if (title.startsWith(wanted) || wanted.startsWith(title) || stem.startsWith(wanted)) score = 1
    else if (title.includes(wanted) || wanted.includes(title) || stem.includes(wanted)) score = 2
    if (score >= 0 && (wanted.length >= 3 || note.title.toLowerCase() === query.trim().toLowerCase())) {
      scored.push({ score, note })
    }
  }
  if (scored.length === 0) return null
  // Prefer exact/shortest title when several notes match a loose query.
  return [...scored].sort((a, b) => a.score - b.score
    || a.note.title.length - b.note.title.length
    || b.note.mtime - a.note.mtime)[0]!.note
}

export function saveMemoryNote(input: {
  title: string
  content: string
  tags?: string[]
  mode?: "append" | "replace"
}): MemorySaveResult {
  ensureDir()
  const title = String(input.title ?? "").replace(/\s+/g, " ").trim().slice(0, 90)
  const content = String(input.content ?? "").trim()
  if (!title) throw new Error("Memory note title is required.")
  if (!content) throw new Error("Memory note content is required.")
  const mode = input.mode === "replace" ? "replace" : "append"
  const existing = findMemoryNote(title)
  const now = timestamp()

  if (existing) {
    const raw = readFileSync(existing.path, "utf8")
    const parsed = parseFrontmatter(raw)
    const mergedTags = Array.from(new Set([...(parsed.tags ?? []), ...(input.tags ?? [])]))
    if (mode === "replace") {
      const next = renderNote(existing.title, content, mergedTags, parsed.created || existing.created || now, now)
      writeFileSync(existing.path, next)
      return {
        action: "replaced",
        title: existing.title,
        path: existing.path,
        relativePath: existing.relativePath,
        file: existing.file,
      }
    }
    const existingBody = stripLeadingHeading(parsed.body)
    const appendedBody = `${existingBody}\n\n## Update ${now}\n\n${content}\n`
    const next = renderNote(existing.title, appendedBody, mergedTags, parsed.created || existing.created || now, now)
    writeFileSync(existing.path, next)
    return {
      action: "appended",
      title: existing.title,
      path: existing.path,
      relativePath: existing.relativePath,
      file: existing.file,
    }
  }

  const dir = assistantMemoryDir()
  const baseSlug = slugifyTitle(title)
  let file = `${baseSlug}.md`
  let counter = 2
  while (existsSync(join(dir, file))) {
    file = `${baseSlug}-${counter}.md`
    counter += 1
  }
  const path = join(dir, file)
  writeFileSync(path, renderNote(title, content, input.tags ?? [], now, now))
  return {
    action: "created",
    title,
    path,
    relativePath: memoryRelativePath(file),
    file,
  }
}

export function readMemoryNote(query: string): { note: MemoryNoteSummary; body: string } | null {
  const note = findMemoryNote(query)
  if (!note) return null
  const raw = readFileSync(note.path, "utf8")
  const parsed = parseFrontmatter(raw)
  return { note, body: stripLeadingHeading(parsed.body) }
}

export function searchMemoryNotes(query: string, limit = 12): string {
  ensureDir()
  const rawQuery = String(query ?? "").trim()
  if (!rawQuery) return "Give me something to search for in memory."
  const terms = rawQuery.toLowerCase().split(/[^a-z0-9]+/).filter((term) => term.length >= 2)
  if (terms.length === 0) return `No memories match "${rawQuery}".`
  const hits: Array<{ note: string; line: number; text: string; score: number }> = []
  for (const note of listNoteFiles().map(summarizeFile)) {
    const raw = readFileSync(note.path, "utf8")
    const lines = raw.split(/\r?\n/)
    const titleLower = note.title.toLowerCase()
    const titleBoost = terms.every((term) => titleLower.includes(term)) ? 10 : 0
    lines.forEach((line, index) => {
      const lower = line.toLowerCase()
      if (!lower.trim() || lower.startsWith("---")) return
      const matched = terms.filter((term) => lower.includes(term)).length
      if (matched === 0) return
      const fullPhrase = lower.includes(rawQuery.toLowerCase()) ? 5 : 0
      hits.push({
        note: note.relativePath,
        line: index + 1,
        text: line.trim().slice(0, 180),
        score: matched + fullPhrase + titleBoost,
      })
    })
  }
  if (hits.length === 0) return `No memories match "${rawQuery}".`
  hits.sort((a, b) => b.score - a.score)
  const top = hits.slice(0, Math.max(1, limit))
  return [
    `Found ${hits.length} match${hits.length === 1 ? "" : "es"} for "${rawQuery}" in ${memoryFolderDisplay()}:`,
    ...top.map((hit) => `${hit.note}:${hit.line} — ${hit.text}`),
  ].join("\n")
}

export function formatMemoryList(limit = 20): string {
  const notes = listMemoryNotes(limit)
  if (notes.length === 0) {
    return `Your memory folder (${memoryFolderDisplay()}) is empty. Say 'remember that ...' to add a note.`
  }
  const lines = notes.map((note, index) => {
    const when = note.updated || note.created
    return `${index + 1}. ${note.title}${when ? ` (${when})` : ""} — ${note.relativePath}`
  })
  return `Your memory notes (${notes.length}):\n${lines.join("\n")}`
}

export function formatSaveResult(result: MemorySaveResult): string {
  const verb = result.action === "created" ? "Saved new" : result.action === "appended" ? "Added to" : "Updated"
  return `${verb} memory note "${result.title}" (${result.relativePath}).`
}

export function beatriceMemoryContext(limit = 12): string {
  const notes = listMemoryNotes(limit)
  if (notes.length === 0) return ""
  return `Your memory notes in ${memoryFolderDisplay()}: ${notes.map((note) => note.title).join("; ")}`
}

// Keep the folder present from startup, even before the first note is written.
export function ensureBeatriceMemoryFolder(): string {
  ensureDir()
  return assistantMemoryDir()
}

export function ensureAssistantMemoryFolder(): string {
  return ensureBeatriceMemoryFolder()
}
