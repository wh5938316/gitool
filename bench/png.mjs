// Reads and writes the one kind of PNG the self-tests make: what WebKit's snapshot of the web
// view is saved as (src-tauri/src/selftest.rs, through NSBitmapImageRep): 8-bit RGBA, not
// interlaced. Anything else is refused by name, not guessed at. Node's own zlib does the
// compression, so no package is needed.

import { crc32, deflateSync, inflateSync } from "node:zlib"

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
/** IHDR's colour type for RGBA. */
const RGBA = 6
const CHANNELS = 4

/** The chunks of a PNG file, in order, each checked against its CRC. */
function* chunks(bytes, name) {
  let at = SIGNATURE.length
  while (at < bytes.length) {
    if (at + 12 > bytes.length) throw new Error(`${name}: a chunk is cut short at byte ${at}`)
    const length = bytes.readUInt32BE(at)
    const end = at + 12 + length
    if (end > bytes.length) throw new Error(`${name}: a chunk runs past the end of the file`)
    const type = bytes.toString("latin1", at + 4, at + 8)
    const crc = bytes.readUInt32BE(at + 8 + length)
    if (crc32(bytes.subarray(at + 4, at + 8 + length)) !== crc)
      throw new Error(`${name}: the ${type} chunk at byte ${at} fails its CRC`)
    yield { type, data: bytes.subarray(at + 8, at + 8 + length) }
    if (type === "IEND") return
    at = end
  }
  throw new Error(`${name}: no IEND chunk`)
}

/** The header and the joined, still compressed image data of a PNG. */
function parse(bytes, name) {
  if (bytes.length < SIGNATURE.length || !bytes.subarray(0, 8).equals(SIGNATURE))
    throw new Error(`${name}: not a PNG file`)
  let header
  const data = []
  for (const part of chunks(bytes, name)) {
    if (part.type === "IHDR") header = part.data
    else if (part.type === "IDAT") data.push(part.data)
    else if (part.type === "PLTE") throw new Error(`${name}: a palette image is not supported`)
  }
  if (header === undefined || header.length !== 13) throw new Error(`${name}: no IHDR chunk`)
  const width = header.readUInt32BE(0)
  const height = header.readUInt32BE(4)
  const [depth, colour, compression, filter, interlace] = header.subarray(8, 13)
  const unsupported = []
  if (depth !== 8) unsupported.push(`bit depth ${depth}`)
  if (colour !== RGBA) unsupported.push(`colour type ${colour}`)
  if (compression !== 0) unsupported.push(`compression method ${compression}`)
  if (filter !== 0) unsupported.push(`filter method ${filter}`)
  if (interlace !== 0) unsupported.push("interlacing")
  if (unsupported.length > 0)
    throw new Error(
      `${name}: ${unsupported.join(", ")} not supported (only 8-bit RGBA without interlacing, as the app's snapshots are)`
    )
  if (width === 0 || height === 0) throw new Error(`${name}: an empty image`)
  return { width, height, compressed: Buffer.concat(data) }
}

/**
 * The rows of a PNG's image data as they were filtered, each led by its filter byte: equal for
 * two files whose pixels are equal when one encoder wrote both, so a comparison can stop here.
 */
export function readFilteredRows(bytes, name = "picture") {
  const { width, height, compressed } = parse(bytes, name)
  const rows = inflateSync(compressed)
  const expected = height * (width * CHANNELS + 1)
  if (rows.length !== expected)
    throw new Error(`${name}: ${rows.length} bytes of image data, ${expected} expected`)
  return { width, height, rows }
}

/** The predictor Paeth chose for one byte (PNG specification, 9.4). */
function paeth(left, up, upLeft) {
  const estimate = left + up - upLeft
  const toLeft = Math.abs(estimate - left)
  const toUp = Math.abs(estimate - up)
  const toUpLeft = Math.abs(estimate - upLeft)
  if (toLeft <= toUp && toLeft <= toUpLeft) return left
  return toUp <= toUpLeft ? up : upLeft
}

/** Undoes the filters of the rows `readFilteredRows` gives: RGBA, four bytes a pixel. */
export function unfilter({ width, height, rows }, name = "picture") {
  const stride = width * CHANNELS
  const pixels = new Uint8Array(height * stride)
  for (let y = 0; y < height; y += 1) {
    const kind = rows[y * (stride + 1)]
    const from = y * (stride + 1) + 1
    const at = y * stride
    const above = at - stride
    switch (kind) {
      case 0:
        pixels.set(rows.subarray(from, from + stride), at)
        break
      case 1:
        for (let x = 0; x < stride; x += 1)
          pixels[at + x] = rows[from + x] + (x < CHANNELS ? 0 : pixels[at + x - CHANNELS])
        break
      case 2:
        for (let x = 0; x < stride; x += 1)
          pixels[at + x] = rows[from + x] + (y === 0 ? 0 : pixels[above + x])
        break
      case 3:
        for (let x = 0; x < stride; x += 1) {
          const left = x < CHANNELS ? 0 : pixels[at + x - CHANNELS]
          const up = y === 0 ? 0 : pixels[above + x]
          pixels[at + x] = rows[from + x] + ((left + up) >> 1)
        }
        break
      case 4:
        for (let x = 0; x < stride; x += 1) {
          const left = x < CHANNELS ? 0 : pixels[at + x - CHANNELS]
          const up = y === 0 ? 0 : pixels[above + x]
          const upLeft = y === 0 || x < CHANNELS ? 0 : pixels[above + x - CHANNELS]
          pixels[at + x] = rows[from + x] + paeth(left, up, upLeft)
        }
        break
      default:
        throw new Error(`${name}: row ${y} has filter type ${kind}, which PNG does not have`)
    }
  }
  return { width, height, data: pixels }
}

/** A PNG's pixels: `{ width, height, data }`, `data` RGBA row by row, top first. */
export function readPng(bytes, name = "picture") {
  return unfilter(readFilteredRows(bytes, name), name)
}

function chunk(type, data) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, "latin1")
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, tail])
}

/**
 * An image as an 8-bit RGBA PNG, marked sRGB like the snapshots it is cut from. Each row takes
 * the filter that leaves the smallest sum of bytes (the specification's suggested heuristic).
 */
export function encodePng({ width, height, data }) {
  const stride = width * CHANNELS
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1)
    throw new Error(`cannot write an image of ${width}x${height}`)
  if (data.length !== height * stride)
    throw new Error(`${data.length} bytes for a ${width}x${height} RGBA image`)
  const rows = Buffer.alloc(height * (stride + 1))
  const candidate = new Uint8Array(stride)
  const best = new Uint8Array(stride)
  for (let y = 0; y < height; y += 1) {
    const at = y * stride
    let bestKind = 0
    let bestCost = Infinity
    for (let kind = 0; kind <= 4; kind += 1) {
      let cost = 0
      for (let x = 0; x < stride; x += 1) {
        const value = data[at + x]
        const left = x < CHANNELS ? 0 : data[at + x - CHANNELS]
        const up = y === 0 ? 0 : data[at + x - stride]
        const upLeft = y === 0 || x < CHANNELS ? 0 : data[at + x - stride - CHANNELS]
        const predicted =
          kind === 0
            ? 0
            : kind === 1
              ? left
              : kind === 2
                ? up
                : kind === 3
                  ? (left + up) >> 1
                  : paeth(left, up, upLeft)
        const byte = (value - predicted) & 0xff
        candidate[x] = byte
        cost += byte < 128 ? byte : 256 - byte
      }
      if (cost < bestCost) {
        bestCost = cost
        bestKind = kind
        best.set(candidate)
      }
    }
    rows[y * (stride + 1)] = bestKind
    rows.set(best, y * (stride + 1) + 1)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, RGBA, 0, 0, 0], 8)
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    // Rendering intent 0 (perceptual), as the snapshots say.
    chunk("sRGB", Buffer.from([0])),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ])
}
