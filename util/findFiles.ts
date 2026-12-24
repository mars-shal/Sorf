import { readdir, readFile, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { join, extname } from "node:path"

const SEARCH_ROOTS = ["Documents", "Downloads", "Desktop", "Home", "Pictures", "Videos", "Music"]

const ALLOWED_EXTENSIONS = new Set([".doc", ".docx", ".pdf", ".txt", ".md", ".csv", ".json"])
const TEXT_EXTENSIONS = new Set([".txt", ".md", ".csv", ".json"])
const SKIP_DIRS = new Set([
  "node_modules", ".git", ".cache", ".local", ".config", ".npm", ".bun", ".venv",
  "venv", ".npm-global", "snap", ".mozilla", ".var", ".cargo", ".rustup", "target",
])
const MAX_DEPTH = 6
const MAX_CONTENT_BYTES = 512 * 1024

type Match = { path: string; nameHit: boolean; contentHit: boolean; score: number }

async function contentMatches(path: string, terms: string[]): Promise<boolean> {
  try {
    const info = await stat(path)
    if (info.size > MAX_CONTENT_BYTES) return false
    const text = (await readFile(path, "utf8")).toLowerCase()
    return terms.every((term) => text.includes(term))
  } catch {
    return false
  }
}

async function walk(
  directory: string,
  terms: string[],
  broadTerms: string[],
  matches: Match[],
  limit: number,
  depth: number,
  searchContent: boolean,
): Promise<void> {
  if (matches.length >= limit || depth > MAX_DEPTH) return
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (matches.length >= limit) return
    if (entry.name.startsWith(".")) continue
    const fullPath = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      await walk(fullPath, terms, broadTerms, matches, limit, depth + 1, searchContent)
      continue
    }
    if (!entry.isFile()) continue
    const lowerName = entry.name.toLowerCase()
    if (!ALLOWED_EXTENSIONS.has(extname(lowerName))) continue

    const nameHit = terms.every((term) => lowerName.includes(term))
    let contentHit = false
    if (!nameHit && searchContent && TEXT_EXTENSIONS.has(extname(lowerName))) {
      contentHit = await contentMatches(fullPath, terms)
    }
    if (!nameHit && !contentHit) continue
    const broadScore = broadTerms.filter((term) => lowerName.includes(term)).length
    matches.push({
      path: fullPath,
      nameHit,
      contentHit,
      score: (nameHit ? 10 : 0) + broadScore + (extname(lowerName) === ".pdf" ? 0.5 : 0),
    })
  }
}

export const find_similar_files = async (filename: string, limit = 50): Promise<string[]> => {
  const trimmed = filename.trim().toLowerCase()
  if (!trimmed) return []
  const terms = trimmed.split(/[^a-z0-9]+/).filter((term) => term.length >= 2)
  const searchTerms = terms.length > 0 ? terms : [trimmed]
  const broadTerms = trimmed.split(/[^a-z0-9]+/).filter(Boolean)
  const matches: Match[] = []
  for (const root of SEARCH_ROOTS.map((dir) => join(homedir(), dir))) {
    await walk(root, searchTerms, broadTerms, matches, limit * 2, 0, true)
    if (matches.length >= limit * 2) break
  }
  return matches
    .sort((a, b) => b.score - a.score || a.path.length - b.path.length)
    .slice(0, limit)
    .map((match) => match.path)
}
