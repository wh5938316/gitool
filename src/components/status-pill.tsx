import { useTranslation } from "react-i18next"

import { CheckIcon } from "@/components/icons"
import { Dot } from "@/components/status"
import { createStore, useStore } from "@/features/diff/store"
import { copyText } from "@/features/paths/clipboard"

/** How long a passing message stays. */
const SHOWN_FOR_MS = 1800

type Status = { id: number; text: string; failed: boolean }

const current = createStore<Status | null>(null)
let next = 0
let timer: ReturnType<typeof setTimeout> | undefined

/** Shows a short message at the foot of the window for a moment ("Copied the path"). */
export function announce(text: string, failed = false) {
  next += 1
  current.set({ id: next, text, failed })
  clearTimeout(timer)
  timer = setTimeout(() => current.set(null), SHOWN_FOR_MS)
}

/** Copies `text` and says so at the foot of the window (for menu items, which close). */
export function copyAndAnnounce(text: string, what: string): Promise<void> {
  return copyText(text).then(
    () => announce(`Copied ${what}`),
    () => announce(`Could not copy ${what}`, true)
  )
}

/**
 * Magpie's status line: a pill floating at the foot of the window, in the middle, that
 * never takes a click. Says what a menu item just did, since its menu has closed.
 */
export function StatusPill() {
  const { t } = useTranslation()
  const status = useStore(current)
  return (
    <output
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex justify-center"
    >
      {status !== null && (
        <div
          key={status.id}
          data-status-pill={status.failed ? "failed" : "ok"}
          data-open=""
          className="mp-pop flex h-7 max-w-[min(560px,calc(100vw-32px))] items-center gap-1.5 rounded-4xl bg-popover px-3 text-xs font-medium text-fg shadow-pop backdrop-blur-[24px] [--mp-pop-dy:6px]"
        >
          {status.failed ? (
            <Dot tone="err" label={t("common.pill.failed")} />
          ) : (
            <CheckIcon className="size-3.5 text-ok" />
          )}
          <span className="truncate">{status.text}</span>
        </div>
      )}
    </output>
  )
}

/**
 * Copies `text` and says so at the foot of the window in the interface's language: `copied`
 * when it worked, `notCopied` when it did not, each a whole sentence the caller translated.
 * `copyAndAnnounce` builds an English sentence around a noun; it stays for the pages not
 * translated yet.
 */
export function copyAndSay(text: string, copied: string, notCopied: string): Promise<void> {
  return copyText(text).then(
    () => announce(copied),
    () => announce(notCopied, true)
  )
}
