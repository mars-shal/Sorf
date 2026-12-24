import { app, BrowserWindow, globalShortcut, Tray, Menu, ipcMain, nativeImage, screen } from "electron"
import { existsSync, readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { spawn, type ChildProcess } from "child_process"

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, "..")
const PROJECT_ROOT = join(ROOT, "..")

type WindowProfile = { name: string; slug: string; theme?: { preset?: string }; tagline?: string }
const DEFAULT_WINDOW_PROFILE: WindowProfile = { name: "Sorf", slug: "sorf", theme: { preset: "midnight" } }

function readAssistantProfile(): WindowProfile {
  try {
    const path = join(PROJECT_ROOT, "database", "profile.json")
    if (!existsSync(path)) return DEFAULT_WINDOW_PROFILE
    const raw = JSON.parse(readFileSync(path, "utf8"))
    const name = String(raw?.name ?? "").trim() || DEFAULT_WINDOW_PROFILE.name
    const slug = String(raw?.slug ?? "").trim() || name.toLowerCase().replace(/[^a-z0-9]+/g, "-")
    return { ...DEFAULT_WINDOW_PROFILE, ...raw, name, slug }
  } catch {
    return DEFAULT_WINDOW_PROFILE
  }
}

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let backend: ChildProcess | null = null
let latestOpenwaQr: any | null = null
let backendStdoutBuffer = ""
let lastWakeAt = 0

const PREFS = {
  width: 640,
  heightCollapsed: 608,
  heightExpanded: 520,
  yOffset: 50,
}

app.commandLine.appendSwitch("enable-features", "WebRTCPipeWireCapturer")
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required")

function createWindow() {
  const { width, heightCollapsed } = PREFS
  const display = screen.getPrimaryDisplay()
  const x = Math.round((display.workAreaSize.width - width) / 2)
  const y = PREFS.yOffset

  mainWindow = new BrowserWindow({
    width,
    height: heightCollapsed,
    x,
    y,
    frame: false,
    transparent: true,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  if (process.platform === "darwin") {
    mainWindow.setVibrancy("hud")
  }

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    mainWindow.loadFile(join(ROOT, "dist", "index.html"))
  }

  mainWindow.webContents.on("did-finish-load", () => {
    if (latestOpenwaQr) {
      mainWindow?.webContents.send("openwa:qr", latestOpenwaQr)
    }
  })

  mainWindow.webContents.session.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const mediaTypes = details && "mediaTypes" in details ? details.mediaTypes ?? [] : []
    if (permission === "media" || permission === "microphone" || mediaTypes.includes("audio")) {
      callback(true)
      return
    }
    callback(false)
  })

  mainWindow.webContents.session.setPermissionCheckHandler((_webContents, permission) => {
    return permission === "media" || permission === "microphone" || permission === "speechRecognition"
  })

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show()
    if (latestOpenwaQr) {
      mainWindow?.webContents.send("openwa:qr", latestOpenwaQr)
    }
  })
  setTimeout(() => mainWindow?.show(), 3000)

  mainWindow.on("blur", () => {
    // Focus stealing prevention on Linux often blocks focus for a window shown
    // by a background shortcut/second-instance; don't let that immediately
    // trigger blur and hide the pill we just woke.
    if (Date.now() - lastWakeAt < 1200) return
    if (mainWindow?.isVisible()) {
      console.log("[window] hideWindow (blur)")
      hideWindow()
    }
  })
}

function showWindow() {
  if (!mainWindow) return
  if (mainWindow.isVisible()) {
    mainWindow.hide()
    return
  }
  const display = screen.getPrimaryDisplay()
  const x = Math.round((display.workAreaSize.width - PREFS.width) / 2)
  lastWakeAt = Date.now()
  mainWindow.setPosition(x, PREFS.yOffset)
  mainWindow.show()
  mainWindow.webContents.send("state:show")
  mainWindow.webContents.send("input:focus")
  if (latestOpenwaQr) {
    mainWindow.webContents.send("openwa:qr", latestOpenwaQr)
  }
}

function wakeWindow() {
  if (!mainWindow) return
  console.log("[window] wakeWindow (reset to pill)")
  lastWakeAt = Date.now()
  const display = screen.getPrimaryDisplay()
  const x = Math.round((display.workAreaSize.width - PREFS.width) / 2)
  // Alt+B always wakes into the compact pill shell, not whatever expanded
  // stage the window was left in before it was hidden.
  mainWindow.setPosition(x, PREFS.yOffset)
  mainWindow.setSize(PREFS.width, PREFS.heightCollapsed)
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  mainWindow.moveTop()
  lastWakeAt = Date.now()
  mainWindow.webContents.send("state:show")
  mainWindow.webContents.send("input:focus")
  if (latestOpenwaQr) {
    mainWindow.webContents.send("openwa:qr", latestOpenwaQr)
  }
}

function hideWindow() {
  mainWindow?.hide()
  mainWindow?.webContents.send("state:hide")
}

function createTray() {
  const assistantName = readAssistantProfile().name
  const iconPath = join(ROOT, "assets", "tray-icon.png")
  tray = new Tray(nativeImage.createFromPath(iconPath))
  tray.setToolTip(assistantName)

  const contextMenu = Menu.buildFromTemplate([
    { label: `Open ${assistantName}`, click: wakeWindow },
  
    { type: "separator" },
    { label: "Quit", click: () => app.quit() },
  ])
  tray.setContextMenu(contextMenu)
  tray.on("click", wakeWindow)
}

function freeBackendPort() {
  if (process.platform === "win32") return
  try { spawn("fuser", ["-k", "9876/tcp"]) } catch {}
}

function startBackend() {
  freeBackendPort()
  const projectRoot = PROJECT_ROOT
  const backendPath = join(projectRoot, "server.ts")
  const bunCommand = process.platform === "win32" ? "bun.exe" : "bun"
  backend = spawn(bunCommand, ["run", backendPath], {
    cwd: projectRoot,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env },
  })

  backend.stdout?.on("data", (data) => {
    const text = data.toString()
    mainWindow?.webContents.send("backend:stdout", text)
    backendStdoutBuffer += text
    let newlineIndex = backendStdoutBuffer.indexOf("\n")
    while (newlineIndex >= 0) {
      const line = backendStdoutBuffer.slice(0, newlineIndex).trim()
      backendStdoutBuffer = backendStdoutBuffer.slice(newlineIndex + 1)
      if (line.startsWith("{")) {
        try {
          const msg = JSON.parse(line)
          if (msg?.type === "openwa:qr") {
            latestOpenwaQr = msg
            mainWindow?.webContents.send("openwa:qr", msg)
          }
        } catch {}
      }
      newlineIndex = backendStdoutBuffer.indexOf("\n")
    }
  })

  backend.stderr?.on("data", (data) => {
    console.error("Backend:", data.toString())
  })

  backend.on("exit", (code) => {
    console.log(`Backend exited with code ${code}`)
    backend = null
    backendStdoutBuffer = ""
  })
}

ipcMain.handle("backend:send", async (_event, message: string) => {
  const currentBackend = backend
  if (!currentBackend) return null
  const stdin = currentBackend.stdin
  if (!stdin?.writable) return null
  return new Promise((resolve) => {
    const onData = (data: Buffer) => {
      currentBackend.stdout?.removeListener("data", onData)
      resolve(data.toString().trim())
    }
    currentBackend.stdout?.on("data", onData)
    stdin.write(message + "\n")
  })
})

ipcMain.handle("profile:get", () => readAssistantProfile())
ipcMain.handle("window:toggle", () => showWindow())
ipcMain.handle("window:hide", () => hideWindow())
ipcMain.handle("window:expand", (_event, height: number) => {
  const display = screen.getPrimaryDisplay()
  const maxHeight = Math.round(display.workAreaSize.height * 0.75)
  const clamped = Math.max(PREFS.heightCollapsed, Math.min(height, maxHeight))
  mainWindow?.setSize(PREFS.width, clamped)
})
ipcMain.handle("window:collapse", () => {
  mainWindow?.setSize(PREFS.width, PREFS.heightCollapsed)
})
ipcMain.handle("platform", () => process.platform)

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on("second-instance", () => {
    wakeWindow()
  })

  app.whenReady().then(() => {
    createWindow()
    try { createTray() } catch (e) { console.error("Tray failed:", e) }
    try { startBackend() } catch (e) { console.error("Backend failed:", e) }

    try {
      const altB = globalShortcut.register("Alt+B", wakeWindow)
      console.log("[shortcuts] Alt+B registered:", altB)
      globalShortcut.register("Alt+Space", showWindow)
    } catch (e) { console.error("Shortcut failed:", e) }
  })

  app.on("will-quit", () => {
    globalShortcut.unregisterAll()
    backend?.kill()
  })

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit()
  })
}
