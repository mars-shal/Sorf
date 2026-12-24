// Caveman-style input trimming: shrink what Beatrice *reads* before LLM calls
// without changing how she speaks. Query-aware: keeps headers, errors and lines
// matching the user's ask; folds repeated lines; hard character cap.
import { Settings } from "../model/Database"

export function estimateTokens(text: string): number {
  if (!text) return 0
  return Math.ceil(text.length / 4)
}

export async function isTrimMode(): Promise<boolean> {
  try {
    const settings = await Settings.create()
    const mode = await settings.get("TOKEN_MODE")
    return String(mode ?? "trim").toLowerCase() !== "normal"
  } catch {
    return true
  }
}

function queryTerms(query: string): string[] {
  return Array.from(
    new Set(
      query
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((word) => word.length >= 3),
    ),
  )
}

export function trimForQuery(text: string, query: string, maxChars = 4000): string {
  if (!text) return ""
  if (text.length <= maxChars) return text

  const terms = queryTerms(query)
  const lines = text.split("\n")
  const seen = new Set<string>()
  const head: string[] = []
  const matches: string[] = []
  const rest: string[] = []
  const HEAD_LINES = 12

  lines.forEach((line, index) => {
    const trimmed = line.trimEnd()
    const key = trimmed.trim()
    if (key && seen.has(key)) return
    if (key) seen.add(key)
    const lower = key.toLowerCase()
    if (index < HEAD_LINES) {
      head.push(trimmed)
    } else if (/error|exception|failed|denied|blocked/i.test(key)) {
      matches.unshift(trimmed)
    } else if (terms.length > 0 && terms.some((term) => lower.includes(term))) {
      matches.push(trimmed)
    } else {
      rest.push(trimmed)
    }
  })

  const budget = Math.max(maxChars, 400)
  const output: string[] = []
  let used = 0
  const push = (line: string) => {
    if (used + line.length + 1 > budget) return false
    output.push(line)
    used += line.length + 1
    return true
  }

  for (const line of head) if (!push(line)) break
  for (const line of matches) if (!push(line)) break
  for (const line of rest) if (!push(line)) break

  if (used < budget && output.length === 0) {
    return `${text.slice(0, budget - 40)}\n...[trimmed]`
  }
  const omitted = Math.max(0, text.length - used)
  if (omitted > 80) output.push(`...[trimmed ${omitted} chars]`)
  return output.join("\n")
}

export function trimToolResultForPrompt(toolResult: string, query: string, maxChars = 6000): string {
  if (!toolResult) return ""
  // never trim confirmation prompts — they must stay verbatim
  if (/^Should I\b/i.test(toolResult.trim())) return toolResult
  return trimForQuery(toolResult, query, maxChars)
}
