import type { NotificationPresentation } from "../preload/types"

type WindowsToastInput = {
  title: string
  body?: string
  presentation?: NotificationPresentation
  iconUrl?: string
}

const controlCharacters = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g

function cleanText(value: string | undefined, maxLength: number) {
  if (!value) return undefined
  const normalized = value
    .replace(/\r\n?/g, "\n")
    .replace(controlCharacters, " ")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
  if (!normalized) return undefined
  const characters = Array.from(normalized)
  return characters.length > maxLength
    ? characters
        .slice(0, maxLength - 1)
        .join("")
        .trimEnd() + "…"
    : normalized
}

function escapeXml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

export function buildWindowsToastXml(input: WindowsToastInput) {
  const title = cleanText(input.title, 80) ?? "NovaWay"
  const detail = cleanText(input.presentation?.detail ?? input.body, 220)
  const context = cleanText(input.presentation?.context, 120)
  const actionLabel = cleanText(input.presentation?.actionLabel, 24)
  const visual = [
    input.iconUrl
      ? `    <image placement="appLogoOverride" hint-crop="circle" src="${escapeXml(input.iconUrl)}"/>`
      : undefined,
    `    <text hint-maxLines="1">${escapeXml(title)}</text>`,
    detail ? `    <text hint-maxLines="3">${escapeXml(detail)}</text>` : undefined,
    context ? `    <text placement="attribution" hint-maxLines="1">${escapeXml(context)}</text>` : undefined,
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n")
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<toast duration="long" activationType="foreground" launch="open" useButtonStyle="true">',
    "  <visual>",
    '    <binding template="ToastGeneric">',
    visual,
    "    </binding>",
    "  </visual>",
    actionLabel
      ? `  <actions>\n    <action content="${escapeXml(actionLabel)}" arguments="open" activationType="foreground"/>\n  </actions>`
      : undefined,
    "</toast>",
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n")
}
