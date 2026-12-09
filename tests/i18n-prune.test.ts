import { describe, expect, it } from "vitest"

import { pruneChinese } from "../scripts/i18n/extra-keys.ts"

// scripts/i18n/prune.ts takes out of the Chinese catalog the keys the English one no longer
// has. It must take out only those, leave every other byte as it was, and leave a catalog with
// nothing to take out exactly as it is.

const english = {
  "tasks.list.title": "Tasks",
  "tasks.list.count_one": "{{count}} task",
  "tasks.list.count_other": "{{count}} tasks",
  "tasks.menu.copy": "Copy “{{name}}”",
}

// Written by hand in the layout merge.ts writes, with texts JSON escapes (quotes, a backslash,
// a newline) and characters outside ASCII, so that a rewrite of what is kept would show.
const full = `{
  "tasks.list.title": "任务",
  "tasks.status.todo": "待办",
  "tasks.list.count_one": "{{count}} 个任务",
  "tasks.list.count_other": "{{count}} 个任务",
  "tasks.menu.copy": "复制“{{name}}” \\"原样\\" \\\\ 第二行\\n😀",
  "tasks.status.done": "完成"
}
`

describe("taking out the keys English no longer has", () => {
  it("takes out only those, and every other line stays as it was", () => {
    const { text, removed } = pruneChinese(full, english)
    // `_one` goes too: Chinese has only `_other` (the catalog test refuses a `_one`).
    expect(removed).toEqual(["tasks.status.todo", "tasks.list.count_one", "tasks.status.done"])
    // The lines of `full` without the three, and without the comma the new last line can no
    // longer have: nothing else.
    expect(text).toBe(`{
  "tasks.list.title": "任务",
  "tasks.list.count_other": "{{count}} 个任务",
  "tasks.menu.copy": "复制“{{name}}” \\"原样\\" \\\\ 第二行\\n😀"
}
`)
  })

  it("leaves a catalog with nothing to take out exactly as it is", () => {
    const clean = pruneChinese(full, english).text
    const again = pruneChinese(clean, english)
    expect(again.removed).toEqual([])
    expect(again.text).toBe(clean)
  })

  it("goes by the English keys only, never their texts", () => {
    const reworded = Object.fromEntries(
      Object.entries(english).map(([key, text]) => [key, `${text} (reworded)`])
    )
    expect(pruneChinese(full, reworded)).toEqual(pruneChinese(full, english))
    const clean = pruneChinese(full, english).text
    expect(pruneChinese(clean, reworded).text).toBe(clean)
  })

  it("refuses a catalog in another layout instead of rewriting it", () => {
    const fourSpaces = full.replaceAll('\n  "', '\n    "')
    expect(() => pruneChinese(fourSpaces, english)).toThrow(/layout/)
    expect(() => pruneChinese(full.trimEnd(), english)).toThrow(/layout/)
    const twice = full.replace('"tasks.status.done"', '"tasks.list.title"')
    expect(() => pruneChinese(twice, english)).toThrow(/layout/)
  })
})
