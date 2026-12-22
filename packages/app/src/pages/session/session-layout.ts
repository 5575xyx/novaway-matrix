import { useParams } from "@solidjs/router"
import { useSessionIdentity } from "@/context/session-identity"
import { createMemo } from "solid-js"
import { useLayout } from "@/context/layout"

export const useSessionKey = () => {
  const params = useSessionIdentity(useParams)
  const sessionKey = createMemo(() => `${params.dir}${params.id ? "/" + params.id : ""}`)
  return { params, sessionKey }
}

// Embedded chats have their own identity, but only the route page mounts SessionSidePanel.
export const useSidePanelTabs = () => {
  const layout = useLayout()
  const route = useParams()
  const key = createMemo(() => `${route.dir}${route.id ? "/" + route.id : ""}`)
  return createMemo(() => layout.tabs(key))
}

export const useSessionLayout = () => {
  const layout = useLayout()
  const { params, sessionKey } = useSessionKey()
  return {
    params,
    sessionKey,
    tabs: createMemo(() => layout.tabs(sessionKey)),
    view: createMemo(() => layout.view(sessionKey)),
  }
}
