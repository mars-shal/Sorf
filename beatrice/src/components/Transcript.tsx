import { useRef, useEffect, useLayoutEffect, type ReactNode } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import remarkMath from "remark-math"
import rehypeKatex from "rehype-katex"
import "katex/dist/katex.min.css"
import type { ChatMessage } from "../hooks/useBeatriceState"
import { gsap, motionDisabled } from "../lib/motion"
import { getUiProfile } from "../lib/profile"

interface TranscriptProps {
  messages: ChatMessage[]
  displayedTexts?: Record<string, string>
}

const markdownComponents = {
  p: ({ children }: any) => (
    <span className="block last:mb-0">{children}</span>
  ),
  ul: ({ children }: any) => (
    <ul className="list-disc pl-4 my-1">{children}</ul>
  ),
  ol: ({ children }: any) => (
    <ol className="list-decimal pl-4 my-1">{children}</ol>
  ),
  code: ({ children }: any) => (
    <code className="px-1 py-0.5 rounded bg-white/[0.06] border border-white/10 text-white text-mono-sm font-medium">{children}</code>
  ),
  a: ({ children, href }: any) => (
    <a href={href} target="_blank" rel="noreferrer" className="text-white underline decoration-white/30 underline-offset-2 hover:decoration-white">
      {children}
    </a>
  ),
}

export function Transcript({ messages, displayedTexts = {} }: TranscriptProps) {
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" })
  }, [messages])

  if (messages.length === 0) return null

  return (
    <div aria-live="polite" aria-label={`Conversation with ${getUiProfile().name}`}>
      <div className="overflow-y-auto max-h-[330px] px-1 py-1 space-y-2.5">
        {messages.map((msg) => {
          const displayText = displayedTexts[msg.id] ?? msg.text
          const isComplete = displayText === msg.text

          return (
            <TranscriptRow key={msg.id} role={msg.role}>
              {msg.role === "user" ? (
                <div className="min-w-0 max-w-[78%] whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded-2xl rounded-br-md border border-white/10 bg-[#262626] px-3.5 py-2 text-body text-hierarchy-medium text-white">
                  {displayText}
                </div>
              ) : (
                <div className="min-w-0 w-full max-w-none whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-body leading-relaxed text-white text-hierarchy-normal">
                  {!isComplete ? (
                    // Plain streaming text keeps newlines/lists intact. Per-word
                    // inline-block spans broke multi-line replies into columns.
                    <span aria-label={displayText}>{displayText}</span>
                  ) : (
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm, remarkMath]}
                      rehypePlugins={[rehypeKatex]}
                      components={markdownComponents}
                    >
                      {displayText}
                    </ReactMarkdown>
                  )}
                </div>
              )}
            </TranscriptRow>
          )
        })}
        <div ref={bottomRef} />
      </div>
    </div>
  )
}

function TranscriptRow({ role, children }: { role: "user" | "assistant"; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || motionDisabled()) return
    const tween = role === "user"
      ? gsap.fromTo(
          el,
          { opacity: 0, y: 10, x: 12, scale: 0.96 },
          { opacity: 1, y: 0, x: 0, scale: 1, duration: 0.34, ease: "back.out(1.5)", clearProps: "transform,opacity" },
        )
      : gsap.fromTo(
          el,
          { opacity: 0, y: 8 },
          { opacity: 1, y: 0, duration: 0.28, ease: "power3.out", clearProps: "transform,opacity" },
        )
    return () => {
      tween.kill()
    }
  }, [role])

  return (
    <div ref={ref} className={`flex w-full ${role === "user" ? "justify-end" : "justify-start"}`}>
      {children}
    </div>
  )
}
