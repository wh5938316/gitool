import { type QueryClient, focusManager, onlineManager } from "@tanstack/react-query"

/**
 * What happened to the page, with when (ms since the page started): the events that make
 * the query client refetch by itself (focus, visibility, network), what the query client
 * concluded from them, and every fetch it started, by query key. A self-test that finds a
 * refetch nobody asked for can then say what started it.
 */
export type PageEvent = { atMs: number; event: string; detail?: string }

const at = () => Math.round(performance.now())

export class PageEvents {
  readonly events: Array<PageEvent> = []
  readonly initialVisibility = document.visibilityState
  readonly initialFocus = document.hasFocus()
  private readonly stops: Array<() => void> = []

  constructor() {
    const listen = (target: Window | Document, name: string, detail?: () => string) => {
      const listener = () => {
        this.events.push({ atMs: at(), event: name, detail: detail?.() })
      }
      target.addEventListener(name, listener)
      this.stops.push(() => {
        target.removeEventListener(name, listener)
      })
    }
    listen(window, "focus")
    listen(window, "blur")
    listen(document, "visibilitychange", () => document.visibilityState)
    listen(window, "online")
    listen(window, "offline")
    listen(window, "pageshow")
    listen(window, "pagehide")
    this.stops.push(
      focusManager.subscribe((focused) => {
        this.events.push({ atMs: at(), event: "query-client:focus", detail: String(focused) })
      }),
      onlineManager.subscribe((online) => {
        this.events.push({ atMs: at(), event: "query-client:online", detail: String(online) })
      })
    )
  }

  /** Records every fetch `client` starts from now on. */
  fetchesOf(client: QueryClient) {
    this.stops.push(
      client.getQueryCache().subscribe((event) => {
        if (event.type === "updated" && event.action.type === "fetch")
          this.events.push({ atMs: at(), event: "fetch", detail: event.query.queryHash })
      })
    )
  }

  /** The events from `fromMs` (page time) on. */
  since(fromMs: number): Array<PageEvent> {
    return this.events.filter((entry) => entry.atMs >= fromMs)
  }

  fetchesSince(fromMs: number): Array<PageEvent> {
    return this.since(fromMs).filter((entry) => entry.event === "fetch")
  }

  stop() {
    for (const stop of this.stops.splice(0)) stop()
  }
}

/** Started by runSelftest before anything else, so the page's first moments are in it too. */
export const earlyEvents: { current: PageEvents | undefined } = { current: undefined }
