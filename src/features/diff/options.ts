import {
  type CodeViewLayout,
  DEFAULT_CODE_VIEW_LAYOUT,
  type VirtualFileMetrics,
} from "@pierre/diffs"

/** Themes for diffs, light and dark; which one shows follows the app's setting. */
export const DIFF_THEME = { dark: "pierre-dark", light: "pierre-light" } as const

/**
 * Files whose patch is larger than this arrive as a header with a button to load
 * the rest, so one generated or vendored file cannot stall opening the whole diff.
 *
 * Measured once per size in the app window (December 2026, on battery, 30 Hz):
 * loading a file of 0.4 / 0.8 / 1.6 / 3.2 / 7 MB on demand cost a worst frame of
 * 66 / 85 / 153 / 267 / ~500 ms, the last two as a stall during the first scroll
 * through the file. 1 MB sits between the 85 ms and 153 ms points; it was not
 * measured itself.
 */
export const DEFAULT_MAX_FILE_BYTES = 1_000_000

/**
 * Where the viewer puts its files: the library's own gaps between files and after the last one,
 * and nothing above the first. The library's default leaves 8px there (`paddingTop`, a margin
 * on its container above the first file), so an unscrolled first header sat that far down and
 * slid up by as much when scrolling (the owner pointed it out); now it is at the top, under the
 * bar of the file at the top (`TopFileBar`), which covers it exactly. The items' places are
 * worked out from the same value, so revealing a file or a line follows it.
 */
export const DIFF_LAYOUT: CodeViewLayout = { ...DEFAULT_CODE_VIEW_LAYOUT, paddingTop: 0 }

/**
 * The height of a file's header in the diff, of the bar of the file at the top, and of the
 * header row of the list beside the diff ("N files", in `src/features/staging/StagingList.tsx`
 * and `src/features/diff/FileList.tsx`, which take it from here): 36px, so that, unscrolled,
 * the bar's bottom line and the list's are one line across (the owner asked for it). The
 * viewer's own header is 44px (`calc(1lh + 3 × 8px)`); the viewer is told this one
 * (`DIFF_FILE_METRICS`, its estimate of every file's place) and its header is drawn at it
 * (`FILE_HEADER_CSS`): the two must agree, or the viewer's places for the files, and for a line
 * it scrolls to, are off.
 */
export const FILE_HEADER_HEIGHT = 36

/** The viewer's sizes of a file: its header's height (see `FILE_HEADER_HEIGHT`). */
export const DIFF_FILE_METRICS: Partial<VirtualFileMetrics> = {
  diffHeaderHeight: FILE_HEADER_HEIGHT,
}

/**
 * A file's header drawn at `FILE_HEADER_HEIGHT` (its contents centred, as the viewer centres
 * them), with a line of the list's colour at its bottom, inside that height: the bar of the
 * file at the top is such a header, and its line continues the list's.
 */
export const FILE_HEADER_CSS = `[data-diffs-header=default]{height:${FILE_HEADER_HEIGHT}px;min-height:${FILE_HEADER_HEIGHT}px;box-sizing:border-box;box-shadow:inset 0 -1px 0 var(--mp-line-2)}`
