import type * as React from "react"
import { useEffect, useRef } from "react"

import { CheckIcon, MinusIcon } from "@/components/icons"
import type { BoxState } from "@/features/staging/model"
import { cn } from "@/lib/utils"

/**
 * A tick box: checked, partly (some of what is inside), or not; faint while a tick is on its
 * way. A native checkbox (keyboard, screen readers, `indeterminate` for partly) laid over the
 * drawn box, which shows the Nucleo tick or bar.
 */
export function StageBox({
  state,
  pending = false,
  disabled = false,
  label,
  onTick,
  ...props
}: {
  state: BoxState
  pending?: boolean
  disabled?: boolean
  label: string
  /** With whether Shift was held (a range from the last click). */
  onTick: (shift: boolean) => void
} & Omit<React.ComponentProps<"input">, "onChange" | "children" | "type" | "checked">) {
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (box.current !== null) box.current.indeterminate = state === "mixed"
  }, [state])
  return (
    <span
      className={cn(
        "relative grid size-3.5 shrink-0 place-items-center",
        (pending || disabled) && "opacity-40"
      )}
      data-stage-box={state}
      data-pending={pending ? "" : undefined}
    >
      <input
        ref={box}
        type="checkbox"
        checked={state === "checked"}
        aria-label={label}
        aria-busy={pending || undefined}
        disabled={disabled}
        // A Shift-click selects no text on the way (it would, from the last click to here).
        onMouseDown={(event) => {
          if (event.shiftKey) event.preventDefault()
        }}
        // The click, not the change: it says whether Shift was held (a key press says so too).
        onClick={(event) => {
          event.stopPropagation()
          event.preventDefault()
          onTick(event.shiftKey)
        }}
        onChange={() => {}}
        className="peer absolute inset-0 m-0 cursor-pointer appearance-none rounded-[4px] outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-tint disabled:cursor-default"
        {...props}
      />
      <span
        aria-hidden
        className={cn(
          "pointer-events-none grid size-3.5 place-items-center rounded-[4px] border-[1.5px] transition-colors duration-100 peer-active:scale-90",
          state === "unchecked" ? "border-faint bg-card" : "border-tint bg-tint text-tint-fg"
        )}
      >
        {state === "checked" && <CheckIcon className="size-2.5" />}
        {state === "mixed" && <MinusIcon className="size-2.5" />}
      </span>
    </span>
  )
}
