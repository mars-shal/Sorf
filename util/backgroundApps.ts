import { runCommand } from "./command"
import { ConnectionTools } from "../agentic_functions/connectionTools"
import { Settings } from "../model/Database"
import { logger } from "./logger"
import { writeFile, mkdir } from "node:fs/promises"
import { join } from "path"

export const backgroundServices = async () => { 
  const backgroundLog = "./log/background.log"
  const qrPath = join(process.cwd(), "tmp", "openwa-qr.png")
  try {
    if (process.platform !== "win32") {
      await runCommand({ script: "./util/scripts/background.sh --services-only", timeoutMs: 60000 })
    }
  } catch (e) {
    console.log("[background] skipped:", e)
    await logger(`[background] skipped: ${String(e)}`, backgroundLog)
  }

  try {
    const settings = await Settings.create()
    const connectionTools = await ConnectionTools.create()
    const openwaDebug = process.env.OPENWA_DEBUG === "1"
    let lastOpenWAStatusKey = ""
    let lastLoggedQrCode = ""
    const qrUnavailableLogged = new Set<string>()
    const autoStartAttempts = new Map<string, number>()

    const isConnected = (details: any): boolean => {
      if (!details || typeof details !== "object") return false
      const status = String(details.status ?? details.state ?? details.connectionState ?? "").toLowerCase()
      return ["connected", "ready", "online", "authenticated", "running"].includes(status)
    }

    const syncOpenWAState = async (): Promise<boolean> => {
      const sessions = await connectionTools.listSessions()
      const sessionList = Array.isArray(sessions) ? sessions : sessions?.data ?? sessions?.sessions ?? []
      let connected = false
      let sessionStatus: string | null = null
      let qrCodeValue: string | null = null
      let qrPathValue = ""

      for (const session of sessionList) {
        const sessionId = session?.id ?? session?.sessionId ?? session?.name
        if (!sessionId) continue

        try {
          const details = await connectionTools.getSession(String(sessionId))
          if (openwaDebug) {
            console.log("[background] OpenWA session:", details)
            await logger(`[background] OpenWA session: ${JSON.stringify(details)}`, backgroundLog)
          }

          connected = connected || isConnected(details)
          sessionStatus = String(details?.status ?? details?.state ?? details?.connectionState ?? sessionStatus ?? "").trim() || null

          if (connected) {
            break
          }
        } catch (detailErr) {
          console.log("[background] OpenWA session refresh failed:", detailErr)
          await logger(`[background] OpenWA session refresh failed: ${String(detailErr)}`, backgroundLog)
        }
      }

      await settings.set("OPENWA_CONNECTED", connected)
      await settings.set("OPENWA_SESSION_STATUS", sessionStatus)
      const statusKey = `${connected}:${sessionStatus ?? "unknown"}`
      if (statusKey !== lastOpenWAStatusKey) {
        lastOpenWAStatusKey = statusKey
        await logger(`[background] OpenWA connected=${connected} status=${sessionStatus ?? "unknown"}`, backgroundLog)
      }

      if (connected) {
        await settings.set("OPENWA_QR_PATH", null)
        await settings.set("OPENWA_QR_CODE", null)
        qrUnavailableLogged.clear()
        return true
      }

      // Not connected: if a session is disconnected/failed/created (e.g. after
      // an OpenWA container restart), try to revive it with a 30s cooldown so
      // the app doesn't sit on "Waiting for WhatsApp" forever.
      for (const session of sessionList) {
        const sessionId = session?.id ?? session?.sessionId ?? session?.name
        if (!sessionId) continue
        const rawStatus = String(session?.status ?? session?.state ?? "").toLowerCase()
        if (!["failed", "disconnected", "created"].includes(rawStatus)) continue
        const key = String(sessionId)
        const lastAttempt = autoStartAttempts.get(key) ?? 0
        if (Date.now() - lastAttempt < 30000) continue
        autoStartAttempts.set(key, Date.now())
        try {
          await connectionTools.startSession(key)
          await logger(`[background] auto-started OpenWA session ${key}`, backgroundLog)
        } catch (startErr) {
          await logger(`[background] auto-start failed for ${key}: ${String(startErr)}`, backgroundLog)
        }
      }

      for (const session of sessionList) {
        const sessionId = session?.id ?? session?.sessionId ?? session?.name
        if (!sessionId) continue

        try {
          const qr = await connectionTools.getQRCode(String(sessionId))
          const qrCode = String(qr?.qrCode ?? qr?.qrcode ?? qr?.qr ?? qr?.data ?? qr ?? "")
          let qrFileReady = false
          if (qrCode.startsWith("data:image/")) {
            await mkdir(join(process.cwd(), "tmp"), { recursive: true })
            const base64 = qrCode.split(",", 2)[1] ?? ""
            if (base64) {
              await writeFile(qrPath, Buffer.from(base64, "base64"))
              qrFileReady = true
            }
          }
          qrCodeValue = qrCode || null
          qrPathValue = qrFileReady ? qrPath : ""
          await settings.set("OPENWA_QR_PATH", qrPathValue || null)
          await settings.set("OPENWA_QR_CODE", qrCodeValue)
          // Only write the (large, base64) QR payload to the log when it
          // actually changes — previously every poll appended a fresh copy.
          if (qrCode && qrCode !== lastLoggedQrCode) {
            lastLoggedQrCode = qrCode
            const payload = JSON.stringify({
              type: "openwa:qr",
              sessionId: String(sessionId),
              session,
              qrCode,
              qrPath: qrPathValue,
            })
            console.log(payload)
            await logger(payload, backgroundLog)
          }
          qrUnavailableLogged.delete(String(sessionId))
          break
        } catch (qrErr) {
          // Log each session's QR-unavailable state once, not on every poll.
          if (!qrUnavailableLogged.has(String(sessionId))) {
            qrUnavailableLogged.add(String(sessionId))
            console.log("[background] QR unavailable:", qrErr)
            await logger(`[background] QR unavailable: ${String(qrErr)}`, backgroundLog)
          }
        }
      }

      if (!qrCodeValue) {
        await settings.set("OPENWA_QR_PATH", null)
        await settings.set("OPENWA_QR_CODE", null)
      }

      return connected
    }

    const sessions = await connectionTools.listSessions()
    const list = Array.isArray(sessions) ? sessions : sessions?.data ?? sessions?.sessions ?? []
    await logger(`[background] OpenWA sessions discovered: ${list.length}`, backgroundLog)

    if (list.length === 0) {
      const created = await connectionTools.createSession("user")
      console.log("[background] OpenWA session created:", created)
      await logger(`[background] OpenWA session created: ${JSON.stringify(created)}`, backgroundLog)
    }

    const refreshed = await connectionTools.listSessions()
    const refreshedList = Array.isArray(refreshed) ? refreshed : refreshed?.data ?? refreshed?.sessions ?? []
    const defaultSessionId = refreshedList[0]?.id ?? refreshedList[0]?.sessionId ?? refreshedList[0]?.name ?? null
    if (defaultSessionId) {
      await settings.set("OPENWA_DEFAULT_SESSION_ID", String(defaultSessionId))
      await settings.set("OPENWA_ID", String(defaultSessionId))
      console.log(`[background] Default OpenWA session set to ${defaultSessionId}`)
      await logger(`[background] Default OpenWA session set to ${defaultSessionId}`, backgroundLog)
    }

    for (const session of refreshedList) {
      const sessionId = session?.id ?? session?.sessionId ?? session?.name
      if (!sessionId) continue

      try {
        await connectionTools.startSession(String(sessionId))
        await logger(`[background] OpenWA session started: ${String(sessionId)}`, backgroundLog)
      } catch (startErr) {
        await logger(`[background] OpenWA session start failed for ${String(sessionId)}: ${String(startErr)}`, backgroundLog)
      }
    }

    await syncOpenWAState()

    // Adaptive polling: fast heartbeat while connected, exponential backoff
    // (5s -> 60s) while disconnected / QR pending, instead of hammering the
    // OpenWA API every 5 seconds.
    const POLL_MIN_MS = 20000
    const POLL_MAX_MS = 60000
    let pollDelayMs = POLL_MIN_MS

    const runPoll = async (): Promise<void> => {
      try {
        const connected = await syncOpenWAState()
        pollDelayMs = connected ? POLL_MIN_MS : Math.min(pollDelayMs * 2, POLL_MAX_MS)
      } catch (err) {
        console.log("[background] OpenWA sync failed:", err)
        await logger(`[background] OpenWA sync failed: ${String(err)}`, backgroundLog)
        pollDelayMs = Math.min(pollDelayMs * 2, POLL_MAX_MS)
      }
      setTimeout(() => void runPoll(), pollDelayMs)
    }
    void runPoll()
  } catch (err) {
    console.log("[background] OpenWA bootstrap failed:", err)
    await logger(`[background] OpenWA bootstrap failed: ${String(err)}`, backgroundLog)
  }
}
