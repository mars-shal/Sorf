// UI profile loader: name, theme preset and motion preference written by the
// installer. Loaded from Electron IPC, backend /profile, or static profile.json.
export type UiTheme = { preset?: string; motion?: boolean }

export type UiProfile = {
  name: string
  slug: string
  tagline: string
  userName: string
  voiceStyle: string
  theme: UiTheme
  memoryFolder?: string
}

export const DEFAULT_UI_PROFILE: UiProfile = {
  name: "Sorf",
  slug: "sorf",
  tagline: "Personal voice assistant",
  userName: "there",
  voiceStyle: "natural",
  theme: { preset: "midnight", motion: true },
}

let current: UiProfile = DEFAULT_UI_PROFILE

export function getUiProfile(): UiProfile {
  return current
}

function normalizeProfile(raw: any): UiProfile {
  return {
    ...DEFAULT_UI_PROFILE,
    ...(raw && typeof raw === "object" ? raw : {}),
    name: String(raw?.name ?? "").trim() || DEFAULT_UI_PROFILE.name,
    slug: String(raw?.slug ?? "").trim() || DEFAULT_UI_PROFILE.slug,
    theme: {
      preset: String(raw?.theme?.preset ?? DEFAULT_UI_PROFILE.theme.preset),
      motion: raw?.theme?.motion !== false,
    },
  }
}

export function applyUiProfile(profile: UiProfile): void {
  current = profile
  if (typeof document === "undefined") return
  const root = document.documentElement
  root.dataset.theme = profile.theme.preset || "midnight"
  root.dataset.motion = profile.theme.motion === false ? "off" : "on"
  document.title = profile.name
}

export async function loadUiProfile(): Promise<UiProfile> {
  let raw: any = null
  try {
    if (window.electron?.getProfile) {
      raw = await window.electron.getProfile()
    }
  } catch {}
  if (!raw) {
    try {
      const res = await fetch("http://localhost:9876/profile", { signal: AbortSignal.timeout(1500) })
      if (res.ok) raw = await res.json()
    } catch {}
  }
  if (!raw) {
    try {
      const res = await fetch("/profile.json", { cache: "no-store" })
      if (res.ok) raw = await res.json()
    } catch {}
  }
  const profile = normalizeProfile(raw ?? current)
  applyUiProfile(profile)
  return profile
}

// Apply the default immediately so first paint matches before the fetch lands.
applyUiProfile(DEFAULT_UI_PROFILE)
