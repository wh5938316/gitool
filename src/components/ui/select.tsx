import { Select as SelectPrimitive } from "@base-ui/react/select"
import { cn } from "cn"

import { CheckIcon, ChevronExpandYIcon } from "@/components/icons"
import { MENU_POPUP } from "@/components/ui/dropdown-menu"
import { OPEN_ON_RELEASE } from "@/components/ui/press"

/** A pop-up button (never a native <select>): the field's look, the row menu's list. */
const Select = SelectPrimitive.Root

function SelectValue({ className, ...props }: SelectPrimitive.Value.Props) {
  return (
    <SelectPrimitive.Value
      data-slot="select-value"
      className={cn("flex min-w-0 flex-1 items-center gap-1.5 truncate text-left", className)}
      {...props}
    />
  )
}

/**
 * Opens on the click, not the press (`OPEN_ON_RELEASE`, as Magpie's pickers do). Pressed, its box
 * (border, background) holds still and only what is inside gives, as a tab's label does over its
 * thumb: the list is placed against the box and as wide as it (`data-press-anchor`, index.css).
 */
function SelectTrigger({
  className,
  children,
  onPointerDown,
  onMouseDown,
  ...props
}: SelectPrimitive.Trigger.Props) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-press-anchor=""
      className={cn(
        "mp-press flex h-7 w-fit items-center rounded-lg border border-line bg-card pr-1.5 pl-2 text-sm whitespace-nowrap text-fg shadow-[0_1px_1px_rgba(0,0,0,0.04)] outline-none select-none hover:border-muted-foreground disabled:opacity-50 aria-invalid:border-err data-placeholder:text-faint data-popup-open:border-muted-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0",
        className
      )}
      onPointerDown={(event) => {
        onPointerDown?.(event)
        OPEN_ON_RELEASE.onPointerDown(event)
      }}
      onMouseDown={(event) => {
        onMouseDown?.(event)
        OPEN_ON_RELEASE.onMouseDown(event)
      }}
      {...props}
    >
      <span
        data-press-face
        className="flex min-w-0 flex-1 items-center justify-between gap-1.5 self-stretch"
      >
        {children}
        <SelectPrimitive.Icon
          render={<ChevronExpandYIcon className="size-3 text-muted-foreground" />}
        />
      </span>
    </SelectPrimitive.Trigger>
  )
}

function SelectContent({
  className,
  children,
  side = "bottom",
  sideOffset = 4,
  align = "start",
  alignOffset = 0,
  ...props
}: SelectPrimitive.Popup.Props &
  Pick<SelectPrimitive.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset">) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        alignItemWithTrigger={false}
        collisionPadding={8}
        className="isolate z-50"
      >
        <SelectPrimitive.Popup
          data-slot="select-content"
          className={cn(MENU_POPUP, "min-w-(--anchor-width)", className)}
          {...props}
        >
          <SelectPrimitive.List>{children}</SelectPrimitive.List>
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  )
}

function SelectItem({ className, children, ...props }: SelectPrimitive.Item.Props) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "relative flex h-7 w-full cursor-default items-center gap-2 rounded-lg pr-7 pl-2 text-menu text-fg outline-none select-none data-highlighted:bg-pill data-disabled:pointer-events-none data-disabled:text-faint",
        className
      )}
      {...props}
    >
      <SelectPrimitive.ItemText className="flex min-w-0 flex-1 items-center gap-2 whitespace-nowrap">
        {children}
      </SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator
        render={
          <span className="pointer-events-none absolute right-2 flex size-3.5 items-center justify-center" />
        }
      >
        <CheckIcon className="size-3.5" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  )
}

export { Select, SelectContent, SelectItem, SelectTrigger, SelectValue }
