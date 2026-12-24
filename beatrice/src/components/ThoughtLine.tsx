import { useEffect, useRef } from "react"
import { ThinkingOrb, type OrbState } from "thinking-orbs"
import { IRIS } from "../lib/hud"
import { gsap, motionDisabled } from "../lib/motion"

interface ThoughtLineProps {
  state: OrbState
  label: string
  detail?: string
  tone?: string
  paused?: boolean
  onTogglePause?: () => void
  onStop?: () => void
}

export function ThoughtLine({ state, label, detail, tone = IRIS, paused = false, onTogglePause, onStop }: ThoughtLineProps) {
  const orbRef = useRef<HTMLSpanElement>(null)
  const labelRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const el = orbRef.current
    if (!el || motionDisabled()) return
    const tween = gsap.fromTo(
      el,
      { scale: 0.84, opacity: 0.6 },
      { scale: 1, opacity: 1, duration: 0.34, ease: "back.out(2)", clearProps: "transform,opacity" },
    )
    return () => {
      tween.kill()
    }
  }, [state])

  useEffect(() => {
    const el = labelRef.current
    if (!el || motionDisabled()) return
    const tween = gsap.fromTo(
      el,
      { opacity: 0, y: 3 },
      { opacity: 1, y: 0, duration: 0.24, ease: "power2.out", clearProps: "transform,opacity" },
    )
    return () => {
      tween.kill()
    }
  }, [label, detail])

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-2 px-1 py-0.5"
    >
      <span ref={orbRef} className="inline-flex shrink-0">
        <ThinkingOrb
          state={state}
          size={20}
          theme="dark"
          color={tone}
          aria-hidden="true"
        />
      </span>
      <span ref={labelRef} className="text-[12px] leading-5 text-mist">
        <span className="font-medium text-white/85">{label}</span>
        {detail ? <span className="text-mist/80"> · {detail}</span> : null}
      </span>
      {(onTogglePause || onStop) && (
        <div className="ml-auto flex items-center gap-1">
          {onTogglePause && (
            <button
              type="button"
              onClick={onTogglePause}
              aria-label={paused ? "Resume speaking" : "Pause speaking"}
              className="inline-flex items-center gap-1 rounded-full border border-white/[0.08] bg-[#1A1A1B] px-2 py-0.5 text-[11px] font-medium text-mist transition-colors hover:border-white/20 hover:text-white"
            >
              {paused ? (
                <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M8 5v14l11-7z" />
                </svg>
              ) : (
                <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M6 5h4v14H6zM14 5h4v14h-4z" />
                </svg>
              )}
              {paused ? "Resume" : "Pause"}
            </button>
          )}
          {onStop && (
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop speaking"
              className="inline-flex items-center gap-1 rounded-full border border-white/[0.08] bg-[#1A1A1B] px-2 py-0.5 text-[11px] font-medium text-mist transition-colors hover:border-white/20 hover:text-white"
            >
              <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <rect x="6" y="6" width="12" height="12" rx="1.5" />
              </svg>
              Stop
            </button>
          )}
        </div>
      )}
    </div>
  )
}
