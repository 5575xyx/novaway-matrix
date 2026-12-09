import { lazy, Suspense, type Component } from "solid-js"
import { ToolRegistry, type ToolProps } from "@novaway/ui/message-part"
import { useLanguage } from "@/context/language"
import { Dynamic } from "solid-js/web"

const KnowledgeTool = lazy(() =>
  import("./knowledge-tool").then((module) => ({ default: module.KnowledgeToolComponent })),
)
const TeamRunTool = lazy(() =>
  import("./team-run-tool").then((module) => ({ default: module.TeamRunToolComponent })),
)
const ReviewDocumentCard = lazy(() =>
  import("./review-document-card").then((module) => ({ default: module.ReviewDocumentCard })),
)
const PlanApprovalCard = lazy(() =>
  import("./plan-approval-card").then((module) => ({ default: module.PlanApprovalCard })),
)

function ToolLoading() {
  const language = useLanguage()
  return (
    <div role="status" class="px-3 py-2 text-12-regular text-foreground-subtle">
      {language.t("common.loading")}
    </div>
  )
}

function deferred(component: Component<ToolProps>): Component<ToolProps> {
  return (props) => (
    <Suspense fallback={<ToolLoading />}>
      <Dynamic component={component} {...props} />
    </Suspense>
  )
}

ToolRegistry.register({ name: "knowledge_search", render: deferred(KnowledgeTool) })
ToolRegistry.register({ name: "team_run", render: deferred(TeamRunTool) })
ToolRegistry.register({ name: "team_run_status", render: deferred(TeamRunTool) })
ToolRegistry.register({ name: "review_document", render: deferred(ReviewDocumentCard) })
ToolRegistry.register({ name: "plan_exit", render: deferred(PlanApprovalCard) })
