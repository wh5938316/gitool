import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import { cn } from "cn"
import { useRef } from "react"

import { THUMB, useSegmentThumb } from "@/components/segment-thumb"

/**
 * A setting's choice as Magpie's segmented control: a few words in a pill-coloured track,
 * the chosen one on a raised thumb that slides to it. A radio group to assistive technology
 * and the keyboard (arrow keys move the choice).
 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
  ...props
}: {
  value: T
  /** `lang`: the label's own language when it is not the page's (a language's own name). */
  options: ReadonlyArray<{ value: T; label: string; lang?: string }>
  onChange: (value: T) => void
  label: string
  className?: string
} & Record<`data-${string}`, string>) {
  const list = useRef<HTMLDivElement>(null)
  useSegmentThumb(list, "[data-checked]")
  return (
    <RadioGroup
      ref={list}
      aria-label={label}
      value={value}
      onValueChange={(next) => {
        const chosen = options.find((option) => option.value === next)
        if (chosen !== undefined) onChange(chosen.value)
      }}
      className={cn("relative inline-flex w-fit items-center rounded-lg bg-pill p-0.5", className)}
      {...props}
    >
      <span aria-hidden data-seg-thumb className={THUMB} />
      {options.map((option) => (
        <Radio.Root
          key={option.value}
          value={option.value}
          lang={option.lang}
          data-value={option.value}
          className="mp-press relative z-[1] inline-flex h-[22px] items-center rounded-md px-2.5 text-xs whitespace-nowrap text-muted-foreground outline-none hover:text-fg-2 data-checked:text-fg"
        >
          {option.label}
        </Radio.Root>
      ))}
    </RadioGroup>
  )
}
