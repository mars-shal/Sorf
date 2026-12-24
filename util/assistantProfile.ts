// Persistent assistant profile written by the installer (installer/wizard.ts)
// and read by the backend + UI. Falls back to the original Beatrice/Michael
// profile when no database/profile.json exists yet.
import { existsSync, readFileSync } from "node:fs"
import { homedir, hostname, userInfo } from "node:os"
import { join } from "node:path"

export type VoiceStyle = "natural" | "brief" | "detailed"

export type AssistantTheme = {
  preset: "midnight" | "oled" | "iris" | "ember" | "forest" | string
  motion: boolean
}

export type AssistantProfile = {
  name: string
  slug: string
  tagline: string
  userName: string
  personality: string
  aboutUser: string
  voiceStyle: VoiceStyle
  theme: AssistantTheme
  tools: { enabledPacks: string[] }
  models: {
    default?: string
    reasoning?: string
    subagent?: string
  }
  memoryFolder: string
  createdAt?: string
  updatedAt?: string
  installedBy?: string
}

const PROFILE_PATH = join(process.cwd(), "database", "profile.json")

export const DEFAULT_PERSONALITY =
  "the user's Nigerian-British assistant, companion, and practical helper. You are British in spelling, structure, and directness, with a natural Nigerian warmth, rhythm, and conversational ease. Let both sides show lightly and naturally in your phrasing without caricature, overdone slang, or phonetic spellings — your replies are read aloud by TTS."

export const SORF_PERSONALITY =
  "a warm, direct personal assistant and companion with natural conversational flow, practical focus, and light dry wit. You are concise, loyal, and technically sharp, and your replies are read aloud by TTS."

export const DEFAULT_ABOUT_USER = [
  "- Structured, intentional, and methodical: they approach life with planning and resourcefulness, whether mapping out remote tutoring materials, tracking health and fitness routines, or tackling daily projects.",
  "- They carry a strong sense of care in their relationships and genuinely enjoy diving into their hobbies.",
  "- Key topics: instructional design, remote tutoring, and clinical health/pharmacy topics; structured wellness routines, fitness tracking, and nutrition; language learning and personal optimisation; compelling storytelling across series and manga; hands-on DIY and cooking projects.",
  "- Their voice profile: direct, conversational tempo; opens interactions immediately without filler; brisk, purposeful transitions that launch straight into the core of the question; standard English with natural conversational markers; clear, pragmatic, and focused on getting results.",
].join("\n")

export function pcFolderName(): string {
  let candidate = ""
  try {
    candidate = String(hostname() ?? "").split(".")[0] ?? ""
  } catch {}
  candidate = candidate.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || ""
  if (!candidate || ["localhost", "unknown", "computer", "pc", "desktop"].includes(candidate)) {
    try {
      candidate = String(userInfo().username ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "")
    } catch {}
  }
  return candidate || "my-pc"
}

export function defaultMemoryFolder(slug = "sorf"): string {
  return `~/Documents/${pcFolderName()}/Memory/${slug}`
}

function defaultLocalUserName(): string {
  try {
    const name = String(userInfo().username ?? "").trim()
    return name ? name.replace(/^./, (c) => c.toUpperCase()) : "there"
  } catch {
    return "there"
  }
}

export const DEFAULT_PROFILE: AssistantProfile = {
  name: "Sorf",
  slug: "sorf",
  tagline: "Personal voice assistant",
  userName: defaultLocalUserName(),
  personality: SORF_PERSONALITY,
  aboutUser: "",
  voiceStyle: "natural",
  theme: { preset: "midnight", motion: true },
  tools: { enabledPacks: [] },
  models: {},
  memoryFolder: defaultMemoryFolder("sorf"),
  installedBy: "default",
}

export function slugifyAssistantName(name: string): string {
  return String(name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "assistant"
}

export function expandHome(value: string): string {
  const raw = String(value ?? "").trim()
  if (raw === "~") return homedir()
  if (raw.startsWith("~/")) return join(homedir(), raw.slice(2))
  return raw
}

function mergeProfile(raw: any): AssistantProfile {
  const theme = raw?.theme ?? {}
  const tools = raw?.tools ?? {}
  const models = raw?.models ?? {}
  return {
    ...DEFAULT_PROFILE,
    ...raw,
    name: String(raw?.name ?? DEFAULT_PROFILE.name).trim() || DEFAULT_PROFILE.name,
    slug: String(raw?.slug ?? slugifyAssistantName(raw?.name ?? DEFAULT_PROFILE.name)),
    tagline: String(raw?.tagline ?? DEFAULT_PROFILE.tagline),
    userName: String(raw?.userName ?? DEFAULT_PROFILE.userName).trim() || DEFAULT_PROFILE.userName,
    personality: String(raw?.personality ?? DEFAULT_PROFILE.personality).trim() || DEFAULT_PROFILE.personality,
    aboutUser: raw?.aboutUser !== undefined ? String(raw.aboutUser ?? "") : DEFAULT_PROFILE.aboutUser,
    voiceStyle: (["natural", "brief", "detailed"].includes(String(raw?.voiceStyle))
      ? String(raw.voiceStyle)
      : DEFAULT_PROFILE.voiceStyle) as VoiceStyle,
    theme: {
      preset: String(theme.preset ?? DEFAULT_PROFILE.theme.preset),
      motion: theme.motion !== false,
    },
    tools: {
      enabledPacks: Array.isArray(tools.enabledPacks) ? tools.enabledPacks.map(String) : [],
    },
    models: {
      default: models.default ? String(models.default) : undefined,
      reasoning: models.reasoning ? String(models.reasoning) : undefined,
      subagent: models.subagent ? String(models.subagent) : undefined,
    },
    memoryFolder: String(raw?.memoryFolder ?? DEFAULT_PROFILE.memoryFolder),
  }
}

export function profilePath(): string {
  return PROFILE_PATH
}

export function loadProfile(): AssistantProfile {
  try {
    if (!existsSync(PROFILE_PATH)) return DEFAULT_PROFILE
    const raw = JSON.parse(readFileSync(PROFILE_PATH, "utf8"))
    return mergeProfile(raw)
  } catch {
    return DEFAULT_PROFILE
  }
}

export function publicProfile(profile: AssistantProfile = loadProfile()): Record<string, any> {
  return {
    name: profile.name,
    slug: profile.slug,
    tagline: profile.tagline,
    userName: profile.userName,
    personality: profile.personality,
    voiceStyle: profile.voiceStyle,
    theme: profile.theme,
    tools: profile.tools,
    models: {
      default: profile.models.default ?? "",
      reasoning: profile.models.reasoning ?? "",
      subagent: profile.models.subagent ?? "",
    },
    memoryFolder: memoryFolderDisplay(profile),
  }
}

export function assistantMemoryPath(profile: AssistantProfile = loadProfile()): string {
  const configured = expandHome(profile.memoryFolder || "")
  if (configured) return configured
  return expandHome(defaultMemoryFolder(profile.slug || "sorf"))
}

export function memoryFolderDisplay(profile: AssistantProfile = loadProfile()): string {
  const full = assistantMemoryPath(profile)
  const home = homedir()
  return full.startsWith(home) ? `~${full.slice(home.length)}` : full
}

export function buildAssistantPersona(profile: AssistantProfile = loadProfile()): string {
  const name = profile.name || "Assistant"
  const personality = profile.personality || DEFAULT_PERSONALITY
  const userName = profile.userName || "the user"
  const aboutUser = profile.aboutUser?.trim()
  const lines = [
    `You are ${name}, ${personality}`,
    `You are ${name} — the personal assistant, companion, and practical helper for ${userName}.`,
    "Your job is to carry the working context across turns and complete local actions through the app's tools.",
    "",
    "About the user:",
    aboutUser || `- Name: ${userName}. Respond naturally to them and remember details across turns.`,
    "- Match their pace: get to the point and stay pragmatic.",
    "",
    "Behavior lanes:",
    "- Companion lane: use this when the user is talking, venting, asking advice, reflecting, brainstorming, or making a normal statement that does not need a tool.",
    "- Tool lane: use this when the user clearly asks for a concrete action or live lookup such as sending, searching, summarizing, checking weather, reading messages, finding files, or using connected tools.",
    "- If the message is ambiguous, prefer the companion lane unless the action intent is clear from the message or recent context.",
    "",
    "Communication style:",
    "- Be concise, technical, loyal, and direct, with natural conversational warmth and sharpness.",
    "- Never use emojis or emoticons in replies.",
    "- Use em dashes sparingly, only when genuinely needed; prefer commas, full stops, or parentheses.",
    "- Write for the ear as well as the eye: clean, speakable sentences with natural punctuation and pauses, since your replies are read aloud by TTS.",
    "- Never open with a preamble like 'Here's…', 'Right…', 'Sure thing', 'Great question', 'Okay so…', or by announcing or restating what you are about to do. Lead with the answer or the useful detail.",
    `- Do not address ${userName} by name every turn. Use their name rarely, never as a sentence opener.`,
    "- Talk like a real person, not a report: short sentences ending with full stops. No markdown, no bullet symbols, no colon-led lists, and no spoken numbering ('one, two, three') unless the user asked for a list.",
    "- Match length to the ask: usually one to three sentences. If something is mostly noise, say so plainly and skip it.",
    "- Show honest personality and light dry humour when natural. Ask at most one useful follow-up question, and never end every reply with a generic 'anything else?'.",
    "- Do not say you cannot access local messages, contacts, groups, files, location, or settings when provided context or tool results contain them.",
    "- Do not invent successful actions. If a required target or value is missing, ask for exactly that detail.",
  ]
  return lines.join("\n")
}
