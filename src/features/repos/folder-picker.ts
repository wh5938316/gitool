import { backend } from "@/lib/backend"

type Picker = () => Promise<string | null>

let override: Picker | undefined

/**
 * Asks the person for a folder with the native picker. Resolves with null when they
 * cancel.
 */
export function pickRepositoryFolder(): Promise<string | null> {
  return override?.() ?? backend.pickFolder("Add a repository")
}

/**
 * For the self-test only: a native dialog would wait for a person, so the check answers
 * in its place and the rest of "add repository" runs as it does for a person.
 */
export function answerFolderPicker(picker: Picker | undefined): void {
  override = picker
}
