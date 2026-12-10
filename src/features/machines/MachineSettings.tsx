import { useMutation } from "@tanstack/react-query"
import { useId, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { ErrorNotice } from "@/components/error-notice"
import { PlusIcon } from "@/components/icons"
import { InfoTip } from "@/components/info-tip"
import { ListCard, ROW, SectionHead } from "@/components/page"
import { MenuRow } from "@/components/row-menu"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  type MachineForm,
  addMachine,
  editMachine,
  removeMachine,
  useMachines,
} from "@/features/machines/list"
import { MachineDot, MachineMenuItems, MarkSlot } from "@/features/machines/MachineBits"
import { MachineDrawer } from "@/features/machines/MachineDrawer"
import {
  DEFAULT_HELPER_DIR,
  changeErrorWords,
  formProblemWords,
  isChangeError,
  stateWords,
} from "@/features/machines/words"
import { Fold } from "@/features/settings/rows"
import type { MachineEntry } from "@/lib/bindings/MachineEntry"
import type { MachineStatus } from "@/lib/bindings/MachineStatus"
import { cn } from "@/lib/utils"

const EMPTY: MachineForm = { target: "", name: "", helperDir: "" }

/**
 * Settings › Machines: the other computers whose repositories gitool shows, each with its state
 * and a "…" menu (Retry, Edit…, Details…, Copy SSH target, Remove…), and under the list the
 * form that adds one. Adding or changing how one is reached is confirmed in a dialog of the
 * system's (the backend's), which says what will be run where.
 */
export function MachineSettings() {
  const { t } = useTranslation()
  const machines = useMachines()
  const [details, setDetails] = useState<string | null>(null)
  const [editing, setEditing] = useState<MachineStatus>()
  const [removing, setRemoving] = useState<MachineStatus>()
  if (!machines.read) return null
  return (
    <>
      <SectionHead label={t("machines.settings.title")} className="mt-4">
        <InfoTip>{t("machines.settings.help")}</InfoTip>
      </SectionHead>
      <ListCard data-machine-settings="">
        {machines.machines.length === 0 ? (
          <div className={cn(ROW, "min-h-10 text-xs text-muted-foreground")}>
            {t("machines.settings.none")}
          </div>
        ) : (
          machines.machines.map((status) => (
            <MachineRow
              key={status.entry.id}
              status={status}
              onDetails={() => {
                setDetails(status.entry.id)
              }}
              onEdit={() => {
                setEditing(status)
              }}
              onRemove={() => {
                setRemoving(status)
              }}
            />
          ))
        )}
        {machines.skipped > 0 && (
          <div
            className={cn(ROW, "min-h-9 text-cap text-muted-foreground")}
            data-machines-skipped=""
          >
            {t("machines.settings.skipped", { count: machines.skipped })}
          </div>
        )}
      </ListCard>
      {/* Under the card, not in it: a box of its own holds no boxed fields. The toggle's box
          and the fields are on the card's edge, as every fold's box is on its line. */}
      <div className="mt-1.5" data-scroll-key="setting:machine-add">
        <Fold label={t("machines.settings.add")} defaultOpen={false} data-machine-add="">
          <AddMachine />
        </Fold>
      </div>
      <MachineDrawer
        machineId={details}
        onClose={() => {
          setDetails(null)
        }}
      />
      <EditMachine
        status={editing}
        onClose={() => {
          setEditing(undefined)
        }}
      />
      <RemoveMachine
        status={removing}
        onClose={() => {
          setRemoving(undefined)
        }}
      />
    </>
  )
}

function MachineRow({
  status,
  onDetails,
  onEdit,
  onRemove,
}: {
  status: MachineStatus
  onDetails: () => void
  onEdit: () => void
  onRemove: () => void
}) {
  const { t } = useTranslation()
  const { entry } = status
  return (
    <MenuRow
      label={t("common.row.actions", { name: entry.name })}
      items={
        <MachineMenuItems
          status={status}
          onDetails={onDetails}
          onEdit={onEdit}
          onRemove={onRemove}
        />
      }
      render={
        <div
          className={cn(ROW, "min-h-10")}
          data-scroll-key={`setting:machine:${entry.id}`}
          data-machine-row={entry.name}
          data-machine-state={status.state.state}
        />
      }
    >
      <MarkSlot>
        <MachineDot status={status} />
      </MarkSlot>
      <div className="flex min-w-0 flex-1 items-baseline gap-2 text-xs">
        <span className="truncate font-medium text-fg">{entry.name}</span>
        <span className="truncate font-mono text-cap text-muted-foreground">{entry.target}</span>
      </div>
      <span className="shrink-0 text-cap text-muted-foreground">{stateWords(status.state, t)}</span>
    </MenuRow>
  )
}

/** The three fields of a machine, with what is wrong with each under it. */
function MachineFields({
  form,
  onChange,
  error,
  first,
}: {
  form: MachineForm
  onChange: (form: MachineForm) => void
  error: unknown
  first?: React.Ref<HTMLInputElement>
}) {
  const { t } = useTranslation()
  const wrong =
    isChangeError(error) && error.kind === "form"
      ? { field: error.field, words: formProblemWords(error.field, error.problem, t) }
      : null
  const id = useId()
  const field = (
    name: keyof MachineForm,
    label: string,
    placeholder: string,
    help?: React.ReactNode
  ) => (
    <div className="flex flex-col gap-1" data-machine-field={name}>
      <span className="flex items-center gap-1 text-cap text-muted-foreground">
        <label htmlFor={`${id}-${name}`}>{label}</label>
        {help}
      </span>
      <Input
        id={`${id}-${name}`}
        ref={name === "target" ? first : undefined}
        value={form[name]}
        onChange={(event) => {
          onChange({ ...form, [name]: event.target.value })
        }}
        placeholder={placeholder}
        aria-invalid={wrong?.field === name || undefined}
        className={cn(name !== "name" && "font-mono text-cap")}
        autoComplete="off"
        spellCheck={false}
      />
      {wrong?.field === name && (
        <span className="text-cap text-err" data-machine-field-problem={name}>
          {wrong.words}
        </span>
      )}
    </div>
  )
  return (
    <div className="flex flex-col gap-2.5">
      {field("target", t("machines.form.target"), t("machines.form.targetPlaceholder"))}
      {field("name", t("machines.form.name"), t("machines.form.namePlaceholder"))}
      {field(
        "helperDir",
        t("machines.form.folder"),
        DEFAULT_HELPER_DIR,
        <InfoTip>{t("machines.form.folderHelp", { folder: DEFAULT_HELPER_DIR })}</InfoTip>
      )}
      {wrong?.field === "machine" && (
        <span className="text-cap text-err" data-machine-field-problem="machine">
          {wrong.words}
        </span>
      )}
      {error !== null && error !== undefined && wrong === null && (
        <ErrorNotice title={t("machines.form.notSaved")} message={changeErrorWords(error, t)} />
      )}
    </div>
  )
}

/**
 * Adds a machine once the system's dialog is confirmed; declined, the form stays as typed.
 * The new machine starts connecting at once.
 */
function AddMachine() {
  const { t } = useTranslation()
  const [form, setForm] = useState(EMPTY)
  const add = useMutation({ mutationFn: addMachine })
  return (
    <form
      className="flex flex-col gap-2.5"
      onSubmit={(event) => {
        event.preventDefault()
        add.mutate(form, {
          onSuccess: (added) => {
            if (added !== null) setForm(EMPTY)
          },
        })
      }}
    >
      <MachineFields
        form={form}
        onChange={(next) => {
          setForm(next)
          // What was refused was what was typed then: an edit takes its words away.
          if (add.error !== null) add.reset()
        }}
        error={add.error}
      />
      <div>
        <Button
          type="submit"
          variant="outline"
          data-action="machine-add"
          disabled={add.isPending || form.target.trim() === ""}
        >
          <PlusIcon />
          {t("machines.form.add")}
        </Button>
      </div>
    </form>
  )
}

function formOf(entry: MachineEntry): MachineForm {
  return { target: entry.target, name: entry.name, helperDir: entry.helperDir ?? "" }
}

/** Changes a machine's target, name or helper folder; saved once the system's dialog is confirmed. */
function EditMachine({
  status,
  onClose,
}: {
  status: MachineStatus | undefined
  onClose: () => void
}) {
  const { t } = useTranslation()
  // The last machine edited stays while the dialog closes.
  const [shown, setShown] = useState(status)
  const [form, setForm] = useState(EMPTY)
  if (status !== undefined && status !== shown) {
    setShown(status)
    if (status.entry.id !== shown?.entry.id) setForm(formOf(status.entry))
  }
  const first = useRef<HTMLInputElement>(null)
  const edit = useMutation({
    mutationFn: ({ id, form: typed }: { id: string; form: MachineForm }) => editMachine(id, typed),
  })
  const current = status ?? shown
  return (
    <Dialog
      open={status !== undefined}
      onOpenChange={(open) => {
        if (!open) {
          edit.reset()
          setShown(undefined)
          onClose()
        }
      }}
    >
      {current !== undefined && (
        <DialogContent data-dialog="edit-machine" initialFocus={first}>
          <DialogHeader>
            <DialogTitle>
              {t("machines.form.editTitle", { machine: current.entry.name })}
            </DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              edit.mutate(
                { id: current.entry.id, form },
                {
                  onSuccess: (saved) => {
                    if (saved === null) return
                    edit.reset()
                    setShown(undefined)
                    onClose()
                  },
                }
              )
            }}
          >
            <DialogBody>
              <MachineFields
                form={form}
                onChange={(next) => {
                  setForm(next)
                  if (edit.error !== null) edit.reset()
                }}
                error={edit.error}
                first={first}
              />
            </DialogBody>
            <DialogFooter>
              <Button
                type="submit"
                data-action="machine-save"
                disabled={edit.isPending || form.target.trim() === ""}
              >
                {t("machines.form.save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      )}
    </Dialog>
  )
}

/** Takes a machine out of gitool's list; nothing on the machine changes. */
function RemoveMachine({
  status,
  onClose,
}: {
  status: MachineStatus | undefined
  onClose: () => void
}) {
  const { t } = useTranslation()
  const remove = useMutation({ mutationFn: removeMachine })
  // The last machine asked about stays while the dialog closes.
  const [shown, setShown] = useState(status)
  if (status !== undefined && status !== shown) setShown(status)
  const name = (status ?? shown)?.entry.name ?? ""
  return (
    <AlertDialog
      open={status !== undefined}
      onOpenChange={(open) => {
        if (!open) {
          remove.reset()
          onClose()
        }
      }}
    >
      <AlertDialogContent data-dialog="remove-machine">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("machines.remove.title", { machine: name })}</AlertDialogTitle>
          <AlertDialogDescription>{t("machines.remove.body")}</AlertDialogDescription>
          {remove.isError && (
            <ErrorNotice
              title={t("machines.remove.notRemoved")}
              message={changeErrorWords(remove.error, t)}
              className="mt-1"
            />
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.dialog.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            type="button"
            variant="danger"
            data-action="confirm-remove-machine"
            disabled={remove.isPending}
            onClick={() => {
              if (status === undefined) return
              remove.mutate(status.entry.id, { onSuccess: onClose })
            }}
          >
            {t("machines.remove.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
