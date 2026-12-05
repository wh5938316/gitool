import { type PatchFile, assignUniqueIds, parsePatch } from "@/features/diff/patch"
import type { DiffLoader } from "@/features/diff/source"
import type { ChangedFile } from "@/lib/bindings/ChangedFile"
import type { PatchStreamSummary } from "@/lib/bindings/PatchStreamSummary"

/**
 * How one load went. Every `…Ms` field ending a mark is measured from `startedAt`, a
 * `performance.now()` value; the others are durations.
 */
export type LoadTimings = {
  startedAt: number
  listedMs: number | undefined
  firstBatchMs: number | undefined
  /** All batches have arrived and been handed to the view. */
  streamedMs: number | undefined
  batches: number
  bytes: number
  /** Decoding and parsing batches, in total and the longest single batch. */
  parseMs: number
  longestParseMs: number
  /** The view taking a parsed batch in (adding items, updating the list). */
  handOverMs: number
  longestHandOverMs: number
  /** From the stream's summary. */
  gitMs: number | undefined
  truncatedFiles: number | undefined
}

export type LoadHandlers = {
  listed: (files: Array<ChangedFile>) => void
  batch: (files: Array<PatchFile>) => void
  /** `truncatedSizes`: for each file cut to its header, how large its patch is. */
  finished: (summary: PatchStreamSummary, truncatedSizes: ReadonlyMap<string, number>) => void
  failed: (message: string) => void
}

export type Load = {
  /** After this, no handler is called again; batches still arriving are dropped unparsed. */
  cancel: () => void
  /** Settles once the load has finished, failed or been cancelled. Never rejects. */
  done: Promise<void>
  timings: LoadTimings
}

const noop = () => {}

/** The text of a failure: Tauri commands reject with git's message as a string. */
export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === "string" ? error : JSON.stringify(error)
}

/**
 * The size of each file the stream cut to its header, by path. The summary names them
 * by position in the patch; `paths` holds the path of every file in the order the
 * batches brought them.
 */
export function truncatedSizes(
  summary: PatchStreamSummary,
  paths: ReadonlyArray<string>
): Map<string, number> {
  const sizes = new Map<string, number>()
  for (const { index, bytes } of summary.truncated) {
    const path = paths[index]
    if (path !== undefined) sizes.set(path, bytes)
  }
  return sizes
}

/**
 * Loads one source: the file list and the streamed patch, requested together. The list
 * answers in milliseconds, long before the first batch, and is not waited for.
 *
 * Handlers are only called while the load is current. Once it is cancelled (the view
 * moved to another source, unmounted, or started a reload) or has failed, batches of
 * its stream that are still on their way are dropped before they are even decoded, so
 * they cannot land in whatever the view shows next. The stream itself cannot be
 * stopped from the page; git runs to its end and its output is ignored.
 *
 * `finished` waits for every batch: the stream's summary can arrive before its last
 * batches, and `summary.batches` says how many there are.
 */
export function startLoad(
  loader: DiffLoader,
  maxFileBytes: number | undefined,
  handlers: LoadHandlers,
  clock: () => number = () => performance.now()
): Load {
  const timings: LoadTimings = {
    startedAt: clock(),
    listedMs: undefined,
    firstBatchMs: undefined,
    streamedMs: undefined,
    batches: 0,
    bytes: 0,
    parseMs: 0,
    longestParseMs: 0,
    handOverMs: 0,
    longestHandOverMs: 0,
    gitMs: undefined,
    truncatedFiles: undefined,
  }
  const since = () => clock() - timings.startedAt
  let current = true
  let expectedBatches: number | undefined
  let releaseBatches = noop
  const allBatches = new Promise<void>((resolve) => {
    releaseBatches = resolve
  })
  const seenIds = new Map<string, number>()
  /** Every file's path, in the order the patch has them. */
  const paths: Array<string> = []

  const stop = () => {
    current = false
    releaseBatches()
  }
  const fail = (error: unknown) => {
    if (!current) return
    stop()
    handlers.failed(messageOf(error))
  }

  const onBatch = (bytes: ArrayBuffer) => {
    if (!current) return
    try {
      timings.batches += 1
      timings.firstBatchMs ??= since()
      timings.bytes += bytes.byteLength
      const parseStarted = clock()
      const files = parsePatch(bytes)
      assignUniqueIds(files, seenIds)
      for (const file of files) paths.push(file.path)
      const parsed = clock()
      handlers.batch(files)
      const handedOver = clock()
      timings.parseMs += parsed - parseStarted
      timings.longestParseMs = Math.max(timings.longestParseMs, parsed - parseStarted)
      timings.handOverMs += handedOver - parsed
      timings.longestHandOverMs = Math.max(timings.longestHandOverMs, handedOver - parsed)
      if (expectedBatches !== undefined && timings.batches >= expectedBatches) releaseBatches()
    } catch (error) {
      fail(error)
    }
  }

  const list = loader.listFiles().then((files) => {
    if (!current) return
    timings.listedMs = since()
    handlers.listed(files)
  })
  const stream = loader.streamPatch(onBatch, maxFileBytes).then(async (summary) => {
    expectedBatches = summary.batches
    if (timings.batches >= summary.batches) releaseBatches()
    await allBatches
    return summary
  })
  const done = Promise.all([list, stream]).then(([, summary]) => {
    if (!current) return
    timings.streamedMs = since()
    timings.gitMs = summary.gitMs
    timings.truncatedFiles = summary.truncatedFiles
    try {
      handlers.finished(summary, truncatedSizes(summary, paths))
    } catch (error) {
      fail(error)
    } finally {
      stop()
    }
  }, fail)

  return { cancel: stop, done, timings }
}
