import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { crc32, deflateSync } from "node:zlib"

import { afterEach, describe, expect, it } from "vitest"

import { encodePng, readFilteredRows, readPng } from "../bench/png.mjs"
import {
  MARGIN,
  compareFolders,
  findChanges,
  joinNear,
  report,
  sideBySide,
  variesBecause,
  withMargin,
} from "../bench/shots-compare.mjs"

// Comparing two folders of `shots` pictures without a window: the PNG reading and writing
// (only the kind the app's snapshots are), where two pictures differ and how the changes are
// cut out, on pictures made here.

type Image = { width: number; height: number; data: Uint8Array }

/** A picture of one colour, with `paint` drawing rectangles on it. */
function picture(width: number, height: number, colour = [240, 240, 244, 255]): Image {
  const data = new Uint8Array(width * height * 4)
  for (let at = 0; at < data.length; at += 4) data.set(colour, at)
  return { width, height, data }
}

function paint(image: Image, [x0, y0, x1, y1]: Array<number>, colour = [20, 20, 30, 255]) {
  const copy = { ...image, data: new Uint8Array(image.data) }
  for (let y = y0 ?? 0; y <= (y1 ?? 0); y += 1)
    for (let x = x0 ?? 0; x <= (x1 ?? 0); x += 1) copy.data.set(colour, (y * image.width + x) * 4)
  return copy
}

/**
 * A 1×1 PNG made by hand, to try what the reader refuses: `rows` is its image data before
 * compression (a filter byte and RGBA), split over two IDAT chunks as the snapshots' is over
 * several, with an sRGB chunk before it as theirs has.
 */
function handMade({
  colour = 6,
  interlace = 0,
  depth = 8,
  badCrc = false,
  rows = [0, 1, 2, 3, 4],
} = {}) {
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(body.length, 0)
    head.write(type, 4, "latin1")
    const tail = Buffer.alloc(4)
    tail.writeUInt32BE((crc32(Buffer.concat([head.subarray(4), body])) ^ (badCrc ? 1 : 0)) >>> 0, 0)
    return Buffer.concat([head, body, tail])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(1, 0)
  header.writeUInt32BE(1, 4)
  header.set([depth, colour, 0, 0, interlace], 8)
  const data = deflateSync(Buffer.from(rows))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("sRGB", Buffer.from([0])),
    chunk("IDAT", data.subarray(0, 3)),
    chunk("IDAT", data.subarray(3)),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

const folders: Array<string> = []
afterEach(() => {
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true })
})
const write = (dir: string, file: string, image: Image) =>
  writeFileSync(join(dir, file), encodePng(image))

function folder(): string {
  const made = mkdtempSync(join(tmpdir(), "gitool-shots-compare-"))
  folders.push(made)
  return made
}

describe("the PNG reader and writer", () => {
  it("reads back what it writes, pixel for pixel", () => {
    // A gradient, flat runs and noise, so that the rows take different filters.
    const image = picture(37, 23)
    for (let at = 0; at < image.data.length; at += 4) {
      const pixel = at / 4
      const x = pixel % 37
      image.data.set(
        x < 12
          ? [x * 9, 40, 40, 255]
          : x < 24
            ? [200, 200, 200, 255]
            : [(pixel * pixel) % 251, (pixel * 7) % 256, pixel % 256, 255 - (pixel % 3)],
        at
      )
    }
    const written = encodePng(image)
    const { rows } = readFilteredRows(written)
    const filters = new Set(Array.from({ length: 23 }, (_, y) => rows[y * (37 * 4 + 1)]))
    expect(filters.size).toBeGreaterThanOrEqual(3)
    const back = readPng(written)
    expect([back.width, back.height]).toEqual([37, 23])
    expect(Buffer.from(back.data).equals(Buffer.from(image.data))).toBe(true)
  })

  it("reads a picture made by hand, in several data chunks", () => {
    expect([...readPng(handMade()).data]).toEqual([1, 2, 3, 4])
    // The "up" filter on the first row: nothing above, so the bytes as they are.
    expect([...readPng(handMade({ rows: [2, 5, 6, 7, 8] })).data]).toEqual([5, 6, 7, 8])
  })

  it("refuses what the app's snapshots are not, by name", () => {
    expect(() => readPng(Buffer.from("not a picture"))).toThrow(/not a PNG/)
    expect(() => readPng(handMade({ colour: 2 }))).toThrow(/colour type 2 not supported/)
    expect(() => readPng(handMade({ interlace: 1 }))).toThrow(/interlacing not supported/)
    expect(() => readPng(handMade({ depth: 16 }))).toThrow(/bit depth 16 not supported/)
    expect(() => readPng(handMade({ badCrc: true }))).toThrow(/fails its CRC/)
    expect(() => readPng(handMade({ rows: [0, 1, 2, 3] }))).toThrow(/bytes of image data/)
    expect(() => readPng(handMade({ rows: [7, 1, 2, 3, 4] }))).toThrow(/filter type 7/)
  })
})

describe("finding what changed", () => {
  const before = picture(400, 300)

  it("finds nothing in the same picture", () => {
    expect(findChanges(before, picture(400, 300))).toEqual({
      pixels: 0,
      box: undefined,
      places: [],
    })
  })

  it("gives the box of one change exactly", () => {
    const after = paint(before, [100, 50, 119, 59])
    expect(findChanges(before, after)).toEqual({
      pixels: 200,
      box: [100, 50, 119, 59],
      places: [[100, 50, 119, 59]],
    })
  })

  it("keeps changes far apart as places of their own, and joins near ones", () => {
    // Two words of a line (a few pixels apart) and a time across the window.
    const after = paint(
      paint(paint(before, [10, 10, 39, 19]), [45, 10, 80, 19]),
      [300, 250, 340, 260]
    )
    const found = findChanges(before, after)
    expect(found.box).toEqual([10, 10, 340, 260])
    expect(found.places).toEqual([
      [10, 10, 80, 19],
      [300, 250, 340, 260],
    ])
    // Exactly the gap apart is apart; one pixel less is joined.
    expect(
      joinNear(
        [
          [0, 0, 9, 9],
          [58, 0, 60, 9],
        ],
        48
      )
    ).toEqual([
      [0, 0, 9, 9],
      [58, 0, 60, 9],
    ])
    expect(
      joinNear(
        [
          [0, 0, 9, 9],
          [57, 0, 60, 9],
        ],
        48
      )
    ).toEqual([[0, 0, 60, 9]])
  })

  it("joins the nearest first when there are too many places, and all of them at last", () => {
    // A column of hashes, a row every 60 pixels (51 empty between, more than the gap of 48),
    // and one change far off to the left.
    const tall = picture(400, 600)
    let after = tall
    for (let row = 0; row < 8; row += 1)
      after = paint(after, [350, 10 + row * 60, 380, 18 + row * 60])
    after = paint(after, [10, 100, 30, 110])
    expect(findChanges(tall, after, { maxPlaces: 20 }).places).toHaveLength(9)
    const found = findChanges(tall, after, { maxPlaces: 3 })
    expect(found.box).toEqual([10, 10, 380, 438])
    expect(found.places).toEqual([
      [350, 10, 380, 438],
      [10, 100, 30, 110],
    ])
    // A limit of one: one box around everything.
    expect(findChanges(tall, after, { maxPlaces: 1 }).places).toEqual([[10, 10, 380, 438]])
  })

  it("puts the same box of both side by side, at their own pixels", () => {
    const after = paint(before, [100, 50, 119, 59], [255, 0, 0, 255])
    const crop = withMargin([100, 50, 119, 59], 400, 300)
    expect(crop).toEqual([100 - MARGIN, 50 - MARGIN, 119 + MARGIN, 59 + MARGIN])
    expect(withMargin([2, 3, 398, 298], 400, 300)).toEqual([0, 0, 399, 299])
    const both = sideBySide(before, after, crop)
    const width = 20 + 2 * MARGIN
    expect([both.width, both.height]).toEqual([width * 2 + 4, 10 + 2 * MARGIN])
    const at = (x: number, y: number) => [
      ...both.data.subarray((y * both.width + x) * 4, (y * both.width + x) * 4 + 4),
    ]
    expect(at(MARGIN, MARGIN)).toEqual([240, 240, 244, 255])
    expect(at(width + 1, MARGIN)).toEqual([255, 0, 255, 255])
    expect(at(width + 4 + MARGIN, MARGIN)).toEqual([255, 0, 0, 255])
  })
})

describe("comparing two folders", () => {
  it("lists what differs, apart from what is known to vary, and cuts it out", () => {
    const before = folder()
    const after = folder()
    const out = folder()
    const base = picture(200, 120)
    write(before, "light-02-branches-default.png", base)
    write(after, "light-02-branches-default.png", base)
    write(before, "dark-07-branches-hover-card.png", base)
    write(after, "dark-07-branches-hover-card.png", paint(base, [20, 30, 39, 34]))
    // The time in it varies from run to run (src/bench/shots-states.ts).
    write(before, "zh-Hans-light-82-sessions-count-tooltip.png", base)
    write(after, "zh-Hans-light-82-sessions-count-tooltip.png", paint(base, [150, 90, 170, 99]))
    write(after, "light-99-new-picture.png", base)
    write(before, "light-98-old-picture.png", base)
    mkdirSync(join(out, "changed"))
    writeFileSync(join(out, "changed", "left-over.1.png"), "from an earlier comparison")

    const found = compareFolders({ before, after, out })
    expect(found.compared).toBe(3)
    expect(found.same).toBe(1)
    expect(found.differ.map((entry) => [entry.file, entry.pixels, entry.box])).toEqual([
      ["dark-07-branches-hover-card.png", 100, [20, 30, 39, 34]],
    ])
    expect(found.varies.map((entry) => entry.file)).toEqual([
      "zh-Hans-light-82-sessions-count-tooltip.png",
    ])
    expect(found.notInBefore).toEqual(["light-99-new-picture.png"])
    expect(found.onlyBefore).toEqual(["light-98-old-picture.png"])
    expect(readdirSync(join(out, "changed")).toSorted()).toEqual([
      "dark-07-branches-hover-card.1.png",
      "index.json",
      "zh-Hans-light-82-sessions-count-tooltip.1.png",
    ])
    const cut = readPng(readFileSync(join(out, "changed", "dark-07-branches-hover-card.1.png")))
    expect([cut.width, cut.height]).toEqual([(20 + 2 * MARGIN) * 2 + 4, 5 + 2 * MARGIN])
    const index: unknown = JSON.parse(readFileSync(join(out, "changed", "index.json"), "utf8"))
    expect(index).toMatchObject({ compared: 3, differ: [{ places: [{ box: [20, 30, 39, 34] }] }] })

    const lines = report(found, { beforeName: "before" })
    expect(lines[0]).toBe("differs  dark-07-branches-hover-card.png  100 px  20,30-39,34  1 place")
    expect(
      lines.some((line) => line.includes("varies  zh-Hans-light-82-sessions-count-tooltip.png"))
    ).toBe(true)
    expect(lines.at(-1)).toMatch(
      /^compared 3, 1 differ, 1 more differ in states known to vary, 1 same, 1 not in before, 1 only in before; cut out in /
    )

    // Only the pictures named: what else is in the folders is not looked at.
    const some = compareFolders({ before, after, out, files: ["light-02-branches-default.png"] })
    expect([some.compared, some.same, some.onlyBefore]).toEqual([1, 1, undefined])
    expect(readdirSync(join(out, "changed"))).toEqual([])
  })

  it("knows the pictures that vary by their names, in any language", () => {
    expect(variesBecause("light-122-operations-fetch-tooltip.png")).toMatch(/fetch/)
    expect(variesBecause("zh-Hans-dark-161-commits-list.png")).toMatch(/hash/)
    expect(variesBecause("light-121-operations-app-branches.png")).toBeUndefined()
    expect(variesBecause("light-02-tasks-default.png")).toBeUndefined()
  })
})
