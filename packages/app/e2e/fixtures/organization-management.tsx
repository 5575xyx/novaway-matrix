import { render } from "solid-js/web"
import "@/index.css"
import { DialogProvider, useDialog } from "@novaway/ui/context/dialog"
import { OrganizationManagement } from "@/components/organization-management"
import { GlobalSDKProvider } from "@/context/global-sdk"
import { LanguageProvider } from "@/context/language"
import { PlatformProvider, type Platform } from "@/context/platform"
import { ServerConnection, ServerProvider } from "@/context/server"

const platform: Platform = {
  platform: "web",
  openLink: () => {},
  restart: async () => {},
  back: () => {},
  forward: () => {},
  notify: async () => {},
}
const server: ServerConnection.Http = { type: "http", http: { url: window.location.origin } }

function Launch() {
  const dialog = useDialog()
  return (
    <button
      onClick={() =>
        dialog.show(() => (
          <OrganizationManagement directory="/organization-fixture" onChanged={() => {}} onDispatch={() => {}} />
        ))
      }
    >
      Open organization
    </button>
  )
}

render(
  () => (
    <PlatformProvider value={platform}>
      <LanguageProvider locale="en">
        <ServerProvider defaultServer={ServerConnection.key(server)} servers={[server]} disableHealthCheck>
          <GlobalSDKProvider>
            <DialogProvider>
              <Launch />
            </DialogProvider>
          </GlobalSDKProvider>
        </ServerProvider>
      </LanguageProvider>
    </PlatformProvider>
  ),
  document.getElementById("root")!,
)
