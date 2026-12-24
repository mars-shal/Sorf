// Time/date awareness: gives Beatrice a live clock for prompts, deterministic
// answers, and schedule/reminder parsing. Defaults to the user's timezone
// (Africa/Lagos) rather than the server's UTC clock.
import { Settings } from "../model/Database"

export const DEFAULT_TIMEZONE = "Africa/Lagos"

const CITY_TIMEZONES: Record<string, string> = {
  lagos: "Africa/Lagos",
  abuja: "Africa/Lagos",
  "port harcourt": "Africa/Lagos",
  kano: "Africa/Lagos",
  ibadan: "Africa/Lagos",
  benin: "Africa/Lagos",
  "benin city": "Africa/Lagos",
  enugu: "Africa/Lagos",
  kaduna: "Africa/Lagos",
  jos: "Africa/Lagos",
  maiduguri: "Africa/Lagos",
  calabar: "Africa/Lagos",
  uyo: "Africa/Lagos",
  owerri: "Africa/Lagos",
  asaba: "Africa/Lagos",
  ilorin: "Africa/Lagos",
  sokoto: "Africa/Lagos",
  abeokuta: "Africa/Lagos",
  warri: "Africa/Lagos",
  onitsha: "Africa/Lagos",
  akure: "Africa/Lagos",
  zaria: "Africa/Lagos",
  accra: "Africa/Accra",
  london: "Europe/London",
  manchester: "Europe/London",
  paris: "Europe/Paris",
  berlin: "Europe/Berlin",
  madrid: "Europe/Madrid",
  rome: "Europe/Rome",
  amsterdam: "Europe/Amsterdam",
  "new york": "America/New_York",
  boston: "America/New_York",
  "washington": "America/New_York",
  "washington dc": "America/New_York",
  atlanta: "America/New_York",
  miami: "America/New_York",
  toronto: "America/Toronto",
  chicago: "America/Chicago",
  houston: "America/Chicago",
  dallas: "America/Chicago",
  denver: "America/Denver",
  "los angeles": "America/Los_Angeles",
  "san francisco": "America/Los_Angeles",
  seattle: "America/Los_Angeles",
  "sao paulo": "America/Sao_Paulo",
  "cape town": "Africa/Johannesburg",
  johannesburg: "Africa/Johannesburg",
  nairobi: "Africa/Nairobi",
  cairo: "Africa/Cairo",
  dubai: "Asia/Dubai",
  mumbai: "Asia/Kolkata",
  delhi: "Asia/Kolkata",
  "new delhi": "Asia/Kolkata",
  beijing: "Asia/Shanghai",
  shanghai: "Asia/Shanghai",
  tokyo: "Asia/Tokyo",
  singapore: "Asia/Singapore",
  sydney: "Australia/Sydney",
  melbourne: "Australia/Melbourne",
}

const TZ_ABBREVIATIONS: Record<string, string> = {
  "Africa/Lagos": "WAT",
  "Africa/Accra": "GMT",
  "Africa/Johannesburg": "SAST",
  "Africa/Nairobi": "EAT",
  "Africa/Cairo": "EET",
  "Europe/London": "GMT/BST",
  "America/New_York": "ET",
  "America/Chicago": "CT",
  "America/Denver": "MT",
  "America/Los_Angeles": "PT",
  "Asia/Dubai": "GST",
  "Asia/Kolkata": "IST",
  "Asia/Shanghai": "CST",
  "Asia/Tokyo": "JST",
  "Asia/Singapore": "SGT",
  "Australia/Sydney": "AET",
}

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
export const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
]

function titleCase(value: string): string {
  return value
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1).toLowerCase())
    .join(" ")
}

export async function getUserTimezone(): Promise<string> {
  try {
    const settings = await Settings.create()
    const configured = String(await settings.get("USER_TIMEZONE") ?? "").trim()
    if (configured) return configured
  } catch {}
  return DEFAULT_TIMEZONE
}

function normalizeCity(value: string): string {
  return value
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

export function resolveTimezoneFromText(text: string): string | null {
  const raw = String(text ?? "").trim()
  if (!raw) return null
  const clean = normalizeCity(raw)
  if (!clean) return null
  if (CITY_TIMEZONES[clean]) return CITY_TIMEZONES[clean]!
  const countryAliases: Record<string, string> = {
    nigeria: "Africa/Lagos", ghana: "Africa/Accra", uk: "Europe/London", england: "Europe/London",
    "united kingdom": "Europe/London", "south africa": "Africa/Johannesburg", kenya: "Africa/Nairobi",
    uae: "Asia/Dubai", "united arab emirates": "Asia/Dubai", india: "Asia/Kolkata", china: "Asia/Shanghai",
    japan: "Asia/Tokyo", singapore: "Asia/Singapore", australia: "Australia/Sydney",
  }
  if (countryAliases[clean]) return countryAliases[clean]!
  // Try city + country ("Lagos Nigeria") by checking first words.
  const words = clean.split(" ")
  for (let len = words.length; len >= 1; len -= 1) {
    const candidate = words.slice(0, len).join(" ")
    if (CITY_TIMEZONES[candidate]) return CITY_TIMEZONES[candidate]!
  }
  try {
    const zones = (Intl as any).supportedValuesOf?.("timeZone") as string[] | undefined
    if (Array.isArray(zones)) {
      const cityPart = clean.split(" ")[0] ?? clean
      const match = zones.find((zone) => {
        const tail = zone.split("/").pop() ?? ""
        return tail.toLowerCase().replace(/_/g, " ") === cityPart
      })
      if (match) return match
    }
  } catch {}
  return null
}

export type ZonedTime = {
  timezone: string
  weekday: number // 0 = Sunday
  weekdayName: string
  day: number
  month: number
  monthName: string
  year: number
  hour: number
  minute: number
  time24: string
  time12: string
  offset: string
  abbreviation: string
  dateKey: string // YYYY-MM-DD
  partOfDay: "night" | "early morning" | "morning" | "afternoon" | "evening"
  dateLabel: string // "Wednesday 23 December 2026"
}

export function getZonedTime(now: Date = new Date(), timezone: string = DEFAULT_TIMEZONE): ZonedTime {
  let tz = timezone
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz }).format(now)
  } catch {
    tz = DEFAULT_TIMEZONE
  }
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "longOffset",
  }).formatToParts(now)
  const map: Record<string, string> = {}
  for (const part of parts) map[part.type] = part.value
  const shortWeekday = map.weekday ?? "Sun"
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(shortWeekday)
  const day = parseInt(map.day ?? "1", 10)
  const month = parseInt(map.month ?? "1", 10)
  const year = parseInt(map.year ?? "1970", 10)
  const hour = parseInt(map.hour ?? "0", 10) % 24
  const minute = parseInt(map.minute ?? "0", 10)
  const offset = (map.timeZoneName ?? "GMT").replace("GMT", "") || "+00:00"
  const h12 = hour % 12 === 0 ? 12 : hour % 12
  const time24 = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`
  const time12 = `${h12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "am" : "pm"}`
  const partOfDay = hour < 5 ? "night" : hour < 8 ? "early morning" : hour < 12 ? "morning" : hour < 17 ? "afternoon" : hour < 21 ? "evening" : "night"
  const weekdayName = WEEKDAY_NAMES[weekday >= 0 ? weekday : 0]!
  const monthName = MONTH_NAMES[Math.min(Math.max(month - 1, 0), 11)]!
  const abbreviation = TZ_ABBREVIATIONS[tz] ?? `UTC${offset === "+00:00" ? "" : offset}`
  return {
    timezone: tz,
    weekday: weekday >= 0 ? weekday : 0,
    weekdayName,
    day,
    month,
    monthName,
    year,
    hour,
    minute,
    time24,
    time12,
    offset,
    abbreviation,
    dateKey: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    partOfDay,
    dateLabel: `${weekdayName} ${day} ${monthName} ${year}`,
  }
}

export async function currentTimeContext(now: Date = new Date()): Promise<string> {
  const tz = await getUserTimezone()
  const z = getZonedTime(now, tz)
  const offsetLabel = z.offset === "+00:00" ? "UTC+0" : `UTC${z.offset}`
  return `Current time: ${z.time12} (${z.time24}), ${z.dateLabel}, ${z.timezone} (${z.abbreviation}, ${offsetLabel}). Part of day: ${z.partOfDay}.`
}

export function formatTimeSentence(z: ZonedTime, timezoneRequested?: string): string {
  const tz = timezoneRequested || z.timezone
  if (tz === DEFAULT_TIMEZONE) {
    return `It's ${z.time12} ${z.abbreviation} on ${z.dateLabel}.`
  }
  return `It's ${z.time12} in ${tz} (${z.abbreviation}) on ${z.dateLabel}.`
}

export function formatDateSentence(z: ZonedTime): string {
  return `Today is ${z.dateLabel}.`
}
