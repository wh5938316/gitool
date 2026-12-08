/**
 * Spaces around values put into Chinese text. A translation always writes one space between
 * Chinese and a placeholder ("移至 {{branch}}"), since most values are Latin letters or digits
 * (branch names, paths, counts) and Chinese puts a space between those and Chinese characters.
 * When a value itself begins or ends with Chinese ("终端", a translated phrase such as
 * "2 个文件夹", a branch someone named in Chinese), that space is wrong, and only the value
 * can tell: so each value is marked while it is put in, and the space between Chinese in the
 * text and Chinese at the value's edge is taken out. Only spaces of the text itself are ever
 * removed, never one inside a value (a path or a branch name with spaces stays as it is), and
 * English gets no marks at all, so English output is exactly what it was.
 */

/** Private-use characters around each value while a translation is put together. */
const START = ""
const END = ""

const HAN = "\\u3400-\\u9fff\\uf900-\\ufaff"

/** A space of the text between Chinese and a value that starts with Chinese. */
const BEFORE_VALUE = new RegExp(`(?<=[${HAN}]) (?=${START}[${HAN}])`, "g")
/** A space of the text after a value that ends with Chinese, before Chinese (or such a value). */
const AFTER_VALUE = new RegExp(`(?<=[${HAN}]${END}) (?=[${HAN}]|${START}[${HAN}])`, "g")
const MARKS = new RegExp(`[${START}${END}]`, "g")

/** A value as it goes into a translation, marked at both ends. */
export const markValue = (value: string) => `${START}${value}${END}`

/** The finished text: spaces settled around Chinese values, the marks taken away. */
export function settleSpaces(text: string): string {
  if (!text.includes(START)) return text
  return text.replace(BEFORE_VALUE, "").replace(AFTER_VALUE, "").replace(MARKS, "")
}

/** i18next's hook on each value put into a text (its `interpolation.escape`). */
export function valueHook(english: () => boolean) {
  return (value: string) => (english() ? value : markValue(value))
}

/** The post-processor that settles the spaces of every translation. */
export const spacingProcessor = {
  type: "postProcessor" as const,
  name: "spacing",
  process: (value: string) => settleSpaces(value),
}
