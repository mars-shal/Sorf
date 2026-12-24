import gsap from "gsap"

export const motionDisabled = () =>
  typeof window !== "undefined" &&
  (document.documentElement.dataset.motion === "off" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches)

type EnterOptions = {
  from?: gsap.TweenVars
  to?: gsap.TweenVars
}

/** Shared soft entrance tween used across the HUD. */
export function enterTween(el: Element | null, options: EnterOptions = {}) {
  if (!el || motionDisabled()) return null
  return gsap.fromTo(
    el,
    { opacity: 0, y: 8, scale: 0.985, ...options.from },
    {
      opacity: 1,
      y: 0,
      scale: 1,
      duration: 0.3,
      ease: "power3.out",
      clearProps: "transform,opacity",
      ...options.to,
    },
  )
}

export { gsap }
