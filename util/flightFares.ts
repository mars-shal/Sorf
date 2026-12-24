// Flight fare lookup and watch list. Uses the local SearXNG instance to read
// live fare snippets (Nigerian routes priced in Naira) and tracks price drops
// against a user's target. No API keys, no headless browser.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Settings } from "../model/Database"
import { getZonedTime, getUserTimezone, MONTH_NAMES, WEEKDAY_NAMES } from "./timeContext"

export type CityInfo = { label: string; code?: string }

const CITY_MAP: Record<string, CityInfo> = {
  lagos: { label: "Lagos", code: "LOS" },
  abuja: { label: "Abuja", code: "ABV" },
  "port harcourt": { label: "Port Harcourt", code: "PHC" },
  ph: { label: "Port Harcourt", code: "PHC" },
  kano: { label: "Kano", code: "KAN" },
  ibadan: { label: "Ibadan", code: "IBA" },
  "benin city": { label: "Benin City", code: "BNI" },
  benin: { label: "Benin City", code: "BNI" },
  enugu: { label: "Enugu", code: "ENU" },
  owerri: { label: "Owerri", code: "QOW" },
  calabar: { label: "Calabar", code: "CBQ" },
  uyo: { label: "Uyo", code: "QUO" },
  asaba: { label: "Asaba", code: "ABB" },
  ilorin: { label: "Ilorin", code: "ILR" },
  kaduna: { label: "Kaduna", code: "KAD" },
  maiduguri: { label: "Maiduguri", code: "MIU" },
  jos: { label: "Jos", code: "JOS" },
  sokoto: { label: "Sokoto", code: "SKO" },
  warri: { label: "Warri", code: "QRW" },
  akure: { label: "Akure", code: "AKR" },
  abeokuta: { label: "Abeokuta", code: "ABB" },
  ghana: { label: "Accra", code: "ACC" },
  accra: { label: "Accra", code: "ACC" },
  london: { label: "London", code: "LON" },
  dubai: { label: "Dubai", code: "DXB" },
  "new york": { label: "New York", code: "NYC" },
  paris: { label: "Paris", code: "PAR" },
  istanbul: { label: "Istanbul", code: "IST" },
  nairobi: { label: "Nairobi", code: "NBO" },
  "cape town": { label: "Cape Town", code: "CPT" },
  johannesburg: { label: "Johannesburg", code: "JNB" },
  doha: { label: "Doha", code: "DOH" },
  amsterdam: { label: "Amsterdam", code: "AMS" },
  frankfurt: { label: "Frankfurt", code: "FRA" },
  toronto: { label: "Toronto", code: "YTO" },
}

export function resolveCity(input: string): CityInfo {
  const raw = String(input ?? "").trim()
  if (!raw) return { label: "Lagos", code: "LOS" }
  const codeMatch = raw.match(/\(([A-Z]{3})\)/) ?? raw.match(/\b([A-Z]{3})\b/)
  const normalized = raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(?:nigeria|ng|airport|international|intl)\b/g, " ")
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (CITY_MAP[normalized]) {
    const info = CITY_MAP[normalized]!
    return { label: info.label, code: codeMatch?.[1] ?? info.code }
  }
  for (const [key, info] of Object.entries(CITY_MAP)) {
    if (normalized.startsWith(key) || key.startsWith(normalized)) {
      if (normalized.length >= 3) return { label: info.label, code: codeMatch?.[1] ?? info.code }
    }
  }
  const label = raw
    .replace(/\([^)]*\)/g, "")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim()
  return { label: label || raw, code: codeMatch?.[1] }
}

function shiftIsoDate(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number)
  const date = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1))
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

const WEEKDAY_INDEX: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2,
  wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5, sat: 6, saturday: 6,
}

export function resolveFareDate(input: string | undefined | null, now: Date = new Date(), tz: string = "Africa/Lagos"): string | undefined {
  const raw = String(input ?? "").trim().toLowerCase()
  if (!raw) return undefined
  const z = getZonedTime(now, tz)
  if (/^today\b/.test(raw)) return z.dateKey
  if (/^tomorrow\b/.test(raw)) return shiftIsoDate(z.dateKey, 1)
  const iso = raw.match(/\b(\d{4})-(\d{2})-(\d{2})\b/)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`
  const explicitNext = /\bnext\b/.test(raw)
  const weekdayToken = raw.match(/\b(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)\b/)
  if (weekdayToken?.[1]) {
    const target = WEEKDAY_INDEX[weekdayToken[1].slice(0, 3)]
    if (target !== undefined) {
      let delta = (target - z.weekday + 7) % 7
      if (delta === 0) delta = 7
      if (explicitNext && delta < 7) delta += 0
      return shiftIsoDate(z.dateKey, delta)
    }
  }
  const dayMonth = raw.match(/\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b/)
  const monthDay = raw.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+(\d{1,2})\b/)
  const monthToken = dayMonth?.[2] ?? monthDay?.[1]
  const dayToken = dayMonth?.[1] ?? monthDay?.[2]
  if (monthToken && dayToken) {
    const monthIdx = MONTH_NAMES.findIndex((name) => name.toLowerCase().startsWith(monthToken.slice(0, 3)))
    const day = parseInt(dayToken, 10)
    if (monthIdx >= 0 && day >= 1 && day <= 31) {
      let year = z.year
      const candidate = `${year}-${String(monthIdx + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`
      if (candidate < z.dateKey) {
        year += 1
        return `${year}-${String(monthIdx + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`
      }
      return candidate
    }
  }
  return undefined
}

export function formatFareDate(iso?: string): string {
  if (!iso) return ""
  const date = new Date(`${iso}T12:00:00Z`)
  if (Number.isNaN(date.getTime())) return iso
  const weekday = WEEKDAY_NAMES[date.getUTCDay()]
  const day = date.getUTCDate()
  const month = MONTH_NAMES[date.getUTCMonth()]
  return `${weekday} ${day} ${month}`
}

export function parseTargetPrice(input: string | undefined | null): number | undefined {
  const raw = String(input ?? "").trim().toLowerCase()
  if (!raw) return undefined
  const match = raw.match(/([\d][\d,]*(?:\.\d+)?)\s*(k|thousand|m)?/)
  if (!match) return undefined
  let value = parseFloat((match[1] ?? "").replace(/,/g, ""))
  if (!Number.isFinite(value)) return undefined
  if (match[2] === "k" || match[2] === "thousand") value *= 1000
  if (match[2] === "m") value *= 1_000_000
  return Math.round(value)
}

export type FareCommand = {
  from: string
  to: string
  date?: string
  targetPrice?: number
  targetText?: string
}

// Parses natural phrases like "Lagos to Abuja on Friday under 90000",
// "to Abuja tomorrow below ₦120k", "from Port Harcourt to Lagos".
export function parseFarePhrase(phrase: string, now: Date = new Date(), tz: string = "Africa/Lagos"): FareCommand {
  const raw = String(phrase ?? "").trim()
  let working = ` ${raw} `

  // Target price ("under 90k", "below ₦90,000", "around 150,000 naira").
  let targetPrice: number | undefined
  const targetMatch = working.match(/\b(?:under|below|less than|max(?:imum)?|at most|target(?: of)?|budget(?: of)?|around|about|for)\s*(?:₦|ngn|naira)?\s*([\d][\d,]*(?:\.\d+)?\s*(?:k|thousand)?)\s*(?:naira|₦|ngn)?/i)
    ?? working.match(/(?:₦|ngn)\s*([\d][\d,]*(?:\.\d+)?\s*(?:k|thousand)?)/i)
  if (targetMatch?.[1]) {
    targetPrice = parseTargetPrice(targetMatch[1])
    working = working.replace(targetMatch[0], " ")
  }

  // Date ("on Friday", "for tomorrow", "tomorrow", "next Monday", "25 December").
  let date: string | undefined
  const dateMatch = working.match(/\b((?:next\s+)?(?:sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)|today|tomorrow|\d{4}-\d{2}-\d{2}|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2})\b/i)
  if (dateMatch?.[1]) {
    date = resolveFareDate(dateMatch[1], now, tz)
    if (date) working = working.replace(dateMatch[0], " ")
  }

  // Strip command words and flight filler before reading the route.
  const routeWork = ` ${working
    .replace(/^\s*(?:watch|track|monitor|check|find|show|get|compare|list)\b/i, " ")
    .replace(/\b(?:cheap(?:est)?|lowest|flight|flights|fares?|prices?|tickets?|one\s*way|return|please|my|the|me)\b/gi, " ")
    .replace(/[?.!,]+/g, " ")
    .replace(/\s+/g, " ")} `

  let from = "Lagos"
  let to = "Abuja"
  const fromTo = routeWork.match(/\bfrom\s+([A-Za-z][A-Za-z\s]*?)\s+to\s+([A-Za-z][A-Za-z\s]*?)(?=\s*$)/i)
    ?? routeWork.match(/\b([A-Za-z][A-Za-z\s]{1,24}?)\s+to\s+([A-Za-z][A-Za-z\s]{1,24}?)(?=\s*$)/i)
  if (fromTo?.[1] && fromTo?.[2]) {
    from = fromTo[1].trim()
    to = fromTo[2].trim()
  } else {
    const bareTo = routeWork.match(/\bto\s+([A-Za-z][A-Za-z\s]*?)(?=\s*$)/i)
    if (bareTo?.[1]) {
      to = bareTo[1].trim()
    } else {
      const cleaned = routeWork.replace(/^\s*(?:on|for|to)\b/i, " ").replace(/\s+/g, " ").trim()
      if (cleaned) to = cleaned
    }
  }

  const cleanCity = (value: string) => resolveCity(value.trim()).label

  return { from: cleanCity(from), to: cleanCity(to), date, targetPrice }
}

export type FareQuote = {
  price: number
  currency: string
  amountText: string
  source: string
  url: string
  snippet: string
  trip: "one-way" | "round-trip" | "unknown"
}

export type FareResult = {
  from: CityInfo
  to: CityInfo
  date?: string
  checkedAt: number
  quotes: FareQuote[]
  lowest?: FareQuote
  error?: string
  note: string
}

const CURRENCY_PATTERNS: Array<{ currency: string; symbol: string; regex: RegExp; min: number; max: number }> = [
  { currency: "NGN", symbol: "₦", regex: /(?:₦|NGN\s*|Naira\s*)([\d][\d,]*(?:\.\d+)?)/gi, min: 15000, max: 3000000 },
  { currency: "NGN", symbol: "₦", regex: /([\d][\d,]*(?:\.\d+)?)\s*(?:₦|naira\b)/gi, min: 15000, max: 3000000 },
  { currency: "USD", symbol: "$", regex: /(?:US\$|\$|USD\s*)([\d][\d,]*(?:\.\d+)?)/g, min: 30, max: 4000 },
  { currency: "GBP", symbol: "£", regex: /(?:£|GBP\s*)([\d][\d,]*(?:\.\d+)?)/g, min: 20, max: 3000 },
  { currency: "EUR", symbol: "€", regex: /(?:€|EUR\s*)([\d][\d,]*(?:\.\d+)?)/g, min: 20, max: 3000 },
]

function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, "") } catch { return url }
}

const SOURCE_NAMES: Array<[RegExp, string]> = [
  [/wego\./, "Wego"], [/flightpadi\./, "Flightpadi"], [/flyairpeace\./, "Air Peace"],
  [/traveloka\./, "Traveloka"], [/trip\.com$/, "Trip.com"], [/skyscanner\./, "Skyscanner"],
  [/booking\.com$/, "Booking.com"], [/maxair\./, "Max Air"], [/travelwings\./, "Travelwings"],
  [/cleartrip\./, "Cleartrip"], [/kayak\./, "Kayak"], [/expedia\./, "Expedia"],
  [/airpeace\./, "Air Peace"], [/flyibomair\./, "Ibom Air"], [/unitednigeria\./, "United Nigeria"],
]

function sourceName(url: string, title: string): string {
  const host = hostOf(url)
  for (const [pattern, name] of SOURCE_NAMES) {
    if (pattern.test(host)) return name
  }
  const cleanTitle = title.replace(/\s*[|–].*$/, "").replace(/\s+-\s+.*$/, "").trim()
  if (cleanTitle && cleanTitle.length <= 42) return cleanTitle
  return host.replace(/\.[a-z.]+$/, "") || host
}

function isTravelSource(url: string, title: string): boolean {
  const host = hostOf(url)
  if (/(?:instagram|facebook|twitter|x\.com|youtube|tiktok|reddit|quora|pinterest|linkedin|blogspot|medium\.com|wordpress|jiji|nairaland|generic|forum)/i.test(host)) return false
  if (/(?:flight|fly|air|travel|trip|sky|wego|kayak|expedia|booking|padi|holiday|cheap|wakanow|valuejet|aero|airpeace|maxair|ibom|unitednigeria)/i.test(host)) return true
  const t = title.toLowerCase()
  return /\b(?:flight|flights|airfare|airline|ticket|tickets)\b/.test(t) && !/\b(?:blog|news|tips|story)\b/.test(t)
}

function mentionsReverseRoute(text: string, from: CityInfo, to: CityInfo): boolean {
  const lower = text.toLowerCase()
  const forward = `${from.label.toLowerCase()} to ${to.label.toLowerCase()}`
  const reverse = `${to.label.toLowerCase()} to ${from.label.toLowerCase()}`
  const forwardCode = from.code && to.code ? `${from.code} ${to.code}`.toLowerCase() : ""
  const reverseCode = from.code && to.code ? `${to.code} ${from.code}`.toLowerCase() : ""
  const hasReverse = lower.includes(reverse) || (reverseCode ? lower.includes(reverseCode) : false)
  const hasForward = lower.includes(forward) || (forwardCode ? lower.includes(forwardCode) : false)
  return hasReverse && !hasForward
}

function dropOutliers(quotes: FareQuote[]): FareQuote[] {
  const byCurrency = new Map<string, FareQuote[]>()
  for (const quote of quotes) {
    const list = byCurrency.get(quote.currency) ?? []
    list.push(quote)
    byCurrency.set(quote.currency, list)
  }
  const keep = new Set<FareQuote>()
  for (const list of byCurrency.values()) {
    if (list.length < 3) {
      list.forEach((quote) => keep.add(quote))
      continue
    }
    const sorted = list.map((quote) => quote.price).sort((a, b) => a - b)
    const median = sorted[Math.floor(sorted.length / 2)] ?? 0
    for (const quote of list) {
      if (quote.price >= median * 0.35 && quote.price <= median * 4) keep.add(quote)
    }
  }
  return quotes.filter((quote) => keep.has(quote))
}

function currencyRank(currency: string, preferred: string): number {
  if (currency === preferred) return 0
  if (currency === "NGN") return 1
  return 2
}

function extractQuotes(results: any[], from: CityInfo, to: CityInfo, preferredCurrency: string): FareQuote[] {
  const routeWords = [from.label, to.label, from.code, to.code]
    .filter(Boolean)
    .map((word) => String(word).toLowerCase())
  const quotes: FareQuote[] = []
  const seen = new Set<string>()
  for (const result of results) {
    const title = String(result?.title ?? "")
    const snippet = String(result?.content ?? result?.snippet ?? "")
    const url = String(result?.url ?? "")
    const haystack = `${title} ${snippet}`
    const lower = haystack.toLowerCase()
    if (!routeWords.some((word) => lower.includes(word))) continue
    if (!isTravelSource(url, title)) continue
    if (mentionsReverseRoute(haystack, from, to)) continue
    const roundTrip = /\bround\s*-?\s*trip|\breturn\s+(?:trip|flight|fare)|\breturn\b/i.test(haystack)
    const oneWay = /\bone\s*-?\s*way|\bsingle\s+(?:trip|flight|fare)\b/i.test(haystack)
    const trip: FareQuote["trip"] = roundTrip && !oneWay ? "round-trip" : oneWay ? "one-way" : "unknown"
    const host = hostOf(url)
    for (const pattern of CURRENCY_PATTERNS) {
      pattern.regex.lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = pattern.regex.exec(haystack)) !== null) {
        const price = Math.round(parseFloat((match[1] ?? "").replace(/,/g, "")))
        if (!Number.isFinite(price) || price < pattern.min || price > pattern.max) continue
        const key = `${pattern.currency}:${price}:${host}`
        if (seen.has(key)) continue
        seen.add(key)
        quotes.push({
          price,
          currency: pattern.currency,
          amountText: formatMoney(price, pattern.currency),
          source: sourceName(url, title),
          url,
          snippet: snippet.slice(0, 240),
          trip,
        })
      }
    }
  }
  const filtered = dropOutliers(quotes)
  filtered.sort((a, b) => currencyRank(a.currency, preferredCurrency) - currencyRank(b.currency, preferredCurrency)
    || a.price - b.price
    || a.source.localeCompare(b.source))
  return filtered
}

export function formatMoney(price: number, currency = "NGN"): string {
  const symbol = currency === "NGN" ? "₦" : currency === "USD" ? "$" : currency === "GBP" ? "£" : currency === "EUR" ? "€" : `${currency} `
  return `${symbol}${Math.round(price).toLocaleString("en-US")}`
}

function pickLowest(quotes: FareQuote[], preferredCurrency: string): FareQuote | undefined {
  const preferred = quotes.filter((quote) => quote.currency === preferredCurrency)
  const pool = preferred.length > 0 ? preferred : quotes
  const oneWay = pool.filter((quote) => quote.trip === "one-way")
  const candidates = oneWay.length > 0 ? oneWay : pool
  return [...candidates].sort((a, b) => a.price - b.price)[0]
}

const fareCache = new Map<string, { at: number; result: FareResult }>()
const FARE_CACHE_MS = 5 * 60 * 1000

async function searxngSearch(query: string): Promise<any[]> {
  let baseUrl = "http://127.0.0.1:8080"
  try {
    const settings = await Settings.create()
    const configured = await settings.get("SEARXNG_URL")
    if (typeof configured === "string" && /^https?:\/\//.test(configured)) baseUrl = configured.replace(/\/+$/, "")
  } catch {}
  const params = new URLSearchParams({ q: query, format: "json" })
  const res = await fetch(`${baseUrl}/search?${params.toString()}`, { signal: AbortSignal.timeout(9000) })
  if (!res.ok) throw new Error(`SearXNG returned ${res.status}`)
  const data = await res.json() as any
  return Array.isArray(data?.results) ? data.results : []
}

export async function checkFlightFares(input: {
  from: string
  to: string
  date?: string
  currency?: string
  noCache?: boolean
}): Promise<FareResult> {
  const from = resolveCity(input.from || "Lagos")
  const to = resolveCity(input.to || "Abuja")
  const tz = await getUserTimezone()
  const date = resolveFareDate(input.date, new Date(), tz)
  const preferredCurrency = input.currency ?? "NGN"
  const base: FareResult = {
    from,
    to,
    date,
    checkedAt: Date.now(),
    quotes: [],
    note: "Fares are the lowest prices listed in live search results; confirm with the airline or booking site before paying.",
  }
  try {
    const settings = await Settings.create()
    if (!await settings.getBoolean("ALLOW_WEB_SEARCH")) {
      return { ...base, error: "Web search is disabled. Set ALLOW_WEB_SEARCH=true to check fares." }
    }
  } catch {}
  const dateLabel = date ? formatFareDate(date) : ""
  const cacheKey = `${from.label}|${to.label}|${date ?? ""}|${preferredCurrency}`
  const cached = fareCache.get(cacheKey)
  if (!input.noCache && cached && Date.now() - cached.at < FARE_CACHE_MS) return cached.result

  const route = `${from.label} to ${to.label}`
  const codeRoute = from.code && to.code ? `${from.code} ${to.code}` : ""
  const queries = [
    `${route} flight fare one way ${dateLabel}`.trim(),
    `${codeRoute || route} cheap flights price ${dateLabel}`.trim(),
    date ? `${route} flight ticket price on ${dateLabel}` : `cheapest flight from ${route}`,
  ]
  try {
    const settled = await Promise.allSettled(queries.map((query) => searxngSearch(query)))
    const results: any[] = []
    const seenUrls = new Set<string>()
    for (const item of settled) {
      if (item.status !== "fulfilled") continue
      for (const result of item.value) {
        const url = String(result?.url ?? "")
        if (!url || seenUrls.has(url)) continue
        seenUrls.add(url)
        results.push(result)
      }
    }
    if (results.length === 0) {
      return { ...base, error: `I couldn't reach live fare results right now.` }
    }
    const quotes = extractQuotes(results, from, to, preferredCurrency)
    const lowest = pickLowest(quotes, preferredCurrency)
    const result: FareResult = { ...base, quotes, lowest }
    fareCache.set(cacheKey, { at: Date.now(), result })
    return result
  } catch (err) {
    return { ...base, error: err instanceof Error ? err.message : String(err) }
  }
}

export function formatFareResult(result: FareResult): string {
  const route = `${result.from.label} to ${result.to.label}`
  const when = result.date ? ` on ${formatFareDate(result.date)}` : ""
  if (result.error) return `Fare check for ${route}${when}: ${result.error}`
  if (!result.lowest) {
    return `I couldn't read a clear ${route} fare${when} from live results right now.`
  }
  const low = result.lowest
  const tripLabel = low.trip === "one-way" ? "one-way" : low.trip === "round-trip" ? "round-trip" : "listed"
  const extras = result.quotes
    .filter((quote) => quote.currency === low.currency && quote.price !== low.price)
    .slice(0, 3)
    .map((quote) => `${quote.amountText} (${quote.source})`)
  const bits = [
    `Lowest ${tripLabel} ${route} fare${when} right now is ${low.amountText} from ${low.source}.`,
  ]
  if (extras.length > 0) bits.push(`Also seen: ${extras.join(", ")}.`)
  bits.push("Prices come from live search snippets, so confirm on the booking site before paying.")
  return bits.join(" ")
}

// ---------- Watch store ----------

export type FlightWatch = {
  id: string
  from: string
  to: string
  date?: string
  targetPrice?: number
  currency: string
  enabled: boolean
  createdAt: number
  lastPrice?: number
  lastCurrency?: string
  lastSource?: string
  lastCheckedAt?: number
  lastAlertPrice?: number
  lastAlertAt?: number
}

const WATCHES_PATH = join(process.cwd(), "database", "flight-watches.json")

export function listFlightWatches(): FlightWatch[] {
  try {
    if (!existsSync(WATCHES_PATH)) return []
    const parsed = JSON.parse(readFileSync(WATCHES_PATH, "utf8"))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writeFlightWatches(watches: FlightWatch[]): void {
  mkdirSync(join(process.cwd(), "database"), { recursive: true })
  writeFileSync(WATCHES_PATH, JSON.stringify(watches, null, 2))
}

function watchKey(watch: { from: string; to: string; date?: string }): string {
  return `${watch.from.toLowerCase()}|${watch.to.toLowerCase()}|${watch.date ?? ""}`
}

export function saveFlightWatch(input: {
  from: string
  to: string
  date?: string
  targetPrice?: number
  currency?: string
}): FlightWatch {
  const tz = "Africa/Lagos"
  const from = resolveCity(input.from || "Lagos")
  const to = resolveCity(input.to || "Abuja")
  const date = resolveFareDate(input.date, new Date(), tz)
  const watches = listFlightWatches()
  const key = watchKey({ from: from.label, to: to.label, date })
  const existing = watches.find((watch) => watchKey(watch) === key)
  if (existing) {
    if (input.targetPrice !== undefined) existing.targetPrice = input.targetPrice
    existing.enabled = true
    if (input.currency) existing.currency = input.currency
    writeFlightWatches(watches)
    return existing
  }
  const watch: FlightWatch = {
    id: `fare_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    from: from.label,
    to: to.label,
    date,
    targetPrice: input.targetPrice,
    currency: input.currency ?? "NGN",
    enabled: true,
    createdAt: Date.now(),
  }
  watches.push(watch)
  writeFlightWatches(watches)
  return watch
}

export function removeFlightWatch(target: string): FlightWatch | null {
  const watches = listFlightWatches()
  const wanted = String(target ?? "").trim().toLowerCase()
  if (!wanted) return null
  let index = watches.findIndex((watch) => watch.id.toLowerCase() === wanted || watch.id.toLowerCase().startsWith(wanted))
  if (index < 0 && /^\d+$/.test(wanted)) {
    const num = parseInt(wanted, 10)
    if (num >= 1 && num <= watches.length) index = num - 1
  }
  if (index < 0) {
    index = watches.findIndex((watch) => `${watch.from} to ${watch.to}`.toLowerCase().includes(wanted)
      || wanted.includes(`${watch.from} to ${watch.to}`.toLowerCase()))
  }
  if (index < 0) return null
  const [removed] = watches.splice(index, 1)
  writeFlightWatches(watches)
  return removed ?? null
}

export function updateFlightWatch(id: string, patch: Partial<FlightWatch>): FlightWatch | null {
  const watches = listFlightWatches()
  const watch = watches.find((item) => item.id === id)
  if (!watch) return null
  Object.assign(watch, patch)
  writeFlightWatches(watches)
  return watch
}

export function formatFlightWatch(watch: FlightWatch): string {
  const route = `${watch.from} to ${watch.to}`
  const when = watch.date ? ` on ${formatFareDate(watch.date)}` : ""
  const target = watch.targetPrice ? ` under ${formatMoney(watch.targetPrice, watch.currency)}` : ""
  const last = watch.lastPrice ? ` — last seen ${formatMoney(watch.lastPrice, watch.lastCurrency ?? watch.currency)}${watch.lastSource ? ` (${watch.lastSource})` : ""}` : ""
  return `${route}${when}${target}${last}`
}

let watchRunning = false

export async function processFlightWatches(announce: (text: string, id: string) => void): Promise<void> {
  if (watchRunning) return
  const watches = listFlightWatches().filter((watch) => watch.enabled)
  if (watches.length === 0) return
  watchRunning = true
  try {
    for (const watch of watches) {
      try {
        const result = await checkFlightFares({ from: watch.from, to: watch.to, date: watch.date, currency: watch.currency })
        if (!result.lowest) continue
        const price = result.lowest.price
        const prevPrice = watch.lastPrice
        const targetHit = watch.targetPrice !== undefined && price <= watch.targetPrice
          && (watch.lastAlertPrice === undefined || price < watch.lastAlertPrice)
        const dropHit = prevPrice !== undefined && price <= prevPrice * 0.97 && prevPrice - price >= 3000
          && (watch.lastAlertPrice === undefined || price < watch.lastAlertPrice)
        watch.lastPrice = price
        watch.lastCurrency = result.lowest.currency
        watch.lastSource = result.lowest.source
        watch.lastCheckedAt = Date.now()
        if (targetHit || dropHit) {
          watch.lastAlertPrice = price
          watch.lastAlertAt = Date.now()
          const reason = targetHit
            ? `below your ${formatMoney(watch.targetPrice!, watch.currency)} target`
            : `down from ${formatMoney(prevPrice!, result.lowest.currency)}`
          announce(
            `Flight fare watch: ${watch.from} to ${watch.to}${watch.date ? ` on ${formatFareDate(watch.date)}` : ""} is ${formatMoney(price, result.lowest.currency)} from ${result.lowest.source}, ${reason}.`,
            `fare_${watch.id}_${Date.now()}`,
          )
        }
      } catch (err) {
        console.warn("[flightWatch] check failed:", err instanceof Error ? err.message : err)
      }
    }
    writeFlightWatches(listFlightWatches().map((current) => watches.find((w) => w.id === current.id) ?? current))
  } finally {
    watchRunning = false
  }
}
