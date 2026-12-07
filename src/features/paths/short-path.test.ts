import { describe, expect, it } from "vitest"

import { lastPart, shortPath, splitByPaths, tail } from "@/features/paths/short-path"

describe("shortPath", () => {
  it("names a repository or checkout by its last folder", () => {
    expect(shortPath("/work/projects/gitool", "name")).toBe("gitool")
    expect(shortPath("/work/projects/gitool/", "name")).toBe("gitool")
    expect(shortPath("/work/wt//feature-a", "name")).toBe("feature-a")
    expect(lastPart("/")).toBe("/")
    expect(lastPart("relative")).toBe("relative")
  })

  it("keeps enough of a program's folders to tell one git from another", () => {
    expect(shortPath("/opt/homebrew/bin/git", "tail")).toBe("…/homebrew/bin/git")
    expect(shortPath("/usr/bin/git", "tail")).toBe("/usr/bin/git")
    expect(shortPath("/home/a/.local/bin/gh", "tail")).toBe("…/.local/bin/gh")
    expect(shortPath("/bin", "tail")).toBe("/bin")
  })

  it("keeps the folder above a PATH folder, since nearly all are called bin", () => {
    expect(shortPath("/opt/homebrew/bin", "folder")).toBe("…/homebrew/bin")
    expect(shortPath("/usr/bin", "folder")).toBe("/usr/bin")
    expect(shortPath("/home/a/.cargo/bin", "folder")).toBe("…/.cargo/bin")
  })

  it("cuts to any number of parts", () => {
    expect(tail("/a/b/c/d", 2)).toBe("…/c/d")
    expect(tail("/a/b", 2)).toBe("/a/b")
    expect(tail("a/b/c", 1)).toBe("…/c")
    expect(tail("", 2)).toBe("")
  })
})

describe("splitByPaths", () => {
  it("finds every occurrence of the paths, the longest first", () => {
    expect(splitByPaths("/a/b is not a repository (/a/b/c too)", ["/a/b", "/a/b/c"])).toEqual([
      { text: "/a/b", path: true },
      { text: " is not a repository (", path: false },
      { text: "/a/b/c", path: true },
      { text: " too)", path: false },
    ])
  })

  it("leaves text without them alone", () => {
    expect(splitByPaths("nothing here", ["/x"])).toEqual([{ text: "nothing here", path: false }])
    expect(splitByPaths("", ["/x"])).toEqual([])
    expect(splitByPaths("/x", [""])).toEqual([{ text: "/x", path: false }])
  })
})
