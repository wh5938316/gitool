import { Dialog as SheetPrimitive } from "@base-ui/react/dialog"
import type * as React from "react"
import { useTranslation } from "react-i18next"

import { XmarkIcon } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { VEIL } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"

/**
 * A drawer: a card that slides in at the window's right edge, for the details a row keeps
 * out of sight and the fields to edit them.
 */
function Sheet({ ...props }: SheetPrimitive.Root.Props) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />
}

function SheetClose({ ...props }: SheetPrimitive.Close.Props) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetContent({ className, children, ...props }: SheetPrimitive.Popup.Props) {
  const { t } = useTranslation()
  return (
    <SheetPrimitive.Portal>
      <SheetPrimitive.Backdrop data-slot="sheet-overlay" className={VEIL} />
      <SheetPrimitive.Popup
        data-slot="sheet-content"
        data-modal-popup
        className={cn(
          "mp-drawer fixed inset-y-2 right-2 z-50 flex w-[min(420px,calc(100%-16px))] flex-col overflow-hidden rounded-2xl bg-card text-sm text-card-foreground shadow-dialog outline-none",
          className
        )}
        {...props}
      >
        {children}
        <SheetPrimitive.Close
          data-slot="sheet-close"
          render={<Button variant="ghost" size="icon" className="absolute top-[11px] right-3" />}
        >
          <XmarkIcon />
          <span className="sr-only">{t("common.dialog.close")}</span>
        </SheetPrimitive.Close>
      </SheetPrimitive.Popup>
    </SheetPrimitive.Portal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn(
        "flex min-h-12 shrink-0 flex-col justify-center gap-0.5 border-b border-line-2 py-2.5 pr-12 pl-[18px]",
        className
      )}
      {...props}
    />
  )
}

/**
 * A drawer's scrolling body. The room for the scroll bar is always there (the thin bar's own,
 * `overflow-y: scroll`, its track clear and with no thumb while nothing overflows), so its
 * content is as wide when it scrolls as when it does not; the right padding is the left's less
 * that room, so content sits where it would without a bar.
 */
function SheetBody({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-body"
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-4 overflow-y-scroll py-4 pr-[10px] pl-[18px]",
        className
      )}
      {...props}
    />
  )
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn("text-sm font-semibold break-all", className)}
      {...props}
    />
  )
}

function SheetDescription({ className, ...props }: SheetPrimitive.Description.Props) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-cap text-muted-foreground", className)}
      {...props}
    />
  )
}

export { Sheet, SheetBody, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle }
