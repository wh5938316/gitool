// Compares two folders of `shots` pictures, picture by picture of the same name, pixel by
// pixel, and cuts out what changed, so that whoever checks a change looks at small pictures
// instead of whole windows:
//
//   node bench/shots-compare.mjs <before-dir> <after-dir> [--out <dir>]
//
// (bench/shots.mjs --against <dir> does the same for the pictures it has just taken.) Prints a
// line for each picture that differs (its name, how many pixels, the box around them) and a
// last line with the counts. Pictures src/bench/shots-states.ts marks as varying from run to
// run (a clock, a hash made at the moment) are listed apart, with why, and cut out all the
// same. For each picture that differs, <out>/changed/ gets the changed places side by side,
// before on the left and after on the right, at their own pixels with a margin around them and a
// magenta line between, and <out>/changed/index.json lists them with their boxes. Places far
// apart get a picture each, up to MAX_PLACES; more than that are one box around them all.
// <out> is <after-dir> unless --out says otherwise; what an earlier comparison left in
// changed/ goes first. Differences are reported, never judged: the exit code is 0 whatever
// differs (2 for wrong arguments or an unreadable picture).

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"

import { SHOT_LIST } from "../src/bench/shots-states.ts"
import { encodePng, readFilteredRows, unfilter } from "./png.mjs"

/** Changes this many device pixels apart or more are separate places. */
export const GAP = 48
/** The cells changes are gathered in before they are joined into places. */
const CELL = 16
/** Context around a place, in device pixels. */
export const MARGIN = 16
/** Places in one picture before they are cut out as one. */
export const MAX_PLACES = 6
/** The line between before and after: magenta, which neither scheme of the app uses. */
const SEPARATOR = 4
const SEPARATOR_RGBA = [255, 0, 255, 255]

/**
 * Where two images of the same size differ: how many pixels, the box around them all, and the
 * places (boxes of changes `gap` or more apart), each box `[x0, y0, x1, y1]` with both ends
 * inside. More than `maxPlaces` places are joined at twice the gap, and again, so that the
 * nearest go together first (a column of hashes in a list becomes one place, apart from a hover
 * card across the window); if that never brings them down to `maxPlaces`, one box around them
 * all. Undefined `box` and no places when nothing differs.
 */
export function findChanges(before, after, { gap = GAP, maxPlaces = MAX_PLACES } = {}) {
  if (before.width !== after.width || before.height !== after.height)
    throw new Error(
      `the sizes differ: ${before.width}x${before.height} and ${after.width}x${after.height}`
    )
  const { width, height } = before
  const a = new Uint32Array(before.data.buffer, before.data.byteOffset, width * height)
  const b = new Uint32Array(after.data.buffer, after.data.byteOffset, width * height)
  const columns = Math.ceil(width / CELL)
  const rows = Math.ceil(height / CELL)
  // Per cell: the box of its changed pixels (x0, y0, x1, y1), x0 = -1 when none.
  const cells = new Int32Array(columns * rows * 4).fill(-1)
  let pixels = 0
  for (let y = 0; y < height; y += 1) {
    const row = y * width
    for (let x = 0; x < width; x += 1) {
      if (a[row + x] === b[row + x]) continue
      pixels += 1
      const cell = (Math.floor(y / CELL) * columns + Math.floor(x / CELL)) * 4
      if (cells[cell] === -1) {
        cells[cell] = x
        cells[cell + 1] = y
        cells[cell + 2] = x
        cells[cell + 3] = y
      } else {
        if (x < cells[cell]) cells[cell] = x
        if (x > cells[cell + 2]) cells[cell + 2] = x
        cells[cell + 3] = y
      }
    }
  }
  if (pixels === 0) return { pixels: 0, box: undefined, places: [] }
  // Cells within this many of each other can hold changes less than `gap` apart.
  const reach = Math.ceil(gap / CELL)
  const cellBox = (cell) => cells.subarray(cell * 4, cell * 4 + 4)
  const seen = new Uint8Array(columns * rows)
  let places = []
  for (let start = 0; start < columns * rows; start += 1) {
    if (seen[start] === 1 || cells[start * 4] === -1) continue
    seen[start] = 1
    const box = [Infinity, Infinity, -1, -1]
    const queue = [start]
    while (queue.length > 0) {
      const cell = queue.pop()
      const own = cellBox(cell)
      box[0] = Math.min(box[0], own[0])
      box[1] = Math.min(box[1], own[1])
      box[2] = Math.max(box[2], own[2])
      box[3] = Math.max(box[3], own[3])
      const cx = cell % columns
      const cy = Math.floor(cell / columns)
      for (let ny = Math.max(0, cy - reach); ny <= Math.min(rows - 1, cy + reach); ny += 1)
        for (let nx = Math.max(0, cx - reach); nx <= Math.min(columns - 1, cx + reach); nx += 1) {
          const next = ny * columns + nx
          if (seen[next] === 1 || cells[next * 4] === -1) continue
          if (apart(own, cellBox(next)) >= gap) continue
          seen[next] = 1
          queue.push(next)
        }
    }
    places.push(box)
  }
  places = joinNear(places, gap)
  const box = around(places)
  for (let wider = gap * 2; places.length > maxPlaces && wider < 2 * Math.max(width, height);)
    [places, wider] = [joinNear(places, wider), wider * 2]
  if (places.length > maxPlaces) places = [box]
  places.sort((p, q) => p[1] - q[1] || p[0] - q[0])
  return { pixels, box, places }
}

/** The box around boxes. */
function around(boxes) {
  return [
    Math.min(...boxes.map((box) => box[0])),
    Math.min(...boxes.map((box) => box[1])),
    Math.max(...boxes.map((box) => box[2])),
    Math.max(...boxes.map((box) => box[3])),
  ]
}

/** The empty pixels between two boxes, the larger of across and down (0 when they touch). */
function apart(p, q) {
  const across = Math.max(0, Math.max(p[0], q[0]) - Math.min(p[2], q[2]) - 1)
  const down = Math.max(0, Math.max(p[1], q[1]) - Math.min(p[3], q[3]) - 1)
  return Math.max(across, down)
}

/** Boxes less than `gap` apart joined into one, until none are. */
export function joinNear(boxes, gap) {
  let result = boxes.map((box) => [...box])
  for (let joined = true; joined;) {
    joined = false
    outer: for (let i = 0; i < result.length; i += 1)
      for (let j = i + 1; j < result.length; j += 1) {
        if (apart(result[i], result[j]) >= gap) continue
        result[i] = around([result[i], result[j]])
        result.splice(j, 1)
        joined = true
        break outer
      }
  }
  return result
}

/** A box grown by `margin` on every side, inside a `width` × `height` picture. */
export function withMargin(box, width, height, margin = MARGIN) {
  return [
    Math.max(0, box[0] - margin),
    Math.max(0, box[1] - margin),
    Math.min(width - 1, box[2] + margin),
    Math.min(height - 1, box[3] + margin),
  ]
}

/** The same box of two pictures side by side, a line between: their own pixels, not scaled. */
export function sideBySide(before, after, box) {
  const [x0, y0, x1, y1] = box
  const width = x1 - x0 + 1
  const height = y1 - y0 + 1
  const total = width * 2 + SEPARATOR
  const data = new Uint8Array(total * height * 4)
  for (let y = 0; y < height; y += 1) {
    const from = ((y0 + y) * before.width + x0) * 4
    const at = y * total * 4
    data.set(before.data.subarray(from, from + width * 4), at)
    for (let x = 0; x < SEPARATOR; x += 1) data.set(SEPARATOR_RGBA, at + (width + x) * 4)
    data.set(after.data.subarray(from, from + width * 4), at + (width + SEPARATOR) * 4)
  }
  return { width: total, height, data }
}

/** The pictures of a folder (its own `.png` files, not those in folders below it). */
export function picturesIn(folder) {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".png"))
    .map((entry) => entry.name)
    .toSorted()
}

const LISTED = new Map(
  SHOT_LIST.flatMap((phase) => phase.shots.map((shot) => [`${shot.page}-${shot.state}`, shot]))
)

/**
 * Why a picture differs from run to run, by its name (`[<language>-]<scheme>-<n>-<page>-
 * <state>.png`), when src/bench/shots-states.ts says it does; undefined otherwise, and for
 * names it does not list.
 */
export function variesBecause(file) {
  if (!file.endsWith(".png")) return undefined
  // The scheme, after a language that may have dashes of its own (zh-Hans-light-…).
  const parts = file.slice(0, -".png".length).split("-")
  for (let at = 0; at < parts.length; at += 1) {
    if (parts[at] !== "light" && parts[at] !== "dark") continue
    if (!/^\d+$/.test(parts[at + 1] ?? "")) continue
    const listed = LISTED.get(parts.slice(at + 2).join("-"))
    if (listed !== undefined) return listed.varies
  }
  return undefined
}

/** Compares one picture with the one of the same name; reads only as far as it must. */
function comparePair(beforeFile, afterFile, file) {
  const beforeBytes = readFileSync(beforeFile)
  const afterBytes = readFileSync(afterFile)
  if (beforeBytes.equals(afterBytes)) return { file, same: true }
  const beforeRows = readFilteredRows(beforeBytes, beforeFile)
  const afterRows = readFilteredRows(afterBytes, afterFile)
  if (beforeRows.width !== afterRows.width || beforeRows.height !== afterRows.height)
    return {
      file,
      same: false,
      size: [
        [beforeRows.width, beforeRows.height],
        [afterRows.width, afterRows.height],
      ],
    }
  if (beforeRows.rows.equals(afterRows.rows)) return { file, same: true }
  const before = unfilter(beforeRows, beforeFile)
  const after = unfilter(afterRows, afterFile)
  const changes = findChanges(before, after)
  if (changes.pixels === 0) return { file, same: true }
  return { file, same: false, ...changes, before, after }
}

const boxText = (box) => `${box[0]},${box[1]}-${box[2]},${box[3]}`

/**
 * Compares `files` (all of `after`'s pictures when not given) with the pictures of the same
 * names in `before`, cuts out what changed into `<out>/changed/` and lists it there in
 * index.json. Returns what it found; `onlyBefore` only when every picture was compared.
 */
export function compareFolders({ before, after, files, out = after }) {
  const all = files === undefined
  const names = all ? picturesIn(after) : [...files]
  const there = new Set(picturesIn(before))
  const changedDir = join(out, "changed")
  if (existsSync(changedDir))
    for (const entry of readdirSync(changedDir))
      if (entry.endsWith(".png") || entry === "index.json") rmSync(join(changedDir, entry))
  const differ = []
  const notInBefore = []
  let same = 0
  for (const file of names) {
    if (!there.has(file)) {
      notInBefore.push(file)
      continue
    }
    const result = comparePair(join(before, file), join(after, file), file)
    if (result.same) {
      same += 1
      continue
    }
    const entry = { file, varies: variesBecause(file) }
    if (result.size !== undefined) {
      differ.push({ ...entry, size: result.size, pixels: null, box: null, places: [] })
      continue
    }
    mkdirSync(changedDir, { recursive: true })
    const width = result.before.width
    const height = result.before.height
    const places = result.places.map((place, at) => {
      const crop = withMargin(place, width, height)
      const name = `${file.replace(/\.png$/, "")}.${at + 1}.png`
      writeFileSync(
        join(changedDir, name),
        encodePng(sideBySide(result.before, result.after, crop))
      )
      return { file: name, box: place, crop }
    })
    differ.push({ ...entry, pixels: result.pixels, box: result.box, places })
  }
  const onlyBefore = all ? [...there].filter((file) => !names.includes(file)) : undefined
  const found = {
    before: resolve(before),
    after: resolve(after),
    compared: names.length - notInBefore.length,
    same,
    differ: differ.filter((entry) => entry.varies === undefined),
    varies: differ.filter((entry) => entry.varies !== undefined),
    notInBefore,
    ...(onlyBefore === undefined ? {} : { onlyBefore }),
  }
  if (differ.length > 0)
    writeFileSync(
      join(changedDir, "index.json"),
      `${JSON.stringify(
        {
          ...found,
          sideBySide:
            "before on the left, after on the right; boxes [x0, y0, x1, y1] in the pictures' own pixels, both ends inside; crop is the box with its margin",
        },
        null,
        2
      )}\n`
    )
  return { ...found, changedDir }
}

/** One line for a picture that differs. */
function differLine(entry) {
  if (entry.size !== undefined)
    return `${entry.file}  size ${entry.size[0].join("x")} -> ${entry.size[1].join("x")}`
  const places = entry.places.length === 1 ? "1 place" : `${entry.places.length} places`
  return `${entry.file}  ${entry.pixels} px  ${boxText(entry.box)}  ${places}`
}

/** What a comparison prints: a line per picture that differs, then the counts. */
export function report(found, { beforeName = "the folder compared with" } = {}) {
  const lines = []
  for (const entry of found.differ) lines.push(`differs  ${differLine(entry)}`)
  const reasons = new Map()
  for (const entry of found.varies) {
    const reason = entry.varies
    reasons.set(reason, [...(reasons.get(reason) ?? []), entry])
  }
  if (found.varies.length > 0)
    lines.push(`known to vary from run to run (src/bench/shots-states.ts), cut out all the same:`)
  for (const [reason, entries] of reasons) {
    lines.push(`  ${reason}:`)
    for (const entry of entries) lines.push(`    varies  ${differLine(entry)}`)
  }
  const shown = 10
  if (found.notInBefore.length > 0)
    lines.push(
      `not in ${beforeName}: ${found.notInBefore.slice(0, shown).join(", ")}${found.notInBefore.length > shown ? `, and ${found.notInBefore.length - shown} more (changed/index.json)` : ""}`
    )
  const counts = [
    `compared ${found.compared}`,
    `${found.differ.length} differ`,
    `${found.varies.length} more differ in states known to vary`,
    `${found.same} same`,
    `${found.notInBefore.length} not in ${beforeName}`,
  ]
  if (found.onlyBefore !== undefined)
    counts.push(`${found.onlyBefore.length} only in ${beforeName}`)
  const changed =
    found.differ.length + found.varies.length > 0 ? `; cut out in ${found.changedDir}` : ""
  lines.push(`${counts.join(", ")}${changed}`)
  return lines
}

const USAGE = "usage: node bench/shots-compare.mjs <before-dir> <after-dir> [--out <dir>]"

function main() {
  let options
  try {
    options = parseArgs({ allowPositionals: true, options: { out: { type: "string" } } })
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`)
    process.exit(2)
  }
  const [before, after, ...rest] = options.positionals
  if (before === undefined || after === undefined || rest.length > 0) {
    console.error(USAGE)
    process.exit(2)
  }
  for (const folder of [before, after])
    if (!existsSync(folder)) {
      console.error(`${folder}: no such folder\n${USAGE}`)
      process.exit(2)
    }
  let found
  try {
    found = compareFolders({ before, after, out: options.values.out ?? after })
  } catch (error) {
    console.error(String(error?.message ?? error))
    process.exit(2)
  }
  for (const line of report(found, { beforeName: before })) console.log(line)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main()
