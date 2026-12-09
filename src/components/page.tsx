import { useRouterState } from "@tanstack/react-router"
import type * as React from "react"
import { useLayoutEffect, useRef, useState } from "react"

import { useModalOpen } from "@/components/modal-state"
import { ScrollKeeper } from "@/features/scroll/keeper"
import { ScrollEnds } from "@/features/scroll/ScrollEnds"
import { cn } from "@/lib/utils"

/**
 * The page layout, after Magpie: a 46px bar across the top saying what the page is and
 * holding its actions, then one scrolling view whose content is at most 1200px wide and
 * centred, made of section heads and cards of rows.
 */

/**
 * The bar across the top of a page: what it is on the left, its actions on the right. Inert
 * while a dialog or the drawer is open (Magpie's rule 11).
 */
export function TopBar({
  children,
  actions,
  className,
}: {
  children: React.ReactNode
  actions?: React.ReactNode
  className?: string
}) {
  const covered = useModalOpen()
  return (
    <header
      data-top-bar
      inert={covered}
      className={cn("flex h-[46px] shrink-0 items-center gap-3 pr-2.5 pl-4", className)}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
      {actions !== undefined && <div className="flex shrink-0 items-center gap-0.5">{actions}</div>}
    </header>
  )
}

/** The page's title in the top bar: one line, cut with an ellipsis when it is too long. */
export function PageTitle({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  return <h1 className={cn("min-w-0 truncate text-sm font-semibold", className)}>{children}</h1>
}

/**
 * The page's scrolling view. Its content settles in when the page opens and is at most
 * 1200px wide; the scrollbar's room is kept, so content does not shift when it appears.
 * That room is the thin bar's own (index.css), always there (`overflow-y: scroll`), its track
 * clear and with no thumb while nothing overflows. Not `scrollbar-gutter: stable`: WebKit keeps
 * room for the system's wide bar there while nothing overflows and then draws the thin one, so
 * content got 9px wider as soon as a page had to scroll.
 *
 * It holds still (`ScrollKeeper`): a click never scrolls it, nor does typing, nor data coming
 * in; coming back to the page finds it where it was left. Rows that mark themselves with
 * `data-scroll-key` are what stays in place. Past a screen down, a capsule at its lower right
 * scrolls to the top or the bottom (`ScrollEnds`).
 */
export function PageView({
  children,
  className,
  memoryKey: ownKey,
  ...props
}: React.ComponentProps<"div"> & {
  /**
   * Where it is left is remembered under this name; by default the route with its search. A
   * view whose route changes while it stays on screen (the Commits tab, under an open commit)
   * names itself, or the change would start it over at the top.
   */
  memoryKey?: string
}) {
  const view = useRef<HTMLDivElement>(null)
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const content = useRef<HTMLDivElement>(null)
  const room = useRef<HTMLDivElement>(null)
  // Where it is left is remembered per page: the route with its search.
  const href = useRouterState({ select: (state) => state.location.href })
  const memoryKey = ownKey ?? href
  useLayoutEffect(() => {
    if (view.current === null || content.current === null || room.current === null) return undefined
    const keeper = new ScrollKeeper(view.current, content.current, room.current, memoryKey)
    setScroller(view.current)
    return () => {
      keeper.dispose()
    }
  }, [memoryKey])
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={view} className="relative min-h-0 flex-1 overflow-y-scroll" data-page-view>
        <div
          ref={content}
          className={cn(
            "mp-view mx-auto flex w-full max-w-[1232px] flex-col px-4 pt-[3px] pb-6",
            className
          )}
          {...props}
        >
          {children}
        </div>
        {/* Room kept at the foot while what was clicked stays put (`ScrollKeeper`). */}
        <div ref={room} aria-hidden data-view-room />
      </div>
      <ScrollEnds scroller={scroller} />
    </div>
  )
}

/** A section's head: a small capitals label, its count, and what acts on the section. */
export function SectionHead({
  label,
  count,
  children,
  className,
}: {
  label: React.ReactNode
  count?: number
  children?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn("flex h-[26px] items-center gap-1.5 px-0.5", className)}>
      <h2 className="text-label font-semibold tracking-[0.05em] text-muted-foreground uppercase">
        {label}
      </h2>
      {count !== undefined && (
        <span className="text-label font-semibold text-faint tabular-nums">{count}</span>
      )}
      {children}
    </div>
  )
}

/** A card of rows (Magpie's list): 12px corners, a 1px line, rows divided by thinner ones. */
export function ListCard({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("flex flex-col rounded-2xl border border-line bg-card", className)}
      {...props}
    />
  )
}

/** The classes of a row in a card: 48px high at least, a thin line above all but the first. */
export const ROW =
  "group/row relative flex min-h-12 items-center gap-3 py-[7px] pr-3 pl-3.5 not-first:border-t not-first:border-line-2 first:rounded-t-[11px] last:rounded-b-[11px]"

/** What a row says under its name: smaller, muted, one line. */
export function RowSub({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div className={cn("mt-px truncate text-cap text-muted-foreground", className)} {...props} />
  )
}

/** A card's message when it has no rows: centred, muted, wrapping. */
export function EmptyState({
  icon,
  title,
  children,
  className,
  ...props
}: React.ComponentProps<"div"> & { icon?: React.ReactNode; title: React.ReactNode }) {
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-2 rounded-2xl border border-dashed border-line px-6 py-10 text-center",
        className
      )}
      {...props}
    >
      {icon !== undefined && (
        <div className="flex size-9 items-center justify-center rounded-xl bg-pill text-muted-foreground [&_svg]:size-4.5">
          {icon}
        </div>
      )}
      <p className="text-sm font-medium text-fg">{title}</p>
      {children !== undefined && (
        <div className="max-w-md text-xs text-pretty text-muted-foreground">{children}</div>
      )}
    </div>
  )
}
