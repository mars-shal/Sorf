import { useCallback, useRef } from "react"

const MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/mp4",
]

const VAD_TICK_MS = 50
const VAD_SPEECH_RMS = 0.01
const VAD_SILENCE_RMS = 0.004
const VAD_ARM_MS = 200
const VAD_SILENCE_MS = 1300
const VAD_NO_SPEECH_TIMEOUT_MS = 30000
const VAD_MAX_RECORDING_MS = 90000

export type AutoStopReason = "silence" | "no-speech" | "max"

function pickMimeType(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return ""
  }
  return MIME_CANDIDATES.find((type) => MediaRecorder.isTypeSupported(type)) ?? ""
}

export function useVoiceRecorder() {
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const cleanupVadRef = useRef<(() => void) | null>(null)
  const supported = typeof window !== "undefined" && typeof MediaRecorder !== "undefined"

  const cleanupVad = useCallback(() => {
    const cleanup = cleanupVadRef.current
    cleanupVadRef.current = null
    cleanup?.()
  }, [])

  const startVad = useCallback((stream: MediaStream, onAutoStop: (reason: AutoStopReason) => void) => {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return

    let ctx: AudioContext
    try {
      ctx = new AudioCtx()
    } catch {
      return
    }

    try {
      if (ctx.state === "suspended") void ctx.resume().catch(() => {})
      const source = ctx.createMediaStreamSource(stream)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 1024
      analyser.smoothingTimeConstant = 0.4
      source.connect(analyser)
      const data = new Float32Array(analyser.fftSize)

      let timer: ReturnType<typeof setTimeout> | null = null
      let finished = false
      let speechMs = 0
      let silenceMs = 0
      let armed = false
      const startedAt = performance.now()

      const teardown = () => {
        if (timer) clearTimeout(timer)
        timer = null
        try {
          source.disconnect()
        } catch {}
        try {
          analyser.disconnect()
        } catch {}
        try {
          void ctx.close().catch(() => {})
        } catch {}
      }

      const cleanup = () => {
        if (finished) return
        finished = true
        teardown()
      }

      const finish = (reason: AutoStopReason) => {
        if (finished) return
        finished = true
        teardown()
        if (cleanupVadRef.current === cleanup) cleanupVadRef.current = null
        onAutoStop(reason)
      }

      const tick = () => {
        if (finished) return
        analyser.getFloatTimeDomainData(data)
        let sum = 0
        for (let i = 0; i < data.length; i++) sum += data[i] * data[i]
        const rms = Math.sqrt(sum / data.length)
        const elapsed = performance.now() - startedAt

        if (rms >= VAD_SPEECH_RMS) {
          speechMs += VAD_TICK_MS
          silenceMs = 0
          if (speechMs >= VAD_ARM_MS) armed = true
        } else {
          silenceMs += VAD_TICK_MS
          if (rms < VAD_SILENCE_RMS) speechMs = Math.max(0, speechMs - 25)
        }

        if (armed && silenceMs >= VAD_SILENCE_MS) {
          finish("silence")
          return
        }
        if (!armed && elapsed >= VAD_NO_SPEECH_TIMEOUT_MS) {
          finish("no-speech")
          return
        }
        if (elapsed >= VAD_MAX_RECORDING_MS) {
          finish(armed ? "max" : "no-speech")
          return
        }
        timer = setTimeout(tick, VAD_TICK_MS)
      }

      cleanupVadRef.current = cleanup
      timer = setTimeout(tick, VAD_TICK_MS)
    } catch {
      try {
        void ctx.close().catch(() => {})
      } catch {}
    }
  }, [])

  const start = useCallback((stream: MediaStream, onAutoStop?: (reason: AutoStopReason) => void): boolean => {
    if (!supported) return false
    cleanupVad()
    chunksRef.current = []
    try {
      const mimeType = pickMimeType()
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 48000 })
        : new MediaRecorder(stream)

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunksRef.current.push(event.data)
      }
      recorderRef.current = recorder
      recorder.start(250)
      if (onAutoStop) startVad(stream, onAutoStop)
      return true
    } catch (err) {
      console.warn("[recorder] failed to start MediaRecorder:", err)
      recorderRef.current = null
      cleanupVad()
      return false
    }
  }, [supported, cleanupVad, startVad])

  const stop = useCallback((): Promise<Blob | null> => {
    cleanupVad()
    return new Promise((resolve) => {
      const recorder = recorderRef.current
      if (!recorder) {
        resolve(null)
        return
      }

      const buildBlob = () => {
        const type = recorder.mimeType || chunksRef.current[0]?.type || "audio/webm"
        const blob = chunksRef.current.length > 0 ? new Blob(chunksRef.current, { type }) : null
        chunksRef.current = []
        return blob
      }

      if (recorder.state === "inactive") {
        recorderRef.current = null
        resolve(buildBlob())
        return
      }

      const finish = () => {
        if (recorderRef.current === recorder) recorderRef.current = null
        resolve(buildBlob())
      }
      recorder.addEventListener("stop", finish, { once: true })
      try {
        recorder.stop()
      } catch {
        finish()
      }
    })
  }, [cleanupVad])

  const cancel = useCallback(() => {
    cleanupVad()
    chunksRef.current = []
    const recorder = recorderRef.current
    recorderRef.current = null
    if (recorder && recorder.state !== "inactive") {
      recorder.ondataavailable = null
      try {
        recorder.stop()
      } catch {}
    }
  }, [cleanupVad])

  return { supported, start, stop, cancel }
}
