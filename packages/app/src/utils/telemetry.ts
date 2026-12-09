import { createDeferredTelemetry } from "./deferred-telemetry"
import pkg from "../../package.json"

const dsn = import.meta.env.VITE_SENTRY_DSN

export const telemetry = createDeferredTelemetry({
  load: () => import("@sentry/solid"),
  initialize: (sentry) => {
    sentry.init({
      dsn,
      environment: import.meta.env.VITE_SENTRY_ENVIRONMENT ?? import.meta.env.MODE,
      release: import.meta.env.VITE_SENTRY_RELEASE ?? `web@${pkg.version}`,
      initialScope: {
        tags: {
          platform: "web",
        },
      },
      integrations: (integrations) =>
        integrations.filter(
          (integration) =>
            integration.name !== "Breadcrumbs" &&
            !(import.meta.env.NOVAWAY_CHANNEL === "prod" && integration.name === "GlobalHandlers"),
        ),
    })
  },
  capture: (sentry, error) => sentry.captureException(error),
})

export function initializeTelemetry() {
  if (!dsn) return Promise.resolve()
  return telemetry.initialize()
}
