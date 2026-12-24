// Persistent weekly routine memory: tutoring slots, gym days, classes,
// recurring commitments. Used by the routine tools and injected into
// Beatrice's context so she knows the shape of the user's week.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { getZonedTime, getUserTimezone, WEEKDAY_NAMES, type ZonedTime } from "./timeContext"

export type Routine = {
  id: string
  name: string
  time: string // HH:MM 24-hour
  days: number[] // 0 = Sunday .. 6 = Saturday
  notes?: string
  enabled: boolean
  updatedAt: number
}

const DATA_DIR = join(process.cwd(), "database")
const ROUTINES_PATH = join(DATA_DIR, "routines.json")

function normalize(value: string): string {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "")
}

function readRoutines(): Routine[] {
  try {
    if (!existsSync(ROUTINES_PATH)) return []
    const parsed = JSON.parse(readFileSync(ROUTINES_PATH, "utf8"))
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item) => item && typeof item.name === "string" && typeof item.time === "string")
      .map((item) => ({
        id: String(item.id ?? `routine_${normalize(item.name)}`),
        name: String(item.name),
        time: normalizeTime(String(item.time)) ?? String(item.time),
        days: Array.isArray(item.days) ? item.days.map(Number).filter((d: number) => d >= 0 && d <= 6) : [0, 1, 2, 3, 4, 5, 6],
        notes: item.notes ? String(item.notes) : undefined,
        enabled: item.enabled !== false,
        updatedAt: Number(item.updatedAt ?? Date.now()),
      }))
  } catch {
    return []
  }
}

function writeRoutines(routines: Routine[]): void {
  mkdirSync(DATA_DIR, { recursive: true })
  writeFileSync(ROUTINES_PATH, JSON.stringify(routines, null, 2))
}

function normalizeTime(value: string): string | null {
  const match = String(value ?? "").trim().match(/^(\d{1,2}):(\d{2})$/)
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`
}

const DAY_TOKENS: Record<string, number> = {
  sun: 0, sunday: 0, sundays: 0,
  mon: 1, monday: 1, mondays: 1,
  tue: 2, tues: 2, tuesday: 2, tuesdays: 2,
  wed: 3, weds: 3, wednesday: 3, wednesdays: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, thursdays: 4,
  fri: 5, friday: 5, fridays: 5,
  sat: 6, saturday: 6, saturdays: 6,
}

const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]

export function parseRoutineDays(input: string): number[] | null {
  const raw = String(input ?? "").trim().toLowerCase()
  if (!raw) return null
  if (/\b(?:every\s*day|daily|each\s*day|all\s*days?|everyday)\b/.test(raw)) return [...DAY_ORDER]
  if (/\b(?:week\s*days?|mon(?:day)?\s*(?:-|to|through|thru)\s*fri(?:day)?|monday\s+to\s+friday)\b/.test(raw)) return [1, 2, 3, 4, 5]
  if (/\b(?:week\s*ends?|sat(?:urday)?\s*(?:and|&|-)\s*sun(?:day)?)\b/.test(raw)) return [6, 0]
  const cleaned = raw
    .replace(/\band\b|\bevery\b|\bon\b|\bthe\b/g, " ")
    .replace(/[^a-z\s]/g, " ")
  const days = new Set<number>()
  for (const token of cleaned.split(/\s+/).filter(Boolean)) {
    if (token in DAY_TOKENS) days.add(DAY_TOKENS[token]!)
  }
  if (days.size === 0) return null
  return DAY_ORDER.filter((day) => days.has(day))
}

export function formatRoutineDays(days: number[]): string {
  const sorted = DAY_ORDER.filter((day) => days.includes(day))
  if (sorted.length === 7) return "every day"
  if (sorted.length === 5 && sorted.every((d) => d >= 1 && d <= 5)) return "weekdays"
  if (sorted.length === 2 && sorted.includes(0) && sorted.includes(6)) return "weekends"
  const short = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
  return sorted.map((day) => short[day]).join(", ")
}

export function parseRoutineTime(input: string): string | null {
  const raw = String(input ?? "").trim().toLowerCase()
  if (!raw) return null
  const match = raw.match(/(\d{1,2})(?::(\d{2}))?\s*(am|a\.m\.|pm|p\.m\.)?(?:\s*(?:in\s+the\s+)?(morning|afternoon|evening|night))?/)
  if (!match) return null
  let hour = parseInt(match[1] ?? "", 10)
  const minute = parseInt(match[2] ?? "0", 10)
  const meridiem = (match[3] ?? "").replace(/\./g, "")
  const period = match[4] ?? ""
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || hour > 23 || minute > 59) return null
  if (meridiem === "pm" && hour < 12) hour += 12
  else if (meridiem === "am" && hour === 12) hour = 0
  else if (!meridiem && (period === "afternoon" || period === "evening" || period === "night") && hour < 12) hour += 12
  if (hour > 23) return null
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`
}

export function listRoutines(): Routine[] {
  return readRoutines().sort((a, b) => a.time.localeCompare(b.time) || a.name.localeCompare(b.name))
}

export function saveRoutine(input: { name: string; time: string; days?: number[] | string; notes?: string }): Routine {
  const name = String(input.name ?? "").trim().slice(0, 80)
  if (!name) throw new Error("routine name is required")
  const time = parseRoutineTime(input.time)
  if (!time) throw new Error("routine time is required (for example 6pm or 18:00)")
  let days: number[]
  if (Array.isArray(input.days)) {
    days = input.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
  } else {
    days = parseRoutineDays(String(input.days ?? "")) ?? []
  }
  if (days.length === 0) throw new Error("routine days are required (for example weekdays or mon,wed,fri)")
  const routines = readRoutines()
  const existing = routines.find((routine) => normalize(routine.name) === normalize(name))
  const notes = input.notes?.trim() || undefined
  if (existing) {
    existing.name = name
    existing.time = time
    existing.days = DAY_ORDER.filter((day) => days.includes(day))
    existing.notes = notes
    existing.enabled = true
    existing.updatedAt = Date.now()
    writeRoutines(routines)
    return existing
  }
  const routine: Routine = {
    id: `routine_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name,
    time,
    days: DAY_ORDER.filter((day) => days.includes(day)),
    notes,
    enabled: true,
    updatedAt: Date.now(),
  }
  routines.push(routine)
  writeRoutines(routines)
  return routine
}

export function deleteRoutine(target: string): Routine | null {
  const routines = readRoutines()
  const wanted = normalize(target)
  if (!wanted) return null
  let index = routines.findIndex((routine) => routine.id.toLowerCase() === target.trim().toLowerCase())
  if (index < 0) index = routines.findIndex((routine) => normalize(routine.name) === wanted)
  if (index < 0) index = routines.findIndex((routine) => {
    const name = normalize(routine.name)
    return wanted.length >= 3 && (name.includes(wanted) || wanted.includes(name))
  })
  if (index < 0) return null
  const [removed] = routines.splice(index, 1)
  writeRoutines(routines)
  return removed ?? null
}

function minutesOf(time: string): number {
  const [h, m] = time.split(":").map(Number)
  return (h ?? 0) * 60 + (m ?? 0)
}

function formatClock(time: string): string {
  const [h, m] = time.split(":").map(Number)
  const hour = h ?? 0
  const h12 = hour % 12 === 0 ? 12 : hour % 12
  return `${h12}:${String(m ?? 0).padStart(2, "0")} ${hour < 12 ? "am" : "pm"}`
}

export function formatRoutineLine(routine: Routine, opts: { withDays?: boolean } = {}): string {
  const days = opts.withDays === false ? "" : ` (${formatRoutineDays(routine.days)})`
  const notes = routine.notes ? ` — ${routine.notes}` : ""
  return `${routine.name} at ${formatClock(routine.time)}${days}${notes}`
}

export function todayRoutines(now: Date = new Date(), tz: string): Routine[] {
  const z = getZonedTime(now, tz)
  return listRoutines().filter((routine) => routine.enabled && routine.days.includes(z.weekday))
}

export type UpcomingRoutine = { routine: Routine; inDays: number; label: string; minutesUntil: number }

export function upcomingRoutines(now: Date = new Date(), tz: string, limit = 3): UpcomingRoutine[] {
  const z = getZonedTime(now, tz)
  const nowMinutes = z.hour * 60 + z.minute
  const routines = listRoutines().filter((routine) => routine.enabled && routine.days.length > 0)
  const upcoming: UpcomingRoutine[] = []
  for (const routine of routines) {
    for (let offset = 0; offset <= 7; offset += 1) {
      const weekday = (z.weekday + offset) % 7
      if (!routine.days.includes(weekday)) continue
      if (offset === 0 && minutesOf(routine.time) <= nowMinutes) continue
      const minutesUntil = offset * 24 * 60 + minutesOf(routine.time) - nowMinutes
      const dayLabel = offset === 0 ? "today" : offset === 1 ? "tomorrow" : WEEKDAY_NAMES[weekday]
      upcoming.push({
        routine,
        inDays: offset,
        minutesUntil,
        label: `${dayLabel} at ${formatClock(routine.time)}`,
      })
      break
    }
  }
  return upcoming.sort((a, b) => a.minutesUntil - b.minutesUntil).slice(0, limit)
}

function humanDuration(minutes: number): string {
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))} min`
  const hours = Math.floor(minutes / 60)
  const mins = Math.round(minutes % 60)
  if (hours >= 24) {
    const days = Math.floor(hours / 24)
    const rest = hours % 24
    return rest ? `${days}d ${rest}h` : `${days}d`
  }
  return mins >= 10 ? `${hours}h ${mins}m` : `${hours}h`
}

export function todayRoutineSentence(now: Date = new Date(), tz: string): string {
  const today = todayRoutines(now, tz)
  const next = upcomingRoutines(now, tz, 1)[0]
  const parts: string[] = []
  if (today.length > 0) {
    parts.push(`Today's routines: ${today.map((routine) => `${routine.name} at ${formatClock(routine.time)}${routine.notes ? ` (${routine.notes})` : ""}`).join("; ")}.`)
  } else if (listRoutines().length > 0) {
    parts.push("Nothing routine-wise is scheduled for today.")
  }
  if (next) {
    parts.push(`Next up: ${next.routine.name} ${next.label} (in ${humanDuration(next.minutesUntil)}).`)
  }
  return parts.join(" ")
}

export async function routineContext(now: Date = new Date()): Promise<string> {
  const tz = await getUserTimezone()
  const routines = listRoutines()
  if (routines.length === 0) return ""
  const today = todayRoutines(now, tz)
  const next = upcomingRoutines(now, tz, 2)
  const lines = ["User routines (saved weekly schedule):"]
  lines.push(today.length > 0
    ? `- Today (${WEEKDAY_NAMES[getZonedTime(now, tz).weekday]}): ${today.map((r) => `${r.name} at ${formatClock(r.time)}${r.notes ? ` (${r.notes})` : ""}`).join("; ")}`
    : `- Today (${WEEKDAY_NAMES[getZonedTime(now, tz).weekday]}): nothing scheduled`)
  if (next.length > 0) {
    lines.push(`- Next up: ${next.map((n) => `${n.routine.name} ${n.label} (in ${humanDuration(n.minutesUntil)})`).join("; ")}`)
  }
  lines.push(`- All routines: ${routines.map((r) => `${r.name} ${r.time} ${formatRoutineDays(r.days)}`).join(" | ")}`)
  return lines.join("\n")
}
