import { backend } from "@/lib/backend"

type Writer = (text: string) => Promise<unknown>

let override: Writer | undefined

/** Puts `text` on the clipboard (through the backend: the window need not have focus). */
export function copyText(text: string): Promise<unknown> {
  return override?.(text) ?? backend.clipboardWrite(text)
}

/**
 * For the self-test only: the real clipboard belongs to whoever is at the machine, so the
 * check takes what would be copied instead, and the rest of the click runs as usual.
 */
export function replaceClipboard(writer: Writer | undefined): void {
  override = writer
}
