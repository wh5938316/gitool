import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { CheckIcon, CloneIcon, TriangleWarningIcon } from "@/components/icons"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { copyText } from "@/features/paths/clipboard"
import { type PathForm, shortPath, splitByPaths } from "@/features/paths/short-path"
import { cn } from "@/lib/utils"

/** How long "Copied" stays after a click. */
export const COPIED_FOR_MS = 1500

type Copy = "copied" | "failed" | undefined

/** The whole path, wrapping anywhere: paths have no spaces to wrap at, and none is cut. */
function FullPath({ path }: { path: string }) {
  return (
    <span className="font-mono text-cap font-normal break-all whitespace-normal" data-path-full>
      {path}
    </span>
  )
}

const POPUP = "max-w-[min(36rem,calc(100vw-2rem))] flex-col items-start gap-1 py-1.5"

/**
 * A path shown short (`form`, or `label` when the place has a better name for it), the
 * whole of it on hover or keyboard focus, copied on click with "Copied" shown in place of
 * the hint. Screen readers get the whole path in the button's name. The short text never
 * changes, so neither hovering nor copying moves anything around it.
 */
export function PathLabel({
  path,
  form = "name",
  label,
  className,
}: {
  path: string
  form?: PathForm
  label?: string
  className?: string
}) {
  const { t } = useTranslation()
  const [copy, setCopy] = useState<Copy>()
  const [open, setOpen] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const show = (outcome: Copy) => {
    setCopy(outcome)
    // A click from the keyboard opens nothing by itself; the outcome must still be seen.
    setOpen(true)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      setCopy(undefined)
    }, COPIED_FOR_MS)
  }

  return (
    <>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger
          closeOnClick={false}
          aria-label={t("paths.label.copyPath", { path })}
          data-path-label={path}
          data-copied={copy ?? ""}
          className={cn(
            "inline-block max-w-full min-w-0 cursor-copy truncate rounded-xs text-left align-bottom decoration-faint decoration-dotted underline-offset-[3px] hover:underline",
            className
          )}
          onClick={() => {
            copyText(path).then(
              () => show("copied"),
              () => show("failed")
            )
          }}
        >
          {label ?? shortPath(path, form)}
        </TooltipTrigger>
        <TooltipContent className={POPUP}>
          <FullPath path={path} />
          <span className="flex items-center gap-1 text-tiny opacity-70" data-path-hint>
            {copy === "copied" ? (
              <>
                <CheckIcon className="size-3" /> {t("common.copy.copied")}
              </>
            ) : copy === "failed" ? (
              <>
                <TriangleWarningIcon className="size-3" /> {t("common.copy.notCopied")}
              </>
            ) : (
              <>
                <CloneIcon className="size-3" /> {t("common.copy.clickToCopy")}
              </>
            )}
          </span>
        </TooltipContent>
      </Tooltip>
      {/* Says the outcome to screen readers; takes no room. */}
      <output className="sr-only">
        {copy === "copied"
          ? t("common.copy.copied")
          : copy === "failed"
            ? t("common.copy.notCopied")
            : ""}
      </output>
    </>
  )
}

/**
 * The whole path on hover or focus of an element that does something else on click (a
 * link that opens the repository, say), so it cannot copy; its text is the short form.
 */
export function PathTooltip({
  path,
  render,
  children,
}: {
  path: string
  render: ReactElement
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={render} data-path-tooltip={path}>
        {children}
      </TooltipTrigger>
      <TooltipContent className={POPUP}>
        <FullPath path={path} />
      </TooltipContent>
    </Tooltip>
  )
}

/** A path in a message, with the form it is shortened to when it is not the message's own. */
export type PathInText = string | { path: string; form: PathForm }

/**
 * `text` (a message from the backend, say) with each of `paths` in it shown as a
 * `PathLabel`, shortened to its own form or else to `form`; the rest of the text as it is.
 */
export function TextWithPaths({
  text,
  paths,
  form = "name",
}: {
  text: string
  paths: ReadonlyArray<PathInText>
  form?: PathForm
}) {
  const forms = new Map(
    paths.map((entry) =>
      typeof entry === "string" ? [entry, form] : ([entry.path, entry.form] as const)
    )
  )
  return (
    <>
      {splitByPaths(text, [...forms.keys()]).map((part, index) =>
        part.path ? (
          // oxlint-disable-next-line react/no-array-index-key -- the parts never move
          <PathLabel key={index} path={part.text} form={forms.get(part.text) ?? form} />
        ) : (
          // oxlint-disable-next-line react/no-array-index-key -- the parts never move
          <span key={index}>{part.text}</span>
        )
      )}
    </>
  )
}
