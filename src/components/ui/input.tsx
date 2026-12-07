import { Input as InputPrimitive } from "@base-ui/react/input"
import { cn } from "cn"
import type * as React from "react"

/** Magpie's field: a 1px line, 7px corners, the card's ground; the outline ring on focus. */
function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        "h-7 w-full min-w-0 rounded-lg border border-line bg-card px-2 text-sm text-fg transition-colors outline-none placeholder:text-faint focus-visible:border-transparent disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-err",
        className
      )}
      {...props}
    />
  )
}

/** The same field, several lines high, growing with what is typed up to its max height. */
function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "field-sizing-content min-h-16 w-full min-w-0 resize-none rounded-lg border border-line bg-card px-2 py-1.5 text-sm text-fg outline-none placeholder:text-faint focus-visible:border-transparent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-tint disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-err",
        className
      )}
      {...props}
    />
  )
}

export { Input, Textarea }
