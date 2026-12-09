import { cn } from "@/lib/utils"

/**
 * Status as a dot, never a coloured border, and never colour alone: a failure is drawn as
 * an ×, and every dot carries its meaning as an accessible name (and, where it stands by
 * itself, a tooltip from the caller).
 */
export type Tone = "ok" | "warn" | "err" | "tint" | "off"

const TONES: Record<Exclude<Tone, "err">, string> = {
  ok: "text-ok shadow-[0_0_0_3px_var(--mp-green-soft)]",
  warn: "text-warn shadow-[0_0_0_3px_var(--mp-amber-soft)]",
  tint: "text-tint shadow-[0_0_0_3px_var(--mp-accent-soft)]",
  off: "text-faint",
}

export function Dot({ tone, label, className }: { tone: Tone; label: string; className?: string }) {
  if (tone === "err")
    return (
      <svg
        viewBox="0 0 10 10"
        role="img"
        aria-label={label}
        data-dot={tone}
        className={cn("size-[9px] shrink-0 text-err", className)}
      >
        <path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      </svg>
    )
  return (
    <svg
      viewBox="0 0 10 10"
      role="img"
      aria-label={label}
      data-dot={tone}
      className={cn("size-[7px] shrink-0 rounded-full", TONES[tone], className)}
    >
      <circle cx="5" cy="5" r="5" fill="currentColor" />
    </svg>
  )
}
