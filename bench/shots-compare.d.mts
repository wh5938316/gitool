// Types for shots-compare.mjs, for the tests that import it.

import type { Image } from "./png.mjs"

/** `[x0, y0, x1, y1]`, both ends inside. */
export type Box = Array<number>

export const GAP: number
export const MARGIN: number
export const MAX_PLACES: number

export function findChanges(
  before: Image,
  after: Image,
  options?: { gap?: number; maxPlaces?: number }
): { pixels: number; box: Box | undefined; places: Array<Box> }
export function joinNear(boxes: ReadonlyArray<Box>, gap: number): Array<Box>
export function withMargin(box: Box, width: number, height: number, margin?: number): Box
export function sideBySide(before: Image, after: Image, box: Box): Image
export function picturesIn(folder: string): Array<string>
export function variesBecause(file: string): string | undefined

export interface Differs {
  file: string
  varies: string | undefined
  /** Null when the sizes differ. */
  pixels: number | null
  box: Box | null
  size?: [[number, number], [number, number]]
  places: Array<{ file: string; box: Box; crop: Box }>
}
export interface Found {
  before: string
  after: string
  compared: number
  same: number
  differ: Array<Differs>
  varies: Array<Differs>
  notInBefore: Array<string>
  onlyBefore?: Array<string>
  changedDir: string
}
export function compareFolders(options: {
  before: string
  after: string
  files?: ReadonlyArray<string>
  out?: string
}): Found
export function report(found: Found, options?: { beforeName?: string }): Array<string>
