import { useEffect, useRef, useCallback } from "react"

export interface WSMessage {
  type: "reply" | "tool-result" | "tool-status" | "tts-data" | "tts-stream-start" | "tts-stream-chunk" | "tts-stream-end" | "tts-error" | "transcription" | "error" | "health"
  id?: string
  text?: string
  followUps?: string[]
  result?: unknown
  error?: string
  length?: number
  sampleRate?: number
  channels?: number
  format?: string
  label?: string
  status?: "pending" | "running" | "complete" | "error"
  detail?: string
  backend?: boolean
  openwa?: boolean
  ready?: boolean
  words?: Array<{ w: string; s: number; e: number }>
  gapMs?: number
}

type Handlers = {
  onReply: (id: string, text: string, followUps: string[]) => void
  onToolResult: (id: string, result: unknown) => void
  onTTSData: (id: string, data: ArrayBuffer) => void
  onTTSStreamStart: (id: string, sampleRate: number) => void
  onTTSStreamChunk: (
    id: string,
    data: ArrayBuffer,
    sampleRate: number,
    words: Array<{ w: string; s: number; e: number }>,
    gapMs: number,
  ) => void
  onTTSStreamEnd: (id: string) => void
  onTranscription: (id: string, text: string, error?: string) => void
  onToolStatus: (id: string, label: string, status: "pending" | "running" | "complete" | "error", detail?: string) => void
  onHealth: (health: any) => void
  onError: (error: string, id?: string) => void
}

const WS_URL = "ws://localhost:9876"

export function useWebSocket(handlers: Handlers) {
  const wsRef = useRef<WebSocket | null>(null)
  const handlersRef = useRef(handlers)
  handlersRef.current = handlers
  let retryDelay = 1000
  const maxDelay = 30000

  const connect = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) return

    const ws = new WebSocket(WS_URL)
    ws.binaryType = "arraybuffer"

    ws.onopen = () => {
      wsRef.current = ws
      retryDelay = 1000
      console.log("[ws] connected")
    }

    let pendingBinary: {
      id: string
      length: number
      kind: "full" | "stream"
      sampleRate?: number
      words?: Array<{ w: string; s: number; e: number }>
      gapMs?: number
    } | null = null
    const chunks: Uint8Array[] = []

    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        if (pendingBinary) {
          chunks.push(new Uint8Array(event.data))
          const total = chunks.reduce((a, b) => a + b.length, 0)
          if (total >= pendingBinary.length) {
            const combined = new Uint8Array(pendingBinary.length)
            let offset = 0
            for (const chunk of chunks) {
              combined.set(chunk, offset)
              offset += chunk.length
            }
            console.log(`[ws] TTS binary reassembled — ${combined.byteLength} bytes (id=${pendingBinary.id})`)
            if (pendingBinary.kind === "stream") {
              handlersRef.current.onTTSStreamChunk(
                pendingBinary.id,
                combined.buffer,
                pendingBinary.sampleRate ?? 22050,
                pendingBinary.words ?? [],
                pendingBinary.gapMs ?? 0,
              )
            } else {
              handlersRef.current.onTTSData(pendingBinary.id, combined.buffer)
            }
            pendingBinary = null
            chunks.length = 0
          } else {
            console.log(`[ws] TTS binary chunk — ${total}/${pendingBinary.length} bytes (id=${pendingBinary.id})`)
          }
        }
        return
      }

      const msg: WSMessage = JSON.parse(event.data)

      if (msg.type === "reply") {
        if (!msg.id || !msg.text) return
        console.log(`[ws] ← reply (id=${msg.id}, ${msg.text.length} chars)`)
        handlersRef.current.onReply(msg.id, msg.text, Array.isArray(msg.followUps) ? msg.followUps : [])
      } else if (msg.type === "tool-result") {
        if (!msg.id) return
        console.log(`[ws] ← tool-result (id=${msg.id})`)
        handlersRef.current.onToolResult(msg.id, msg.result!)
      } else if (msg.type === "tool-status") {
        if (!msg.id || !msg.label || !msg.status) return
        console.log(`[ws] ← tool-status (${msg.label}: ${msg.status})`)
        handlersRef.current.onToolStatus(msg.id, msg.label, msg.status, msg.detail)
      } else if (msg.type === "tts-data") {
        if (!msg.id || !msg.length) return
        console.log(`[ws] ← tts-data header — expecting ${msg.length} bytes (id=${msg.id})`)
        pendingBinary = { id: msg.id, length: msg.length, kind: "full" }
        chunks.length = 0
      } else if (msg.type === "tts-stream-start") {
        if (!msg.id) return
        console.log(`[ws] ← tts-stream-start (id=${msg.id}, ${msg.sampleRate ?? 22050}Hz)`)
        handlersRef.current.onTTSStreamStart(msg.id, msg.sampleRate ?? 22050)
      } else if (msg.type === "tts-stream-chunk") {
        if (!msg.id || !msg.length) return
        pendingBinary = {
          id: msg.id,
          length: msg.length,
          kind: "stream",
          sampleRate: msg.sampleRate ?? 22050,
          words: Array.isArray(msg.words) ? msg.words : [],
          gapMs: typeof msg.gapMs === "number" ? msg.gapMs : 0,
        }
        chunks.length = 0
      } else if (msg.type === "tts-stream-end") {
        if (!msg.id) return
        console.log(`[ws] ← tts-stream-end (id=${msg.id})`)
        handlersRef.current.onTTSStreamEnd(msg.id)
      } else if (msg.type === "transcription") {
        if (!msg.id) return
        console.log(`[ws] ← transcription (id=${msg.id}, ${msg.error ? `error: ${msg.error}` : `${(msg.text ?? "").length} chars`})`)
        handlersRef.current.onTranscription(msg.id, msg.text ?? "", msg.error)
      } else if (msg.type === "health") {
        handlersRef.current.onHealth(msg)
      } else if (msg.type === "tts-error" || msg.type === "error") {
        console.log(`[ws] ← error: ${msg.error ?? msg.text ?? "Unknown error"}${msg.id ? ` (id=${msg.id})` : ""}`)
        handlersRef.current.onError(msg.error ?? msg.text ?? "Unknown error", msg.id)
      }
    }

    ws.onclose = () => {
      wsRef.current = null
      console.log(`[ws] disconnected — reconnecting in ${retryDelay}ms`)
      handlersRef.current.onError("WebSocket disconnected")
      setTimeout(() => {
        retryDelay = Math.min(retryDelay * 2, maxDelay)
        connect()
      }, retryDelay)
    }

    ws.onerror = (e) => {
      console.log("[ws] error:", e)
      ws.close()
    }
  }, [])

  useEffect(() => {
    connect()
    return () => {
      wsRef.current?.close()
      wsRef.current = null
    }
  }, [connect])

  const send = useCallback((msg: object) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg))
    } else {
      handlersRef.current.onError("WebSocket is not connected")
    }
  }, [])

  return { send, ready: !!wsRef.current }
}
