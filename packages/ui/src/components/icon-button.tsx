import { Button as Kobalte } from "@kobalte/core/button"
import { type ComponentProps, splitProps } from "solid-js"
import { Icon, IconProps } from "./icon"

export interface IconButtonProps extends ComponentProps<typeof Kobalte> {
  icon: IconProps["name"]
  size?: "small" | "normal" | "large"
  iconSize?: IconProps["size"]
  variant?: "primary" | "secondary" | "ghost"
}

// Message history can mount multiple toolbars in a single scroll frame. These
// are always native buttons, with no menus or nested interactive controls.
export function MessageAction(props: {
  icon: IconProps["name"]
  label: string
  onClick: (event: MouseEvent) => void
  disabled?: boolean
  pressed?: boolean
  copied?: boolean
}) {
  return (
    <button
      type="button"
      data-component="icon-button"
      data-pressable
      data-icon={props.icon}
      data-size="normal"
      data-variant="ghost"
      data-copied={props.copied || undefined}
      aria-label={props.label}
      title={props.label}
      aria-pressed={props.pressed}
      disabled={props.disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => props.onClick(event)}
    >
      <Icon name={props.icon} size="small" />
    </button>
  )
}

export function IconButton(props: ComponentProps<"button"> & IconButtonProps) {
  const [split, rest] = splitProps(props, ["variant", "size", "iconSize", "class", "classList"])
  return (
    <Kobalte
      {...rest}
      data-component="icon-button"
      data-pressable
      data-icon={props.icon}
      data-size={split.size || "normal"}
      data-variant={split.variant || "secondary"}
      classList={{
        ...split.classList,
        [split.class ?? ""]: !!split.class,
      }}
    >
      <Icon name={props.icon} size={split.iconSize ?? (split.size === "large" ? "normal" : "small")} />
    </Kobalte>
  )
}
