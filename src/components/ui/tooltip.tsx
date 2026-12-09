import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip"

import { lastInput } from "@/components/last-input"
import { cn } from "@/lib/utils"

function TooltipProvider({ delay = 0, ...props }: TooltipPrimitive.Provider.Props) {
  return <TooltipPrimitive.Provider data-slot="tooltip-provider" delay={delay} {...props} />
}

/**
 * A tooltip opens on hover and on keyboard focus, never on focus that follows a click: a drawer
 * or dialog putting focus on its first control, a menu giving it back to its button (the last
 * input, `last-input.ts`, which the keyboard's focus ring follows too). Base UI
 * decides that by itself, but in WebKit on macOS it counts a focus with no previous element as
 * the keyboard's unless a pointer went down after the trigger appeared, and a click that opens a
 * drawer comes before the drawer's rows do: their first one's tooltip popped up on its own.
 */
function Tooltip({ onOpenChange, ...props }: TooltipPrimitive.Root.Props) {
  return (
    <TooltipPrimitive.Root
      data-slot="tooltip"
      onOpenChange={(open, details) => {
        if (open && details.reason === "trigger-focus" && lastInput() !== "keyboard") {
          details.cancel()
          return
        }
        onOpenChange?.(open, details)
      }}
      {...props}
    />
  )
}

function TooltipTrigger({ ...props }: TooltipPrimitive.Trigger.Props) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

/** Magpie's tip: the text colour as its ground, small, no arrow. */
function TooltipContent({
  className,
  side = "top",
  sideOffset = 6,
  align = "center",
  alignOffset = 0,
  children,
  ...props
}: TooltipPrimitive.Popup.Props &
  Pick<TooltipPrimitive.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset">) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        collisionPadding={8}
        className="isolate z-50"
      >
        <TooltipPrimitive.Popup
          data-slot="tooltip-content"
          className={cn(
            "mp-pop z-50 inline-flex w-fit max-w-xs items-center gap-1.5 rounded-md bg-fg px-2 py-[3px] text-cap font-medium text-background shadow-[0_2px_8px_rgba(0,0,0,0.18)]",
            className
          )}
          {...props}
        >
          {children}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
