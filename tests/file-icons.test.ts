import { readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"

import { describe, expect, it } from "vitest"

// The file type icons (scripts/file-icons/update.ts): every icon the table names is in
// public/file-icons/, nothing else is, and the licence is there with them.

const root = resolve(import.meta.dirname, "..")
const folder = join(root, "public/file-icons")

function readTable(): Record<string, unknown> {
  const parsed: unknown = JSON.parse(
    readFileSync(join(root, "src/features/diff/file-icons.json"), "utf8")
  )
  if (typeof parsed !== "object" || parsed === null) throw new Error("the table is not an object")
  return Object.fromEntries(Object.entries(parsed))
}

/** Every icon the table can give a file or a folder. */
function namedIcons(): Set<string> {
  const table = readTable()
  const named = new Set<string>()
  for (const field of ["fallback", "folder", "folderOpen"]) {
    const value = table[field]
    if (typeof value === "string") named.add(value)
  }
  for (const field of ["names", "extensions", "languageNames", "languageExtensions"]) {
    const value = table[field]
    if (typeof value === "object" && value !== null)
      for (const icon of Object.values(value)) if (typeof icon === "string") named.add(icon)
  }
  return named
}

describe("the file type icons", () => {
  it("has a file for every icon the table names, and no other", () => {
    const named = namedIcons()
    const present = readdirSync(folder).filter((file) => file.endsWith(".svg"))
    expect(named.size).toBeGreaterThan(100)
    expect([...named].filter((icon) => !present.includes(`${icon}.svg`))).toEqual([])
    expect(present.filter((file) => !named.has(file.slice(0, -".svg".length)))).toEqual([])
  })

  it("carries the licence and where the icons come from", () => {
    const licence = readFileSync(join(folder, "LICENSE.txt"), "utf8")
    expect(licence).toContain("MIT License")
    expect(licence).toContain("Miguel Solorio")
    expect(licence).toMatch(/commit [0-9a-f]{40}/)
    expect(readdirSync(folder).filter((file) => !file.endsWith(".svg"))).toEqual(["LICENSE.txt"])
  })

  it("draws nothing it would fetch from elsewhere", () => {
    const fetching = readdirSync(folder)
      .filter((name) => name.endsWith(".svg"))
      .filter((file) =>
        /(?:href|src)\s*=\s*["'](?!#|data:)/.test(readFileSync(join(folder, file), "utf8"))
      )
    expect(fetching).toEqual([])
  })
})
