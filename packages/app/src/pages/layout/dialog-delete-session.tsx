import { useLocation, useNavigate, useParams } from "@solidjs/router"
import { base64Encode } from "@novaway/core/util/encode"
import { produce } from "solid-js/store"
import { useGlobalSync } from "@/context/global-sync"
import { useGlobalSDK } from "@/context/global-sdk"
import { DialogSessionAction } from "./dialog-session-action"
import { sessionIDFromRoutePath } from "./session-route"

export function useDeleteSession() {
  const globalSDK = useGlobalSDK()
  const globalSync = useGlobalSync()
  const navigate = useNavigate()
  const location = useLocation()
  const params = useParams()

  return async (props: { sessionID: string; directory: string }) => {
    const [store, setSessionStore] = globalSync.child(props.directory)
    const removed = new Set<string>([props.sessionID])
    const byParent = new Map<string, string[]>()
    const sessions = store.session ?? []
    for (const item of sessions) {
      const parentID = item.parentID
      if (!parentID) continue
      const existing = byParent.get(parentID)
      if (existing) {
        existing.push(item.id)
        continue
      }
      byParent.set(parentID, [item.id])
    }
    const stack = [props.sessionID]
    while (stack.length) {
      const parentID = stack.pop()
      if (!parentID) continue
      const children = byParent.get(parentID)
      if (!children) continue
      for (const child of children) {
        if (removed.has(child)) continue
        removed.add(child)
        stack.push(child)
      }
    }
    await globalSDK.createClient({ directory: props.directory, throwOnError: true }).session.delete({
      sessionID: props.sessionID,
    })
    setSessionStore(
      "session",
      produce((draft) => {
        for (let i = draft.length - 1; i >= 0; i--) {
          if (removed.has(draft[i].id)) draft.splice(i, 1)
        }
      }),
    )
    const activeSessionID = params.id ?? sessionIDFromRoutePath(location.pathname)
    const slug = props.directory === "global-chat" ? props.directory : base64Encode(props.directory)
    if (activeSessionID && removed.has(activeSessionID)) navigate(`/${slug}/session`)
  }
}

export function DialogDeleteSession(props: {
  sessionID: string
  title: string
  directory: string
  onDeleted?: () => void
}) {
  const remove = useDeleteSession()
  return (
    <DialogSessionAction
      action="delete"
      count={1}
      name={props.title}
      run={async () => {
        await remove(props)
        props.onDeleted?.()
        return 0
      }}
    />
  )
}
