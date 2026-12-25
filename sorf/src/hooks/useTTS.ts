import { useRef, useCallback, useState } from "react"

const TTS_PLAYBACK_RATE = 1.0
const TTS_STREAM_LEAD_SECONDS = 0.08
const TTS_STREAM_CHUNK_GAP_SECONDS = 0

export type WordTiming = { w: string; s: number; e: number }
export type ChunkTiming = { start: number; dur: number; words: WordTiming[] }

type StreamState = {
  nextTime: number
  pending: number
  chunks: ChunkTiming[]
  complete: boolean
}

export function useTTS() {
  const audioContextRef = useRef<AudioContext | null>(null)
  const queueRef = useRef<Promise<void>>(Promise.resolve())
  const globalStreamNextTimeRef = useRef(0)
  const streamRefs = useRef<Map<string, StreamState>>(new Map())
  const pausedRef = useRef(false)
  const [paused, setPausedState] = useState(false)

  const getContext = useCallback(() => {
    if (!audioContextRef.current) {
      audioContextRef.current = new AudioContext()
    }
    return audioContextRef.current
  }, [])

  const setPaused = useCallback((value: boolean) => {
    pausedRef.current = value
    setPausedState(value)
  }, [])

  const resumeIfSuspended = useCallback(async (ctx: AudioContext) => {
    if (ctx.state === "suspended" && !pausedRef.current) {
      console.log("[tts] AudioContext was suspended — resuming")
      await ctx.resume()
    }
  }, [])

  const playNow = useCallback(async (audioData: ArrayBuffer) => {
    const ctx = getContext()
    await resumeIfSuspended(ctx)
    const t0 = performance.now()
    const buffer = await ctx.decodeAudioData(audioData)
    const decoded = (performance.now() - t0).toFixed(0)
    console.log(`[tts] decoded ${buffer.duration.toFixed(1)}s audio in ${decoded}ms`)
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.playbackRate.value = TTS_PLAYBACK_RATE
    source.connect(ctx.destination)
    source.start(0)
    console.log(`[tts] playback started at ${TTS_PLAYBACK_RATE}x`)
    return new Promise<void>((resolve) => {
      source.onended = () => {
        console.log("[tts] playback ended")
        resolve()
      }
    })
  }, [getContext, resumeIfSuspended])

  const play = useCallback((audioData: ArrayBuffer) => {
    queueRef.current = queueRef.current
      .catch(() => {})
      .then(() => playNow(audioData))
    return queueRef.current
  }, [playNow])

  const prime = useCallback(async () => {
    const ctx = getContext()
    if (ctx.state === "suspended" && !pausedRef.current) await ctx.resume()
    const buffer = ctx.createBuffer(1, 1, 22050)
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(ctx.destination)
    source.start(0)
  }, [getContext])

  const startStream = useCallback((id: string) => {
    const ctx = getContext()
    streamRefs.current.set(id, {
      nextTime: Math.max(ctx.currentTime + TTS_STREAM_LEAD_SECONDS, globalStreamNextTimeRef.current),
      pending: 0,
      chunks: [],
      complete: false,
    })
  }, [getContext])

  const playPCMChunk = useCallback(async (
    id: string,
    audioData: ArrayBuffer,
    sampleRate = 22050,
    words: WordTiming[] = [],
    gapMs = 0,
  ) => {
    const ctx = getContext()
    await resumeIfSuspended(ctx)

    let stream = streamRefs.current.get(id)
    if (!stream) {
      stream = {
        nextTime: Math.max(ctx.currentTime + TTS_STREAM_LEAD_SECONDS, globalStreamNextTimeRef.current),
        pending: 0,
        chunks: [],
        complete: false,
      }
      streamRefs.current.set(id, stream)
    }

    const pcm = new Int16Array(audioData)
    if (pcm.length === 0) return

    const buffer = ctx.createBuffer(1, pcm.length, sampleRate)
    const channel = buffer.getChannelData(0)
    for (let i = 0; i < pcm.length; i++) {
      channel[i] = Math.max(-1, Math.min(1, (pcm[i] ?? 0) / 32768))
    }

    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.playbackRate.value = TTS_PLAYBACK_RATE
    source.connect(ctx.destination)

    const startAt = Math.max(stream.nextTime, ctx.currentTime + 0.015)
    source.start(startAt)
    const dur = buffer.duration / TTS_PLAYBACK_RATE
    stream.chunks.push({ start: startAt, dur, words })
    stream.nextTime = startAt + dur + Math.max(0, gapMs) / 1000 + TTS_STREAM_CHUNK_GAP_SECONDS
    globalStreamNextTimeRef.current = Math.max(globalStreamNextTimeRef.current, stream.nextTime)
    stream.pending++
    source.onended = () => {
      const current = streamRefs.current.get(id)
      if (!current) return
      current.pending = Math.max(0, current.pending - 1)
    }
  }, [getContext, resumeIfSuspended])

  const endStream = useCallback((id: string) => {
    const stream = streamRefs.current.get(id)
    if (!stream) return Promise.resolve()
    stream.complete = true
    const ctx = getContext()
    const waitMs = Math.max(0, (stream.nextTime - ctx.currentTime) * 1000) + 50
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        resolve()
      }, waitMs)
    })
  }, [getContext])

  // Chunks for every sub-stream belonging to one reply, ordered by chunk index.
  // Chunk timestamps are absolute AudioContext times so they line up across
  // sub-streams even when playback of one sentence finishes before the next
  // sentence is generated.
  const getChunks = useCallback((baseId: string): ChunkTiming[] => {
    const entries: Array<{ index: number; state: StreamState }> = []
    for (const [key, state] of streamRefs.current) {
      if (key === baseId || key.startsWith(`${baseId}:`)) {
        const match = key.match(/:(\d+)\/(\d+)$/)
        entries.push({ index: match ? Number(match[1]) : 1, state })
      }
    }
    entries.sort((a, b) => a.index - b.index)
    return entries.flatMap((entry) => entry.state.chunks)
  }, [])

  // Wall-clock position (in AudioContext time) of the audio currently being
  // heard at the speakers, compensating for output latency.
  const getHeardTime = useCallback(() => {
    const ctx = audioContextRef.current
    if (!ctx) return 0
    const latency = typeof ctx.outputLatency === "number" && Number.isFinite(ctx.outputLatency)
      ? ctx.outputLatency
      : 0
    return ctx.currentTime - latency
  }, [])

  const pause = useCallback(() => {
    const ctx = audioContextRef.current
    if (!ctx || ctx.state !== "running") return
    pausedRef.current = true
    setPausedState(true)
    void ctx.suspend().catch((err) => console.warn("[tts] pause failed:", err))
  }, [])

  const resume = useCallback(() => {
    const ctx = audioContextRef.current
    if (!ctx) return
    pausedRef.current = false
    setPausedState(false)
    void ctx.resume().catch((err) => console.warn("[tts] resume failed:", err))
  }, [])

  const stop = useCallback(() => {
    const ctx = audioContextRef.current
    audioContextRef.current = null
    pausedRef.current = false
    setPausedState(false)
    void ctx?.close().catch(() => {})
    queueRef.current = Promise.resolve()
    globalStreamNextTimeRef.current = 0
    streamRefs.current.clear()
  }, [])

  return {
    play,
    prime,
    startStream,
    playPCMChunk,
    endStream,
    getChunks,
    getHeardTime,
    pause,
    resume,
    stop,
    paused,
  }
}
