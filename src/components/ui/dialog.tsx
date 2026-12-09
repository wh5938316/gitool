import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import type * as React from "react"
import { useTranslation } from "react-i18next"

import { XmarkIcon } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/** Magpie's veil: a dim, slightly blurred window behind a modal. */
export const VEIL =
  "mp-veil fixed inset-0 isolate z-50 bg-black/28 backdrop-blur-[8px] backdrop-saturate-110"

function Dialog({ ...props }: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

/**
 * Where every dialog sits: its top edge `--mp-dialog-top` below the window's top (index.css),
 * never centred, so a dialog whose content grows or shrinks (a preview coming in, a list
 * narrowing as one types) changes only downwards and its head stays where it is being read.
 * What does not fit above the bottom band scrolls inside. It rises into place from its top
 * edge, so its entrance moves that edge only by the rise.
 */
export const DIALOG_PLACE =
  "fixed top-(--mp-dialog-top) left-1/2 z-50 max-h-(--mp-dialog-max-height) -translate-x-1/2 origin-top"

/**
 * Magpie's dialog: 600px wide at most, 14px corners, a 48px head and a 48px button bar
 * with what is between them scrolling.
 */
function DialogContent({
  className,
  children,
  showCloseButton = true,
  ...props
}: DialogPrimitive.Popup.Props & { showCloseButton?: boolean }) {
  const { t } = useTranslation()
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Backdrop data-slot="dialog-overlay" className={VEIL} />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        data-modal-popup
        className={cn(
          "mp-dialog flex w-[min(600px,calc(100%-48px))] flex-col overflow-hidden rounded-3xl bg-card text-sm text-card-foreground shadow-dialog outline-none",
          DIALOG_PLACE,
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            render={<Button variant="ghost" size="icon" className="absolute top-[11px] right-3" />}
          >
            <XmarkIcon />
            <span className="sr-only">{t("common.dialog.close")}</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        "flex min-h-12 shrink-0 items-center gap-2 border-b border-line-2 px-[18px] py-2",
        className
      )}
      {...props}
    />
  )
}

/**
 * A dialog's scrolling body: the room for the scroll bar is always kept, as in a drawer's body
 * (`SheetBody`), so content does not get narrower when the body starts to scroll.
 */
function DialogBody({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-body"
      className={cn("min-h-0 flex-1 overflow-y-scroll py-4 pr-[10px] pl-[18px]", className)}
      {...props}
    />
  )
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex min-h-12 shrink-0 items-center justify-end gap-2 border-t border-line-2 px-[18px] py-2",
        className
      )}
      {...props}
    />
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("min-w-0 truncate text-sm font-semibold", className)}
      {...props}
    />
  )
}

function DialogDescription({ className, ...props }: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-sm text-fg-2", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
}
