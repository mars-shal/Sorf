import { useLayoutEffect, useRef, useEffect } from "react"
import { ThinkingOrb } from "thinking-orbs"
import type { ToolCall } from "../hooks/useBeatriceState"
import { EMBER, IRIS, orbStateForTool } from "../lib/hud"
import { gsap, motionDisabled } from "../lib/motion"

interface ToolChipProps {
  tool: ToolCall
}

const statusStyles: Record<ToolCall["status"], string> = {
  pending: "border-white/[0.08] bg-white/[0.04] text-mist",
  running: "border-iris/30 bg-iris/[0.08] text-ink",
  complete: "border-white/[0.08] bg-white/[0.04] text-mist",
  error: "border-white/20 bg-white/[0.06] text-white",
}

const statusIcons: Record<ToolCall["status"], string> = {
  pending: "○",
  running: "",
  complete: "✓",
  error: "✕",
}

export function ToolChip({ tool }: ToolChipProps) {
  const ref = useRef<HTMLSpanElement>(null)
  const running = tool.status === "running" || tool.status === "pending"
  const tone = tool.status === "error" ? EMBER : IRIS

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || motionDisabled()) return
    const tween = gsap.fromTo(
      el,
      { opacity: 0, y: 6, scale: 0.86 },
      { opacity: 1, y: 0, scale: 1, duration: 0.3, ease: "back.out(1.8)", clearProps: "transform,opacity" },
    )
    return () => {
      tween.kill()
    }
  }, [])

  useEffect(() => {
    const el = ref.current
    if (!el || motionDisabled()) return
    const tween = gsap.fromTo(
      el,
      { scale: 0.93 },
      { scale: 1, duration: 0.24, ease: "back.out(2.2)", clearProps: "transform" },
    )
    return () => {
      tween.kill()
    }
  }, [tool.status])

  return (
    <span
      ref={ref}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${statusStyles[tool.status]}`}
    >
      {running ? (
        <ThinkingOrb
          state={orbStateForTool(tool.label)}
          size={20}
          theme="dark"
          color={tone}
          paused={tool.status !== "running"}
          aria-hidden="true"
        />
      ) : (
        <span aria-hidden="true">{statusIcons[tool.status]}</span>
      )}
      <span className="max-w-[220px] truncate">{tool.label}</span>
    </span>
  )
}
