import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react"
import { gsap, motionDisabled } from "../lib/motion"

interface GsapRevealProps {
  children: ReactNode
  className?: string
  style?: CSSProperties
  /** Optional CSS selector inside the wrapper to stagger instead of the wrapper itself. */
  selector?: string
  y?: number
  x?: number
  scale?: number
  stagger?: number
  delay?: number
  duration?: number
  ease?: string
}

/** Mounts children with a GSAP entrance tween (respects reduced motion). */
export function GsapReveal({
  children,
  className,
  style,
  selector,
  y = 8,
  x = 0,
  scale = 0.985,
  stagger = 0,
  delay = 0,
  duration = 0.3,
  ease = "power3.out",
}: GsapRevealProps) {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const root = ref.current
    if (!root || motionDisabled()) return
    const targets = selector
      ? Array.from(root.querySelectorAll<HTMLElement>(selector))
      : [root]
    if (targets.length === 0) return

    const tween = gsap.fromTo(
      targets,
      { opacity: 0, y, x, scale },
      {
        opacity: 1,
        y: 0,
        x: 0,
        scale: 1,
        duration,
        delay,
        stagger,
        ease,
        clearProps: "transform,opacity",
      },
    )
    return () => {
      tween.kill()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div ref={ref} className={className} style={style}>
      {children}
    </div>
  )
}
