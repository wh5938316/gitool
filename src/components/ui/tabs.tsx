import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"
import { cn } from "cn"

function Tabs({ className, ...props }: TabsPrimitive.Root.Props) {
  return (
    <TabsPrimitive.Root data-slot="tabs" className={cn("flex flex-col", className)} {...props} />
  )
}

/**
 * Magpie's segmented control: a track two pixels round its options, the chosen one on a
 * raised thumb. (The thumb does not slide yet; that comes with the rest of the motion.)
 */
function TabsList({ className, ...props }: TabsPrimitive.List.Props) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(
        "inline-flex h-7 w-fit max-w-full items-center gap-0.5 rounded-lg bg-[var(--mp-seg-track)] p-0.5",
        className
      )}
      {...props}
    />
  )
}

function TabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      className={cn(
        "mp-press inline-flex h-6 min-w-0 items-center justify-center gap-1.5 rounded-md px-2.5 text-menu whitespace-nowrap text-ctl outline-none hover:text-fg-2 disabled:pointer-events-none disabled:opacity-50 data-active:bg-[var(--mp-seg-thumb)] data-active:font-medium data-active:text-fg data-active:shadow-edge",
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
