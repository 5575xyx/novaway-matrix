import { onMount } from "solid-js"
import { PlatformAccountsProvider, usePlatformAccounts } from "@/context/platform-accounts"
import { PulseSidebar } from "./PulseSidebar"
import { PulseMain } from "./PulseMain"

function OperationsWorkbenchPanelInner() {
  const platform = usePlatformAccounts()
  onMount(() => {
    void Promise.all([platform.refreshGroups(), platform.refreshAccounts()]).then(() => platform.refreshProfiles())
  })
  return (
    <div
      data-component="operations-workbench-panel"
      class="flex min-h-0 size-full flex-col overflow-hidden bg-background-alt/25"
    >
      <div class="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        <span class="text-13-medium text-foreground">运营工作台</span>
        <span class="rounded-full border border-border bg-background px-2 py-0.5 text-11-regular text-foreground-subtle">
          账号 {platform.store.accounts.length}
        </span>
        <span class="rounded-full border border-border bg-background px-2 py-0.5 text-11-regular text-success-base">
          在线 {platform.onlineCount()}
        </span>
      </div>
      <div class="flex min-h-0 flex-1">
        <div class="w-56 shrink-0 overflow-y-auto border-r border-border bg-background-alt/40">
          <PulseSidebar />
        </div>
        <div class="min-w-0 flex-1 overflow-auto">
          <PulseMain />
        </div>
      </div>
    </div>
  )
}

/** 右侧面板承载账号矩阵管理；运营对话仍走主会话，不在这里重复开一个输入区。 */
export function OperationsWorkbenchPanel() {
  return (
    <PlatformAccountsProvider>
      <OperationsWorkbenchPanelInner />
    </PlatformAccountsProvider>
  )
}
