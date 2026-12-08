import { backend } from "@/lib/backend"

type Opener = (session: number) => Promise<string>

let override: Opener | undefined

/**
 * Has Claude Desktop open a session, by the session's key (the backend makes the
 * `claude://resume?session=<id>` link), and resolves with the link once it is handed over.
 */
export function openInClaudeDesktop(session: number): Promise<string> {
  return override?.(session) ?? backend.sessionOpenInDesktop(session)
}

/**
 * For the self-tests only: Claude Desktop would come up in front of whoever is at the machine,
 * so a check takes the request instead (the backend opens nothing in a self-test either), or
 * answers with a failure to picture it, and the rest of the click runs as usual.
 */
export function replaceDesktopOpener(opener: Opener | undefined): void {
  override = opener
}
