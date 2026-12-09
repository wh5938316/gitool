import type { Root } from "mdast"
import { fromMarkdown } from "mdast-util-from-markdown"
import { gfmFromMarkdown } from "mdast-util-gfm"
import { gfm } from "micromark-extension-gfm"

import { settleTree } from "@/features/commits/message-markdown"

/**
 * Reads a message's body as Markdown (see `message-markdown.ts`). Only the worker
 * (`message-worker.ts`) and tests import this, so the reader stays out of the page's own
 * bundle and never runs on its thread.
 */

/**
 * The tree of `text`, or null when it could not be read or is too big to draw (then it is
 * shown as plain text).
 */
export function parseMessage(text: string): Root | null {
  try {
    return settleTree(
      fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] })
    )
  } catch {
    // Strong emphasis nested thousands deep runs a recursive step out of stack.
    return null
  }
}
