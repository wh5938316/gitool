import { describe, expect, it } from "vitest"

import { childOf, parentOf, startFolder } from "@/features/machines/folders"
import type { Repository } from "@/lib/bindings/Repository"

const repository = (id: number, path: string, addedAt: number): Repository => ({
  id,
  path,
  name: path.slice(path.lastIndexOf("/") + 1),
  addedAt,
  position: id,
  missing: false,
  archivedAt: null,
})

describe("another machine's folders", () => {
  it("go up to the root and no further", () => {
    expect(parentOf("/home/someone/code")).toBe("/home/someone")
    expect(parentOf("/home")).toBe("/")
    expect(parentOf("/")).toBeNull()
  })

  it("go into a folder from the root and from below it", () => {
    expect(childOf("/", "home")).toBe("/home")
    expect(childOf("/home/someone", "code")).toBe("/home/someone/code")
  })

  it("start where the latest repository was added, or at home", () => {
    expect(startFolder(undefined)).toBeNull()
    expect(startFolder([])).toBeNull()
    expect(
      startFolder([
        repository(1, "/srv/old/one", 100),
        repository(2, "/home/someone/code/two", 300),
        repository(3, "/opt/three", 200),
      ])
    ).toBe("/home/someone/code")
    // Added in the same millisecond: the later id.
    expect(startFolder([repository(4, "/a/four", 5), repository(5, "/b/five", 5)])).toBe("/b")
    expect(startFolder([repository(6, "/six", 1)])).toBe("/")
  })
})
