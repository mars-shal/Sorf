// Helpers for contact name matching and disambiguation.
export function normalizeContactName(value: string): string {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "")
}

export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = new Array<number>(b.length + 1)
  let curr = new Array<number>(b.length + 1)
  for (let j = 0; j <= b.length; j++) prev[j] = j
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min((prev[j] ?? 0) + 1, (curr[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost)
    }
    const tmp = prev
    prev = curr
    curr = tmp
  }
  return prev[b.length] ?? 0
}

// True for substring-style partials and small typos (1 edit for short names,
// up to 2-3 for longer names). Never matches tiny fragments.
export function isSimilarContactName(targetNorm: string, candidateNorm: string): boolean {
  if (targetNorm.length < 3 || candidateNorm.length < 3) return false
  if (candidateNorm.includes(targetNorm) || targetNorm.includes(candidateNorm)) return true
  const diff = Math.abs(targetNorm.length - candidateNorm.length)
  const maxLen = Math.max(targetNorm.length, candidateNorm.length)
  const threshold = maxLen <= 5 ? 1 : maxLen <= 8 ? 2 : 3
  if (diff > threshold) return false
  return levenshteinDistance(targetNorm, candidateNorm) <= threshold
}

export function phoneHint(value: string, fallback?: any): string {
  const fromField = fallback ? String(fallback).replace(/[^\d]/g, "") : ""
  const digits = fromField || String(value ?? "").replace(/[^\d]/g, "")
  if (digits.length < 4) return ""
  return digits.slice(-4)
}

export function withPhoneHint(label: string, hint: string): string {
  return hint ? `${label} (…${hint})` : label
}
