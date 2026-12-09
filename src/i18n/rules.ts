/**
 * What a translation must keep of its English source, as code: catalog.test.ts holds the
 * catalogs to it, and scripts/i18n/merge.ts checks a batch from the translator with it before
 * taking it in (node runs this file as it is, so it imports nothing and uses only syntax that
 * types can be stripped from). docs/i18n.md explains each rule.
 */

/**
 * `{{name}}` in a text: the values put into it, each with its format when it has one
 * (`{{count, number}}` is "count,number": the translation must format it the same way).
 */
export function placeholders(text: string): Array<string> {
  return [...text.matchAll(/\{\{([^}]*)\}\}/g)]
    .map((match) => (match[1] ?? "").replaceAll(/\s/g, ""))
    .toSorted()
}

/** A placeholder's name, without its format. */
export const placeholderName = (placeholder: string) => placeholder.split(",")[0] ?? ""

/** `<name>`, `</name>` and `<name/>` in a text: the components `<Trans>` puts around words. */
export function tags(text: string): Array<string> {
  return [...text.matchAll(/<\/?[a-zA-Z][a-zA-Z0-9]*\s*\/?>/g)]
    .map((match) => match[0].replaceAll(/\s/g, ""))
    .toSorted()
}

/** A plural form's key without its category (`a.b_one` → `a.b`), or undefined. */
export function pluralBase(key: string): string | undefined {
  const match = /^(.+)_(zero|one|two|few|many|other)$/.exec(key)
  return match?.[1]
}

/**
 * The keys a language's catalog must have, from the English keys: plural keys in the
 * language's own categories (`Intl.PluralRules`: Chinese has only `other`), the rest as they
 * are.
 */
export function expectedKeys(
  englishKeys: ReadonlyArray<string>,
  pluralCategories: ReadonlyArray<string>
): Array<string> {
  const out: Array<string> = []
  const seen = new Set<string>()
  for (const key of englishKeys) {
    const base = pluralBase(key)
    if (base === undefined) {
      out.push(key)
      continue
    }
    if (seen.has(base)) continue
    seen.add(base)
    for (const category of pluralCategories) out.push(`${base}_${category}`)
  }
  return out
}

/**
 * The English text a translated key is compared with: a plural form with its English
 * `_other` (Chinese `_other` covers one too).
 */
export function englishFor(key: string, english: Readonly<Record<string, string>>): string {
  if (english[key] !== undefined) return english[key]
  const base = pluralBase(key)
  return base === undefined ? "" : (english[`${base}_other`] ?? "")
}

/**
 * Names that stay as they are in every language (docs/i18n.md, "不翻的词"). Where the English
 * has one (a plural `-s` allowed), the translation must have it, spelled the same. "Terminal"
 * (macOS's own app) is not here: Chinese calls it 终端.
 */
export const PROTECTED: ReadonlyArray<string> = [
  "gitool",
  "git",
  "Git",
  "GitHub CLI",
  "GitHub",
  "gh",
  "Claude Code Desktop",
  "Claude Code",
  "Claude Desktop",
  "Claude",
  "Desktop",
  "ChatGPT",
  "Codex",
  "Warp",
  "iTerm2",
  "Ghostty",
  "Finder",
  "macOS",
  "Mac",
  "PATH",
  "HEAD",
  "origin",
  "PR",
  "worktree",
  "diff",
  "hook",
  "agent",
  "UUID",
  "SSH",
]

const escape = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * Words the Chinese must not use, each with the word to use instead (docs/i18n.md). `pattern`,
 * when given, is what counts as the word (so that a longer word containing it passes);
 * `unlessEnglish` lets it through where the English says the thing it would translate.
 */
export const BANNED_ZH: ReadonlyArray<{
  word: string
  use: string
  pattern?: RegExp
  unlessEnglish?: RegExp
}> = [
  { word: "您", use: "no form of address (or 你 where one is needed)" },
  { word: "远端", use: "远程" },
  { word: "签出", use: "检出位置" },
  { word: "工作树", use: "worktree" },
  { word: "工作区树", use: "worktree" },
  { word: "钩子", use: "hook" },
  { word: "拉取请求", use: "PR" },
  { word: "合并请求", use: "PR" },
  { word: "智能体", use: "agent" },
  { word: "代理", use: "agent" },
  { word: "存储库", use: "仓库" },
  { word: "变基", use: "(gitool does not rebase; check the English)" },
  { word: "目录", use: "文件夹（folder）", unlessEnglish: /\bdirector(y|ies)\b/i },
  { word: "已消失", use: "已不存在" },
  { word: "审核中", use: "评审中" },
  { word: "上次活跃", use: "最近活跃" },
  { word: "已读", use: "读取（files read）", pattern: /已读(?!取)/ },
  { word: "桌面版", use: "Desktop（Claude Code Desktop's short name, kept as it is）" },
  { word: "桌面应用", use: "Codex 应用" },
  { word: "空树", use: "(an internal git term: say what is shown instead)" },
]

/**
 * Keys whose numbers sit against Chinese with no space, as relative times do in CLDR
 * ("3天前", "3小时前"): the short times must read like the ones `Intl` writes.
 */
const TIGHT_KEYS: ReadonlyArray<RegExp> = [/^time\.short\./]

/**
 * English error titles that say something was not done ("Not saved", "Not staged: …"): Chinese
 * writes them as "无法…", never "未…" (which reads as "nothing to do", or as the state
 * "unstaged").
 */
const FAILURE_TITLE = /^Not (saved|changed|added|used|moved|staged|unstaged|fetched|restarted)\b/

/**
 * Values that are free text, often Chinese (a session's name, a commit's subject): in the
 * middle of a Chinese sentence they go in “”, or after a colon, so that they do not run into
 * the words around them once the spaces are settled (spacing.ts).
 */
export const FREE_TEXT_PLACEHOLDERS: ReadonlyArray<string> = ["session", "subject"]

const HAN = "\\u3400-\\u9fff"
const HAN_THEN_ASCII_PUNCT = new RegExp(`[${HAN}][,.;:!?()]`)
const ASCII_PUNCT_THEN_HAN = new RegExp(`[,;:!?()][${HAN}]`)
const HAN_TOUCHING_LATIN = new RegExp(`[${HAN}][A-Za-z0-9]|[A-Za-z0-9][${HAN}]`)
const SPACED_PLACEHOLDER = new RegExp(`\\}\\} [${HAN}]|[${HAN}] \\{\\{`)

/** Text in backquotes, links (`claude://`) and options (`--resume`): kept character for character. */
function verbatimTokens(text: string): Array<string> {
  return [
    ...[...text.matchAll(/`[^`]+`/g)].map((match) => match[0]),
    ...[...text.matchAll(/[a-z]+:\/\/\S*/g)].map((match) => match[0].replace(/[.,;:)]+$/, "")),
    ...[...text.matchAll(/(?<![\w-])--[a-z][a-z-]*/g)].map((match) => match[0]),
  ]
}

/**
 * What is wrong with one Chinese text against its English (`key` says which entry it is):
 * an empty text, placeholders or tags changed, a protected name or a verbatim token missing,
 * a banned word, ASCII punctuation or a missing space next to Chinese characters, a failure
 * title not written "无法…". Empty when nothing is.
 *
 * Every placeholder takes a space next to Chinese, whatever it holds: the app takes the space
 * out when the value itself starts or ends with Chinese (spacing.ts). Relative times are the
 * exception (`TIGHT_KEYS`).
 */
export function problemsOf(english: string, chinese: string, key = ""): Array<string> {
  const problems: Array<string> = []
  if (chinese.trim() === "") return ["empty"]
  const [enHolders, zhHolders] = [placeholders(english), placeholders(chinese)]
  if (enHolders.join(",") !== zhHolders.join(","))
    problems.push(
      `placeholders differ: English {${enHolders.join(",")}}, Chinese {${zhHolders.join(",")}}`
    )
  const [enTags, zhTags] = [tags(english), tags(chinese)]
  if (enTags.join("") !== zhTags.join(""))
    problems.push(`tags differ: English ${enTags.join("")}, Chinese ${zhTags.join("")}`)
  // Placeholders and tags aside, so `{{count}}` is not read as words.
  const enWords = english.replaceAll(/\{\{[^}]*\}\}|<[^>]*>/g, " ")
  for (const term of PROTECTED) {
    const inEnglish = new RegExp(`(?<![A-Za-z0-9])${escape(term)}(?:s|es)?(?![A-Za-z0-9])`)
    if (inEnglish.test(enWords) && !chinese.includes(term))
      problems.push(`"${term}" must stay as it is`)
  }
  for (const token of verbatimTokens(english))
    if (!chinese.includes(token)) problems.push(`${token} must stay character for character`)
  for (const { word, use, pattern, unlessEnglish } of BANNED_ZH) {
    if (unlessEnglish?.test(english) === true) continue
    if (pattern === undefined ? chinese.includes(word) : pattern.test(chinese))
      problems.push(`"${word}" is not used: ${use}`)
  }
  for (const name of FREE_TEXT_PLACEHOLDERS) {
    // Each time it is in the text, it is in “” or right after a colon.
    const set = new RegExp(`“\\{\\{${name}\\}\\}”|[：:]\\s*\\{\\{${name}\\}\\}`, "g")
    const all = chinese.match(new RegExp(`\\{\\{${name}\\}\\}`, "g"))?.length ?? 0
    if ((chinese.match(set)?.length ?? 0) < all)
      problems.push(`{{${name}}} is free text: put it in “” (or after a colon)`)
  }
  if (FAILURE_TITLE.test(english) && !chinese.startsWith("无法"))
    problems.push('a failure title is written "无法…" (无法保存, 无法更改), not "未…"')
  const tight = TIGHT_KEYS.some((pattern) => pattern.test(key))
  if (tight && SPACED_PLACEHOLDER.test(chinese))
    problems.push("a relative time has no space between the number and Chinese (3小时前)")
  const bare = chinese.replaceAll(/\{\{[^}]*\}\}/g, tight ? "" : "X")
  const words = bare.replaceAll(/<[^>]*>/g, "").replaceAll(/`[^`]*`/g, "X")
  if (HAN_THEN_ASCII_PUNCT.test(words) || ASCII_PUNCT_THEN_HAN.test(words))
    problems.push(
      "ASCII punctuation next to Chinese: use full-width punctuation (，。：；！？（）)"
    )
  if (HAN_TOUCHING_LATIN.test(words))
    problems.push("no space between Chinese and Latin letters, digits or a placeholder")
  return problems
}

/** How wide a text is drawn, roughly: a Chinese character as two Latin letters. */
export function displayWidth(text: string): number {
  let width = 0
  for (const char of text.replaceAll(/\{\{[^}]*\}\}/g, "xx").replaceAll(/<[^>]*>/g, ""))
    width += /[⺀-鿿豈-﫿＀-￯　-〿]/.test(char) ? 2 : 1
  return width
}
