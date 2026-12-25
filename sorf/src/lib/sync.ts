import type { ChunkTiming } from "../hooks/useTTS"

export type WordSpan = { start: number; end: number }

function normalizeWord(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9']/g, "")
}

function weightOf(word: string): number {
  const letters = Math.max(1, normalizeWord(word).length)
  let weight = letters + 1.4
  if (/[.!?…]["'”’)\]]*$/.test(word)) weight += 4
  else if (/[,;:]["'”’)\]]*$/.test(word)) weight += 2
  return weight
}

function fillMissing(spans: WordSpan[], words: string[], chunks: ChunkTiming[]) {
  const firstStart = chunks[0]?.start ?? 0
  const lastEnd = chunks.reduce((max, chunk) => Math.max(max, chunk.start + chunk.dur), firstStart + 0.5)
  const assigned = spans.reduce((count, span) => count + (Number.isFinite(span.start) ? 1 : 0), 0)

  if (assigned === 0) {
    const totalDur = Math.max(0.5, lastEnd - firstStart)
    const weights = words.map(weightOf)
    const sum = weights.reduce((a, b) => a + b, 0) || 1
    let cursor = firstStart
    for (let i = 0; i < words.length; i++) {
      const dur = (weights[i]! / sum) * totalDur
      spans[i] = { start: cursor, end: cursor + dur }
      cursor += dur
    }
    return
  }

  let i = 0
  while (i < words.length) {
    if (Number.isFinite(spans[i]!.start)) {
      i++
      continue
    }
    let j = i
    while (j < words.length && !Number.isFinite(spans[j]!.start)) j++
    const runStart = i > 0 ? spans[i - 1]!.end : firstStart
    const runEnd = j < words.length ? spans[j]!.start : lastEnd
    const dur = Math.max(0.05 * (j - i), runEnd - runStart)
    const weights = words.slice(i, j).map(weightOf)
    const sum = weights.reduce((a, b) => a + b, 0) || 1
    let cursor = runStart
    for (let k = 0; k < j - i; k++) {
      const d = (weights[k]! / sum) * dur
      spans[i + k] = { start: cursor, end: cursor + d }
      cursor += d
    }
    i = j
  }
}

// Align display words to Kokoro's real token timestamps (absolute AudioContext
// seconds). Unmatched words are interpolated so every word gets a start/end.
export function buildWordTimeline(words: string[], chunks: ChunkTiming[]): WordSpan[] {
  const spans: WordSpan[] = words.map(() => ({ start: Number.NaN, end: Number.NaN }))
  if (words.length === 0 || chunks.length === 0) return spans

  const tokens: Array<{ key: string; start: number; end: number }> = []
  for (const chunk of chunks) {
    for (const word of chunk.words) {
      const key = normalizeWord(word.w)
      if (!key) continue
      const localStart = Math.max(0, word.s)
      const localEnd = Math.max(localStart + 0.02, Math.min(word.e, Math.max(chunk.dur, word.e)))
      tokens.push({ key, start: chunk.start + localStart, end: chunk.start + localEnd })
    }
  }
  if (tokens.length === 0) {
    fillMissing(spans, words, chunks)
    return spans
  }

  let t = 0
  for (let i = 0; i < words.length && t < tokens.length; i++) {
    const key = normalizeWord(words[i] ?? "")
    if (!key) continue
    let match = -1
    const windowEnd = Math.min(tokens.length, t + 4)
    for (let j = t; j < windowEnd; j++) {
      if (tokens[j]!.key === key) {
        match = j
        break
      }
    }
    if (match < 0) {
      for (let j = t; j < windowEnd; j++) {
        const tk = tokens[j]!.key
        if (tk.startsWith(key) || key.startsWith(tk)) {
          match = j
          break
        }
      }
    }
    if (match >= 0) {
      spans[i] = { start: tokens[match]!.start, end: tokens[match]!.end }
      t = match + 1
    }
  }

  fillMissing(spans, words, chunks)
  return spans
}
