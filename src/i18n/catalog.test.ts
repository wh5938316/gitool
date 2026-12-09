import { describe, expect, it } from "vitest"

import { en } from "@/i18n/en"
import {
  englishFor,
  expectedKeys,
  placeholderName,
  placeholders,
  pluralBase,
  problemsOf,
  tags,
} from "@/i18n/rules"
import zhHans from "@/i18n/zh-Hans.json"

// The catalogs against each other and against docs/i18n.md's rules. A key added to en.ts and
// not yet translated fails here (and in `pnpm typecheck`): scripts/i18n says how to have it
// translated.

const english: Readonly<Record<string, string>> = en
const chinese: Readonly<Record<string, string>> = zhHans
const englishKeys = Object.keys(english)

/**
 * Chinese entries that are the same as the English on purpose: names and symbols that stay
 * as they are (docs/i18n.md). Anything else the same as English is an untranslated entry.
 */
const SAME_AS_ENGLISH: ReadonlySet<string> = new Set<string>([
  // Two values and a space: nothing in it is a word.
  "sessions.time.whatAndWhen",
  // The app's name and a version number.
  "update.dialog.title",
])

const isCount = (holder: string) => placeholderName(holder) === "count"

const categories = (language: string) =>
  new Intl.PluralRules(language).resolvedOptions().pluralCategories

describe("the English catalog", () => {
  it("names its keys <area>.<place>.<purpose>", () => {
    const badlyNamed = englishKeys.filter(
      (key) => !/^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*){2,}(_one|_other)?$/.test(key)
    )
    expect(badlyNamed).toEqual([])
  })

  it("has no empty text", () => {
    expect(englishKeys.filter((key) => english[key]?.trim() === "")).toEqual([])
  })

  it("has every plural in English's categories, with the same values in each form", () => {
    const problems: Array<string> = []
    for (const key of expectedKeys(englishKeys, categories("en")))
      if (english[key] === undefined) problems.push(`${key} is missing`)
    for (const key of englishKeys) {
      const base = pluralBase(key)
      if (base === undefined) continue
      const category = key.slice(base.length + 1)
      if (!categories("en").some((known) => known === category))
        problems.push(`${key}: English has no such plural form`)
      const others = placeholders(english[`${base}_other`] ?? "")
      if (!others.some(isCount)) problems.push(`${base}_other has no {{count}}`)
      const own = placeholders(english[key] ?? "").filter((holder) => !isCount(holder))
      if (own.join() !== others.filter((holder) => !isCount(holder)).join())
        problems.push(`${key}: other placeholders than ${base}_other`)
    }
    expect(problems).toEqual([])
  })
})

describe("the Chinese catalog", () => {
  const wanted = expectedKeys(englishKeys, categories("zh-Hans"))

  it("has every key, in Chinese's plural forms only (one form: _other)", () => {
    expect(categories("zh-Hans")).toEqual(["other"])
    const missing = wanted.filter((key) => chinese[key] === undefined)
    const extra = Object.keys(chinese).filter((key) => !wanted.includes(key))
    expect({ missing, extra }).toEqual({ missing: [], extra: [] })
  })

  it("keeps placeholders, tags, protected names and the writing rules", () => {
    const problems: Array<string> = []
    for (const key of wanted) {
      const zh = chinese[key]
      if (zh === undefined) continue
      for (const problem of problemsOf(englishFor(key, english), zh, key))
        problems.push(`${key}: ${problem}`)
    }
    expect(problems).toEqual([])
  })

  it("is the same as the English only where that is meant", () => {
    const same = wanted.filter(
      (key) => chinese[key] === englishFor(key, english) && !SAME_AS_ENGLISH.has(key)
    )
    expect(same).toEqual([])
    expect([...SAME_AS_ENGLISH].filter((key) => chinese[key] !== englishFor(key, english))).toEqual(
      []
    )
  })
})

describe("the rules", () => {
  it("find placeholders and tags", () => {
    expect(placeholders("Moved {{session}} to {{ branch }}, {{count}}")).toEqual([
      "branch",
      "count",
      "session",
    ])
    expect(tags("From <shell/> at <b>this</b> launch")).toEqual(["</b>", "<b>", "<shell/>"])
  })

  it("catch what a translation must not do", () => {
    expect(problemsOf("Copied {{what}}", "已复制 {{what}}")).toEqual([])
    expect(problemsOf("Copied {{what}}", "已复制{{what}}")).toHaveLength(1)
    expect(problemsOf("{{n}} h ago", "{{n}}小时前", "time.short.hours")).toEqual([])
    expect(problemsOf("{{n}} h ago", "{{n}} 小时前", "time.short.hours")).toHaveLength(1)
    expect(problemsOf("Not saved: {{reason}}", "未保存：{{reason}}")[0]).toContain("无法")
    expect(problemsOf("Not staged: {{reason}}", "未暂存：{{reason}}")[0]).toContain("无法")
    expect(problemsOf("Not staged: {{reason}}", "无法暂存：{{reason}}")).toEqual([])
    expect(problemsOf("Not unstaged: {{reason}}", "未取消暂存：{{reason}}")[0]).toContain("无法")
    expect(problemsOf("Not unstaged: {{reason}}", "无法取消暂存：{{reason}}")).toEqual([])
    expect(problemsOf("Not fetched: {{reason}}", "未获取：{{reason}}")[0]).toContain("无法")
    expect(problemsOf("Not fetched: {{reason}}", "无法获取：{{reason}}")).toEqual([])
    // A state, not a failure: "Not loaded" may say 未加载.
    expect(problemsOf("Not loaded", "未加载")).toEqual([])
    expect(problemsOf("3 Desktop records", "3 条桌面版记录")).toHaveLength(2)
    expect(problemsOf("{{size}} read", "读取 {{size}}")).toEqual([])
    expect(problemsOf("Read {{n}}", "已读取 {{n}} 个")).toEqual([])
    expect(problemsOf("Read {{n}}", "已读 {{n}} 个")[0]).toContain("已读")
    expect(problemsOf("Folders scanned", "扫描目录")[0]).toContain("目录")
    expect(problemsOf("The directory", "目录")).toEqual([])
    expect(problemsOf("Moved {{session}}", "已移动“{{session}}”")).toEqual([])
    expect(problemsOf("Open {{session}}", "打开：{{session}}")).toEqual([])
    expect(problemsOf("Moved {{session}}", "已移动 {{session}}")[0]).toContain("free text")
    expect(problemsOf("{{count}} sessions", "{{count}} 个会话")).toEqual([])
    expect(problemsOf("{{count}} sessions", "{{count}}个会话")).toHaveLength(1)
    expect(problemsOf("{{count}} sessions", "{{n}} 个会话")[0]).toContain("placeholders")
    expect(problemsOf("{{count, number}} files", "{{count}} 个文件")[0]).toContain("placeholders")
    expect(problemsOf("Open in Finder", "在访达中打开")[0]).toContain("Finder")
    expect(problemsOf("Open the PR", "打开拉取请求")).toHaveLength(2)
    expect(problemsOf("Done.", "完成.")[0]).toContain("punctuation")
    expect(problemsOf("Run `git fetch`", "运行 `git 获取`")[0]).toContain("`git fetch`")
    expect(problemsOf("Reload", " ")).toEqual(["empty"])
  })
})
