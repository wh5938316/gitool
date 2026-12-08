import { t } from "@/i18n"

/**
 * The staging interface's sentences that a number picks, in the interface's language as it is
 * when they are asked for (their words are in src/i18n/en.ts, under `staging.`). A component
 * that shows one calls `useTranslation()` itself, so that it is drawn again in another language.
 */

/** The bar's count of the files staged (wholly or in part): every changed file, or some of them. */
export function stagedCount(staged: number, files: number): string {
  return staged === files
    ? t("staging.bar.staged", { count: files })
    : t("staging.bar.someStaged", { staged, count: files })
}

/** What a range says of the files it left out: `count` of them, the first at `first`. */
export function leftOutOfRange(count: number, first: string): string {
  return count === 1
    ? t("staging.tick.leftOut", { first })
    : t("staging.tick.leftOutMore", { first, count: count - 1 })
}
