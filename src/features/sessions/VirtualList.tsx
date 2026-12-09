import { useRouterState } from "@tanstack/react-router"
import { useVirtualizer } from "@tanstack/react-virtual"
import type * as React from "react"
import { useLayoutEffect, useRef, useState } from "react"

/** Rows drawn beyond each edge of the window. */
const OVERSCAN = 8

/** Where each list was left, by route, for coming back to it (see `initialOffset` below). */
const leftAt = new Map<string, number>()

/** Where `element` is laid out inside `scroller`'s content, from its top. */
function offsetWithin(scroller: HTMLElement, element: HTMLElement): number {
  let top = 0
  let node: HTMLElement = element
  while (node !== scroller) {
    top += node.offsetTop
    const parent = node.offsetParent
    if (parent === scroller || !(parent instanceof HTMLElement)) break
    if (!scroller.contains(parent)) return top - scroller.offsetTop
    node = parent
  }
  return top
}

/**
 * A long list with only the rows near the window in the page (a repository can have
 * thousands of sessions). Rows have a fixed height by kind, so nothing is measured.
 *
 * It scrolls with whatever scrolls around it: the page's view (`PageView`, which holds still:
 * see features/scroll/keeper.ts) or a drawer's body. For the page's keeper, rows are placed
 * with `top`, not a transform (it measures where things are laid out), carry their
 * `data-scroll-key`, and are in the page in their order. Coming back to a list, its rows are
 * first drawn where it was left, so the keeper finds the rows it remembers and puts the view
 * back there.
 */
export function VirtualList<T extends { key: string }>({
  items,
  size,
  render,
  remember = false,
  memoryKey: ownKey,
  className,
  ...props
}: {
  items: ReadonlyArray<T>
  /** The height of an item's row, in pixels. */
  size: (item: T) => number
  /** The row for `item`, absolutely placed with `style`. */
  render: (item: T, style: React.CSSProperties, index: number) => React.ReactNode
  /** Comes back where it was left (a page's list; a drawer's starts at its top). */
  remember?: boolean
  /**
   * The name it is remembered under: by default the route with its search. A list in a view
   * that names itself (`PageView`'s `memoryKey`) takes the same name, so both put it back in
   * the same place.
   */
  memoryKey?: string
  className?: string
} & Record<`data-${string}`, string | number>) {
  const list = useRef<HTMLDivElement>(null)
  const href = useRouterState({ select: (state) => state.location.href })
  const memoryKey = ownKey ?? href
  const [margin, setMargin] = useState(0)
  const scroller = () =>
    list.current?.parentElement?.closest<HTMLElement>("[data-page-view], [data-list-scroller]") ??
    null
  const rows = useVirtualizer({
    count: items.length,
    getScrollElement: scroller,
    estimateSize: (index) => {
      const item = items[index]
      return item === undefined ? 0 : size(item)
    },
    getItemKey: (index) => items[index]?.key ?? index,
    overscan: OVERSCAN,
    scrollMargin: margin,
    // Read once, at the first render, when the list is not in the page yet (so not from the
    // view): where this route's list was left, or its top. The keeper puts the view in the same
    // place (it remembers the same route), so the virtualizer's first write moves nothing.
    initialOffset: remember ? (leftAt.get(memoryKey) ?? 0) : 0,
  })

  // The list's place in what scrolls: what comes above it (a head, a note) may change size.
  useLayoutEffect(() => {
    const view = scroller()
    const element = list.current
    if (view === null || element === null) return undefined
    const measure = () => {
      setMargin(offsetWithin(view, element))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(view)
    if (view.firstElementChild !== null) observer.observe(view.firstElementChild)
    return () => {
      observer.disconnect()
      if (remember) leftAt.set(memoryKey, view.scrollTop)
    }
  }, [memoryKey, remember])

  return (
    <div
      ref={list}
      className={className}
      style={{ position: "relative", height: rows.getTotalSize() }}
      {...props}
    >
      {rows.getVirtualItems().map((row) => {
        const item = items[row.index]
        return item === undefined
          ? null
          : render(
              item,
              {
                position: "absolute",
                left: 0,
                right: 0,
                top: row.start - margin,
                height: row.size,
              },
              row.index
            )
      })}
    </div>
  )
}
