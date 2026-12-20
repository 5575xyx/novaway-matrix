export const MATERIALS_ATTACH_EVENT = "novaway:materials-attach"

export const OPEN_MATERIALS_EVENT = "novaway:open-materials"
export type MaterialsTarget = { targetSessionID?: string; targetDirectory?: string; composer?: symbol }
export type MaterialsAttachPayload = MaterialsTarget & {
  url: string
  instruction?: string
  file?: File
  result?: Promise<boolean>
  filename: string
  mime: string
  path?: string
  directory?: string
}

export function dispatchMaterialsAttach(payload: MaterialsAttachPayload) {
  const event = new CustomEvent<MaterialsAttachPayload>(MATERIALS_ATTACH_EVENT, { detail: payload, cancelable: true })
  window.dispatchEvent(event)
  return payload.result ?? Promise.resolve(false)
}
