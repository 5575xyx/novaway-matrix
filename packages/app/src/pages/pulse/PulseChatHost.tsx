import { CommentsProvider } from "@/context/comments"
import { FileProvider } from "@/context/file"
import { PromptProvider } from "@/context/prompt"
import { OfficeAgentProvider } from "@/pages/session/office-agent-context"
import { PulseSessionPane } from "./PulseSessionPane"

/** The plugin route already shares the directory client, session identity, data and model. */
export function PulseChatHost(props: { directory: string }) {
  return (
    <FileProvider>
      <PromptProvider>
        <CommentsProvider>
          <OfficeAgentProvider>
            <PulseSessionPane directory={props.directory} />
          </OfficeAgentProvider>
        </CommentsProvider>
      </PromptProvider>
    </FileProvider>
  )
}
