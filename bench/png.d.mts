// Types for png.mjs, for the tests that import it.

export interface Image {
  width: number
  height: number
  /** RGBA, four bytes a pixel, row by row from the top. */
  data: Uint8Array
}

export function readFilteredRows(
  bytes: Buffer,
  name?: string
): { width: number; height: number; rows: Buffer }
export function unfilter(
  filtered: { width: number; height: number; rows: Uint8Array },
  name?: string
): Image
export function readPng(bytes: Buffer, name?: string): Image
export function encodePng(image: Image): Buffer
