import { tokenizeAsciiNative, loadBundledMiniCorpus, posTagAsciiNative } from "bun_nltk";
import { LLm } from "../model/LLm";
import { logger } from "./logger";
const stopWords = new Set(loadBundledMiniCorpus().words());
const additionalStopWords = new Set([
  "hey", "hi", "hello", "my", "your", "our", "their",
  "i", "we", "you", "he", "she", "they", "it",
  "me", "him", "her", "us", "them", "between","two"
]);
const allStopWords = new Set([...stopWords, ...additionalStopWords]);

const splitCamelCase = (text: string): string =>
  text.replace(/([a-z])([A-Z])/g, '$1 $2');

// Cache keyword results per normalized query — the same query recurs across
// retrieval passes and background processing, and each miss is an LLM call.
const KEYWORD_CACHE_MAX = 256
const keywordCache = new Map<string, string>()

const keywordCacheKey = (text: string): string =>
  text.trim().toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ")

export const KEYWORD_LABELS = [
  "Greeting", "Gratitude", "Farewell", "Request", "Question", "Curiosity",
  "Learning", "Confused", "Frustrated", "Excited", "Happy", "Sad", "Anxious",
  "Tired", "Stressed", "Lonely", "Grateful", "Hopeful", "Hungry", "Desire",
  "Plan", "Reminder", "Complaint", "Smalltalk",
].join(", ")

export const keywordGenerator = async (text: string, keywordCount: number, llm_reasoning?: string): Promise<string> => {

  const cacheKey = keywordCacheKey(text)
  const cached = keywordCache.get(cacheKey)
  if (cached) {
    // Refresh recency for LRU behavior.
    keywordCache.delete(cacheKey)
    keywordCache.set(cacheKey, cached)
    return cached
  }

  const LLM = new LLm();

  const camelSplit = splitCamelCase(text);
  const sanitisedText = camelSplit.replace(/[^a-zA-Z0-9 ]/g, '').toLowerCase();
  const tokens = tokenizeAsciiNative(sanitisedText);
  const filteredTokens = tokens.filter(
    token => !allStopWords.has(token) && token.length > 2  // drop single chars
  );

  const allowed_tags = ["NN", "NNS", "JJ"];

  // Score by frequency
  const scores = new Map<string, number>();
  for (const token of filteredTokens) {
    const pos_tag = posTagAsciiNative(token || "")[0]?.tag;
    if (pos_tag && allowed_tags.includes(pos_tag)) {

      scores.set(token, (scores.get(token) ?? 0) + 1);
    }
  }

  let nltkKeywords: string[] = [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, keywordCount)
    .map(([word]) => word);

  // Fixed label taxonomy so downstream keyword logic stays stable.
  const keywordSystemPrompt: string = `Pick exactly one label from this list: ${KEYWORD_LABELS}. Return ONLY that label. No explanation, numbering, punctuation, or other text.`
  const keywordsString: string = nltkKeywords?.length
    ? nltkKeywords.join(', ')
    : ''

  const keywordContext: string = keywordsString
    ? `Given these keywords: ${keywordsString} and`
    : `Given`

  let keywordPrompt: string = `${keywordContext} this query: "${sanitisedText}", output the one word or phrase that best captures the core feeling, emotion, or situation.`

  let reasoned_Keywords = await LLM.reasoning(keywordSystemPrompt, keywordPrompt)
  const rawKeyword = String(reasoned_Keywords.split("\n")[0]?.split(".")[0]?.replace(/^[\d\.\*\-\#\s]+/, '')?.replace(/\*\*/g, '')?.trim())

  // Snap to the canonical taxonomy label (case-insensitive match, canonical casing).
  const matched = KEYWORD_LABELS.split(", ").find((label) => label.toLowerCase() === rawKeyword.toLowerCase())
  const keyword = matched ?? rawKeyword

  if (keyword) {
    if (keywordCache.size >= KEYWORD_CACHE_MAX) {
      const oldest = keywordCache.keys().next().value
      if (oldest !== undefined) keywordCache.delete(oldest)
    }
    keywordCache.set(cacheKey, keyword)
  }

  await logger(`keyword: ${keyword}, prompt:${keywordPrompt}, systemPrompt: ${keywordSystemPrompt}`)
  return keyword


};