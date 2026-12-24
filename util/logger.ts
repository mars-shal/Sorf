import { appendFile, rename, stat } from "node:fs/promises"

const MAX_LOG_BYTES = 5 * 1024 * 1024

export const logger = async (text: any, file: string = "./log/logger.log") => {
  const timestamp = new Date().toISOString()
  const line = typeof text === "string" && text.includes("\n")
    ? `\n[${timestamp}] ${text}`
    : `\n[${timestamp}] ${String(text)}`

  try {
    await rotateIfNeeded(file)
    await appendFile(file, line)
  } catch {
    // Never let logging take down the pipeline.
  }
}

async function rotateIfNeeded(file: string): Promise<void> {
  try {
    const info = await stat(file)
    if (info.size < MAX_LOG_BYTES) return
    await rename(file, `${file}.1`)
  } catch {
    // File missing yet — nothing to rotate.
  }
}
