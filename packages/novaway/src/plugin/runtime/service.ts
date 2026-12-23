import { Effect, Layer, Semaphore } from "effect"
import { createHash } from "node:crypto"
import path from "node:path"
import { stat } from "node:fs/promises"
import type { Config } from "@/config/config"
import { root as marketplaceRoot } from "@/extension/marketplace"
import { Global } from "@novaway/core/global"
import * as Log from "@novaway/core/util/log"
import { isPluginError, pluginError, type PluginError, type PluginStatus } from "@novaway/plugin-api"
import { InstanceState } from "@/effect/instance-state"
import type { Instance as DiscoveredPlugin } from "../host"
import { PluginStorage } from "../storage"
import {
  createAgentRegistry,
  createCommandRegistry,
  createOfficeRegistry,
  createProviderRegistry,
  createPublishRegistry,
  createPreviewerRegistry,
  createSkillRegistry,
  createSurfaceRegistry,
  createToolRegistry,
} from "../contributions"
import { createDiscoveredPlugin } from "./activation"
import { createSuperAgentContributionRegistries } from "@/super-agent/plugin-contributions"
import { createDeclarativeRegistries } from "./declarative"
import { createInterceptorRuntime } from "./hooks"
import { createHost, type Host, type Plugin as RuntimePlugin } from "./host"
import { createSecretStore } from "./secrets"
import { Service } from "./tag"
import * as EffectLogger from "@novaway/core/effect/logger"

export { Service } from "./tag"
export type { Interface } from "./tag"

const log = Log.create({ service: "plugin-runtime" })

export const layer: Layer.Layer<Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const state = yield* InstanceState.make((context) =>
      Effect.gen(function* () {
        const host = createHost({
          tools: createToolRegistry(),
          agents: createAgentRegistry(),
          skills: createSkillRegistry(),
          commands: createCommandRegistry(),
          providers: createProviderRegistry(),
          office: createOfficeRegistry(),
          publish: createPublishRegistry(),
          surfaces: createSurfaceRegistry(),
          previewers: createPreviewerRegistry(),
          superAgent: createSuperAgentContributionRegistries(),
          declarative: createDeclarativeRegistries(),
          interceptors: createInterceptorRuntime(),
        })
        const lock = Semaphore.makeUnsafe(1)
        const loaded = new Map<string, RuntimePlugin>()
        const persist = (instance: DiscoveredPlugin, enabled: boolean, status: PluginStatus, error?: PluginError) =>
          instance.scope === "session"
            ? Effect.void
            : Effect.try({
                try: () =>
                  PluginStorage.save({
                    pluginID: instance.id,
                    scope: instance.scope,
                    instanceKey: instance.scope === "project" ? context.directory : "",
                    source: instance.location.kind === "directory" ? instance.location.root : instance.location.spec,
                    root: instance.location.kind === "directory" ? instance.location.root : undefined,
                    version: instance.manifest.version,
                    enabled,
                    status,
                    installOrder: instance.installOrder,
                    lastError: error ? { code: error.code, message: error.message, at: Date.now() } : null,
                    activatedAt: status === "active" ? Date.now() : undefined,
                  }),
                catch: (error) => pluginError("storage_conflict", String(error), { pluginID: instance.id }),
              }).pipe(Effect.asVoid)
        const persistIf = (
          shouldPersist: boolean,
          instance: DiscoveredPlugin,
          enabled: boolean,
          status: PluginStatus,
          error?: PluginError,
        ) => (shouldPersist ? persist(instance, enabled, status, error) : Effect.void)
        const transition = Effect.fn("PluginRuntimeHost.setEnabled")(function* (
          instance: DiscoveredPlugin,
          enabled: boolean,
          shouldPersist = true,
        ) {
          const id = `${instance.scope}:${instance.id}`
          const previous = loaded.get(id)
          if (!enabled) {
            yield* Effect.try({
              try: () => host.deactivate(instance.id, instance.scope),
              catch: (error) => failure(error, instance.id),
            }).pipe(
              Effect.catch((error) =>
                persistIf(shouldPersist, instance, false, "failed", error).pipe(Effect.andThen(Effect.fail(error))),
              ),
            )
            yield* persistIf(shouldPersist, instance, false, "disabled").pipe(
              Effect.catch((error) =>
                (previous
                  ? Effect.tryPromise({
                      try: () => host.activate(previous),
                      catch: (cause) => failure(cause, instance.id),
                    })
                  : Effect.void
                ).pipe(Effect.andThen(Effect.fail(error))),
              ),
            )
            loaded.delete(id)
            return
          }
          // Another NovaWay process may have retired the old marketplace directory.
          const active = previous && host.state(instance.id, instance.scope)?.status === "active"
          if (
            active &&
            instance.location.kind === "directory" &&
            previous.root === instance.location.root &&
            previous.manifest.version === instance.manifest.version
          ) {
            // Activation on demand may already have populated this directory before
            // the user explicitly enabled the package in the shared ledger.
            if (shouldPersist && instance.scope === "global" && PluginStorage.get(instance.id, "global")?.enabled !== 1)
              yield* persist(instance, true, "active")
            return
          }
          const plugin = yield* Effect.try({
            try: () => {
              const identity = createHash("sha256")
                .update(`${instance.scope === "project" ? context.directory : ""}\0${id}`)
                .digest("hex")
              return createDiscoveredPlugin({
                instance,
                runtime: {
                  registries: host.registries,
                  log,
                  secrets: createSecretStore(path.join(Global.Path.data, "plugin-secrets", identity)),
                },
              })
            },
            catch: (error) => failure(error, instance.id),
          }).pipe(
            Effect.tap((plugin) =>
              Effect.tryPromise({
                try: () => {
                  if (active) {
                    host.deactivate(instance.id, instance.scope)
                    loaded.delete(id)
                  }
                  return host.load(plugin)
                },
                catch: (error) => failure(error, instance.id),
              }),
            ),
            Effect.catch((error) =>
              persistIf(shouldPersist, instance, false, "failed", error).pipe(Effect.andThen(Effect.fail(error))),
            ),
          )
          yield* persistIf(shouldPersist, instance, true, "active").pipe(
            Effect.catch((error) =>
              Effect.sync(() => host.deactivate(instance.id, instance.scope)).pipe(Effect.andThen(Effect.fail(error))),
            ),
          )
          loaded.set(id, plugin)
        })
        yield* Effect.addFinalizer(() => Effect.sync(() => host.dispose()).pipe(Effect.provide(EffectLogger.layer)))
        const syncMarketplace = Effect.fn("PluginRuntimeHost.syncMarketplace")(function* (config: Config.Info) {
          if (context.scope === "global") return
          const market = marketplaceRoot()
          const saved = PluginStorage.listForInstance(context.directory)
          const global = saved.filter(
            (item) => item.scope === "global" && item.root && path.dirname(item.root) === market,
          )
          const current = [...loaded.values()].filter(
            (item) => item.scope === "global" && path.dirname(item.root) === market,
          )
          if (!global.length && !current.length) return
          const roots = new Set([...global.flatMap((item) => item.root ?? []), ...current.map((item) => item.root)])
          const present = yield* Effect.promise(() =>
            Promise.all(
              [...roots].map(
                async (root) =>
                  [
                    root,
                    await stat(root).then(
                      (item) => item.isDirectory(),
                      () => false,
                    ),
                  ] as const,
              ),
            ).then((items) => new Map(items)),
          )
          const disabled = new Set(config.plugins?.disabled ?? [])
          const allowed = (id: string) => !disabled.has(id) && !disabled.has("global:" + id)
          for (const plugin of current) {
            const record = global.find((item) => item.plugin_id === plugin.id)
            if (
              allowed(plugin.id) &&
              record?.enabled !== 0 &&
              present.get(plugin.root) &&
              (!record?.root || record.root === plugin.root)
            )
              continue
            host.deactivate(plugin.id, "global")
            loaded.delete("global:" + plugin.id)
          }
          const missing = global.filter(
            (item) =>
              item.enabled === 1 &&
              item.root &&
              present.get(item.root) &&
              allowed(item.plugin_id) &&
              host.state(item.plugin_id, "global")?.status !== "active",
          )
          if (!missing.length) return
          const discovered = yield* Effect.promise(async () =>
            (await import("../host")).inspect({
              config: Global.Path.config,
              home: Global.Path.home,
              directory: context.directory,
              worktree: context.worktree,
              plugins: config.plugin_origins,
              disabled: [
                ...disabled,
                ...saved.filter((item) => !item.enabled).map((item) => item.scope + ":" + item.plugin_id),
              ],
            }),
          )
          for (const instance of discovered.instances) {
            if (
              instance.scope !== "global" ||
              instance.adapter !== "v2" ||
              instance.status !== "installed" ||
              instance.location.kind !== "directory"
            )
              continue
            const entry = missing.find((item) => item.plugin_id === instance.id)
            if (
              !entry ||
              entry.root !== instance.location.root ||
              PluginStorage.get(instance.id, "global")?.enabled !== 1
            )
              continue
            yield* transition(instance, true, false).pipe(
              Effect.catch((error) =>
                Effect.logWarning("marketplace activation failed", { pluginID: instance.id, error }),
              ),
            )
          }
        })
        return {
          host,
          syncMarketplace: (config: Config.Info) => lock.withPermits(1)(syncMarketplace(config)),
          setEnabled: (instance: DiscoveredPlugin, enabled: boolean) =>
            lock.withPermits(1)(transition(instance, enabled)),
          activateBuiltin: (instance: DiscoveredPlugin) => lock.withPermits(1)(transition(instance, true, false)),
          activateOnDemand: (instance: DiscoveredPlugin) => lock.withPermits(1)(transition(instance, true, false)),
        }
      }),
    )
    return Service.of({
      get: InstanceState.use(state, (current) => current.host),
      syncMarketplace: (config) => InstanceState.useEffect(state, (current) => current.syncMarketplace(config)),
      invalidate: Effect.asVoid(InstanceState.invalidate(state)),
      setEnabled: (instance, enabled) =>
        InstanceState.useEffect(state, (current) => current.setEnabled(instance, enabled)),
      activateBuiltin: (instance) => InstanceState.useEffect(state, (current) => current.activateBuiltin(instance)),
      activateOnDemand: (instance) => InstanceState.useEffect(state, (current) => current.activateOnDemand(instance)),
    })
  }),
)

function failure(error: unknown, pluginID: string): PluginError {
  return isPluginError(error)
    ? error
    : pluginError("activation_failed", error instanceof Error ? error.message : String(error), { pluginID })
}

export const defaultLayer: Layer.Layer<Service> = layer

export * as PluginRuntimeService from "./service"
