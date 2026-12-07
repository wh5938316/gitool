import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

/**
 * Magpie's buttons: a quiet text button (`ghost`), a bordered action button (`outline`),
 * the accent-filled primary (`default`), a danger button that turns red only on hover
 * (`destructive`), and square icon buttons. Focus is the app's outline ring (index.css).
 */
const buttonVariants = cva(
  "group/button mp-press inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap outline-none select-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
  {
    variants: {
      variant: {
        default: "bg-tint font-medium text-tint-fg hover:brightness-108",
        outline:
          "border border-line bg-card text-fg-2 shadow-[0_1px_1px_rgba(0,0,0,0.04)] hover:border-muted-foreground hover:bg-card-2 hover:text-fg aria-expanded:bg-card-2 aria-expanded:text-fg",
        secondary: "bg-pill text-fg-2 hover:bg-pill-hover hover:text-fg",
        ghost:
          "text-ctl hover:bg-pill hover:text-fg aria-expanded:bg-pill aria-expanded:text-fg data-popup-open:bg-pill data-popup-open:text-fg",
        destructive: "text-err hover:bg-err-soft",
        danger: "bg-err font-medium text-white hover:brightness-108 dark:text-[#2a1215]",
        link: "text-tint underline-offset-2 hover:underline",
      },
      size: {
        default: "h-[27px] rounded-md px-2.5 text-xs",
        xs: "h-[22px] gap-1 rounded-md px-1.5 text-cap [&_svg:not([class*='size-'])]:size-3",
        sm: "h-6 gap-1 rounded-md px-2 text-xs [&_svg:not([class*='size-'])]:size-3",
        lg: "h-8 rounded-lg px-3 text-sm",
        icon: "mp-press-icon size-[26px] rounded-lg [&_svg:not([class*='size-'])]:size-4",
        "icon-xs": "mp-press-icon size-5 rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "mp-press-icon size-6 rounded-md",
        "icon-lg": "mp-press-icon size-8 rounded-lg [&_svg:not([class*='size-'])]:size-4",
      },
    },
    compoundVariants: [
      // An icon button is quiet until hovered: muted, then the text colour on a pill.
      {
        variant: "ghost",
        size: ["icon", "icon-xs", "icon-sm", "icon-lg"],
        className: "text-muted-foreground",
      },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
