import { Input as InputPrimitive } from "@base-ui/react/input"
import type * as React from "react"

import { cn } from "@/lib/utils"

/**
 * Magpie's field: a 1px line, 7px corners, the card's ground. Focused, the line turns to the
 * accent and a soft glow rings it (`shadow-field-glow`, index.css), red on a field marked
 * invalid; the box keeps its size and the text stays where it is. The accent line is the focus,
 * so the app's outline ring is off here (Magpie: both would say the same thing twice). On
 * `:focus`, not `:focus-visible`: a field shows where typing goes however it was reached.
 */
const FIELD =
  "w-full min-w-0 rounded-lg border border-line bg-card px-2 text-sm text-fg outline-none transition-[border-color,box-shadow] duration-100 ease-mp placeholder:text-faint focus:border-tint focus:shadow-field-glow disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-err aria-invalid:focus:border-err aria-invalid:focus:shadow-field-glow-err"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(FIELD, "h-7", className)}
      {...props}
    />
  )
}

/** The same field, several lines high, growing with what is typed up to its max height. */
function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(FIELD, "field-sizing-content min-h-16 resize-none py-1.5", className)}
      {...props}
    />
  )
}

export { Input, Textarea }
