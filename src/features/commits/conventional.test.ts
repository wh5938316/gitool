import { describe, expect, it } from "vitest"

import { KNOWN_TYPES, parseSubject, typeTone } from "@/features/commits/conventional"

describe("a subject as a Conventional Commit", () => {
  it("takes the type, the scope, the mark of a break and the description apart", () => {
    expect(parseSubject("feat(commits): show who wrote each commit")).toEqual({
      type: "feat",
      scope: "commits",
      breaking: false,
      description: "show who wrote each commit",
    })
    expect(parseSubject("fix!: drop the old endpoint")).toEqual({
      type: "fix",
      scope: null,
      breaking: true,
      description: "drop the old endpoint",
    })
    expect(parseSubject("refactor(api/v2-client)!: rename the client")).toEqual({
      type: "refactor",
      scope: "api/v2-client",
      breaking: true,
      description: "rename the client",
    })
  })

  it("reads descriptions and scopes in any language", () => {
    expect(parseSubject("feat(提交记录): 增加头像")).toEqual({
      type: "feat",
      scope: "提交记录",
      breaking: false,
      description: "增加头像",
    })
  })

  it("keeps the colons after the first in the description", () => {
    expect(parseSubject("revert: feat: show avatars")?.description).toBe("feat: show avatars")
    expect(parseSubject("docs(readme): note: a: b")).toMatchObject({
      scope: "readme",
      description: "note: a: b",
    })
  })

  it("leaves space around the subject out, and more than one space after the colon", () => {
    expect(parseSubject("  chore:   tidy up  ")).toEqual({
      type: "chore",
      scope: null,
      breaking: false,
      description: "tidy up",
    })
    expect(parseSubject("ci( build ): run it")?.scope).toBe("build")
  })

  it("takes a type of digits and hyphens, not one too long to be a type", () => {
    expect(parseSubject("i18n: translate the list")?.type).toBe("i18n")
    expect(parseSubject("build-deps: bump")?.type).toBe("build-deps")
    expect(parseSubject("dependencies: bump")?.type).toBe("dependencies")
    expect(parseSubject("averyveryverylongword: then more")).toBeNull()
    expect(parseSubject("build--deps: bump")).toBeNull()
    expect(parseSubject("-x: y")).toBeNull()
  })

  it("leaves alone what is not that shape", () => {
    for (const subject of [
      "Merge branch 'feat/x' into main",
      'Revert "feat: show avatars"',
      "Show totals per month",
      "Note: the totals are in cents",
      "Feat: capital type",
      "FIX: shouting",
      "feat : a space before the colon",
      "feat:no space after the colon",
      "feat:",
      "feat: ",
      "feat():  an empty scope",
      "feat(a(b)): nested parentheses",
      "feat(open: never closed",
      "修复：全角的冒号",
      "https://example.com: a link",
      "",
    ])
      expect({ subject, parsed: parseSubject(subject) }).toEqual({ subject, parsed: null })
  })

  it("gives the common types tones of their own and any other type an outline", () => {
    expect(KNOWN_TYPES).toEqual([
      "feat",
      "fix",
      "perf",
      "revert",
      "refactor",
      "docs",
      "style",
      "test",
      "build",
      "ci",
      "chore",
    ])
    expect(typeTone("feat")).toBe("ok")
    expect(typeTone("fix")).toBe("err")
    expect(typeTone("perf")).toBe("warn")
    expect(typeTone("refactor")).toBe("tint")
    expect(typeTone("chore")).toBe("neutral")
    expect(KNOWN_TYPES.filter((type) => typeTone(type) === "plain")).toEqual([])
    expect(typeTone("wip")).toBe("plain")
    // Not the names every object has.
    expect(typeTone("constructor")).toBe("plain")
    expect(typeTone("toString")).toBe("plain")
  })
})
