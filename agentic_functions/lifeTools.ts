// Life tools suggested from Beatrice's routine audit: weekly routine memory
// (tutoring slots, gym days, classes) and flight fare watches.
import {
  deleteRoutine,
  formatRoutineLine,
  listRoutines,
  parseRoutineDays,
  parseRoutineTime,
  saveRoutine,
  todayRoutineSentence,
  todayRoutines,
} from "../util/routines"
import {
  checkFlightFares,
  formatFareDate,
  formatFareResult,
  formatFlightWatch,
  listFlightWatches,
  parseFarePhrase,
  parseTargetPrice,
  removeFlightWatch,
  saveFlightWatch,
  updateFlightWatch,
} from "../util/flightFares"
import { getUserTimezone } from "../util/timeContext"
import { saveMemoryNote } from "../util/beatriceMemory"

export const LIFE_TOOLS = new Set([
  "saveRoutine",
  "listRoutines",
  "deleteRoutine",
  "todayRoutines",
  "watchFlightFare",
  "listFlightWatches",
  "removeFlightWatch",
  "checkFlightFares",
])

export type LifeToolOptions = { onProgress?: (detail: string) => void }

function splitParts(args: string): string[] {
  return String(args ?? "").split("|").map((part) => part.trim())
}

function syncRoutinesToMemory(): void {
  try {
    const routines = listRoutines()
    const content = routines.length > 0
      ? routines.map((routine) => `- ${formatRoutineLine(routine)}`).join("\n")
      : "No routines saved yet."
    saveMemoryNote({ title: "Routines", content, mode: "replace", tags: ["routines", "schedule"] })
  } catch (err) {
    console.warn("[lifeTools] routine memory sync failed:", err instanceof Error ? err.message : err)
  }
}

function syncFlightWatchesToMemory(): void {
  try {
    const watches = listFlightWatches()
    const content = watches.length > 0
      ? watches.map((watch) => `- ${formatFlightWatch(watch)}`).join("\n")
      : "No flight watches yet."
    saveMemoryNote({ title: "Flight Fare Watches", content, mode: "replace", tags: ["flights", "fares"] })
  } catch (err) {
    console.warn("[lifeTools] fare watch memory sync failed:", err instanceof Error ? err.message : err)
  }
}

function saveRoutineTool(args: string): string {
  const parts = splitParts(args)
  if (!args.trim() || parts.length < 2) {
    return 'Use: routine name|time|days|optional notes — for example "Gym|6pm|mon,wed,fri|leg day".'
  }
  const name = parts[0] ?? ""
  const time = parseRoutineTime(parts[1] ?? "")
  const days = parseRoutineDays(parts[2] ?? "")
  const notes = parts.slice(3).join(" ").trim()
  if (!name) return "What should I call this routine?"
  if (!time) return `I couldn't read the time "${parts[1] ?? ""}". Try something like 6pm or 18:00.`
  if (!days) return `I couldn't read the days "${parts[2] ?? ""}". Try weekdays, daily, or a list like mon,wed,fri.`
  const routine = saveRoutine({ name, time, days, notes })
  syncRoutinesToMemory()
  return `Saved routine: ${formatRoutineLine(routine)}.`
}

function listRoutinesTool(): string {
  const routines = listRoutines()
  if (routines.length === 0) return "No routines saved yet. Try 'add routine gym at 6pm on weekdays'."
  const lines = routines.map((routine, index) => `${index + 1}. ${formatRoutineLine(routine)}`)
  return `Your routines:\n${lines.join("\n")}`
}

function deleteRoutineTool(args: string): string {
  const target = args.trim()
  if (!target) return "Which routine should I remove?"
  const removed = deleteRoutine(target)
  if (!removed) return `I couldn't find a routine called "${target}".`
  syncRoutinesToMemory()
  return `Removed routine ${removed.name}.`
}

async function todayRoutinesTool(): Promise<string> {
  const tz = await getUserTimezone()
  if (listRoutines().length === 0) return "No routines saved yet. Try 'add routine gym at 6pm on weekdays'."
  const sentence = todayRoutineSentence(new Date(), tz)
  const count = todayRoutines(new Date(), tz).length
  return sentence || (count === 0 ? "Nothing routine-wise is scheduled for today." : sentence)
}

function parseFareArgs(args: string): { from: string; to: string; date?: string; targetPrice?: number } {
  const raw = String(args ?? "").trim()
  if (!raw) return parseFarePhrase("")
  if (raw.includes("|")) {
    const parts = splitParts(raw)
    return {
      from: parts[0] || "Lagos",
      to: parts[1] || "Abuja",
      date: parts[2] || undefined,
      targetPrice: parseTargetPrice(parts[3]),
    }
  }
  // If the model passed clean city names separated by spaces, parseFarePhrase handles it.
  return parseFarePhrase(raw)
}

async function watchFlightFareTool(args: string, options: LifeToolOptions): Promise<string> {
  const parsed = parseFareArgs(args)
  const watch = saveFlightWatch({
    from: parsed.from,
    to: parsed.to,
    date: parsed.date,
    targetPrice: parsed.targetPrice,
    currency: "NGN",
  })
  options.onProgress?.("checking the current fare")
  const result = await checkFlightFares({ from: watch.from, to: watch.to, date: watch.date, currency: watch.currency })
  const targetText = watch.targetPrice ? ` under ${formatFareResultCurrency(watch.targetPrice)}` : ""
  const whenText = watch.date ? ` on ${formatFareDate(watch.date)}` : ""
  if (result.lowest) {
    updateFlightWatch(watch.id, {
      lastPrice: result.lowest.price,
      lastCurrency: result.lowest.currency,
      lastSource: result.lowest.source,
      lastCheckedAt: Date.now(),
    })
    const targetMet = watch.targetPrice !== undefined && result.lowest.price <= watch.targetPrice
    const status = targetMet
      ? "That already meets your target."
      : "I'll flag it when the price drops or hits your target."
    syncFlightWatchesToMemory()
    return `Watching ${watch.from} to ${watch.to}${whenText}${targetText}. Current lowest is ${result.lowest.amountText} from ${result.lowest.source}. ${status}`
  }
  syncFlightWatchesToMemory()
  return `Watching ${watch.from} to ${watch.to}${whenText}${targetText}. I couldn't read a live fare right now, so I'll check again automatically.`
}

function formatFareResultCurrency(price: number): string {
  return `₦${Math.round(price).toLocaleString("en-US")}`
}

function listFlightWatchesTool(): string {
  const watches = listFlightWatches()
  if (watches.length === 0) return "No flight watches yet. Try 'watch Lagos to Abuja flights under 90000'."
  const lines = watches.map((watch, index) => `${index + 1}. ${formatFlightWatch(watch)}`)
  return `Flight watches:\n${lines.join("\n")}`
}

function removeFlightWatchTool(args: string): string {
  const target = args.trim()
  if (!target) return "Which flight watch should I remove?"
  const removed = removeFlightWatch(target)
  if (!removed) return `I couldn't find a flight watch matching "${target}".`
  syncFlightWatchesToMemory()
  return `Removed flight watch: ${removed.from} to ${removed.to}.`
}

async function checkFlightFaresTool(args: string, options: LifeToolOptions): Promise<string> {
  const parsed = parseFareArgs(args)
  options.onProgress?.("checking live fares")
  const result = await checkFlightFares({ from: parsed.from, to: parsed.to, date: parsed.date, currency: "NGN" })
  if (result.lowest) {
    // Keep matching watches fresh so the displayed last price stays accurate.
    const routeKey = `${result.from.label.toLowerCase()}|${result.to.label.toLowerCase()}`
    for (const watch of listFlightWatches()) {
      const key = `${watch.from.toLowerCase()}|${watch.to.toLowerCase()}`
      if (key === routeKey && (!watch.date || watch.date === result.date)) {
        updateFlightWatch(watch.id, {
          lastPrice: result.lowest.price,
          lastCurrency: result.lowest.currency,
          lastSource: result.lowest.source,
          lastCheckedAt: result.checkedAt,
        })
      }
    }
  }
  syncFlightWatchesToMemory()
  return formatFareResult(result)
}

export async function executeLifeTool(toolName: string, args: string, options: LifeToolOptions = {}): Promise<string | null> {
  switch (toolName) {
    case "saveRoutine":
      return saveRoutineTool(args)
    case "listRoutines":
      return listRoutinesTool()
    case "deleteRoutine":
      return deleteRoutineTool(args)
    case "todayRoutines":
      return await todayRoutinesTool()
    case "watchFlightFare":
      return await watchFlightFareTool(args, options)
    case "listFlightWatches":
      return listFlightWatchesTool()
    case "removeFlightWatch":
      return removeFlightWatchTool(args)
    case "checkFlightFares":
      return await checkFlightFaresTool(args, options)
    default:
      return null
  }
}
