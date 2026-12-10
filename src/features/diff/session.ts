import type {
  CodeView as CodeViewInstance,
  CodeViewDiffItem,
  FileDiffMetadata,
} from "@pierre/diffs"
import type { CodeViewHandle } from "@pierre/diffs/react"
import { createRef } from "react"

import { affectedBy, autoReloadGap } from "@/features/diff/auto-reload"
import { liveDiffs } from "@/features/diff/live"
import { type Load, type LoadTimings, messageOf, startLoad } from "@/features/diff/load"
import { type PatchFile, parsePatch, toDiffItem } from "@/features/diff/patch"
import { withoutPlaceholderLine } from "@/features/diff/placeholder"
import { type ShownItem, planReload } from "@/features/diff/reload"
import { type DiffLoader, type DiffSource, followsDisk, whereOf } from "@/features/diff/source"
import {
  type DiffState,
  entryFor,
  entryKept,
  filesListed,
  fullLoadFailed,
  fullLoadFinished,
  fullLoadStarted,
  initialDiffState,
  loadFailed,
  patchArrived,
  sizesKnown,
  streamFinished,
} from "@/features/diff/state"
import { createStore } from "@/features/diff/store"
import { fileAtTop } from "@/features/diff/top-file"
import { HERE, type Where, whereKey } from "@/features/machines/where"
import { i18n, t } from "@/i18n"
import type { RepositoryChange } from "@/lib/bindings/RepositoryChange"

const noop = () => {}

/** A file whose header starts this close below the top of the view counts as shown. */
const CURRENT_FILE_SLACK_PX = 8

/** How often, at most, scrolling updates which file the list marks as current. */
const CURRENT_FILE_INTERVAL_MS = 120

/** For the benchmark and the self-test: what the view is doing, and a way to drive it. */
export type DiffViewProbe = {
  /** The diff's scroll container. */
  scroller: () => HTMLElement | null
  /** Marks of the first load; see `LoadTimings`. */
  timings: () => LoadTimings | undefined
  /** Settles once the first load has finished or failed. */
  loaded: () => Promise<void>
  state: () => DiffState
  /** The files in the diff, in its order. */
  items: () => Array<{ id: string; path: string; lines: number }>
  /** Scrolls the diff so that its `index`-th file is at the top. */
  jumpTo: (index: number) => void
  /** Items currently in the DOM, with their host elements. */
  renderedItems: () => Array<{ id: string; element: HTMLElement }>
  /** What a file's "Load diff" button does, for when the item is not drawn. */
  loadFull: (path: string) => Promise<void>
  /**
   * Automatic refreshes so far: fingerprints compared after a change on disk or a regained
   * focus, and reloads they led to.
   */
  autoRefresh: () => { checks: number; reloads: number }
  /** The latest automatic reloads, oldest first, as each one started (at most 100). */
  autoReloads: () => Array<AutoReload>
  /** How the last load went; undefined before the first has ended. */
  lastLoad: () => { endedAt: number; ms: number; bytes: number } | undefined
  /** Nothing automatic is running, waiting or due: no check, timer or load. */
  autoSettled: () => boolean
  /** The fingerprint of what is shown; undefined while not known. */
  shownFingerprint: () => string | undefined
}

/** One automatic reload, as it started. Times are `performance.now()` milliseconds. */
export type AutoReload = {
  startedAt: number
  /** Since the load before it ended. */
  sinceLastLoadMs: number
  /** The least time `autoReloadGap` asked for after that load. */
  gapMs: number
  /** Whether a load was still running: never, by design. */
  duringLoad: boolean
}

const AUTO_RELOADS_KEPT = 100

export type DiffViewHandle = {
  /**
   * Fetches everything again and swaps it in at the end, so the old diff stays on
   * screen meanwhile; unchanged files keep their item, highlighting and scroll position.
   */
  reload: () => Promise<void>
  /** Scrolls the diff to a file, as clicking it in the list does. */
  revealFile: (path: string) => void
  probe: DiffViewProbe
}

/**
 * Everything one diff view of one source does that is not drawing: loading, keeping
 * the file list's state, owning the CodeView's items, reloading. A view for another
 * source is a new session; nothing carries over.
 *
 * CodeView items are owned imperatively (added and updated through its handle), not
 * through React state, so a batch of 50 files never re-renders the diff.
 */
export class DiffSession {
  readonly state = createStore<DiffState>(initialDiffState)
  /** The file whose part of the diff is at the top of the view. */
  readonly currentPath = createStore<string | undefined>(undefined)
  /**
   * The item the top edge of the view is in, exactly, for the bar of the file at the top (see
   * `TopFileBar`): updated on every scroll event, set only when it changes.
   */
  readonly topItem = createStore<string | undefined>(undefined)
  readonly codeView = createRef<CodeViewHandle<undefined, undefined>>()
  readonly scroller = createRef<HTMLDivElement>()
  readonly handle: DiffViewHandle

  private load: Load | undefined
  private alive = false
  /** Moves whenever the items are replaced wholesale; older answers are then stale. */
  private generation = 0
  private shown = new Map<string, ShownItem>()
  /**
   * The item each file object shows, for whoever draws on the rows (the staging marks): the
   * viewer's renderers know a row's file object, not its item.
   */
  private itemOfFile = new WeakMap<FileDiffMetadata, string>()
  /** Item ids in the order the diff shows them. */
  private order: Array<string> = []
  /** A file clicked before its patch arrived; revealed when it does. */
  private pendingReveal: string | undefined
  private resolveFirstLoad: () => void = noop
  private readonly firstLoad = new Promise<void>((resolve) => {
    this.resolveFirstLoad = resolve
  })
  private firstTimings: LoadTimings | undefined
  private scrollTimer: ReturnType<typeof setTimeout> | undefined
  private latestScroll: { scrollTop: number; viewer: CodeViewInstance } | undefined

  /** A load (first or reload) is running. */
  private loading = false
  /** When the last load ended, how long it took and how large its patch was. */
  private lastLoad: { endedAt: number; ms: number; bytes: number } | undefined
  /**
   * The fingerprint of what the current items were loaded from, taken before their patch
   * was read (see `PatchStreamOptions.fingerprint`): a change during a load always shows
   * as a difference afterwards. Undefined: not known.
   */
  private shownFingerprint: string | undefined
  /** Moves with every fingerprint asked for; an older answer is then stale. */
  private fingerprintAsk = 0
  private autoRunning = false
  /** A change arrived while busy or held back: check once more when free. */
  private autoAgain = false
  private autoTimer: ReturnType<typeof setTimeout> | undefined
  private readonly autoCounts = { checks: 0, reloads: 0 }
  private readonly autoLog: Array<AutoReload> = []

  private readonly loader: DiffLoader
  /** What the session shows, when known: decides which changes on disk concern it. */
  private readonly source: DiffSource | undefined
  /** Files over this many bytes arrive cut to their header; undefined means no limit. */
  readonly maxFileBytes: number | undefined

  /** What each file goes through before the viewer gets it (`DiffStaging.prepareFile`). */
  private readonly prepare: (file: PatchFile) => PatchFile

  constructor(
    loader: DiffLoader,
    maxFileBytes: number | undefined,
    source?: DiffSource,
    prepare: (file: PatchFile) => PatchFile = (file) => file
  ) {
    this.loader = loader
    this.source = source
    this.maxFileBytes = maxFileBytes
    this.prepare = prepare
    this.handle = {
      reload: () => this.reload(),
      revealFile: (path) => {
        this.revealFile(path)
      },
      probe: {
        scroller: () => this.scroller.current,
        timings: () => this.firstTimings,
        loaded: () => this.firstLoad,
        state: () => this.state.get(),
        items: () =>
          this.order.flatMap((id) => {
            const shown = this.shown.get(id)
            return shown === undefined
              ? []
              : [{ id, path: shown.path, lines: shown.item.fileDiff.unifiedLineCount }]
          }),
        jumpTo: (index) => {
          const id = this.order[index]
          if (id !== undefined) this.scrollToItem(id)
        },
        renderedItems: () =>
          (this.codeView.current?.getInstance()?.getRenderedItems() ?? []).map(
            ({ id, element }) => ({ id, element })
          ),
        loadFull: (path) => this.loadFull(path),
        autoRefresh: () => ({ ...this.autoCounts }),
        autoReloads: () => [...this.autoLog],
        lastLoad: () => this.lastLoad,
        autoSettled: () =>
          !this.loading && !this.autoRunning && !this.autoAgain && this.autoTimer === undefined,
        shownFingerprint: () => this.shownFingerprint,
      },
    }
  }

  /** Starts the first load. Called again after `dispose` (React's StrictMode does that). */
  start(): void {
    this.alive = true
    liveDiffs.add(this)
    i18n.on("languageChanged", this.prepareAgain)
    this.load?.cancel()
    this.forgetFingerprint()
    this.loading = true
    const load = startLoad(this.loader, this.maxFileBytes, {
      listed: (files) => {
        this.state.update((state) => filesListed(state, files))
      },
      batch: (files) => {
        this.showBatch(files)
      },
      finished: (summary, sizes) => {
        this.state.update((state) => sizesKnown(streamFinished(state), sizes))
        this.shownFingerprint = summary.fingerprint ?? undefined
      },
      failed: (message) => {
        this.state.update((state) => loadFailed(state, message))
      },
    })
    this.load = load
    this.firstTimings = load.timings
    void load.done.then(() => {
      if (this.load !== load) return
      this.loadEnded(load)
      this.resolveFirstLoad()
    })
  }

  dispose(): void {
    this.alive = false
    liveDiffs.delete(this)
    i18n.off("languageChanged", this.prepareAgain)
    this.generation += 1
    this.load?.cancel()
    this.loading = false
    clearTimeout(this.scrollTimer)
    clearTimeout(this.autoTimer)
    this.autoTimer = undefined
  }

  /**
   * Whether a change the file watcher of the machine `where` reported can concern what this
   * view shows: never one of another machine, whatever its paths.
   */
  concernedBy(change: RepositoryChange, where: Where): boolean {
    return this.source !== undefined && this.isOn(where) && affectedBy(this.source, change)
  }

  /** Whether what this view shows is on the machine `where` (one without a source is here). */
  isOn(where: Where): boolean {
    return whereKey(this.source === undefined ? HERE : whereOf(this.source)) === whereKey(where)
  }

  /**
   * After a change on disk (or a regained focus): compares the fingerprint of the source
   * with that of what is shown and reloads, keeping the screen as it is, only when they
   * differ. Never while a load runs, and never sooner after the last load than
   * `autoReloadGap` allows; what arrives meanwhile is checked once, afterwards.
   */
  refreshIfChanged(): void {
    if (!this.alive || (this.source !== undefined && !followsDisk(this.source))) return
    if (this.autoRunning || this.loading) {
      this.autoAgain = true
      return
    }
    const last = this.lastLoad
    const wait =
      last === undefined ? 0 : last.endedAt + autoReloadGap(last.ms, last.bytes) - performance.now()
    if (wait > 0) {
      this.autoTimer ??= setTimeout(() => {
        this.autoTimer = undefined
        this.refreshIfChanged()
      }, wait)
      return
    }
    this.autoRunning = true
    void this.checkAndReload().finally(() => {
      this.autoRunning = false
      if (this.autoAgain) {
        this.autoAgain = false
        this.refreshIfChanged()
      }
    })
  }

  private async checkAndReload(): Promise<void> {
    this.autoCounts.checks += 1
    const ask = ++this.fingerprintAsk
    const fingerprint = await this.loader.fingerprint().catch(() => undefined)
    // A manual reload asked for its own meanwhile, or the view went away.
    if (!this.alive || ask !== this.fingerprintAsk) return
    if (fingerprint !== undefined && fingerprint === this.shownFingerprint) return
    // What is shown is not replaced until the reload ends; it then brings its own
    // fingerprint, taken before its patch was read.
    this.autoCounts.reloads += 1
    const now = performance.now()
    const last = this.lastLoad
    this.autoLog.push({
      startedAt: now,
      sinceLastLoadMs: last === undefined ? -1 : now - last.endedAt,
      gapMs: last === undefined ? 0 : autoReloadGap(last.ms, last.bytes),
      duringLoad: this.loading,
    })
    if (this.autoLog.length > AUTO_RELOADS_KEPT) this.autoLog.shift()
    await this.startReload()
  }

  /**
   * Before a load that replaces everything: what is shown has no known fingerprint until
   * the load brings one, and a check still waiting for its answer must not act on it.
   */
  private forgetFingerprint(): void {
    this.fingerprintAsk += 1
    this.shownFingerprint = undefined
  }

  private loadEnded(load: Load): void {
    const now = performance.now()
    this.loading = false
    this.lastLoad = {
      endedAt: now,
      ms: load.timings.streamedMs ?? now - load.timings.startedAt,
      bytes: load.timings.bytes,
    }
    if (this.autoAgain && !this.autoRunning) {
      this.autoAgain = false
      this.refreshIfChanged()
    }
  }

  private showBatch(files: Array<PatchFile>): void {
    const view = this.codeView.current
    if (view === null) throw new Error("the diff received files before its viewer was mounted")
    const items = files.map((arrived) => {
      const file = this.prepare(arrived)
      const item = toDiffItem(file)
      this.shown.set(file.id, { item, path: file.path, header: file.header, loadedInFull: false })
      this.itemOfFile.set(item.fileDiff, file.id)
      this.order.push(file.id)
      return item
    })
    view.addItems(items)
    this.retrackTopItem()
    this.state.update((state) => patchArrived(state, files))
    if (this.pendingReveal !== undefined) {
      const itemId = entryFor(this.state.get(), this.pendingReveal)?.itemId
      if (itemId !== undefined) {
        this.pendingReveal = undefined
        this.scrollToItem(itemId)
      }
    }
  }

  private scrollToItem(id: string): void {
    this.codeView.current?.scrollTo({ type: "item", id, align: "start", behavior: "instant" })
  }

  revealFile(path: string): void {
    const entry = entryFor(this.state.get(), path)
    if (entry === undefined) return
    this.currentPath.set(path)
    if (entry.itemId !== undefined && this.shown.has(entry.itemId)) {
      this.pendingReveal = undefined
      this.scrollToItem(entry.itemId)
    } else if (entry.kind === "pending") {
      this.pendingReveal = path
    }
  }

  /** Path of the file an item shows. */
  pathOf(itemId: string): string | undefined {
    return this.shown.get(itemId)?.path
  }

  /** The item that shows a file object, while it is shown. */
  itemIdOf(fileDiff: FileDiffMetadata): string | undefined {
    return this.itemOfFile.get(fileDiff)
  }

  /**
   * What an item shows: its file's path, its section's header (whose `index` line names the
   * versions compared) and its parsed file.
   */
  shownItem(
    itemId: string
  ): { path: string; header: string; fileDiff: FileDiffMetadata } | undefined {
    const shown = this.shown.get(itemId)
    return shown === undefined
      ? undefined
      : { path: shown.path, header: shown.header, fileDiff: shown.item.fileDiff }
  }

  /**
   * Scrolls the diff to an item, by its id: two sections of one path (a deletion and an
   * untracked file of the same name) are two items, which `revealFile` cannot tell apart.
   */
  revealItem(itemId: string): void {
    const shown = this.shown.get(itemId)
    if (shown === undefined) return
    this.currentPath.set(shown.path)
    this.pendingReveal = undefined
    this.scrollToItem(itemId)
  }

  /** Scrolls the diff so that one line of an item is in the middle of the view. */
  revealLine(itemId: string, side: "deletions" | "additions", lineNumber: number): void {
    const shown = this.shown.get(itemId)
    if (shown === undefined) return
    this.currentPath.set(shown.path)
    this.codeView.current?.scrollTo({
      type: "line",
      id: itemId,
      lineNumber,
      side,
      align: "center",
      behavior: "instant",
    })
  }

  /** The viewer, once it is mounted. */
  viewer(): CodeViewInstance | undefined {
    return this.codeView.current?.getInstance()
  }

  /**
   * Prepares again the files that were given a stand-in line (`DiffStaging.prepareFile`, see
   * `placeholder.ts`), from the files as they came: its words are the interface's, so this runs
   * when the language changes. Only those items change; nothing is read again.
   */
  readonly prepareAgain = (): void => {
    for (const [id, shown] of this.shown) {
      const arrived = withoutPlaceholderLine(shown.item.fileDiff)
      if (arrived === undefined) continue
      const file = this.prepare(arrived)
      const item = { ...toDiffItem(file), id, version: (shown.item.version ?? 0) + 1 }
      this.shown.set(id, { ...shown, item })
      this.itemOfFile.set(item.fileDiff, id)
      this.codeView.current?.updateItem(item)
    }
  }

  /**
   * Fetches the whole patch of a file that arrived cut to its header by the size
   * limit, and puts it in place of the header.
   */
  async loadFull(path: string): Promise<void> {
    const entry = entryFor(this.state.get(), path)
    const itemId = entry?.itemId
    if (!this.alive || entry === undefined || itemId === undefined) return
    if (entry.fullLoad.state === "loading") return
    const generation = this.generation
    // Whether nothing replaced the items since the request: a reload that did decides
    // afresh what this file shows.
    const stillCurrent = () => this.alive && generation === this.generation
    this.state.update((state) => fullLoadStarted(state, path))
    try {
      // A renamed file is asked for with where it came from, so that git describes the
      // rename rather than an added file; the answer can then hold a section for each
      // path, and the one for this path is the one to show.
      const bytes = await this.loader.filePatch(path, entry.previousPath)
      if (!stillCurrent()) return
      const sections = parsePatch(bytes)
      const found = sections.find((section) => section.path === path) ?? sections[0]
      // Shown in red in the file's header, so in the interface's language.
      if (found === undefined) throw new Error(t("diff.note.gone"))
      const file = this.prepare(found)
      const shown = this.shown.get(itemId)
      if (shown === undefined) return
      const item = { ...toDiffItem(file), id: itemId, version: (shown.item.version ?? 0) + 1 }
      this.shown.set(itemId, { item, path, header: file.header, loadedInFull: true })
      this.itemOfFile.set(item.fileDiff, itemId)
      this.codeView.current?.updateItem(item)
      this.retrackTopItem()
      this.state.update((state) => fullLoadFinished(state, path, file))
    } catch (error) {
      if (stillCurrent())
        this.state.update((state) => fullLoadFailed(state, path, messageOf(error)))
    }
  }

  reload(): Promise<void> {
    if (!this.alive) return Promise.resolve()
    // A check still waiting for its answer must not start a second reload.
    this.fingerprintAsk += 1
    return this.startReload()
  }

  private startReload(): Promise<void> {
    if (!this.alive) return Promise.resolve()
    this.load?.cancel()
    this.loading = true
    let next = initialDiffState
    const files: Array<PatchFile> = []
    const load = startLoad(this.loader, this.maxFileBytes, {
      listed: (listed) => {
        next = filesListed(next, listed)
      },
      batch: (batch) => {
        files.push(...batch)
        next = patchArrived(next, batch)
      },
      finished: (summary, sizes) => {
        this.applyReload(sizesKnown(streamFinished(next), sizes), files)
        this.shownFingerprint = summary.fingerprint ?? undefined
      },
      failed: (message) => {
        // Keep showing what was there and say that it could not be refreshed. A first
        // load this reload cut short has nothing to show, so that one counts as failed.
        this.state.update((state) =>
          state.phase === "loading" ? loadFailed(state, message) : { ...state, error: message }
        )
      },
    })
    this.load = load
    // A reload can supersede the first load; whoever waits for that waits for this.
    void load.done.then(() => {
      if (this.load === load) this.loadEnded(load)
      this.resolveFirstLoad()
    })
    return load.done
  }

  private applyReload(next: DiffState, files: Array<PatchFile>): void {
    // An unchanged file keeps its item (and the prepared file object in it): judged by header.
    const plan = planReload(this.shown, files.map(this.prepare))
    this.generation += 1
    this.codeView.current?.getInstance()?.setItems(plan.items)
    this.shown = plan.shown
    for (const [id, shown] of plan.shown) this.itemOfFile.set(shown.item.fileDiff, id)
    this.order = plan.items.map((item) => item.id)
    this.retrackTopItem()
    const before = this.state.get()
    let state = next
    for (const path of plan.keptInFull) {
      const previous = entryFor(before, path)
      if (previous !== undefined) state = entryKept(state, previous)
    }
    this.state.set(state)
    for (const path of plan.refetch) void this.loadFull(path)
  }

  /**
   * Given to CodeView's `onScroll` (a passive listener of the viewer's own). Cheap: the file at
   * the top is a binary search over the viewer's own places for the items (no layout read), set
   * only when it changes; the file list's mark is worked out at most every 120 ms.
   */
  readonly onScroll = (scrollTop: number, viewer: CodeViewInstance) => {
    this.trackTopItem(scrollTop, viewer)
    this.latestScroll = { scrollTop, viewer }
    if (this.scrollTimer !== undefined) return
    this.scrollTimer = setTimeout(() => {
      this.scrollTimer = undefined
      this.trackCurrentFile()
    }, CURRENT_FILE_INTERVAL_MS)
  }

  /** The item the top of the view is in, at `scrollTop` (see `fileAtTop`). */
  private trackTopItem(scrollTop: number, viewer: CodeViewInstance | undefined): void {
    const index =
      viewer === undefined
        ? this.order.length > 0
          ? 0
          : -1
        : fileAtTop(
            this.order.length,
            (at) => viewer.getTopForItem(this.order[at] ?? ""),
            scrollTop
          )
    const id = index === -1 ? undefined : this.order[index]
    if (id !== this.topItem.get()) this.topItem.set(id)
  }

  /** The file at the top again, after the items changed without a scroll (a load, a reload). */
  private retrackTopItem(): void {
    const viewer = this.viewer()
    this.trackTopItem(viewer?.getScrollTop() ?? 0, viewer)
  }

  /** The items' ids in the order the diff shows them. */
  itemOrder(): ReadonlyArray<string> {
    return this.order
  }

  /** The viewer's item for an id, while it is shown: for the bar of the file at the top. */
  diffItem(itemId: string): CodeViewDiffItem | undefined {
    return this.shown.get(itemId)?.item
  }

  /** Finds the last item that starts at or above the top of the view (binary search). */
  private trackCurrentFile(): void {
    const latest = this.latestScroll
    if (latest === undefined || this.order.length === 0) return
    const { scrollTop, viewer } = latest
    let low = 0
    let high = this.order.length - 1
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      const top = viewer.getTopForItem(this.order[middle] ?? "")
      if (top !== undefined && top <= scrollTop + CURRENT_FILE_SLACK_PX) low = middle
      else high = middle - 1
    }
    const path = this.shown.get(this.order[low] ?? "")?.path
    if (path !== undefined) this.currentPath.set(path)
  }
}
