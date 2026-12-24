import { useState, useRef, useEffect, useLayoutEffect, useMemo } from "react"
import { enterTween, gsap, motionDisabled } from "../lib/motion"
import { getUiProfile } from "../lib/profile"

interface InputBarProps {
  onSend: (text: string) => void
  disabled: boolean
  placeholder?: string
  suggestions?: string[]
  onSuggestionPick?: (text: string) => void
  onMicClick?: () => void
  isListening?: boolean
  interimText?: string
  focusKey?: number
  micDisabled?: boolean
}

export function InputBar({
  onSend,
  disabled,
  placeholder = "How can I help you today",
  suggestions = [],
  onSuggestionPick,
  onMicClick,
  isListening = false,
  interimText = "",
  focusKey = 0,
  micDisabled,
}: InputBarProps) {
  const [value, setValue] = useState("")
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const micRingRef = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => {
    const tween = enterTween(rootRef.current, {
      from: { opacity: 0, y: 10, scale: 0.985 },
      to: { duration: 0.34, ease: "power3.out" },
    })
    return () => {
      tween?.kill()
    }
  }, [])

  useEffect(() => {
    if (!disabled) requestAnimationFrame(() => inputRef.current?.focus())
  }, [disabled])

  useEffect(() => {
    if (!disabled) requestAnimationFrame(() => inputRef.current?.focus())
  }, [focusKey, disabled])

  useEffect(() => {
    const ring = micRingRef.current
    if (!ring) return
    if (!isListening || motionDisabled()) {
      gsap.killTweensOf(ring)
      gsap.set(ring, { opacity: 0, scale: 1 })
      return
    }
    const tween = gsap.fromTo(
      ring,
      { opacity: 0.55, scale: 1 },
      { opacity: 0, scale: 1.75, duration: 1.5, ease: "power1.out", repeat: -1 },
    )
    return () => {
      tween.kill()
      gsap.set(ring, { opacity: 0, scale: 1 })
    }
  }, [isListening])

  const filteredSuggestions = useMemo(() => {
    const q = value.trim().toLowerCase()
    const list = suggestions.filter((item) => {
      if (!q) return true
      return item.toLowerCase().includes(q) || q.includes(item.toLowerCase().split(/\s+/)[0] ?? "")
    })
    return list.slice(0, 3)
  }, [suggestions, value])

  useEffect(() => {
    if (suggestions.length > 0 && !disabled) {
      setActiveIndex(0)
      setOpen(true)
    }
  }, [suggestions, disabled])

  const handleSubmit = () => {
    const text = value.trim()
    if (!text || disabled) return
    onSend(text)
    setValue("")
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" && filteredSuggestions.length > 0) {
      e.preventDefault()
      setOpen(true)
      setActiveIndex((i) => (i + 1) % filteredSuggestions.length)
    } else if (e.key === "ArrowUp" && filteredSuggestions.length > 0) {
      e.preventDefault()
      setOpen(true)
      setActiveIndex((i) => (i - 1 + filteredSuggestions.length) % filteredSuggestions.length)
    } else if (e.key === "Tab" && open && filteredSuggestions[activeIndex]) {
      e.preventDefault()
      acceptSuggestion(filteredSuggestions[activeIndex])
    } else if (e.key === "Enter") {
      handleSubmit()
    } else if (e.key === "Escape") {
      setOpen(false)
      window.electron?.hide()
    }
  }

  const acceptSuggestion = (text: string) => {
    setValue(text)
    setOpen(false)
    onSuggestionPick?.(text)
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  const effectivePlaceholder = isListening
    ? interimText.trim() || "Listening…"
    : placeholder

  return (
    <div ref={rootRef} className="relative">
      <div
        className={`assistant-input relative flex h-[52px] items-center gap-1.5 rounded-[26px] border pl-4 pr-2 transition-colors duration-300 ${
          isListening
            ? "border-white/10 bg-[linear-gradient(180deg,rgba(40,41,47,0.98),rgba(24,25,29,0.99))] shadow-[0_16px_36px_-16px_rgba(0,0,0,0.8),inset_0_1px_0_rgba(255,255,255,0.1)]"
            : "border-white/[0.08] bg-[linear-gradient(180deg,#1D1E22,#171718)] shadow-[0_14px_34px_-16px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.07)]"
        }`}
      >
        <input
          ref={inputRef}
          id="beatrice-message-input"
          aria-label={`Message ${getUiProfile().name}`}
          type="text"
          value={value}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onChange={(e) => {
            setValue(e.target.value)
            setActiveIndex(0)
            setOpen(true)
          }}
          onKeyDown={handleKeyDown}
          placeholder={effectivePlaceholder}
          disabled={disabled}
          className={`min-w-0 flex-1 bg-transparent text-body font-medium outline-none disabled:opacity-50 ${
            isListening ? "text-white placeholder:text-white/45" : "text-white placeholder:text-mist/60"
          }`}
        />
        {onMicClick && (
          <button
            type="button"
            aria-label={isListening ? "Stop listening" : "Start voice input"}
            aria-pressed={isListening}
            onClick={(e) => { e.preventDefault(); onMicClick() }}
            disabled={micDisabled ?? disabled}
            className={`relative grid h-9 w-9 shrink-0 place-items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              isListening
                ? "bg-white/10 text-white hover:bg-white/15"
                : "text-mist hover:bg-white/[0.08] hover:text-ink"
            }`}
          >
            <span
              ref={micRingRef}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 rounded-full border border-white/40 opacity-0"
            />
            {isListening ? <MicOffIcon /> : <MicIcon />}
          </button>
        )}
        {value.trim() && <SendButton disabled={disabled} onClick={handleSubmit} />}
      </div>

      {open && filteredSuggestions.length > 0 && (
        <SuggestionMenu
          suggestions={filteredSuggestions}
          activeIndex={activeIndex}
          onAccept={acceptSuggestion}
        />
      )}
    </div>
  )
}

function SendButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  const ref = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || motionDisabled()) return
    const tween = gsap.fromTo(
      el,
      { opacity: 0, scale: 0.4, rotate: -35 },
      { opacity: 1, scale: 1, rotate: 0, duration: 0.34, ease: "back.out(2)", clearProps: "transform,opacity" },
    )
    return () => {
      tween.kill()
    }
  }, [])

  return (
    <button
      ref={ref}
      type="button"
      aria-label="Send message"
      onClick={onClick}
      disabled={disabled}
      onPointerDown={(e) => {
        if (!disabled && !motionDisabled()) gsap.to(e.currentTarget, { scale: 0.86, duration: 0.1, ease: "power2.out" })
      }}
      onPointerUp={(e) => {
        if (!disabled && !motionDisabled()) gsap.to(e.currentTarget, { scale: 1, duration: 0.24, ease: "back.out(2.5)" })
      }}
      onPointerLeave={(e) => {
        if (!disabled && !motionDisabled()) gsap.to(e.currentTarget, { scale: 1, duration: 0.18, ease: "power2.out" })
      }}
      className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-iris text-[#121212] transition-colors hover:bg-[#E4E4E7] disabled:opacity-40"
    >
      <SendIcon />
    </button>
  )
}

function SuggestionMenu({
  suggestions,
  activeIndex,
  onAccept,
}: {
  suggestions: string[]
  activeIndex: number
  onAccept: (text: string) => void
}) {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const root = ref.current
    if (!root || motionDisabled()) return
    const items = Array.from(root.querySelectorAll<HTMLElement>("button"))
    const tl = gsap.timeline()
    tl.fromTo(
      root,
      { opacity: 0, y: -6, scale: 0.985 },
      { opacity: 1, y: 0, scale: 1, duration: 0.2, ease: "power3.out", clearProps: "transform,opacity" },
    )
    if (items.length > 0) {
      tl.fromTo(
        items,
        { opacity: 0, y: 4 },
        { opacity: 1, y: 0, duration: 0.2, stagger: 0.04, ease: "power2.out", clearProps: "transform,opacity" },
        0.04,
      )
    }
    return () => {
      tl.kill()
    }
  }, [])

  return (
    <div
      ref={ref}
      className="absolute left-3 right-3 top-[calc(100%+6px)] z-20 overflow-hidden rounded-2xl border border-white/[0.08] bg-[#1A1A1B] shadow-[0_16px_36px_-14px_rgba(0,0,0,0.8)]"
    >
      {suggestions.map((suggestion, index) => (
        <button
          key={`${suggestion}-${index}`}
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onAccept(suggestion)}
          className={`flex w-full items-center gap-2 px-3 py-[7px] text-left text-[12px] leading-5 transition-colors ${
            index === activeIndex ? "bg-white/[0.08] text-white" : "text-mist hover:bg-white/[0.04] hover:text-ink"
          }`}
        >
          <span className="text-iris/70">↳</span>
          <span className="min-w-0 flex-1 truncate">{suggestion}</span>
        </button>
      ))}
    </div>
  )
}

function MicIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" y1="19" x2="12" y2="22" />
    </svg>
  )
}

function MicOffIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="2" y1="2" x2="22" y2="22" />
      <path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2" />
      <path d="M5 10v2a7 7 0 0 0 12 5" />
      <path d="M15 9.34V5a3 3 0 0 0-5.68-1.33" />
      <path d="M9 9v3a3 3 0 0 0 5.12 2.12" />
      <line x1="12" y1="19" x2="12" y2="22" />
    </svg>
  )
}

function SendIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="5" y1="12" x2="19" y2="12" />
      <polyline points="12 5 19 12 12 19" />
    </svg>
  )
}
