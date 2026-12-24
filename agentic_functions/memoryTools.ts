// The assistant's memory tools: save, edit, search, list, and read notes in her own
// folder (Memory/beatrice). Kept separate from Watson's memory MCP so Beatrice
// owns her folder while still sharing it with the wider vault.
import {
  formatMemoryList,
  formatSaveResult,
  inferMemoryTitle,
  listMemoryNotes,
  readMemoryNote,
  saveMemoryNote,
  searchMemoryNotes,
} from "../util/beatriceMemory"

export const MEMORY_TOOLS = new Set([
  "saveMemoryNote",
  "updateMemoryNote",
  "searchMemoryNotes",
  "listMemoryNotes",
  "readMemoryNote",
])

function splitPipe(args: string): string[] {
  return String(args ?? "").split("|")
}

function saveMemoryTool(args: string): string {
  const raw = String(args ?? "").trim()
  if (!raw) return "What should I remember? Use: title|content"
  const parts = splitPipe(raw)
  let title = ""
  let content = ""
  if (parts.length >= 2) {
    title = (parts[0] ?? "").trim()
    content = parts.slice(1).join("|").trim()
  } else {
    content = raw
    title = inferMemoryTitle(content)
  }
  if (!content) return "What content should I save to memory?"
  if (!title) title = inferMemoryTitle(content)
  try {
    const result = saveMemoryNote({ title, content })
    return formatSaveResult(result)
  } catch (err) {
    return `I couldn't save that memory note: ${err instanceof Error ? err.message : String(err)}`
  }
}

function updateMemoryTool(args: string): string {
  const raw = String(args ?? "").trim()
  if (!raw) return "What memory note should I edit? Use: title|replace|content"
  const parts = splitPipe(raw)
  if (parts.length < 2) return "Use: title|replace|content or title|append|content"
  const title = (parts[0] ?? "").trim()
  let mode: "append" | "replace" = "replace"
  let content = ""
  const maybeMode = (parts[1] ?? "").trim().toLowerCase()
  if ((maybeMode === "replace" || maybeMode === "append") && parts.length >= 3) {
    mode = maybeMode
    content = parts.slice(2).join("|").trim()
  } else {
    mode = "replace"
    content = parts.slice(1).join("|").trim()
  }
  if (!title || !content) return "Use: title|replace|content or title|append|content"
  try {
    const result = saveMemoryNote({ title, content, mode })
    if (result.action === "created") return `No existing note matched "${title}", so I created a new memory note: ${result.relativePath}.`
    return `${result.action === "replaced" ? "Updated" : "Added to"} memory note "${result.title}" (${result.relativePath}).`
  } catch (err) {
    return `I couldn't update that memory note: ${err instanceof Error ? err.message : String(err)}`
  }
}

function searchMemoryTool(args: string): string {
  const parts = splitPipe(args)
  const query = (parts[0] ?? "").trim()
  const limit = Number.parseInt(parts[1] ?? "12", 10)
  return searchMemoryNotes(query, Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 40) : 12)
}

function listMemoryTool(args: string): string {
  const limit = Number.parseInt(String(args ?? "").trim(), 10)
  return formatMemoryList(Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 60) : 20)
}

function readMemoryTool(args: string): string {
  const query = String(args ?? "").trim()
  if (!query) return "Which memory note should I read?"
  const found = readMemoryNote(query)
  if (!found) return `I couldn't find a memory note matching "${query}".`
  return `${found.note.title} (${found.note.relativePath}):\n${found.body || "(empty)"}`
}

export function executeMemoryTool(toolName: string, args: string): string | null {
  switch (toolName) {
    case "saveMemoryNote":
      return saveMemoryTool(args)
    case "updateMemoryNote":
      return updateMemoryTool(args)
    case "searchMemoryNotes":
      return searchMemoryTool(args)
    case "listMemoryNotes":
      return listMemoryTool(args)
    case "readMemoryNote":
      return readMemoryTool(args)
    default:
      return null
  }
}

// Re-exported for MCP server / other integrations that need the raw note list.
export { listMemoryNotes }
