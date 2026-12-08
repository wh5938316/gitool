import { useEffect, useRef } from "react"
import { useTranslation } from "react-i18next"

import { ChevronDownIcon, ChevronUpIcon } from "@/components/icons"
import { useModalOpen } from "@/components/modal-state"
import { calm } from "@/features/appearance/preferences"
import { keeperOf } from "@/features/scroll/keeper"
import { cn } from "@/lib/utils"

/**
 * Scroll to top and Scroll to bottom (Magpie's `scrollends.js`): a small capsule at the
 * lower right of a page, once it is scrolled more than a screen down, gone again near its
 * top, over a dialog, and at the page's foot, where its last row could not be scrolled out
 * from under it (unless it has the pointer or the focus). A press scrolls smoothly (at once
 * when motion is reduced) as the reader's own scroll. Its state is the capsule's own: the
 * page under it never re-renders for it, and it never changes the page's height. Placed in
 * the nearest positioned box around `scroller`: a page's view, or the diff of a task's page
 * (whose scroller is the diff viewer's own; the capsule only lies over it and scrolls it).
 */
export function ScrollEnds({ scroller }: { scroller: HTMLElement | null }) {
  const { t } = useTranslation()
  const box = useRef<HTMLDivElement>(null)
  const up = useRef<HTMLButtonElement>(null)
  const down = useRef<HTMLButtonElement>(null)
  const covered = useModalOpen()

  useEffect(() => {
    const capsule = box.current
    if (scroller === null || capsule === null) return undefined
    let queued = 0
    const paint = () => {
      queued = 0
      const held = capsule.contains(document.activeElement) || capsule.matches(":hover")
      let on = !covered && scroller.scrollTop > scroller.clientHeight
      // Over the page's corner, its last row must be able to come out from under it.
      const left = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
      if (left < capsule.offsetHeight + 24) on = false
      const shown = on || (held && !covered)
      capsule.dataset["on"] = String(shown)
      capsule.inert = !shown
      up.current?.setAttribute("aria-disabled", String(scroller.scrollTop < 1))
      down.current?.setAttribute("aria-disabled", String(left < 2))
    }
    const later = () => {
      if (queued === 0) queued = requestAnimationFrame(paint)
    }
    scroller.addEventListener("scroll", later, { passive: true })
    capsule.addEventListener("focusout", later)
    capsule.addEventListener("pointerleave", later)
    window.addEventListener("resize", later)
    const sizes = new ResizeObserver(later)
    sizes.observe(scroller)
    if (scroller.firstElementChild !== null) sizes.observe(scroller.firstElementChild)
    paint()
    return () => {
      cancelAnimationFrame(queued)
      scroller.removeEventListener("scroll", later)
      capsule.removeEventListener("focusout", later)
      capsule.removeEventListener("pointerleave", later)
      window.removeEventListener("resize", later)
      sizes.disconnect()
    }
  }, [scroller, covered])

  const go = (top: boolean, button: HTMLButtonElement | null) => {
    if (scroller === null || button?.getAttribute("aria-disabled") === "true") return
    const keeper = keeperOf(scroller)
    keeper?.scrollOnPurpose(2500)
    scroller.scrollTo({
      top: top ? 0 : scroller.scrollHeight - scroller.clientHeight,
      behavior: calm() ? "auto" : "smooth",
    })
    // Done when it has stood still a few frames (WebKit has no scrollend).
    let last = -1
    let still = 0
    const until = performance.now() + 2400
    const settle = () => {
      if (scroller.scrollTop === last) still += 1
      else {
        still = 0
        last = scroller.scrollTop
      }
      if (still < 3 && performance.now() < until) {
        requestAnimationFrame(settle)
        return
      }
      keeper?.arrived()
    }
    requestAnimationFrame(settle)
  }

  const button =
    "flex h-6 w-[26px] items-center justify-center rounded-lg text-fg-2 outline-none hover:bg-pill-hover hover:text-fg aria-disabled:bg-transparent aria-disabled:text-faint [&_svg]:size-3.5"
  return (
    <div
      ref={box}
      data-scroll-ends
      data-on="false"
      inert
      className={cn(
        "absolute right-[18px] bottom-4 z-10 flex flex-col items-center rounded-[9px] bg-popover p-0.5 shadow-[0_4px_14px_rgba(20,22,30,0.12),0_0_0_0.5px_var(--mp-line-2)] backdrop-blur-[20px]",
        "invisible translate-y-1 opacity-0 transition-[opacity,transform,visibility] duration-[180ms] ease-mp",
        "data-[on=true]:visible data-[on=true]:translate-y-0 data-[on=true]:opacity-100"
      )}
    >
      <button
        ref={up}
        type="button"
        aria-label={t("scroll.ends.toTop")}
        title={t("scroll.ends.toTop")}
        data-action="scroll-to-top"
        className={button}
        onClick={(event) => {
          go(true, event.currentTarget)
        }}
      >
        <ChevronUpIcon />
      </button>
      <span aria-hidden className="my-px h-px w-3.5 bg-line-2" />
      <button
        ref={down}
        type="button"
        aria-label={t("scroll.ends.toBottom")}
        title={t("scroll.ends.toBottom")}
        data-action="scroll-to-bottom"
        className={button}
        onClick={(event) => {
          go(false, event.currentTarget)
        }}
      >
        <ChevronDownIcon />
      </button>
    </div>
  )
}
