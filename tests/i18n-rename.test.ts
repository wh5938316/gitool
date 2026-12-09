import { describe, expect, it } from "vitest"

import { renameChineseKeys } from "../scripts/i18n/extra-keys.ts"

// scripts/i18n/rename.ts gives the Chinese catalog's entries new keys after the English keys were
// renamed. It must change those keys only, leave every other byte as it was (the texts, their
// order, the layout), and refuse what would lose or overwrite an entry.

// Written by hand in the layout merge.ts writes, with texts JSON escapes (quotes, a backslash,
// a newline) and characters outside ASCII, so that a rewrite of anything else would show.
const full = `{
  "old.list.title": "标题",
  "old.list.count_other": "{{count}} 个提交",
  "kept.entry": "复制“{{name}}” \\"原样\\" \\\\ 第二行\\n😀",
  "old.menu.copy": "复制"
}
`

// As en.ts names them: a plural's English forms, `_one` and `_other`, are one `_other` here.
const renames = {
  "old.list.title": "new.list.title",
  "old.list.count_one": "new.list.count_one",
  "old.list.count_other": "new.list.count_other",
  "old.menu.copy": "new.menu.copy",
}

describe("renaming the keys of the Chinese catalog", () => {
  it("changes those keys only, and every other byte stays as it was", () => {
    const { text, renamed } = renameChineseKeys(full, renames)
    expect(renamed).toEqual([
      ["old.list.title", "new.list.title"],
      ["old.list.count_other", "new.list.count_other"],
      ["old.menu.copy", "new.menu.copy"],
    ])
    expect(text).toBe(`{
  "new.list.title": "标题",
  "new.list.count_other": "{{count}} 个提交",
  "kept.entry": "复制“{{name}}” \\"原样\\" \\\\ 第二行\\n😀",
  "new.menu.copy": "复制"
}
`)
  })

  it("leaves a catalog alone when there is nothing to rename", () => {
    expect(renameChineseKeys(full, {})).toEqual({ text: full, renamed: [] })
  })

  it("refuses a key the catalog does not have", () => {
    expect(() => renameChineseKeys(full, { "no.such": "new.such" })).toThrow(/not in the Chinese/)
    // Renamed already: the old keys are gone, so running it twice is refused, not a quiet no-op.
    const once = renameChineseKeys(full, renames).text
    expect(() => renameChineseKeys(once, renames)).toThrow(/not in the Chinese/)
  })

  it("refuses to put two entries under one key, or one over a key that stays", () => {
    expect(() => renameChineseKeys(full, { "old.list.title": "x", "old.menu.copy": "x" })).toThrow(
      /would both become x/
    )
    expect(() => renameChineseKeys(full, { "old.menu.copy": "kept.entry" })).toThrow(/has already/)
    // A key that is itself renamed away can be taken.
    const swapped = renameChineseKeys(full, {
      "old.list.title": "old.menu.copy",
      "old.menu.copy": "old.list.title",
    })
    expect(JSON.parse(swapped.text)).toEqual({
      "old.menu.copy": "标题",
      "old.list.count_other": "{{count}} 个提交",
      "kept.entry": '复制“{{name}}” "原样" \\ 第二行\n😀',
      "old.list.title": "复制",
    })
  })

  it("refuses a plural form going anywhere but the same form of one plural", () => {
    expect(() => renameChineseKeys(full, { "old.list.count_one": "new.count" })).toThrow(/plural/)
    expect(() => renameChineseKeys(full, { "old.list.count_one": "new.list.count_other" })).toThrow(
      /plural/
    )
    expect(() =>
      renameChineseKeys(full, {
        "old.list.count_one": "a.count_one",
        "old.list.count_other": "b.count_other",
      })
    ).toThrow(/two plurals/)
  })

  it("refuses a catalog in another layout instead of rewriting it", () => {
    const fourSpaces = full.replaceAll('\n  "', '\n    "')
    expect(() => renameChineseKeys(fourSpaces, renames)).toThrow(/layout/)
    const twice = full.replace('"old.menu.copy"', '"kept.entry"')
    expect(() => renameChineseKeys(twice, renames)).toThrow(/layout/)
  })
})
