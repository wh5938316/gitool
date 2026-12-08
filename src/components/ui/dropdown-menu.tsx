import { Menu as MenuPrimitive } from "@base-ui/react/menu"
import { cn } from "cn"
import type * as React from "react"

import { CheckIcon, ChevronRightIcon } from "@/components/icons"
import { OPEN_ON_RELEASE } from "@/components/ui/press"

/**
 * Magpie's row menu: a translucent, blurred popover with 11px corners, 28px items at
 * 12.5px, muted icons, a pill under the item in reach. The item parts are Base UI's Menu
 * parts, which its ContextMenu shares, so context-menu.tsx uses the same ones.
 */
export const MENU_POPUP =
  "mp-pop z-50 max-h-(--available-height) min-w-44 overflow-x-hidden overflow-y-auto rounded-xl border border-line bg-popover p-1 text-popover-foreground shadow-pop backdrop-blur-[24px] outline-none"

const ITEM =
  "group/menu-item relative flex h-7 w-full cursor-default items-center gap-2 rounded-lg px-2 text-menu text-fg outline-none select-none data-highlighted:bg-pill data-disabled:pointer-events-none data-disabled:text-faint [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([data-task-status])]:text-muted-foreground data-disabled:[&_svg]:text-faint [&_svg:not([class*='size-'])]:size-3.5"

function DropdownMenu({ ...props }: MenuPrimitive.Root.Props) {
  return <MenuPrimitive.Root data-slot="dropdown-menu" {...props} />
}

/**
 * The button that opens a menu: on the click, not the press (`OPEN_ON_RELEASE`), and placed
 * against a box that holds still while pressed (`data-press-anchor`): its content is wrapped in
 * a face that gives instead (index.css). `faceClassName` styles that face, for a button whose
 * background should give with it (row-menu.tsx).
 */
function DropdownMenuTrigger({
  children,
  faceClassName,
  onPointerDown,
  onMouseDown,
  ...props
}: MenuPrimitive.Trigger.Props & { faceClassName?: string }) {
  return (
    <MenuPrimitive.Trigger
      data-slot="dropdown-menu-trigger"
      data-press-anchor=""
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
        className={cn("inline-flex items-center justify-center gap-[inherit]", faceClassName)}
      >
        {children}
      </span>
    </MenuPrimitive.Trigger>
  )
}

function DropdownMenuContent({
  align = "end",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 4,
  className,
  ...props
}: MenuPrimitive.Popup.Props &
  Pick<MenuPrimitive.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset">) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner
        className="isolate z-50 outline-none"
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        collisionPadding={8}
      >
        <MenuPrimitive.Popup
          data-slot="dropdown-menu-content"
          className={cn(MENU_POPUP, className)}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  )
}

function DropdownMenuGroup({ ...props }: MenuPrimitive.Group.Props) {
  return <MenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />
}

function DropdownMenuLabel({ className, ...props }: MenuPrimitive.GroupLabel.Props) {
  return (
    <MenuPrimitive.GroupLabel
      data-slot="dropdown-menu-label"
      className={cn(
        "px-2 pt-1.5 pb-1 text-tiny font-semibold tracking-[0.05em] text-faint uppercase",
        className
      )}
      {...props}
    />
  )
}

function DropdownMenuItem({
  className,
  variant = "default",
  ...props
}: MenuPrimitive.Item.Props & { variant?: "default" | "destructive" }) {
  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-variant={variant}
      className={cn(
        ITEM,
        "data-[variant=destructive]:text-err data-[variant=destructive]:data-highlighted:bg-err-soft data-[variant=destructive]:[&_svg]:text-err",
        className
      )}
      {...props}
    />
  )
}

function DropdownMenuSub({ ...props }: MenuPrimitive.SubmenuRoot.Props) {
  return <MenuPrimitive.SubmenuRoot data-slot="dropdown-menu-sub" {...props} />
}

function DropdownMenuSubTrigger({
  className,
  children,
  ...props
}: MenuPrimitive.SubmenuTrigger.Props) {
  return (
    <MenuPrimitive.SubmenuTrigger
      data-slot="dropdown-menu-sub-trigger"
      className={cn(ITEM, "data-popup-open:bg-pill", className)}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto size-3!" />
    </MenuPrimitive.SubmenuTrigger>
  )
}

function DropdownMenuSubContent({
  align = "start",
  alignOffset = -5,
  side = "right",
  sideOffset = 2,
  ...props
}: React.ComponentProps<typeof DropdownMenuContent>) {
  return (
    <DropdownMenuContent
      data-slot="dropdown-menu-sub-content"
      align={align}
      alignOffset={alignOffset}
      side={side}
      sideOffset={sideOffset}
      {...props}
    />
  )
}

function DropdownMenuRadioGroup({ ...props }: MenuPrimitive.RadioGroup.Props) {
  return <MenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />
}

function DropdownMenuRadioItem({ className, children, ...props }: MenuPrimitive.RadioItem.Props) {
  return (
    <MenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={cn(ITEM, "pr-7", className)}
      {...props}
    >
      {children}
      <span className="pointer-events-none absolute right-2 flex items-center justify-center">
        <MenuPrimitive.RadioItemIndicator>
          <CheckIcon className="size-3.5 text-fg!" />
        </MenuPrimitive.RadioItemIndicator>
      </span>
    </MenuPrimitive.RadioItem>
  )
}

function DropdownMenuSeparator({ className, ...props }: MenuPrimitive.Separator.Props) {
  return (
    <MenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("mx-1.5 my-[3px] h-px bg-line-2", className)}
      {...props}
    />
  )
}

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
}
