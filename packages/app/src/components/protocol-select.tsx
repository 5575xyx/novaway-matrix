import { protocolIDs, protocols, type ModelProtocol, type ProtocolChoice } from "@novaway/core/model-protocol"
import { Select } from "@novaway/ui/select"
import { useLanguage } from "@/context/language"

type Props =
  | { model?: false; value?: ProtocolChoice; onChange: (value: ProtocolChoice) => void }
  | { model: true; value?: ModelProtocol; onChange: (value: ModelProtocol) => void }

export function ProtocolSelect(props: Props) {
  const language = useLanguage()
  const choices = (): ModelProtocol[] => (props.model ? ["inherit", "auto", ...protocolIDs] : ["auto", ...protocolIDs])
  const label = (value: ModelProtocol) =>
    value === "inherit"
      ? language.t("provider.protocol.inherit")
      : value === "auto"
        ? language.t("provider.protocol.auto")
        : protocols[value].label
  return (
    <div class="flex flex-wrap items-center justify-between gap-2" data-component="protocol-select">
      <span class="text-12-medium text-foreground-subtle">
        {language.t(props.model ? "provider.protocol.model" : "provider.protocol.default")}
      </span>
      <Select
        size="small"
        triggerProps={{
          "aria-label": language.t(props.model ? "provider.protocol.model" : "provider.protocol.default"),
        }}
        options={choices()}
        current={props.value ?? (props.model ? "inherit" : "auto")}
        value={(value) => value}
        label={label}
        onSelect={(value) => {
          if (!value) return
          if (value !== "inherit") props.onChange(value)
          else if (props.model) props.onChange(value)
        }}
      />
    </div>
  )
}
