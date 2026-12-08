/**
 * Which file the top edge of the diff's view is in: the last one whose top (where its header
 * starts) is at or above the scroll position. A file is that one from the moment its header's
 * top reaches the view's top until the next file's header's does, its end and the space after
 * it included. Above the first file (nothing is there) and below the last, the nearest one.
 *
 * `topOf(index)` gives each file's top in the viewer's scroll coordinates, in the diff's order
 * (ascending); undefined for a file the viewer does not know yet, taken as below everything.
 * A binary search: a handful of look-ups per scroll event, no layout read.
 */
export function fileAtTop(
  count: number,
  topOf: (index: number) => number | undefined,
  scrollTop: number
): number {
  if (count === 0) return -1
  let low = 0
  let high = count - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    const top = topOf(middle)
    if (top !== undefined && top <= scrollTop) low = middle
    else high = middle - 1
  }
  return low
}
