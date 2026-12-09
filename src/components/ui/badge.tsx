import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

/** Magpie's badge: 9.5px capitals on a light ground, 1px 5px, 4px corners. */
const badgeVariants = cva(
  "group/badge inline-flex h-4 w-fit shrink-0 items-center justify-center gap-0.5 overflow-hidden rounded-xs px-[5px] text-[9.5px] leading-none font-semibold tracking-[0.03em] whitespace-nowrap uppercase [&>svg]:pointer-events-none [&>svg]:size-2.5!",
  {
    variants: {
      variant: {
        default: "bg-tint-soft text-tint",
        secondary: "bg-pill text-fg-2",
        destructive: "bg-err-soft text-err",
        warn: "bg-warn-soft text-warn",
        ok: "bg-ok-soft text-ok",
        outline: "border border-line text-muted-foreground",
        ghost: "text-muted-foreground",
        link: "text-tint underline-offset-2 hover:underline",
      },
    },
    defaultVariants: {
      variant: "secondary",
    },
  }
)

function Badge({
  className,
  variant = "secondary",
  render,
  ...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(badgeVariants({ variant }), className),
      },
      props
    ),
    render,
    state: {
      slot: "badge",
      variant,
    },
  })
}

export { Badge, badgeVariants }
