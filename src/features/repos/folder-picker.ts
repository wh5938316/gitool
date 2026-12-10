import type { Here } from "@/features/machines/where"
import { t } from "@/i18n"
import { backend } from "@/lib/backend"

type Picker = () => Promise<string | null>

let override: Picker | undefined

/**
 * Asks the person for a folder of this Mac with the native picker, its title in the interface's
 * language (the picker's own buttons are the system's). Resolves with null when they cancel.
 */
export function pickRepositoryFolder(_here: Here): Promise<string | null> {
  return override?.() ?? backend.pickFolder(t("repos.add.pickerTitle"))
}

/**
 * For the self-test only: a native dialog would wait for a person, so the check answers
 * in its place and the rest of "add repository" runs as it does for a person.
 */
export function answerFolderPicker(picker: Picker | undefined): void {
  override = picker
}
