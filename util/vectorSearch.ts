export const cosineSimilarity = (vectorA: number[], vectorB: number[]): number => {
  const len = Math.min(vectorA.length, vectorB.length)
  if (len === 0) return 0
  let dotProduct = 0, normA = 0, normB = 0
  for (let i = 0; i < len; i++) {
    dotProduct += vectorA[i]! * vectorB[i]!
    normA += vectorA[i]! * vectorA[i]!
    normB += vectorB[i]! * vectorB[i]!
  }
  if (normA === 0 || normB === 0) return 0
  const similarity = dotProduct / (Math.sqrt(normA) * Math.sqrt(normB))
  // Clamp: floating-point epsilon can push a normalized cosine past 1.0.
  return Math.min(1, Math.max(-1, similarity))
}