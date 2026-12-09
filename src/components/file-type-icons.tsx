import { fileIconOf, folderIconOf, iconUrl } from "@/features/diff/file-icons"
// File type icons from Symbols (miguelsolorio/vscode-symbols, MIT; public/file-icons/LICENSE.txt),
// beside each file and folder in the changed-file lists. Like brand-icons.tsx, an exception to
// "icons only from icons.tsx": they say only what type a file is, the way an editor's file tree
// does, and are used for nothing else; every other icon on those lists (the arrows, the view
// switch) is Nucleo's. Several of them are other projects' logos (Rust, TypeScript, Docker…),
// shown only to name a file's type.
//
// Drawn as images, not inline SVG: some icons define masks by id or carry a <style>, which would
// meet in one page, and an image is one element however detailed its drawing. The files are the
// app's own (scripts/file-icons/update.ts copies them), loaded only when a row needs one.
import { cn } from "@/lib/utils"

function TypeIcon({ icon, className }: { icon: string; className: string | undefined }) {
  return (
    <img
      src={iconUrl(icon)}
      alt=""
      aria-hidden
      width={16}
      height={16}
      draggable={false}
      decoding="async"
      data-file-icon={icon}
      className={cn("size-4 shrink-0 select-none", className)}
    />
  )
}

/** The icon of the file at `path`, by its name and extension. */
export function FileTypeIcon({ path, className }: { path: string; className?: string }) {
  return <TypeIcon icon={fileIconOf(path)} className={className} />
}

/** A folder's icon: the same for every folder, open while its files are shown. */
export function FolderTypeIcon({ open, className }: { open: boolean; className?: string }) {
  return <TypeIcon icon={folderIconOf(open)} className={className} />
}
