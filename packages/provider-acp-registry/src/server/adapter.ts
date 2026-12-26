// Coder: the adapter runs only Kilo Code from its local command. Upstream's per-agent flavors
// (Devin, GitHub Copilot, Mistral Vibe), URL authentication, and native protocol logging are not
// carried, and T3 tools reach the agent over the workspace file bridge rather than a
// self-invoked MCP bridge.
import { extractAcpSubagentSessionEvent } from "./subagentSessions.ts";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
} from "@t3tools/contracts/providerInstance";
import { readCustomModelEntries } from "@t3tools/shared/model";
import type { AcpRegistrySettings } from "../settings.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EffectAcpErrors from "effect-acp/errors";

import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  acpRegistryLiveCatalogKey,
  normalizeAcpRegistryCommands,
  normalizeAcpRegistryLiveConfiguration,
} from "./probe.ts";
import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";
import * as AcpRegistryRuntimeCoordinator from "./AcpRegistryRuntimeCoordinator.ts";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
} from "@t3tools/provider-core/server/adapterDriver";
import {
  AcpProviderCapabilities,
  makeAcpAdapter,
  type AcpAdapterFlavor,
  type AcpAdapterRuntimeInput,
} from "@t3tools/provider-acp/server/adapter";

export const ACP_REGISTRY_PROVIDER = ProviderDriverKind.make("acpRegistry");
export const ACP_REGISTRY_DEFAULT_INSTANCE_ID = defaultInstanceIdForDriver(ACP_REGISTRY_PROVIDER);

const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);

export interface AcpRegistryAdapterOptions {
  readonly instanceId: Parameters<typeof makeAcpAdapter>[0]["instanceId"];
  readonly settings: AcpRegistrySettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly makeRuntime?: (
    input: AcpAdapterRuntimeInput,
  ) => Effect.Effect<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    EffectAcpErrors.AcpError,
    ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
  >;
  readonly continuationRequests?: Parameters<typeof makeAcpAdapter>[0]["continuationRequests"];
  readonly assertComplete?: Effect.Effect<void, EffectAcpErrors.AcpError>;
}

// ACP added this error in schema-v1.36.0 (unstable), after the pinned schema.
const ACP_QUOTA_EXCEEDED = -32003;
// Without an offset the time would be read in the server's zone, and Date rolls February 30 into March.
const hasQuotaReset = Schema.is(
  Schema.Struct({
    resetsAt: Schema.String.check(
      Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i),
      Schema.makeFilter((value) => {
        const day = value.slice(0, 10);
        return Option.exists(DateTime.make(day), (date) => DateTime.formatIsoDateUtc(date) === day);
      }),
    ),
  }),
);

export function acpRegistryPromptFailure(cause: unknown) {
  if (!isAcpRequestError(cause)) return makeProviderFailure({ cause, class: "provider_error" });

  const quotaExceeded = cause.code === ACP_QUOTA_EXCEEDED;
  return makeProviderFailure({
    cause,
    message: cause.errorMessage,
    code: String(cause.code),
    class: quotaExceeded ? "usage_limit" : "provider_error",
    resetAt: quotaExceeded && hasQuotaReset(cause.data) ? cause.data.resetsAt : null,
  });
}

function makeAcpRegistryRuntime(
  options: AcpRegistryAdapterOptions,
  catalog: AcpRegistrySupport.AcpRegistryCatalog["Service"],
) {
  return (
    input: AcpAdapterRuntimeInput,
  ): Effect.Effect<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    EffectAcpErrors.AcpError,
    ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
  > =>
    Effect.gen(function* () {
      const { processEnvironment, ...runtimeInput } = input;
      const resolved = yield* catalog
        .resolve(options.settings, input.cwd, options.environment)
        .pipe(
          Effect.mapError(
            (cause) =>
              new EffectAcpErrors.AcpSpawnError({
                command: options.settings.commandPath || ACP_REGISTRY_PROVIDER,
                cause,
              }),
          ),
        );
      const context = yield* Layer.build(
        AcpSessionRuntime.layer({
          ...runtimeInput,
          clientCapabilities: { ...runtimeInput.clientCapabilities, plan: {} },
          spawn:
            processEnvironment === undefined
              ? resolved.spawn
              : {
                  ...resolved.spawn,
                  env: { ...resolved.spawn.env, ...processEnvironment },
                },
          customModels: readCustomModelEntries(options.settings.customModels).map(
            (entry) => entry.slug,
          ),
          // Coder: T3 starts no agent sign-in; an unauthenticated Kilo Code fails the session.
          authenticateOnAuthRequired: false,
        }),
      );
      return yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
        Effect.provide(context),
      );
    });
}

export const makeAcpRegistryAdapter = Effect.fn("makeAcpRegistryAdapter")(function* (
  options: AcpRegistryAdapterOptions,
) {
  const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
  const runtimeCoordinator = Option.getOrUndefined(
    yield* Effect.serviceOption(AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator),
  );
  const startupKey = `local:${options.instanceId}`;
  const flavor: AcpAdapterFlavor = {
    driver: ACP_REGISTRY_PROVIDER,
    // Coder: no Copilot flavor, so no Copilot steering override (#26715) or effort defaults
    // for new sessions (#35199).
    capabilities: AcpProviderCapabilities,
    customModels: readCustomModelEntries(options.settings.customModels).map((entry) => entry.slug),
    compactViaAdvertisedCommand: true,
    promptFailure: acpRegistryPromptFailure,
    makeRuntime: options.makeRuntime ?? makeAcpRegistryRuntime(options, catalog),
    // Both take effect only when the agent negotiates ACP v2.
    followAgentWorkState: true,
    extractSubagentSessionEvent: extractAcpSubagentSessionEvent,
    ...(runtimeCoordinator === undefined
      ? {}
      : {
          onAvailableCommandsUpdate: (commands) =>
            runtimeCoordinator.publishAvailableCommands(
              options.instanceId,
              normalizeAcpRegistryCommands(commands),
            ),
          onSessionConfigurationUpdate: (configOptions, modeState, modelState, updateOptions) => {
            const normalized = normalizeAcpRegistryLiveConfiguration(
              configOptions,
              modeState,
              modelState,
            );
            const catalogKey = acpRegistryLiveCatalogKey(normalized);
            const includeCatalog =
              catalogKey.length > 0 && catalogKey !== updateOptions?.lastCatalogKey;
            return runtimeCoordinator
              .publishLiveConfiguration(options.instanceId, {
                ...normalized,
                ...(includeCatalog ? {} : { models: [], modelsFromModelSelect: false }),
              })
              .pipe(Effect.as(catalogKey.length > 0 ? catalogKey : null));
          },
          withRuntimeStartup: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
            runtimeCoordinator.withForegroundStartup(startupKey, effect),
        }),
    ...(options.assertComplete === undefined ? {} : { assertComplete: options.assertComplete }),
  };
  return yield* makeAcpAdapter({
    instanceId: options.instanceId,
    flavor,
    ...(options.continuationRequests === undefined
      ? {}
      : { continuationRequests: options.continuationRequests }),
  });
});

export type AcpRegistryAdapterDriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | AcpRegistrySupport.AcpRegistryCatalog
  | IdAllocator.IdAllocatorV2
  | Path.Path
  | McpProviderSessions.McpProviderSessions
  | ProviderHost.ProviderHost;

export const AcpRegistryAdapterDriver: ProviderAdapterDriver<
  AcpRegistrySettings,
  AcpRegistryAdapterDriverEnv
> = {
  create: Effect.fn("AcpRegistryAdapterDriver.create")(
    function* (input: ProviderAdapterDriverCreateInput<AcpRegistrySettings>) {
      const hostEnvironment = yield* HostProcess.Environment;
      return yield* makeAcpRegistryAdapter({
        instanceId: input.instanceId,
        settings: { ...input.config, enabled: input.enabled },
        environment: yield* mergeProviderInstanceEnvironment(input.environment, hostEnvironment),
        continuationRequests: yield* ProviderContinuationRequests.ProviderContinuationRequests,
      });
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterDriverCreateError({
              driver: ACP_REGISTRY_PROVIDER,
              instanceId: input.instanceId,
              detail: "Failed to create the Kilo Code adapter.",
              cause,
            }),
        ),
      ),
  ),
};
