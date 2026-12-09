import { describe, expect, it } from "vitest"

import {
  AGENTS,
  FACE_TONES,
  agentOf,
  faceTone,
  initials,
  peopleOf,
  shownName,
} from "@/features/commits/person"

const person = (name: string, email = "") => ({ name, email })

describe("a person's face", () => {
  it("knows an agent by its address, whatever its case, and nobody else", () => {
    expect(AGENTS.map((agent) => agent.email)).toEqual(["noreply@anthropic.com"])
    expect(agentOf("noreply@anthropic.com")).toBe("claude")
    expect(agentOf("  NoReply@Anthropic.com ")).toBe("claude")
    expect(agentOf("someone@anthropic.com")).toBeUndefined()
    expect(agentOf("noreply@example.com")).toBeUndefined()
    expect(agentOf("")).toBeUndefined()
  })

  it("takes the initials of the first and last words, one of a single word", () => {
    expect(initials(person("Ada Lovelace"))).toBe("AL")
    expect(initials(person("Grace Brewster Murray Hopper"))).toBe("GH")
    expect(initials(person("ada"))).toBe("A")
    expect(initials(person("dependabot[bot]"))).toBe("D")
    expect(initials(person("  édouard  lucas "))).toBe("ÉL")
    expect(initials(person("Claude Opus 5.5"))).toBe("CO")
    expect(initials(person("2001"))).toBe("2")
    expect(initials(person("Ada Lovelace"), 1)).toBe("A")
    expect(initials(person("👩🏽‍💻 Dev Ops"), 1)).toBe("D")
  })

  it("takes one character of a name in Chinese, Japanese or Korean", () => {
    expect(initials(person("张三"))).toBe("张")
    expect(initials(person("欧阳 修"))).toBe("欧")
    expect(initials(person("山田太郎"))).toBe("山")
    expect(initials(person("김민준"))).toBe("김")
  })

  it("falls back to the address, then to a question mark", () => {
    expect(initials(person("", "zoe@example.com"))).toBe("Z")
    expect(initials(person("  ", "_x@example.com"))).toBe("X")
    expect(initials(person("", ""))).toBe("?")
    expect(initials(person("()", ""))).toBe("?")
  })

  it("keeps a whole character that is more than one code point", () => {
    expect(initials(person("👩🏽‍💻 Dev"))).toBe("D")
    expect(initials(person("Ｚed"))).toBe("Ｚ")
  })

  it("gives everyone a tone of their own that stays theirs", () => {
    const tone = faceTone(person("Ada", "ada@example.com"))
    expect(tone).toBeGreaterThanOrEqual(0)
    expect(tone).toBeLessThan(FACE_TONES)
    expect(faceTone(person("Someone else", "ADA@example.com "))).toBe(tone)
    expect(faceTone(person("张三"))).toBe(faceTone(person(" 张三 ")))
    expect(faceTone(person("", ""))).toBeLessThan(FACE_TONES)
    // Many addresses spread over every tone.
    const tones = new Set(
      Array.from({ length: 200 }, (_, n) => faceTone(person("", `p${n}@example.com`)))
    )
    expect(tones.size).toBe(FACE_TONES)
  })

  it("calls a person by their name, else their address; the author comes first", () => {
    expect(shownName(person("Ada", "ada@example.com"))).toBe("Ada")
    expect(shownName(person(" ", "ada@example.com"))).toBe("ada@example.com")
    const author = { name: "A", email: "a@example.com", avatarUrl: null }
    const other = { name: "B", email: "b@example.com", avatarUrl: null }
    expect(peopleOf({ author, coAuthors: [other] })).toEqual([author, other])
  })
})
