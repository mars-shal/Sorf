import { useState, useCallback, useEffect, useLayoutEffect, useRef, useMemo, type ReactNode } from "react"
import type { OrbState } from "thinking-orbs"
import { VoiceBeam, useMicrophone } from "voice-glow"
import QRCode from "qrcode"

import { Transcript } from "./components/Transcript"
import { InputBar } from "./components/InputBar"
import { ToolChip } from "./components/ToolChip"
import { ThoughtLine } from "./components/ThoughtLine"
import { GsapReveal } from "./components/GsapReveal"
import { enterTween, gsap, motionDisabled } from "./lib/motion"
import { useBeatriceState, type ToolCall } from "./hooks/useBeatriceState"
import { useWebSocket } from "./hooks/useWebSocket"
import { useVoiceRecorder, type AutoStopReason } from "./hooks/useVoiceRecorder"
import { useTTS } from "./hooks/useTTS"
import { useVoiceMotion } from "./hooks/useVoiceMotion"
import { formatStatusLabel, orbStateForTurn } from "./lib/hud"
import { buildWordTimeline, type WordSpan } from "./lib/sync"
import { getUiProfile, loadUiProfile } from "./lib/profile"

let msgId = 0
const nextId = () => `msg_${Date.now()}_${++msgId}`
const TYPEWRITER_WORD_MS = 100
const TYPEWRITER_PUNCTUATION_PAUSE_MS = 165

type InputOrigin = "text" | "voice"

type RevealSession = {
  sourceId: string
  assistantId: string
  text: string
  words: string[]
  followUps: string[]
  shown: number
  timeline: WordSpan[]
  timelineKey: string
  generationDone: boolean
  raf: number
}

type ServiceHealth = {
  backend: boolean
  openwa: boolean
  openwaQrPath?: string
  openwaQrCode?: string
  ready: boolean
  tts: {
    mode?: string
    engine?: string
    started: boolean
    warming: boolean
    ready: boolean
    error: string | null
    warmupMs?: number
  }
  stt?: {
    enabled: boolean
    model?: string
    started: boolean
    warming: boolean
    ready: boolean
    error: string | null
    device?: string | null
    warmupMs?: number
  }
}

const waitingHealth: ServiceHealth = {
  backend: false,
  openwa: false,
  ready: false,
  tts: {
    mode: "local",
    engine: "kokoro",
    started: false,
    warming: true,
    ready: false,
    error: null,
    warmupMs: 0,
  },
  stt: {
    enabled: true,
    started: false,
    warming: true,
    ready: false,
    error: null,
    warmupMs: 0,
  },
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read audio blob"))
    reader.onload = () => {
      const result = String(reader.result ?? "")
      const comma = result.indexOf(",")
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.readAsDataURL(blob)
  })
}

function baseTTSId(id: string) {
  return id.split(":")[0] ?? id
}

function isFinalTTSChunk(id: string) {
  const match = id.match(/:(\d+)\/(\d+)$/)
  if (!match) return true
  return match[1] === match[2]
}

export default function App() {
  const {
    state, setState,
    transcript,
    tools,
    expanded, setExpanded,
    setSettingsOpen,
    addMessage, clearTranscript,
    addTool, updateTool, clearTools,
  } = useBeatriceState()

  const [focusKey, setFocusKey] = useState(0)
  const [profile, setProfile] = useState(getUiProfile())
  const [displayedTexts, setDisplayedTexts] = useState<Record<string, string>>({})
  const [health, setHealth] = useState<ServiceHealth>(waitingHealth)
  const [preparingVoice, setPreparingVoice] = useState(false)
  const [statusLabel, setStatusLabel] = useState("thinking")
  const [toolDetail, setToolDetail] = useState<string | undefined>(undefined)
  const [openwaQr, setOpenwaQr] = useState<{ sessionId: string; imageSrc: string; fallbackSrc?: string } | null>(null)
  const [renderedQrSrc, setRenderedQrSrc] = useState("")
  const [followUpSuggestions, setFollowUpSuggestions] = useState<string[]>([])
  const [voiceError, setVoiceError] = useState("")
  const [documentVisible, setDocumentVisible] = useState(() => (typeof document === "undefined" ? true : !document.hidden))
  const pendingRepliesRef = useRef<Map<string, string>>(new Map())
  const pendingFollowUpsRef = useRef<Map<string, string[]>>(new Map())
  const revealFallbackRefs = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const typewriterRefs = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const revealSessionsRef = useRef<Map<string, RevealSession>>(new Map())
  const activeTtsIdsRef = useRef<Set<string>>(new Set())
  const cancelledTtsBaseRef = useRef<Set<string>>(new Set())
  const previewTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const voiceSessionRef = useRef({ active: false, startedAt: 0 })
  const pendingTranscriptionRef = useRef<string | null>(null)
  const autoListenBlockedRef = useRef(false)
  const backendReadyRef = useRef(false)
  const startVoiceRef = useRef<(auto?: boolean) => void>(() => {})
  const finishVoiceRef = useRef<(reason?: AutoStopReason) => void>(() => {})
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded
  const stateRef = useRef(state)
  stateRef.current = state

  const mic = useMicrophone({
    constraints: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  })
  const recorder = useVoiceRecorder()
  const tts = useTTS()
  const ttsRef = useRef(tts)
  ttsRef.current = tts
  const measureRef = useRef<HTMLDivElement>(null)
  const servicesReady = health.ready
  backendReadyRef.current = health.backend

  useEffect(() => {
    let live = true
    void loadUiProfile().then((next) => { if (live) setProfile(next) })
    return () => { live = false }
  }, [health.backend])
  const sendRef = useRef<(msg: object) => void>(() => {})
  const stt = health.stt
  const sttWarming = Boolean(health.backend && stt?.enabled && !stt.ready && !stt.error)
  const sttUnavailable = Boolean(health.backend && stt?.enabled && stt.error)
  const micBlocked = mic.state === "denied" || mic.state === "error"

  const orbBusy = state === "thinking" || state === "responding" || preparingVoice
  const composerThinking = orbBusy && state !== "listening"
  const orbMotion = useVoiceMotion(orbBusy && state !== "listening")
  const composerMotion = useVoiceMotion(composerThinking)
  const orbIdleLevel = useCallback(() => {
    const t = performance.now() / 1000
    return 0.38 + 0.22 * Math.sin(t * 1.7)
  }, [])

  const createAssistantMessage = useCallback((text: string) => {
    const assistantId = nextId()
    addMessage({ id: assistantId, role: "assistant", text: "", timestamp: Date.now() })
    setState("responding")
    setPreparingVoice(false)
    setFollowUpSuggestions([])
    if (!expandedRef.current) setExpanded(true)
    setDisplayedTexts((prev) => ({ ...prev, [assistantId]: "" }))
    return assistantId
  }, [addMessage, setState, setExpanded])

  // Timer-driven fallback used for offline preview and non-stream TTS responses.
  const startAssistantReveal = useCallback((sourceId: string, text: string) => {
    const replyFollowUps = pendingFollowUpsRef.current.get(sourceId) ?? []
    pendingFollowUpsRef.current.delete(sourceId)
    const wordCount = text.split(" ").length
    console.log(`[app] reveal assistant — ${text.length} chars, ~${wordCount} words (source=${sourceId})`)
    const assistantId = createAssistantMessage(text)

    const words = text.split(" ")
    let i = 0
    const t0 = performance.now()

    const tick = () => {
      i++
      setDisplayedTexts((prev) => ({
        ...prev,
        [assistantId]: words.slice(0, i).join(" "),
      }))
      if (i >= words.length) {
        typewriterRefs.current.delete(assistantId)
        setFollowUpSuggestions(replyFollowUps)
        if (!servicesReady) setState("idle")
        const elapsed = (performance.now() - t0).toFixed(0)
        console.log(`[app] typewriter done — ${wordCount} words in ${elapsed}ms (id=${assistantId})`)
        return
      }

      const word = words[i - 1] ?? ""
      const delay = /[.!?;:]$/.test(word)
        ? TYPEWRITER_WORD_MS + TYPEWRITER_PUNCTUATION_PAUSE_MS
        : TYPEWRITER_WORD_MS
      const timeout = setTimeout(tick, delay)
      typewriterRefs.current.set(assistantId, timeout)
    }

    const timeout = setTimeout(tick, TYPEWRITER_WORD_MS)
    typewriterRefs.current.set(assistantId, timeout)
  }, [createAssistantMessage, setState, servicesReady])

  const startStreamReveal = useCallback((
    sourceId: string,
    assistantId: string,
    text: string,
    followUps: string[],
  ) => {
    const sessions = revealSessionsRef.current
    const words = text.split(" ")
    const session: RevealSession = {
      sourceId,
      assistantId,
      text,
      words,
      followUps,
      shown: 0,
      timeline: [],
      timelineKey: "",
      generationDone: false,
      raf: 0,
    }
    sessions.set(sourceId, session)

    const finish = (finalize: boolean) => {
      if (sessions.get(sourceId) === session) sessions.delete(sourceId)
      if (session.raf) cancelAnimationFrame(session.raf)
      if (!finalize) return
      setDisplayedTexts((prev) => ({ ...prev, [assistantId]: session.text }))
      setFollowUpSuggestions(session.followUps)
      if (sessions.size === 0 && stateRef.current === "responding") setState("idle")
      console.log(`[app] word-synced reveal done — ${session.words.length} words (id=${assistantId})`)
    }

    const step = () => {
      if (sessions.get(sourceId) !== session) return
      const chunks = tts.getChunks(sourceId)
      if (chunks.length === 0) {
        if (session.generationDone) {
          finish(true)
          return
        }
        session.raf = requestAnimationFrame(step)
        return
      }

      const lastChunk = chunks[chunks.length - 1]
      const key = `${chunks.length}:${chunks[0]?.start ?? 0}:${lastChunk?.start ?? 0}`
      if (session.timelineKey !== key) {
        session.timeline = buildWordTimeline(session.words, chunks)
        session.timelineKey = key
      }

      const heard = tts.getHeardTime()
      let count = session.shown
      while (count < session.words.length) {
        const span = session.timeline[count]
        if (!span || span.start > heard + 0.03) break
        count++
      }
      if (count !== session.shown) {
        session.shown = count
        const shownText = session.words.slice(0, count).join(" ")
        setDisplayedTexts((prev) => ({ ...prev, [assistantId]: shownText }))
      }

      const lastSpan = session.timeline[session.words.length - 1]
      const heardLast = !lastSpan || heard >= lastSpan.end + 0.05
      if (session.generationDone && count >= session.words.length && heardLast) {
        finish(true)
        return
      }
      session.raf = requestAnimationFrame(step)
    }
    session.raf = requestAnimationFrame(step)
  }, [tts, setState])

  const beginStreamReveal = useCallback((id: string) => {
    const baseId = baseTTSId(id)
    const text = pendingRepliesRef.current.get(baseId)
    if (!text) return false
    const fallback = revealFallbackRefs.current.get(baseId)
    if (fallback) clearTimeout(fallback)
    revealFallbackRefs.current.delete(baseId)
    pendingRepliesRef.current.delete(baseId)
    const replyFollowUps = pendingFollowUpsRef.current.get(baseId) ?? []
    pendingFollowUpsRef.current.delete(baseId)
    console.log(`[app] stream reveal assistant — ${text.length} chars (source=${baseId})`)
    const assistantId = createAssistantMessage(text)
    startStreamReveal(baseId, assistantId, text, replyFollowUps)
    return true
  }, [createAssistantMessage, startStreamReveal])

  const cancelAllReveals = useCallback((finalize = false) => {
    const sessions = Array.from(revealSessionsRef.current.values())
    revealSessionsRef.current.clear()
    for (const session of sessions) {
      if (session.raf) cancelAnimationFrame(session.raf)
      if (finalize) setDisplayedTexts((prev) => ({ ...prev, [session.assistantId]: session.text }))
    }
  }, [])

  const revealPendingReply = useCallback((id?: string) => {
    if (id) {
      const baseId = baseTTSId(id)
      const pending = pendingRepliesRef.current.get(baseId)
      if (!pending) return false
      const fallback = revealFallbackRefs.current.get(baseId)
      if (fallback) clearTimeout(fallback)
      revealFallbackRefs.current.delete(baseId)
      pendingRepliesRef.current.delete(baseId)
      startAssistantReveal(baseId, pending)
      return true
    }

    const first = pendingRepliesRef.current.entries().next()
    if (first.done) return false
    const [baseId, pending] = first.value
    const fallback = revealFallbackRefs.current.get(baseId)
    if (fallback) clearTimeout(fallback)
    revealFallbackRefs.current.delete(baseId)
    pendingRepliesRef.current.delete(baseId)
    startAssistantReveal(baseId, pending)
    return true
  }, [startAssistantReveal])

  const isTtsCancelled = useCallback((id: string) => cancelledTtsBaseRef.current.has(baseTTSId(id)), [])

  const cancelActiveTts = useCallback(() => {
    const ids = new Set<string>()
    for (const base of activeTtsIdsRef.current) ids.add(base)
    for (const base of pendingRepliesRef.current.keys()) ids.add(base)
    for (const base of ids) {
      cancelledTtsBaseRef.current.add(base)
      sendRef.current({ type: "cancel", id: base })
    }
    activeTtsIdsRef.current.clear()
    if (cancelledTtsBaseRef.current.size > 60) {
      cancelledTtsBaseRef.current = new Set([...cancelledTtsBaseRef.current].slice(-30))
    }
  }, [])

  const handleReply = useCallback((id: string, text: string, followUps: string[]) => {
    console.log(`[app] reply received — waiting for TTS before text reveal (id=${id})`)
    const baseId = baseTTSId(id)
    cancelledTtsBaseRef.current.delete(baseId)
    activeTtsIdsRef.current.add(baseId)
    pendingRepliesRef.current.set(id, text)
    pendingFollowUpsRef.current.set(id, followUps)
    // Local Kokoro can take a few seconds to synthesise the first beat on CPU.
    // Wait for the audio rather than letting the text outrun the voice; if TTS
    // errors, handleError reveals the reply immediately.
    const fallback = setTimeout(() => {
      console.warn(`[app] TTS delayed — revealing text without waiting (id=${id})`)
      revealPendingReply(id)
    }, 12000)
    revealFallbackRefs.current.set(id, fallback)
    setPreparingVoice(true)
    setStatusLabel("preparing voice")
    setExpanded(true)
  }, [setExpanded, revealPendingReply])

  const handleToolStatus = useCallback((id: string, label: string, status: ToolCall["status"], detail?: string) => {
    if (status === "running" || status === "pending") {
      addTool({ id, label, status })
      setStatusLabel(label)
      setToolDetail(detail)
      return
    }
    setToolDetail(undefined)
    if (status === "error") {
      setStatusLabel(`checking ${label}`)
    } else {
      setStatusLabel("thinking")
    }
    updateTool(id, status)
  }, [addTool, updateTool])

  const handleToolResult = useCallback((id: string, _result: unknown) => {
    updateTool(id, "complete")
    setToolDetail(undefined)
    setStatusLabel("thinking")
  }, [updateTool])

  const handleTTSData = useCallback(async (id: string, data: ArrayBuffer) => {
    if (isTtsCancelled(id)) return
    activeTtsIdsRef.current.add(baseTTSId(id))
    revealPendingReply(id)
    try {
      console.log(`[app] handleTTSData — ${data.byteLength} bytes, starting playback (id=${id})`)
      const t0 = performance.now()
      await tts.play(data)
      const elapsed = (performance.now() - t0).toFixed(0)
      console.log(`[app] TTS playback finished in ${elapsed}ms (id=${id})`)
    } catch (err) {
      console.error("[app] TTS playback error:", err)
    } finally {
      if (isFinalTTSChunk(id)) setState("idle")
    }
  }, [tts, setState, revealPendingReply, isTtsCancelled])

  const handleTTSStreamStart = useCallback((id: string, sampleRate: number) => {
    if (isTtsCancelled(id)) return
    const baseId = baseTTSId(id)
    activeTtsIdsRef.current.add(baseId)
    cancelledTtsBaseRef.current.delete(baseId)
    console.log(`[app] TTS stream started (id=${id}, ${sampleRate}Hz)`)
    tts.startStream(id)
    beginStreamReveal(id)
  }, [tts, beginStreamReveal, isTtsCancelled])

  const handleTTSStreamChunk = useCallback(async (
    id: string,
    data: ArrayBuffer,
    sampleRate: number,
    words: Array<{ w: string; s: number; e: number }>,
    gapMs: number,
  ) => {
    if (isTtsCancelled(id)) return
    try {
      await tts.playPCMChunk(id, data, sampleRate, words, gapMs)
    } catch (err) {
      console.error("[app] TTS stream chunk playback error:", err)
    }
  }, [tts, isTtsCancelled])

  const handleTTSStreamEnd = useCallback(async (id: string) => {
    const baseId = baseTTSId(id)
    const final = isFinalTTSChunk(id)
    if (isTtsCancelled(id)) {
      if (final) {
        cancelledTtsBaseRef.current.delete(baseId)
        activeTtsIdsRef.current.delete(baseId)
      }
      return
    }
    if (final) {
      const session = revealSessionsRef.current.get(baseId)
      if (session) session.generationDone = true
    }
    try {
      await tts.endStream(id)
    } finally {
      if (final) {
        activeTtsIdsRef.current.delete(baseId)
        const sessions = revealSessionsRef.current
        if (!sessions.has(baseId) && sessions.size === 0 && stateRef.current === "responding") {
          setState("idle")
        }
      }
    }
  }, [tts, setState, isTtsCancelled])

  const handleError = useCallback((error: string, id?: string) => {
    pendingTranscriptionRef.current = null
    cancelAllReveals(true)
    revealPendingReply(id)
    setPreparingVoice(false)
    setState("idle")
    if (error === "WebSocket disconnected") {
      setHealth(waitingHealth)
      setVoiceError("Backend disconnected")
    }
  }, [setState, revealPendingReply, cancelAllReveals])

  const stopSpeaking = useCallback(() => {
    cancelActiveTts()
    tts.stop()
    const sessions = Array.from(revealSessionsRef.current.values())
    revealSessionsRef.current.clear()
    for (const session of sessions) {
      if (session.raf) cancelAnimationFrame(session.raf)
      setDisplayedTexts((prev) => ({ ...prev, [session.assistantId]: session.text }))
      setFollowUpSuggestions(session.followUps)
    }
    setPreparingVoice(false)
    setStatusLabel("thinking")
    if (sessions.length > 0 || stateRef.current === "responding") setState("idle")
  }, [cancelActiveTts, tts, setState])

  const handleUserMessage = useCallback((text: string, origin: InputOrigin = "text") => {
    // Interrupt any speech in progress (including paused audio and stale streams)
    // before starting the next turn.
    cancelActiveTts()
    tts.stop()
    pendingTranscriptionRef.current = null
    setVoiceError("")
    if (state === "listening") {
      voiceSessionRef.current.active = false
      recorder.cancel()
      mic.stop()
    }
    const id = nextId()
    console.log(`[app] handleUserMessage — "${text.slice(0, 60)}" (id=${id}, origin=${origin}, ready=${servicesReady})`)
    clearTools()
    if (previewTimeoutRef.current) {
      clearTimeout(previewTimeoutRef.current)
      previewTimeoutRef.current = null
    }
    typewriterRefs.current.forEach((timeout) => clearTimeout(timeout))
    typewriterRefs.current.clear()
    cancelAllReveals(false)
    pendingRepliesRef.current.clear()
    pendingFollowUpsRef.current.clear()
    revealFallbackRefs.current.forEach((timeout) => clearTimeout(timeout))
    revealFallbackRefs.current.clear()
    setFollowUpSuggestions([])
    setPreparingVoice(false)
    setStatusLabel("thinking")
    addMessage({ id, role: "user", text, timestamp: Date.now() })
    setState("thinking")
    setExpanded(true)

    // Offline preview: let the thought line, orb and voice beam be tested
    // without the local service; swaps in a canned reply after a beat.
    if (!servicesReady) {
      previewTimeoutRef.current = setTimeout(() => {
        previewTimeoutRef.current = null
        startAssistantReveal(
          id,
          "Backend is offline — this is a local UI preview. The thought line, orb and voice effects are live; start the local service and I'll answer for real.",
        )
      }, 1800)
      return
    }

    void tts.prime().catch((err) => console.warn("[app] TTS prime failed:", err))
    sendRef.current({ type: "message", text, id, origin })
  }, [servicesReady, state, recorder, mic, tts, cancelActiveTts, clearTools, addMessage, setState, setExpanded, startAssistantReveal, cancelAllReveals])

  const finishVoiceInput = useCallback(async (autoReason?: AutoStopReason) => {
    const session = voiceSessionRef.current
    if (!session.active) return
    session.active = false

    // No speech in hands-free mode: drop the silent take and let the
    // auto-listen effect start a fresh one without flashing an error.
    if (autoReason === "no-speech") {
      recorder.cancel()
      mic.stop()
      setState("idle")
      return
    }

    const wasCollapsed = !expandedRef.current
    const stopPromise = recorder.stop()
    mic.stop()
    const blob = await stopPromise
    if (!blob || blob.size < 100) {
      setState("idle")
      if (!wasCollapsed) setVoiceError("Didn't catch that — try speaking again")
      return
    }
    if (!backendReadyRef.current) {
      setState("idle")
      if (!wasCollapsed) setVoiceError("Speech recognition needs the backend connection")
      return
    }

    const id = nextId()
    pendingTranscriptionRef.current = id
    setState("thinking")
    setStatusLabel("transcribing")
    try {
      const audio = await blobToBase64(blob)
      if (pendingTranscriptionRef.current !== id) return
      console.log(`[app] transcribe request — ${blob.size} bytes (id=${id}, mime=${blob.type || "audio/webm"})`)
      sendRef.current({ type: "transcribe", id, audio, mime: blob.type || "audio/webm" })
    } catch (err) {
      console.warn("[app] failed to encode recording:", err)
      if (pendingTranscriptionRef.current === id) {
        pendingTranscriptionRef.current = null
        setState("idle")
        setVoiceError("Could not prepare the recording — try again")
      }
    }
  }, [recorder, mic, setState])

  finishVoiceRef.current = (reason) => {
    void finishVoiceInput(reason)
  }

  const startVoiceInput = useCallback(async (auto = false) => {
    if (!mic.supported || !recorder.supported) return
    if (auto && autoListenBlockedRef.current) return
    setVoiceError("")
    pendingTranscriptionRef.current = null
    tts.stop()
    void tts.prime().catch((err) => console.warn("[app] TTS prime failed:", err))
    const session = { active: true, startedAt: performance.now() }
    voiceSessionRef.current = session
    setState("listening")

    let stream: MediaStream | null = null
    try {
      stream = await mic.start()
    } catch (err) {
      console.warn("[app] mic start failed:", err)
    }
    if (!session.active) {
      mic.stop()
      return
    }
    if (!stream) {
      session.active = false
      if (auto) autoListenBlockedRef.current = true
      setState("idle")
      setVoiceError("Microphone unavailable — check system permissions")
      return
    }
    const started = recorder.start(stream, (reason) => {
      finishVoiceRef.current(reason)
    })
    if (!started) {
      session.active = false
      if (auto) autoListenBlockedRef.current = true
      mic.stop()
      setState("idle")
      setVoiceError("Audio recording isn't supported here")
    }
  }, [mic, recorder, tts, setState])

  startVoiceRef.current = (auto = false) => {
    void startVoiceInput(auto)
  }

  const stopVoiceInput = useCallback(() => {
    void finishVoiceInput()
  }, [finishVoiceInput])

  const handleMicClick = useCallback(() => {
    if (state === "listening") {
      stopVoiceInput()
    } else {
      autoListenBlockedRef.current = false
      void startVoiceInput()
    }
  }, [state, stopVoiceInput, startVoiceInput])

  const handleTranscription = useCallback((id: string, text: string, error?: string) => {
    if (pendingTranscriptionRef.current !== id) return
    pendingTranscriptionRef.current = null
    const clean = text.trim()
    if (error || !clean) {
      setState("idle")
      setStatusLabel("thinking")
      if (error) {
        autoListenBlockedRef.current = true
        setVoiceError(`Speech recognition failed: ${error}`)
      } else if (expandedRef.current) {
        setVoiceError("Didn't catch that — try speaking again")
      }
      return
    }
    console.log(`[app] transcription — "${clean.slice(0, 80)}" (id=${id})`)
    handleUserMessage(clean, "voice")
  }, [handleUserMessage, setState])

  useEffect(() => {
    if (!voiceError) return
    const timeout = setTimeout(() => setVoiceError(""), 6000)
    return () => clearTimeout(timeout)
  }, [voiceError])

  const ws = useWebSocket({
    onReply: handleReply,
    onToolResult: handleToolResult,
    onToolStatus: handleToolStatus,
    onTTSData: handleTTSData,
    onTTSStreamStart: handleTTSStreamStart,
    onTTSStreamChunk: handleTTSStreamChunk,
    onTTSStreamEnd: handleTTSStreamEnd,
    onTranscription: handleTranscription,
    onHealth: setHealth,
    onError: handleError,
  })
  sendRef.current = ws.send

  useEffect(() => {
    if (state === "idle" || tts.paused) return
    const timeout = setTimeout(() => {
      console.warn(`[app] state stuck in "${state}" — force resetting to idle`)
      if (state === "listening") {
        voiceSessionRef.current.active = false
        recorder.cancel()
        mic.stop()
      }
      pendingTranscriptionRef.current = null
      setStatusLabel("thinking")
      setPreparingVoice(false)
      setState("idle")
    }, state === "listening" ? 120000 : 45000)
    return () => clearTimeout(timeout)
  }, [state, tts.paused, recorder, mic, setState])

  useEffect(() => {
    window.electron?.onStateShow(() => {
      // Alt+B / wake always opens in the compact pill shell. The hands-free
      // effect then starts listening automatically once the backend is ready.
      setExpanded(false)
      setFocusKey((k) => k + 1)
    })
    window.electron?.onStateHide(() => {
      setExpanded(false)
    })
    window.electron?.onNavSettings(() => {
      setSettingsOpen(true)
      setExpanded(true)
    })
    window.electron?.onInputFocus(() => {
      setFocusKey((k) => k + 1)
    })
    window.electron?.onOpenwaQr((payload) => {
      const qrValue = String(
        payload?.qrCode ??
        payload?.qr?.qrCode ??
        payload?.qr?.qrcode ??
        payload?.qr?.qr ??
        payload?.qr?.data ??
        payload?.qr ??
        "",
      )
      const qrPath = String(payload?.qrPath ?? "")
      const sessionId = String(payload?.sessionId ?? payload?.session?.id ?? payload?.session?.name ?? "OpenWA")
      if (qrPath) {
        const qrUrl = qrPath.startsWith("file://") ? qrPath : encodeURI(`file://${qrPath}`)
        setOpenwaQr({ sessionId, imageSrc: qrUrl, fallbackSrc: qrValue || undefined })
        return
      }
      if (!qrValue) return
      if (/^data:image\/[a-zA-Z+.-]+;base64,/.test(qrValue)) {
        setOpenwaQr({ sessionId, imageSrc: qrValue })
        return
      }
      QRCode.toDataURL(qrValue, { margin: 1, width: 320 })
        .then((dataUrl) => setOpenwaQr({ sessionId, imageSrc: dataUrl }))
        .catch((err) => console.error("[app] QR render failed:", err))
    })
  }, [setExpanded, setSettingsOpen])

  useEffect(() => {
    const handleBlur = () => {
      if (!window.electron) return
      setExpanded(false)
    }

    const handleVisibilityChange = () => {
      if (document.hidden && window.electron) {
        setExpanded(false)
      }
    }

    window.addEventListener("blur", handleBlur)
    document.addEventListener("visibilitychange", handleVisibilityChange)
    return () => {
      window.removeEventListener("blur", handleBlur)
      document.removeEventListener("visibilitychange", handleVisibilityChange)
    }
  }, [setExpanded])

  useEffect(() => {
    if (!expanded) {
      window.electron?.collapse()
      return
    }
    const el = measureRef.current
    if (!el) return

    const measure = () => {
      const contentH = el.scrollHeight
      const padding = 128
      window.electron?.expand(Math.ceil(contentH + padding))
    }

    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [expanded, transcript, tools, preparingVoice, health])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !e.repeat) {
        const target = e.target as HTMLElement | null
        const typing = Boolean(
          target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable),
        )
        if (!typing && stateRef.current === "responding") {
          e.preventDefault()
          const current = ttsRef.current
          if (current.paused) current.resume()
          else current.pause()
        }
      }
      if (e.key === "Escape") {
        if (expandedRef.current) {
          setExpanded(false)
        } else {
          window.electron?.hide()
        }
      }
      if (e.key === "Insert") {
        setExpanded((current) => {
          const next = !current
          if (next) setFocusKey((k) => k + 1)
          return next
        })
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => {
      window.removeEventListener("keydown", handleKeyDown)
      for (const timeout of typewriterRefs.current.values()) clearTimeout(timeout)
      typewriterRefs.current.clear()
      cancelAllReveals(false)
      if (previewTimeoutRef.current) {
        clearTimeout(previewTimeoutRef.current)
        previewTimeoutRef.current = null
      }
    }
  }, [setExpanded, cancelAllReveals])

  const healthQrSrc = !health.openwa && health.openwaQrPath
    ? encodeURI(`file://${health.openwaQrPath}`)
    : !health.openwa && health.openwaQrCode
      ? health.openwaQrCode
      : ""
  const pairingQrSrc = openwaQr?.imageSrc ?? healthQrSrc
  const pairingQrFallback = openwaQr?.fallbackSrc ?? (!health.openwa && health.openwaQrCode ? health.openwaQrCode : undefined)
  const showPairing = !health.openwa && Boolean(pairingQrSrc || pairingQrFallback)

  useEffect(() => {
    const fallback = pairingQrFallback?.trim()
    const source = pairingQrSrc?.trim()
    const candidate = source?.startsWith("file://") && fallback ? fallback : source || fallback
    if (!candidate) {
      setRenderedQrSrc("")
      return
    }
    if (/^(data:image\/|file:|blob:|https?:\/\/)/.test(candidate)) {
      setRenderedQrSrc(candidate)
      return
    }
    QRCode.toDataURL(candidate, { margin: 1, width: 320 })
      .then(setRenderedQrSrc)
      .catch((err) => {
        console.error("[app] QR render failed:", err)
        setRenderedQrSrc("")
      })
  }, [pairingQrSrc, pairingQrFallback])

  useEffect(() => {
    if (showPairing) setExpanded(true)
  }, [showPairing, setExpanded])

  useEffect(() => {
    const onVisibility = () => setDocumentVisible(!document.hidden)
    onVisibility()
    document.addEventListener("visibilitychange", onVisibility)
    return () => document.removeEventListener("visibilitychange", onVisibility)
  }, [])

  // Hands-free default: whenever the collapsed card is showing and Beatrice
  // is idle, listen and transcribe automatically. Thinking/responding (and
  // TTS playback), the expanded composer, and pairing never auto-record.
  useEffect(() => {
    if (expanded) {
      autoListenBlockedRef.current = false
      return
    }
    if (!documentVisible || showPairing) return
    if (state !== "idle") return
    if (!health.backend || !stt?.enabled || !stt.ready || stt.error) return
    if (!mic.supported || !recorder.supported) return
    if (autoListenBlockedRef.current) return
    const timer = setTimeout(() => {
      if (!expandedRef.current) startVoiceRef.current(true)
    }, 180)
    return () => clearTimeout(timer)
  }, [
    expanded,
    documentVisible,
    showPairing,
    state,
    health.backend,
    stt?.enabled,
    stt?.ready,
    stt?.error,
    mic.supported,
    recorder.supported,
  ])

  const activeTool = useMemo(
    () => tools.find((t) => t.status === "running" || t.status === "pending"),
    [tools],
  )
  const orbState: OrbState = orbStateForTurn({ state, statusLabel, preparingVoice, activeTool })
  const thoughtVisible = state !== "idle" || preparingVoice
  const togglePause = useCallback(() => {
    if (tts.paused) tts.resume()
    else tts.pause()
  }, [tts])
  const thoughtLabel = state === "listening"
    ? "Listening"
    : state === "responding"
      ? (tts.paused ? "Paused" : "Speaking")
      : preparingVoice
        ? "Composing voice"
        : formatStatusLabel(statusLabel)
  const thoughtDetail = state === "listening"
    ? (mic.state === "requesting" ? "requesting microphone" : "speak now — stops after silence")
    : state === "thinking" && statusLabel === "transcribing"
      ? "converting speech to text"
      : state === "thinking" && activeTool && toolDetail
        ? toolDetail
        : undefined
  const composerPlaceholder = micBlocked
    ? "Microphone blocked — check system permissions"
    : voiceError
      ? voiceError
      : sttWarming
        ? "Preparing speech recognition…"
        : sttUnavailable
          ? "Speech recognition unavailable"
          : "How can I help you today"

  const busyCollapsedLabel = statusLabel === "transcribing"
    ? "Transcribing"
    : activeTool
      ? formatStatusLabel(activeTool.label)
      : "Thinking"
  const collapsedLabel =
    state === "listening"
      ? "Listening…"
      : state === "thinking"
        ? `${busyCollapsedLabel}…`
        : state === "responding"
          ? (tts.paused ? "Paused" : "Speaking…")
          : preparingVoice
            ? "Responding…"
          : micBlocked
            ? "Microphone blocked"
            : !health.backend
              ? "Connecting…"
              : sttWarming
                ? "Starting voice…"
                : sttUnavailable
                  ? "Voice unavailable"
                  : autoListenBlockedRef.current && voiceError
                    ? "Tap to speak"
                    : "Listening…"

  const composer = (
    <InputBar
      onSend={(text) => handleUserMessage(text, "text")}
      disabled={false}
      placeholder={composerPlaceholder}
      onMicClick={handleMicClick}
      isListening={state === "listening"}
      focusKey={focusKey}
      micDisabled={!mic.supported || !recorder.supported || sttWarming || sttUnavailable}
    />
  )

  return (
    <div className="relative min-h-screen w-full bg-transparent text-ink">
      <div
        ref={measureRef}
        className={`relative z-10 mx-auto flex w-full flex-col px-4 pt-4 ${
          expanded ? "max-w-[540px]" : "max-w-[680px] items-center"
        }`}
      >
        <div className="relative w-full">
          {showPairing ? (
            <PairingStage key="pairing">
              <ConnectionState
                name={profile.name}
                backendReady={health.backend}
                qrSrc={renderedQrSrc}
                qrFallback={undefined}
                openwaReady={health.openwa}
              />
            </PairingStage>
          ) : (
            <GsapSwap
              value={expanded ? "expanded" : "collapsed"}
              collapsed={
                <div data-swap="pill" className="flex justify-center">
                  <CollapsedVoice
                    name={profile.name}
                    label={collapsedLabel}
                    listening={state === "listening"}
                    micStream={mic.stream}
                    motion={orbMotion}
                    level={orbIdleLevel}
                    onOpen={() => {
                      setExpanded(true)
                      setFocusKey((k) => k + 1)
                    }}
                  />
                </div>
              }
              expanded={
                <ExpandedStage>
                  <div className="flex flex-col gap-2.5">
                    {tools.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 px-1">
                        {tools.map((tool) => (
                          <ToolChip key={tool.id} tool={tool} />
                        ))}
                      </div>
                    )}

                    {(transcript.length > 0 || thoughtVisible) && (
                      <GsapReveal className="assistant-card rounded-[22px] border border-white/[0.07] bg-[#161617] px-3 py-2.5 shadow-[0_12px_32px_-20px_rgba(0,0,0,0.8)]">
                        {transcript.length > 0 && (
                          <Transcript messages={transcript} displayedTexts={displayedTexts} />
                        )}

                        {thoughtVisible && (
                          <ThoughtReveal divided={transcript.length > 0}>
                            <ThoughtLine
                              state={orbState}
                              label={thoughtLabel}
                              detail={thoughtDetail}
                              paused={tts.paused}
                              onTogglePause={state === "responding" ? togglePause : undefined}
                              onStop={state === "responding" ? stopSpeaking : undefined}
                            />
                          </ThoughtReveal>
                        )}
                      </GsapReveal>
                    )}

                    <div className="pt-0.5">
                      {followUpSuggestions.length > 0 && (
                        <GsapReveal
                          selector=":scope > *"
                          stagger={0.045}
                          y={8}
                          scale={0.92}
                          duration={0.28}
                          className="mb-2 flex flex-wrap gap-1.5 px-1"
                        >
                          {followUpSuggestions.slice(0, 8).map((suggestion) => (
                            <button
                              key={suggestion}
                              type="button"
                              onClick={() => {
                                setFollowUpSuggestions([])
                                handleUserMessage(suggestion, "text")
                              }}
                              onPointerEnter={(e) => {
                                if (!motionDisabled()) {
                                  gsap.to(e.currentTarget, { y: -1.5, scale: 1.03, duration: 0.18, ease: "power2.out" })
                                }
                              }}
                              onPointerLeave={(e) => {
                                if (!motionDisabled()) {
                                  gsap.to(e.currentTarget, { y: 0, scale: 1, duration: 0.2, ease: "power2.out" })
                                }
                              }}
                              className="max-w-full truncate rounded-full border border-white/[0.08] bg-[#1A1A1B] px-3 py-1.5 text-[11px] font-medium text-mist transition-colors hover:border-iris/40 hover:bg-[#202022] hover:text-ink"
                            >
                              {suggestion}
                            </button>
                          ))}
                        </GsapReveal>
                      )}

                      <VoiceBeam
                        stream={state === "listening" ? mic.stream : null}
                        motion={composerMotion}
                        type="default"
                        look="dither"
                        theme="dark"
                        colorVariant={state === "listening" ? "colorful" : "mono"}
                        pixelGlow={0.6}
                        borderRadius={26}
                        strength={0.95}
                        className="rounded-[26px]"
                      >
                        {composer}
                      </VoiceBeam>
                    </div>
                  </div>
                </ExpandedStage>
              }
            />
          )}
        </div>
      </div>
    </div>
  )
}

function GsapSwap({
  value,
  collapsed,
  expanded,
}: {
  value: "collapsed" | "expanded"
  collapsed: ReactNode
  expanded: ReactNode
}) {
  const [shown, setShown] = useState(value)
  const hostRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (value === shown) return
    const host = hostRef.current
    const el = host?.firstElementChild as HTMLElement | null
    if (!el || motionDisabled()) {
      setShown(value)
      return
    }
    const panel = el.dataset.swap === "panel"
    const tl = gsap.timeline({
      onComplete: () => setShown(value),
    })
    if (panel) {
      tl.to(el, { height: 0, opacity: 0, y: -8, scaleY: 0.985, duration: 0.2, ease: "power2.in" })
    } else {
      tl.to(el, { opacity: 0, y: -6, scale: 0.92, duration: 0.16, ease: "power2.in" })
    }
    return () => {
      tl.kill()
    }
  }, [value, shown])

  return <div ref={hostRef}>{shown === "collapsed" ? collapsed : expanded}</div>
}

function ExpandedStage({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || motionDisabled()) return
    const tween = gsap.fromTo(
      el,
      { opacity: 0, y: -8 },
      { opacity: 1, y: 0, duration: 0.26, ease: "power3.out", clearProps: "transform,opacity" },
    )
    return () => {
      tween.kill()
    }
  }, [])

  return (
    <div ref={ref} data-swap="panel" className="origin-top overflow-hidden">
      {children}
    </div>
  )
}

function PairingStage({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const tween = enterTween(ref.current, {
      from: { opacity: 0, y: 10, scale: 0.98 },
      to: { duration: 0.32, ease: "power3.out" },
    })
    return () => {
      tween?.kill()
    }
  }, [])

  return (
    <div
      ref={ref}
      className="hud-surface relative mx-auto w-full max-w-[420px] overflow-hidden rounded-hud"
    >
      {children}
    </div>
  )
}

function ThoughtReveal({ divided, children }: { divided: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || motionDisabled()) return
    const tween = gsap.fromTo(
      el,
      { height: 0, opacity: 0, y: -3 },
      {
        height: "auto",
        opacity: 1,
        y: 0,
        duration: 0.24,
        ease: "power2.out",
        clearProps: "height,transform,opacity",
      },
    )
    return () => {
      tween.kill()
    }
  }, [])

  return (
    <div
      ref={ref}
      className={`overflow-hidden ${
        divided ? "mt-2 border-t border-white/[0.06] pt-2" : ""
      }`}
    >
      {children}
    </div>
  )
}

function CollapsedVoice({
  name,
  label,
  listening,
  micStream,
  motion: voiceMotion,
  level,
  onOpen,
}: {
  name: string
  label: string
  listening: boolean
  micStream: MediaStream | null
  motion: ReturnType<typeof useVoiceMotion>
  level: () => number
  onOpen: () => void
}) {
  const ref = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || motionDisabled()) return
    const tween = gsap.fromTo(
      el,
      { opacity: 0, y: 10, scale: 0.94 },
      { opacity: 1, y: 0, scale: 1, duration: 0.4, ease: "back.out(1.6)", clearProps: "transform,opacity" },
    )
    return () => {
      tween.kill()
    }
  }, [])

  return (
    <VoiceBeam
      stream={listening ? micStream : null}
      level={level}
      motion={voiceMotion}
      type="default"
      look="dither"
      theme="dark"
      colorVariant="colorful"
      pixelGlow={0.7}
      borderRadius={20}
      strength={1}
      className="rounded-[20px]"
      style={{ display: "inline-block" }}
    >
      <button
        ref={ref}
        type="button"
        onClick={onOpen}
        aria-label={`Open ${name}`}
        className="assistant-pill flex h-[64px] w-[268px] items-start justify-start rounded-[20px] border border-white/[0.07] bg-[linear-gradient(180deg,#232326,#161618)] px-4 pt-3 text-left shadow-[0_14px_30px_-14px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.08)] outline-none transition-transform duration-300 hover:scale-[1.02] active:scale-[0.985] focus-visible:ring-2 focus-visible:ring-white/20"
      >
        <span className="pointer-events-none max-w-full truncate select-none text-[13px] font-medium text-white/35">
          {label}
        </span>
      </button>
    </VoiceBeam>
  )
}

function ConnectionState({
  name,
  backendReady,
  qrSrc,
  qrFallback,
  openwaReady,
}: {
  name: string
  backendReady: boolean
  qrSrc: string
  qrFallback?: string
  openwaReady: boolean
}) {
  const hasPairingCode = Boolean(qrSrc || qrFallback)
  const title = !backendReady
    ? `Starting ${name}`
    : hasPairingCode
      ? "Connect WhatsApp"
      : "Waiting for WhatsApp"
  const detail = !backendReady
    ? "The local service is starting. This window will update automatically."
    : hasPairingCode
      ? "Scan the QR code with WhatsApp to continue."
      : `WhatsApp is not connected yet. Keep this window open while ${name} reconnects.`

  return (
    <div className="relative z-10 flex flex-col items-center gap-4 px-7 py-8 text-center" role="status" aria-live="polite">
      {hasPairingCode ? (
        <div className="rounded-2xl border border-black/[0.06] bg-white p-3 shadow-[0_16px_40px_-20px_rgba(0,0,0,0.6)]">
          <img
            src={qrSrc || qrFallback}
            alt="WhatsApp pairing QR code"
            className="h-44 w-44 object-contain"
          />
        </div>
      ) : (
        <span aria-hidden="true" className="soft-orb soft-orb--working h-20 w-20" />
      )}
      <div>
        <p className="text-[15px] font-semibold text-ink">{title}</p>
        <p className="mt-1 max-w-sm text-[13px] leading-5 text-mist">{detail}</p>
      </div>
      {!backendReady && (
        <p className="text-[11px] text-mist/70">Checking local services…</p>
      )}
      {openwaReady && (
        <p className="text-[11px] text-iris-dim">Connected</p>
      )}
    </div>
  )
}
