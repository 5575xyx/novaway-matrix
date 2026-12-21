import type { OfficeEditorAssistant } from "./office-editor-host"

/** Runtime bridge from the file panel to mounted binary Office editors. */
export function officeEditorKey(directory: string, path: string) {
  return `${directory}\u0000${path}`
}

const officeSaves = new Map<
  string,
  {
    save: () => Promise<void>
    snapshot?: () => Promise<Uint8Array | undefined>
    reference?: OfficeEditorAssistant["reference"]
  }
>()
const officeCloseGuards = new Map<string, () => Promise<boolean>>()
const officeDirtyChecks = new Set<() => boolean>()
const officeDirtyEvent = "novaway:check-office-dirty"

const hasUnsavedOfficeEdits = () => [...officeDirtyChecks].some((dirty) => dirty())

function guardOfficeUnload(event: BeforeUnloadEvent) {
  if (!hasUnsavedOfficeEdits()) return
  event.preventDefault()
  event.returnValue = ""
}

function reportOfficeDirty(event: Event) {
  if (hasUnsavedOfficeEdits()) event.preventDefault()
}

/** Include detached editors: switching tabs must not disable protection. */
export function registerOfficeEditorDirty(dirty: () => boolean) {
  if (officeDirtyChecks.size === 0) {
    window.addEventListener("beforeunload", guardOfficeUnload)
    window.addEventListener(officeDirtyEvent, reportOfficeDirty)
  }
  officeDirtyChecks.add(dirty)
  return () => {
    officeDirtyChecks.delete(dirty)
    if (officeDirtyChecks.size > 0) return
    window.removeEventListener("beforeunload", guardOfficeUnload)
    window.removeEventListener(officeDirtyEvent, reportOfficeDirty)
  }
}

export function registerOfficeEditorSave(
  path: string,
  save: () => Promise<void>,
  snapshot?: () => Promise<Uint8Array | undefined>,
  reference?: OfficeEditorAssistant["reference"],
) {
  const entry = { save, snapshot, reference }
  officeSaves.set(path, entry)
  return () => {
    if (officeSaves.get(path) === entry) officeSaves.delete(path)
  }
}

export async function readOfficeSelection(key: string) {
  const entry = officeSaves.get(key)
  const selection = await entry?.reference?.()
  return officeSaves.get(key) === entry ? selection : undefined
}

/** Serialize the current editor without overwriting the source or clearing dirty state. */
export async function snapshotOfficeEditor(path: string | undefined) {
  if (!path) return undefined
  return officeSaves.get(path)?.snapshot?.()
}

export function registerOfficeEditorCloseGuard(path: string, guard: () => Promise<boolean>) {
  officeCloseGuards.set(path, guard)
  return () => {
    if (officeCloseGuards.get(path) === guard) officeCloseGuards.delete(path)
  }
}

export async function saveOfficeEditor(path: string | undefined) {
  if (!path) return false
  const entry = officeSaves.get(path)
  if (!entry) return false
  await entry.save()
  return true
}

export async function confirmOfficeEditorClose(path: string | undefined, directory?: string) {
  if (!path) return true
  return (await officeCloseGuards.get(directory === undefined ? path : officeEditorKey(directory, path))?.()) ?? true
}
