import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"
import { cn } from "cn"
import { useRef } from "react"

import { THUMB, useSegmentThumb } from "@/components/segment-thumb"

function Tabs({ className, ...props }: TabsPrimitive.Root.Props) {
  return (
    <TabsPrimitive.Root data-slot="tabs" className={cn("flex flex-col", className)} {...props} />
  )
}

/**
 * Magpie's segmented control: a track two pixels round its options, the chosen one on a
 * raised thumb that slides to it (`useSegmentThumb`).
 */
function TabsList({ className, children, ...props }: TabsPrimitive.List.Props) {
  const list = useRef<HTMLDivElement>(null)
  useSegmentThumb(list, "[data-active]")
  return (
    <TabsPrimitive.List
      ref={list}
      data-slot="tabs-list"
      className={cn(
        "relative inline-flex h-7 w-fit max-w-full items-center gap-0.5 rounded-lg bg-[var(--mp-seg-track)] p-0.5",
        className
      )}
      {...props}
    >
      <span aria-hidden data-seg-thumb className={THUMB} />
      {children}
    </TabsPrimitive.List>
  )
}

function TabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      className={cn(
        "mp-press relative z-[1] inline-flex h-6 min-w-0 items-center justify-center gap-1.5 rounded-md px-2.5 text-menu whitespace-nowrap text-ctl outline-none hover:text-fg-2 disabled:pointer-events-none disabled:opacity-50 data-active:font-medium data-active:text-fg",
        className
      )}
      {...props}
    />
  )
}

function TabsContent({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn("flex-1 outline-none", className)}
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent }
