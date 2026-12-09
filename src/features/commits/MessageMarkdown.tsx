import type {
  Definition,
  Link,
  LinkReference,
  List,
  ListItem,
  PhrasingContent,
  Root,
  RootContent,
  Table,
} from "mdast"
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"

import { CheckIcon } from "@/components/icons"
import { copyAndSay } from "@/components/status-pill"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  type LinkTarget,
  definitionsOf,
  linkTarget,
  plainText,
} from "@/features/commits/message-markdown"
import { cn } from "@/lib/utils"

/**
 * A commit message's body drawn from its Markdown tree (see `message-markdown.ts`): React
 * elements made here, one kind per kind of node, never HTML from the text. Sized to sit under a
 * commit's title in caption type: headings are only a little larger and heavier than the text.
 */

/** How deep containers nest before what is inside is shown as plain text. */
export const MOST_DEPTH = 16

/**
 * How many links a message draws as links (each has a tooltip of its own); the rest are shown
 * as their words. 64 KiB of bare addresses would be 6,000 of them.
 */
export const MOST_LINKS = 200

type Context = {
  definitions: Map<string, Definition>
  /** How many links are drawn so far: one count for the whole message. */
  links: { drawn: number }
  depth: number
  /** In a list item of a tight list: its paragraph is not set apart from what follows. */
  tight: boolean
}

/** Copies a link's address on a click; where it goes shows on hover and keyboard focus. */
function MessageLink({ target, children }: { target: LinkTarget; children: ReactNode }) {
  const { t } = useTranslation()
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-message-link={target.copy}
            aria-label={t("commits.message.copyLink", { url: target.copy })}
            onClick={() => {
              void copyAndSay(
                target.copy,
                target.kind === "mail"
                  ? t("commits.people.addressCopied")
                  : t("commits.message.linkCopied"),
                target.kind === "mail"
                  ? t("commits.people.addressNotCopied")
                  : t("commits.message.linkNotCopied")
              )
            }}
            className="inline cursor-copy rounded-xs text-left [overflow-wrap:anywhere] text-tint underline decoration-tint/40 underline-offset-2 hover:decoration-tint"
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent className="max-w-[min(36rem,calc(100vw-2rem))] flex-col items-start gap-0.5 whitespace-normal">
        <span className="font-mono break-all">{target.copy}</span>
        <span className="opacity-70">{t("common.copy.clickToCopy")}</span>
      </TooltipContent>
    </Tooltip>
  )
}

/** An image is never fetched: its description, or its address when it has none. */
function MessageImage({ alt, url }: { alt: string; url: string }) {
  const { t } = useTranslation()
  return (
    <span className="text-muted-foreground italic" data-message-image={url}>
      {t("commits.message.image", { what: alt.trim() === "" ? url : alt })}
    </span>
  )
}

/** A task list's box, ticked or not; it only shows, nothing ticks it here. */
function TaskBox({ done }: { done: boolean }) {
  const { t } = useTranslation()
  return (
    <>
      <span
        aria-hidden
        data-message-task={done ? "done" : "open"}
        className={cn(
          "mr-1.5 inline-flex size-3 translate-y-[2px] items-center justify-center rounded-[3px] border align-baseline",
          done ? "border-tint bg-tint text-tint-fg" : "border-line bg-card"
        )}
      >
        {done && <CheckIcon className="size-2.5" />}
      </span>
      <span className="sr-only">
        {done ? t("commits.message.taskDone") : t("commits.message.taskOpen")}
      </span>
    </>
  )
}

/** The address a link or its reference names, as a link when it may be one. */
function linkOf(node: Link | LinkReference, context: Context): LinkTarget | null {
  const url = node.type === "link" ? node.url : context.definitions.get(node.identifier)?.url
  return url === undefined ? null : linkTarget(url)
}

function inline(node: PhrasingContent, context: Context, key: number): ReactNode {
  // Emphasis can nest as deep as quotes can: past the depth, the words alone.
  if (context.depth > MOST_DEPTH && "children" in node) return plainText(node)
  switch (node.type) {
    case "text":
      return node.value
    case "emphasis":
      return <em key={key}>{phrasing(node.children, context)}</em>
    case "strong":
      return (
        <strong key={key} className="font-semibold text-fg">
          {phrasing(node.children, context)}
        </strong>
      )
    case "delete":
      return <del key={key}>{phrasing(node.children, context)}</del>
    case "inlineCode":
      return (
        <code
          key={key}
          className="rounded-xs bg-pill px-1 py-px font-mono text-[11px] [overflow-wrap:anywhere] text-fg"
        >
          {node.value}
        </code>
      )
    case "break":
      return <br key={key} />
    case "link":
    case "linkReference": {
      const found = linkOf(node, context)
      const target = found !== null && context.links.drawn < MOST_LINKS ? found : null
      if (target !== null) context.links.drawn += 1
      const words = phrasing(node.children, context)
      return target === null ? (
        <span key={key}>{words}</span>
      ) : (
        <MessageLink key={key} target={target}>
          {words}
        </MessageLink>
      )
    }
    case "image":
      return <MessageImage key={key} alt={node.alt ?? ""} url={node.url} />
    case "imageReference":
      return (
        <MessageImage
          key={key}
          alt={node.alt ?? ""}
          url={context.definitions.get(node.identifier)?.url ?? ""}
        />
      )
    case "footnoteReference":
      return (
        <sup key={key} className="text-muted-foreground">
          [{node.label ?? node.identifier}]
        </sup>
      )
    case "html":
      // HTML is the words it is made of.
      return node.value
    default:
      return plainText(node)
  }
}

/** What a paragraph, a heading, a cell or a mark holds: one level deeper than its holder. */
function phrasing(children: ReadonlyArray<PhrasingContent>, context: Context): ReactNode {
  const inner = { ...context, depth: context.depth + 1 }
  return children.map((child, at) => inline(child, inner, at))
}

const HEADINGS = ["h3", "h4", "h5", "h6", "h6", "h6"] as const

function listItem(item: ListItem, context: Context, key: number): ReactNode {
  const inner = { ...context, tight: !(item.spread ?? false) && context.tight }
  // A task's box beside its words, on their first line (a tight item's words are a block).
  if (item.checked != null)
    return (
      <li key={key} className="my-0.5 -ml-4 flex list-none items-start" data-message-task-item>
        <TaskBox done={item.checked} />
        <div className="min-w-0 flex-1">{blocks(item.children, inner)}</div>
      </li>
    )
  return (
    <li key={key} className="my-0.5 pl-0.5">
      {blocks(item.children, inner)}
    </li>
  )
}

function list(node: List, context: Context, key: number): ReactNode {
  const inner = { ...context, tight: !(node.spread ?? false) }
  const items = node.children.map((item, at) => listItem(item, inner, at))
  const place = "my-1.5 pl-5 first:mt-0 last:mb-0 [&_ol]:my-0.5 [&_ul]:my-0.5"
  return node.ordered === true ? (
    <ol key={key} start={node.start ?? undefined} className={cn(place, "list-decimal")}>
      {items}
    </ol>
  ) : (
    <ul key={key} className={cn(place, "list-disc")}>
      {items}
    </ul>
  )
}

function table(node: Table, context: Context, key: number): ReactNode {
  const [head, ...rows] = node.children
  const cell = (cells: Table["children"][number], header: boolean, at: number) => (
    <tr key={at} className="border-b border-line-2 last:border-b-0">
      {cells.children.map((each, column) => {
        const Cell = header ? "th" : "td"
        return (
          <Cell
            // oxlint-disable-next-line react/no-array-index-key -- a table's cells never move
            key={column}
            style={{ textAlign: node.align?.[column] ?? undefined }}
            className={cn("px-2 py-1 align-top", header && "font-semibold text-fg")}
          >
            {phrasing(each.children, context)}
          </Cell>
        )
      })}
    </tr>
  )
  return (
    <div
      key={key}
      className="my-1.5 w-fit max-w-full overflow-x-auto rounded-md border border-line-2 first:mt-0 last:mb-0"
    >
      <table className="border-collapse text-cap">
        {head !== undefined && <thead className="bg-card-2">{cell(head, true, 0)}</thead>}
        <tbody>{rows.map((row, at) => cell(row, false, at))}</tbody>
      </table>
    </div>
  )
}

function block(node: RootContent, context: Context, key: number): ReactNode {
  // Containers past a depth are shown as their words: a message can nest a thousand quotes.
  if (context.depth > MOST_DEPTH)
    return (
      <p key={key} className="whitespace-pre-wrap" data-message-flattened>
        {plainText(node)}
      </p>
    )
  const inner = { ...context, depth: context.depth + 1 }
  switch (node.type) {
    case "paragraph":
      return context.tight ? (
        <span key={key} className="block">
          {phrasing(node.children, context)}
        </span>
      ) : (
        <p key={key} className="my-1.5 first:mt-0 last:mb-0">
          {phrasing(node.children, context)}
        </p>
      )
    case "heading": {
      const Heading = HEADINGS[node.depth - 1] ?? "h6"
      return (
        <Heading
          key={key}
          className={cn(
            "mt-2.5 mb-1 font-semibold text-fg first:mt-0",
            node.depth <= 2 ? "text-sm" : "text-xs"
          )}
        >
          {phrasing(node.children, context)}
        </Heading>
      )
    }
    case "thematicBreak":
      return <hr key={key} className="my-2.5 border-line-2" />
    case "blockquote":
      return (
        <blockquote
          key={key}
          className="my-1.5 border-l-2 border-line pl-2.5 text-muted-foreground first:mt-0 last:mb-0"
        >
          {blocks(node.children, { ...inner, tight: false })}
        </blockquote>
      )
    case "list":
      return list(node, inner, key)
    case "code":
      return (
        <pre
          key={key}
          className="my-1.5 rounded-md border border-line-2 bg-card-2 px-2 py-1.5 text-[11px] [overflow-wrap:anywhere] whitespace-pre-wrap text-fg first:mt-0 last:mb-0"
        >
          <code>{node.value}</code>
        </pre>
      )
    case "html":
      return (
        <p key={key} className="my-1.5 whitespace-pre-wrap first:mt-0 last:mb-0">
          {node.value}
        </p>
      )
    case "table":
      return table(node, inner, key)
    case "definition":
      return null
    case "footnoteDefinition":
      return (
        <div key={key} className="my-1.5 flex gap-1.5 text-cap first:mt-0 last:mb-0">
          <span className="shrink-0 text-muted-foreground">[{node.label ?? node.identifier}]</span>
          <div className="min-w-0">{blocks(node.children, { ...inner, tight: false })}</div>
        </div>
      )
    default:
      return (
        <p key={key} className="my-1.5 whitespace-pre-wrap first:mt-0 last:mb-0">
          {plainText(node)}
        </p>
      )
  }
}

function blocks(children: ReadonlyArray<RootContent>, context: Context): ReactNode {
  return children.map((child, at) => block(child, context, at))
}

/**
 * `text` (a commit's body) drawn from `tree`, its Markdown (`message-tree.ts` reads it): lines
 * of skeleton while it is read (`undefined`), and as plain text, as it was before Markdown,
 * when it could not be read in time (`null`). `data-message-markdown` says which.
 */
export function MessageMarkdown({
  text,
  tree,
  className,
}: {
  text: string
  tree: Root | null | undefined
  className?: string
}) {
  const box = cn("text-xs [overflow-wrap:anywhere] text-fg-2", className)
  if (tree === undefined)
    return (
      <div className={cn(box, "flex flex-col gap-1.5 py-0.5")} data-message-markdown="reading">
        <Skeleton className="h-3 w-4/5 rounded-md" />
        <Skeleton className="h-3 w-3/5 rounded-md" />
      </div>
    )
  if (tree === null)
    return (
      <div className={box} data-message-markdown="plain">
        <p className="whitespace-pre-wrap">{text}</p>
      </div>
    )
  return (
    <div className={box} data-message-markdown="read">
      {blocks(tree.children, {
        definitions: definitionsOf(tree),
        links: { drawn: 0 },
        depth: 0,
        tight: false,
      })}
    </div>
  )
}
