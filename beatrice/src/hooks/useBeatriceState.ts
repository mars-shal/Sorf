import { useState, useCallback } from "react"

export type BeatriceState = "idle" | "listening" | "thinking" | "responding"

export interface ChatMessage {
  id: string
  role: "user" | "assistant"
  text: string
  timestamp: number
}

export interface ToolCall {
  id: string
  label: string
  status: "pending" | "running" | "complete" | "error"
}

export function useBeatriceState() {
  const [state, setState] = useState<BeatriceState>("idle")
  const [transcript, setTranscript] = useState<ChatMessage[]>([])
  const [tools, setTools] = useState<ToolCall[]>([])
  const [expanded, setExpanded] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)

  const addMessage = useCallback((msg: ChatMessage) => {
    setTranscript((prev) => [...prev, msg])
  }, [])

  const clearTranscript = useCallback(() => {
    setTranscript([])
  }, [])

  const addTool = useCallback((tool: ToolCall) => {
    setTools((prev) => [...prev, tool])
  }, [])

  const updateTool = useCallback((id: string, status: ToolCall["status"]) => {
    setTools((prev) => prev.map((t) => (t.id === id ? { ...t, status } : t)))
  }, [])

  const clearTools = useCallback(() => {
    setTools([])
  }, [])

  const reset = useCallback(() => {
    setState("idle")
    setTools([])
  }, [])

  return {
    state,
    setState,
    transcript,
    setTranscript,
    tools,
    setTools,
    expanded,
    setExpanded,
    settingsOpen,
    setSettingsOpen,
    addMessage,
    clearTranscript,
    addTool,
    updateTool,
    clearTools,
    reset,
  }
}
