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
