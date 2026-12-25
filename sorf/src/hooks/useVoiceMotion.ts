import { useCallback, useRef } from "react"
import type { VoiceBeamMotion } from "voice-glow"

/** How fast the beam morphs in and out of the gathered processing state. */
const MORPH_SPEED = 5.5
/** Sweep speed of the gathered beam (radians / second). */
const SWEEP_SPEED = 1.55

/**
 * Builds a per-frame `motion` getter for VoiceBeam that recreates the
 * "processing" state: the glow gathers into one compact beam and sweeps
 * back and forth across the element while `active` is true, easing in and
 * out when it changes. The getter is sampled every frame by VoiceBeam
 * without re-rendering React, so all state lives in refs.
 */
export function useVoiceMotion(active: boolean): () => VoiceBeamMotion | null {
  const targetRef = useRef(active ? 1 : 0)
  const gatherRef = useRef(active ? 1 : 0)
  const lastRef = useRef(0)
  const clockRef = useRef(0)

  targetRef.current = active ? 1 : 0

  return useCallback(() => {
    const now = performance.now()
    const last = lastRef.current || now
    lastRef.current = now
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000))

    const target = targetRef.current
    const current = gatherRef.current
    if (current === 0 && target === 0) return null

    const next = current + (target - current) * Math.min(1, dt * MORPH_SPEED)
    const settled = Math.abs(target - next) < 0.001
    gatherRef.current = settled ? target : next
    if (target === 0 && gatherRef.current === 0) return null

    clockRef.current += dt
    const t = clockRef.current
    const phase = Math.sin(t * SWEEP_SPEED)

    return {
      gather: gatherRef.current,
      offset: phase,
      stretch: 0.22 + 0.18 * Math.abs(Math.cos(t * SWEEP_SPEED)),
      heldLevel: 0.44 + 0.1 * Math.sin(t * SWEEP_SPEED * 2),
      cornerFollow: 0.55,
    }
  }, [])
}
