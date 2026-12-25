// Coder: agent sign-in is not carried, so upstream's URL authentication consent is absent.
import { type ProviderInstanceId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import type { AcpRegistryAvailableCommands, AcpRegistryLiveConfiguration } from "./probe.ts";

interface AvailableCommandsUpdate {
  readonly instanceId: ProviderInstanceId;
  readonly commands: AcpRegistryAvailableCommands | null;
  readonly revision: number;
}

interface AvailableCommandsEntry {
  readonly commands: AcpRegistryAvailableCommands;
  readonly revision: number;
}

interface AvailableCommandsState {
  readonly nextRevision: number;
  readonly entries: ReadonlyMap<ProviderInstanceId, AvailableCommandsEntry>;
}

interface LiveConfigurationUpdate {
  readonly instanceId: ProviderInstanceId;
  readonly configuration: AcpRegistryLiveConfiguration;
  readonly revision: number;
}

interface LiveConfigurationEntry {
  readonly configuration: AcpRegistryLiveConfiguration;
  readonly revision: number;
}

interface LiveConfigurationState {
  readonly nextRevision: number;
  readonly entries: ReadonlyMap<ProviderInstanceId, LiveConfigurationEntry>;
}

export interface AcpRegistryLiveConfigurationSnapshot {
  readonly configuration: Option.Option<AcpRegistryLiveConfiguration>;
  readonly revision: number;
}

export class AcpRegistryRuntimeCoordinator extends Context.Service<
  AcpRegistryRuntimeCoordinator,
  {
    readonly withForegroundStartup: <A, E, R>(
      agentId: string,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    readonly runBackgroundProbe: <A, E, R>(
      agentId: string,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<Option.Option<A>, E, R>;
    readonly withSessionMutation: <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    readonly clearAvailableCommands: (instanceId: ProviderInstanceId) => Effect.Effect<void>;
    readonly publishAvailableCommands: (
      instanceId: ProviderInstanceId,
      commands: AcpRegistryAvailableCommands,
    ) => Effect.Effect<void>;
    readonly getAvailableCommands: (
      instanceId: ProviderInstanceId,
    ) => Effect.Effect<Option.Option<AcpRegistryAvailableCommands>>;
    readonly watchAvailableCommands: (
      instanceId: ProviderInstanceId,
      onUpdate: (commands: AcpRegistryAvailableCommands) => Effect.Effect<void>,
    ) => Effect.Effect<void>;
    readonly clearLiveConfiguration: (instanceId: ProviderInstanceId) => Effect.Effect<void>;
    readonly clearLiveConfigurationIfRevision: (
      instanceId: ProviderInstanceId,
      revision: number,
    ) => Effect.Effect<boolean>;
    readonly publishLiveConfiguration: (
      instanceId: ProviderInstanceId,
      configuration: AcpRegistryLiveConfiguration,
    ) => Effect.Effect<void>;
    readonly getLiveConfiguration: (
      instanceId: ProviderInstanceId,
    ) => Effect.Effect<Option.Option<AcpRegistryLiveConfiguration>>;
    readonly getLiveConfigurationWithRevision: (
      instanceId: ProviderInstanceId,
    ) => Effect.Effect<AcpRegistryLiveConfigurationSnapshot>;
    readonly watchLiveConfiguration: (
      instanceId: ProviderInstanceId,
      onUpdate: (
        configuration: AcpRegistryLiveConfiguration,
        revision: number,
      ) => Effect.Effect<void>,
      options?: { readonly afterRevision?: number },
    ) => Effect.Effect<void>;
  }
>()("@t3tools/provider-acp-registry/server/AcpRegistryRuntimeCoordinator") {}

const make = Effect.gen(function* () {
  const foregroundStarts = yield* PubSub.unbounded<string>();
  const activeForegroundCounts = yield* Ref.make(new Map<string, number>());
  const availableCommandsUpdates = yield* PubSub.unbounded<AvailableCommandsUpdate>();
  const availableCommandsByInstance = yield* Ref.make<AvailableCommandsState>({
    nextRevision: 0,
    entries: new Map(),
  });
  const liveConfigurationUpdates = yield* PubSub.unbounded<LiveConfigurationUpdate>();
  const liveConfigurations = yield* Ref.make<LiveConfigurationState>({
    nextRevision: 0,
    entries: new Map(),
  });
  const sessionMutationPermit = yield* Semaphore.make(1);

  const withForegroundStartup: AcpRegistryRuntimeCoordinator["Service"]["withForegroundStartup"] = (
    agentId,
    effect,
  ) =>
    Effect.acquireUseRelease(
      Ref.update(activeForegroundCounts, (current) => {
        const next = new Map(current);
        next.set(agentId, (next.get(agentId) ?? 0) + 1);
        return next;
      }).pipe(Effect.andThen(PubSub.publish(foregroundStarts, agentId))),
      () => effect,
      () =>
        Ref.update(activeForegroundCounts, (current) => {
          const next = new Map(current);
          const remaining = (next.get(agentId) ?? 1) - 1;
          if (remaining <= 0) next.delete(agentId);
          else next.set(agentId, remaining);
          return next;
        }),
    );

  const runBackgroundProbe: AcpRegistryRuntimeCoordinator["Service"]["runBackgroundProbe"] = (
    agentId,
    effect,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        // Subscribe first so foreground starts cannot slip between the state check and probe.
        const subscription = yield* PubSub.subscribe(foregroundStarts);
        if ((yield* Ref.get(activeForegroundCounts)).has(agentId)) {
          return Option.none();
        }
        const foregroundStarted = Stream.fromSubscription(subscription).pipe(
          Stream.filter((candidate) => candidate === agentId),
          Stream.runHead,
          Effect.as(Option.none()),
        );
        return yield* Effect.raceFirst(effect.pipe(Effect.asSome), foregroundStarted);
      }),
    );

  const withSessionMutation: AcpRegistryRuntimeCoordinator["Service"]["withSessionMutation"] = (
    effect,
  ) => sessionMutationPermit.withPermit(effect);

  const clearAvailableCommands: AcpRegistryRuntimeCoordinator["Service"]["clearAvailableCommands"] =
    (instanceId) =>
      Ref.modify(availableCommandsByInstance, (current) => {
        if (!current.entries.has(instanceId)) return [null, current] as const;
        const revision = current.nextRevision + 1;
        const entries = new Map(current.entries);
        entries.delete(instanceId);
        return [revision, { nextRevision: revision, entries }] as const;
      }).pipe(
        Effect.flatMap((revision) =>
          revision === null
            ? Effect.void
            : PubSub.publish(availableCommandsUpdates, {
                instanceId,
                commands: null,
                revision,
              }),
        ),
        Effect.asVoid,
      );

  const publishAvailableCommands: AcpRegistryRuntimeCoordinator["Service"]["publishAvailableCommands"] =
    (instanceId, commands) =>
      Ref.modify(availableCommandsByInstance, (current) => {
        const revision = current.nextRevision + 1;
        const entries = new Map(current.entries);
        entries.set(instanceId, { commands, revision });
        return [revision, { nextRevision: revision, entries }] as const;
      }).pipe(
        Effect.flatMap((revision) =>
          PubSub.publish(availableCommandsUpdates, {
            instanceId,
            commands,
            revision,
          }),
        ),
        Effect.asVoid,
      );

  const getAvailableCommandsEntry = Effect.fn("AcpRegistryRuntimeCoordinator.getAvailableCommands")(
    function* (instanceId: ProviderInstanceId) {
      const state = yield* Ref.get(availableCommandsByInstance);
      return {
        entry: state.entries.get(instanceId),
        nextRevision: state.nextRevision,
      };
    },
  );

  const getAvailableCommands: AcpRegistryRuntimeCoordinator["Service"]["getAvailableCommands"] = (
    instanceId,
  ) =>
    getAvailableCommandsEntry(instanceId).pipe(
      Effect.map(({ entry }) => Option.fromNullishOr(entry?.commands)),
    );

  const watchAvailableCommands: AcpRegistryRuntimeCoordinator["Service"]["watchAvailableCommands"] =
    (instanceId, onUpdate) =>
      Effect.scoped(
        Effect.gen(function* () {
          // Subscribe before reading to avoid missing publications.
          const subscription = yield* PubSub.subscribe(availableCommandsUpdates);
          const current = yield* getAvailableCommandsEntry(instanceId);
          let lastDelivered = current.entry?.revision ?? current.nextRevision;
          if (current.entry !== undefined) {
            yield* onUpdate(current.entry.commands);
          }
          yield* Stream.fromSubscription(subscription).pipe(
            Stream.runForEach((update) => {
              if (update.instanceId !== instanceId || update.revision <= lastDelivered) {
                return Effect.void;
              }
              lastDelivered = update.revision;
              return update.commands === null ? Effect.void : onUpdate(update.commands);
            }),
          );
        }),
      );

  const clearLiveConfiguration: AcpRegistryRuntimeCoordinator["Service"]["clearLiveConfiguration"] =
    (instanceId) =>
      Ref.update(liveConfigurations, (current) => {
        if (!current.entries.has(instanceId)) return current;
        const entries = new Map(current.entries);
        entries.delete(instanceId);
        return { ...current, entries };
      });

  const clearLiveConfigurationIfRevision: AcpRegistryRuntimeCoordinator["Service"]["clearLiveConfigurationIfRevision"] =
    Effect.fn("AcpRegistryRuntimeCoordinator.clearLiveConfigurationIfRevision")(
      function* (instanceId, revision) {
        return yield* Ref.modify(liveConfigurations, (current) => {
          const entry = current.entries.get(instanceId);
          if (entry === undefined) return [true, current] as const;
          if (entry.revision !== revision) return [false, current] as const;
          const entries = new Map(current.entries);
          entries.delete(instanceId);
          return [true, { ...current, entries }] as const;
        });
      },
    );

  const publishLiveConfiguration: AcpRegistryRuntimeCoordinator["Service"]["publishLiveConfiguration"] =
    (instanceId, configuration) =>
      Ref.modify(liveConfigurations, (current) => {
        const revision = current.nextRevision + 1;
        const entries = new Map(current.entries);
        entries.set(instanceId, { configuration, revision });
        return [revision, { nextRevision: revision, entries }] as const;
      }).pipe(
        Effect.flatMap((revision) =>
          PubSub.publish(liveConfigurationUpdates, {
            instanceId,
            configuration,
            revision,
          }),
        ),
        Effect.asVoid,
      );

  const getLiveConfigurationWithRevision: AcpRegistryRuntimeCoordinator["Service"]["getLiveConfigurationWithRevision"] =
    Effect.fn("AcpRegistryRuntimeCoordinator.getLiveConfigurationWithRevision")(
      function* (instanceId) {
        const entry = (yield* Ref.get(liveConfigurations)).entries.get(instanceId);
        return entry === undefined
          ? { configuration: Option.none(), revision: 0 }
          : { configuration: Option.some(entry.configuration), revision: entry.revision };
      },
    );

  const getLiveConfiguration: AcpRegistryRuntimeCoordinator["Service"]["getLiveConfiguration"] =
    Effect.fn("AcpRegistryRuntimeCoordinator.getLiveConfiguration")(function* (instanceId) {
      return (yield* getLiveConfigurationWithRevision(instanceId)).configuration;
    });

  const watchLiveConfiguration: AcpRegistryRuntimeCoordinator["Service"]["watchLiveConfiguration"] =
    (instanceId, onUpdate, options) =>
      Effect.scoped(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(liveConfigurationUpdates);
          let lastDelivered = options?.afterRevision ?? 0;
          const current = yield* getLiveConfigurationWithRevision(instanceId);
          if (Option.isSome(current.configuration) && current.revision > lastDelivered) {
            lastDelivered = current.revision;
            yield* onUpdate(current.configuration.value, current.revision);
          }
          yield* Stream.fromSubscription(subscription).pipe(
            Stream.filter(
              (update) => update.instanceId === instanceId && update.revision > lastDelivered,
            ),
            Stream.runForEach((update) => {
              lastDelivered = update.revision;
              return onUpdate(update.configuration, update.revision);
            }),
          );
        }),
      );

  return AcpRegistryRuntimeCoordinator.of({
    withForegroundStartup,
    runBackgroundProbe,
    withSessionMutation,
    clearAvailableCommands,
    publishAvailableCommands,
    getAvailableCommands,
    watchAvailableCommands,
    clearLiveConfiguration,
    clearLiveConfigurationIfRevision,
    publishLiveConfiguration,
    getLiveConfiguration,
    getLiveConfigurationWithRevision,
    watchLiveConfiguration,
  });
});

export const layer = Layer.effect(AcpRegistryRuntimeCoordinator, make);
