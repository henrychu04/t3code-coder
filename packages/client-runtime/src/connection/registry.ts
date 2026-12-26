import { routineSpan } from "@t3tools/shared/routineSpan";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  type ConnectionCatalogEntry,
  type PlatformConnectionRegistration,
  connectionRegistrationCatalogEntry,
} from "./catalog.ts";
import * as Connectivity from "./connectivity.ts";
import * as Persistence from "../platform/persistence.ts";
import type { NetworkStatus, SupervisorConnectionState } from "./model.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";
import * as ConnectionDriver from "./driver.ts";
import * as ConnectionWakeups from "./wakeups.ts";

export class EnvironmentNotRegisteredError extends Schema.TaggedError<EnvironmentNotRegisteredError>()(
  "EnvironmentNotRegisteredError",
  { environmentId: EnvironmentId },
) {
  override get message(): string {
    return `Environment ${this.environmentId} is not registered.`;
  }
}

export class EnvironmentRegistry extends Context.Service<
  EnvironmentRegistry,
  {
    readonly entries: SubscriptionRef.SubscriptionRef<
      ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>
    >;
    readonly networkStatus: SubscriptionRef.SubscriptionRef<NetworkStatus>;
    readonly start: Effect.Effect<void>;
    readonly reconcilePlatform: (
      registrations: ReadonlyArray<PlatformConnectionRegistration>,
    ) => Effect.Effect<void>;
    readonly remove: (environmentId: EnvironmentId) => Effect.Effect<void>;
    readonly retryNow: (environmentId: EnvironmentId) => Effect.Effect<void>;
    readonly setPinned: (
      environmentId: EnvironmentId,
      pinned: boolean,
    ) => Effect.Effect<void, EnvironmentNotRegisteredError>;
    readonly state: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<SupervisorConnectionState, EnvironmentNotRegisteredError>;
    readonly stateChanges: (
      environmentId: EnvironmentId,
    ) => Stream.Stream<SupervisorConnectionState, EnvironmentNotRegisteredError>;
    readonly run: <A, E, R>(
      environmentId: EnvironmentId,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<
      A,
      E | EnvironmentNotRegisteredError,
      Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
    >;
    readonly runStream: <A, E, R>(
      environmentId: EnvironmentId,
      stream: Stream.Stream<A, E, R>,
    ) => Stream.Stream<
      A,
      E | EnvironmentNotRegisteredError,
      Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
    >;
    readonly followStream: <A, E, R>(
      environmentId: EnvironmentId,
      stream: Stream.Stream<A, E, R>,
      options?: {
        readonly onRemoved?: Stream.Stream<
          A,
          E,
          Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
        >;
      },
    ) => Stream.Stream<A, E, Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>>;
  }
>()("@t3tools/client-runtime/connection/registry/EnvironmentRegistry") {}

interface EnvironmentServiceScope {
  readonly entry: ConnectionCatalogEntry;
  readonly supervisor: EnvironmentSupervisor.EnvironmentSupervisor["Service"];
  readonly scope: Scope.Closeable;
}

/** @public */
export const make = Effect.gen(function* () {
  const cache = yield* Persistence.EnvironmentCacheStore;
  const ownedDataCleanup = yield* Persistence.EnvironmentOwnedDataCleanup;
  const connectivity = yield* Connectivity.Connectivity;
  const driver = yield* ConnectionDriver.ConnectionDriver;
  const wakeups = yield* ConnectionWakeups.ConnectionWakeups;
  const entries = yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(
    new Map(),
  );
  const networkStatus = yield* SubscriptionRef.make(yield* connectivity.status);
  const serviceScopes = yield* SubscriptionRef.make<
    ReadonlyMap<EnvironmentId, EnvironmentServiceScope>
  >(new Map());
  const mutationLock = yield* Semaphore.make(1);
  // Coder: pins come from the browser's EnvironmentPinStore instead of a connection catalog.
  const pinStore = yield* Persistence.EnvironmentPinStore;
  const pinnedEnvironmentIds = yield* Ref.make<ReadonlySet<EnvironmentId>>(
    new Set(yield* pinStore.listPinned),
  );

  const getEntry = Effect.fn("EnvironmentRegistry.getEntry", { attributes: routineSpan })(
    function* (environmentId: EnvironmentId) {
      const entry = (yield* SubscriptionRef.get(entries)).get(environmentId);
      if (entry === undefined) return yield* new EnvironmentNotRegisteredError({ environmentId });
      return entry;
    },
  );

  const closeServiceScope = Effect.fn("EnvironmentRegistry.closeServiceScope")(function* (
    environmentId: EnvironmentId,
  ) {
    const current = yield* SubscriptionRef.get(serviceScopes);
    const active = current.get(environmentId);
    if (active === undefined) return;
    const next = new Map(current);
    next.delete(environmentId);
    yield* SubscriptionRef.set(serviceScopes, next);
    yield* Scope.close(active.scope, Exit.void);
  });

  const createServiceScope = Effect.fn("EnvironmentRegistry.createServiceScope")(
    (entry: ConnectionCatalogEntry) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const scope = yield* Scope.make();
          const supervisor = yield* EnvironmentSupervisor.make(entry, {
            // Seed the intent to avoid publishing a false switched-off state
            // before an enabled, compatible environment starts connecting.
            // Coder: the Coder config owns registration, so every environment is enabled.
            initiallyDesired: true,
          }).pipe(
            Effect.provideService(Connectivity.Connectivity, connectivity),
            Effect.provideService(ConnectionDriver.ConnectionDriver, driver),
            Effect.provideService(ConnectionWakeups.ConnectionWakeups, wakeups),
            Scope.provide(scope),
            Effect.onError(() => Scope.close(scope, Exit.void)),
          );
          yield* SubscriptionRef.update(serviceScopes, (current) =>
            new Map(current).set(entry.target.environmentId, { entry, supervisor, scope }),
          );
          return supervisor;
        }),
      ),
  );

  const acquireSupervisor = Effect.fn("EnvironmentRegistry.acquireSupervisor", {
    attributes: routineSpan,
  })(function* (environmentId: EnvironmentId) {
    return yield* mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const entry = yield* getEntry(environmentId);
        const existing = (yield* SubscriptionRef.get(serviceScopes)).get(environmentId);
        if (existing !== undefined && Equal.equals(existing.entry, entry)) {
          return existing.supervisor;
        }
        if (existing !== undefined) yield* closeServiceScope(environmentId);
        return yield* createServiceScope(entry);
      }),
    );
  });

  const run: EnvironmentRegistry["Service"]["run"] = Effect.fn("EnvironmentRegistry.run")(
    function* <A, E, R>(environmentId: EnvironmentId, effect: Effect.Effect<A, E, R>) {
      const supervisor = yield* acquireSupervisor(environmentId);
      return yield* Effect.provideService(
        effect,
        EnvironmentSupervisor.EnvironmentSupervisor,
        supervisor,
      );
    },
  );
  const runStream: EnvironmentRegistry["Service"]["runStream"] = (environmentId, stream) =>
    Stream.unwrap(
      acquireSupervisor(environmentId).pipe(
        Effect.map((supervisor) =>
          Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        ),
      ),
    );
  const followStream: EnvironmentRegistry["Service"]["followStream"] = <A, E, R>(
    environmentId: EnvironmentId,
    stream: Stream.Stream<A, E, R>,
    options?: {
      readonly onRemoved?: Stream.Stream<
        A,
        E,
        Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
      >;
    },
  ) =>
    Stream.suspend(() => {
      // Only removal resets; a replacement supervisor for the same environment keeps cached state.
      // Stays set until `onRemoved` finishes so a rapid re-add that interrupts a pending reset
      // still runs `onRemoved` before starting the replacement supervisor's stream.
      let hadSupervisor = false;
      let needsReset = false;
      return Stream.concat(
        Stream.fromEffect(SubscriptionRef.get(entries)),
        SubscriptionRef.changes(entries),
      ).pipe(
        Stream.map((current) => Option.fromUndefinedOr(current.get(environmentId))),
        Stream.changesWith(
          (previous, current) => Option.getOrNull(previous) === Option.getOrNull(current),
        ),
        Stream.mapEffect(
          Option.match({
            onNone: () => Effect.succeedNone,
            onSome: () => Effect.option(acquireSupervisor(environmentId)),
          }),
        ),
        Stream.changesWith(
          (previous, current) => Option.getOrNull(previous) === Option.getOrNull(current),
        ),
        Stream.switchMap((current) => {
          if (hadSupervisor && Option.isNone(current)) needsReset = true;
          hadSupervisor = Option.isSome(current);
          const reset =
            needsReset && options?.onRemoved !== undefined
              ? Stream.concat(
                  options.onRemoved,
                  Stream.drain(
                    Stream.fromEffect(
                      Effect.sync(() => {
                        needsReset = false;
                      }),
                    ),
                  ),
                )
              : Stream.empty;
          return Option.match(current, {
            onNone: () => reset,
            onSome: (supervisor) =>
              Stream.concat(
                reset,
                Stream.provideService(
                  stream,
                  EnvironmentSupervisor.EnvironmentSupervisor,
                  supervisor,
                ),
              ),
          });
        }),
      );
    });

  // Coder: every reconcile is applied (no #26511 skip of unchanged registrations), since it also
  // re-acquires each workspace's supervisor.
  const reconcilePlatform = Effect.fn("EnvironmentRegistry.reconcilePlatform")(function* (
    registrations: ReadonlyArray<PlatformConnectionRegistration>,
  ) {
    yield* mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const pinned = yield* Ref.get(pinnedEnvironmentIds);
        const nextEntries = new Map(
          registrations.map((registration) => {
            const registered = connectionRegistrationCatalogEntry(registration);
            const entry: ConnectionCatalogEntry = pinned.has(registered.target.environmentId)
              ? { ...registered, pinned: true }
              : registered;
            return [entry.target.environmentId, entry] as const;
          }),
        );
        const active = yield* SubscriptionRef.get(serviceScopes);
        for (const [environmentId, current] of active) {
          const next = nextEntries.get(environmentId);
          if (next === undefined || !Equal.equals(current.entry, next)) {
            yield* closeServiceScope(environmentId);
          }
        }
        yield* SubscriptionRef.set(entries, nextEntries);
      }),
    );
    yield* Effect.forEach(
      registrations,
      (registration) =>
        acquireSupervisor(registration.target.environmentId).pipe(
          Effect.catchTag("EnvironmentNotRegisteredError", () => Effect.void),
        ),
      { discard: true },
    );
  });

  // Coder: the platform source reports removal from the Coder config, so there is no saved
  // registration or credential to delete. Stopped workspaces keep their data.
  const remove = Effect.fn("EnvironmentRegistry.remove")(function* (environmentId: EnvironmentId) {
    yield* mutationLock.withPermits(1)(
      Effect.gen(function* () {
        yield* SubscriptionRef.update(entries, (current) => {
          if (!current.has(environmentId)) return current;
          const next = new Map(current);
          next.delete(environmentId);
          return next;
        });
        yield* closeServiceScope(environmentId);
        yield* Effect.all(
          [
            cache.clear(environmentId).pipe(
              Effect.catch((error) =>
                Effect.logWarning("Could not clear cached environment data after removal.", {
                  environmentId,
                  error,
                }),
              ),
            ),
            ownedDataCleanup.clear(environmentId),
          ],
          { concurrency: "unbounded", discard: true },
        );
      }),
    );
  });

  const setPinned = Effect.fn("EnvironmentRegistry.setPinned")(function* (
    environmentId: EnvironmentId,
    pinned: boolean,
  ) {
    yield* mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const entry = yield* getEntry(environmentId);
        if ((entry.pinned === true) === pinned) {
          return;
        }
        yield* pinStore.setPinned(environmentId, pinned);
        yield* Ref.update(pinnedEnvironmentIds, (current) => {
          const next = new Set(current);
          if (pinned) next.add(environmentId);
          else next.delete(environmentId);
          return next;
        });
        const { pinned: _previousPinned, ...rest } = entry;
        const next: ConnectionCatalogEntry = pinned ? { ...rest, pinned: true } : rest;
        const lease = (yield* SubscriptionRef.get(serviceScopes)).get(environmentId);
        if (lease !== undefined) {
          yield* SubscriptionRef.update(serviceScopes, (current) => {
            const nextScopes = new Map(current);
            nextScopes.set(environmentId, { ...lease, entry: next });
            return nextScopes;
          });
        }
        yield* SubscriptionRef.update(entries, (current) => {
          const nextEntries = new Map(current);
          nextEntries.set(environmentId, next);
          return nextEntries;
        });
      }).pipe(Effect.uninterruptible),
    );
  });

  const retryNow = (environmentId: EnvironmentId) =>
    acquireSupervisor(environmentId).pipe(
      Effect.flatMap((supervisor) => supervisor.retryNow),
      Effect.catchTag("EnvironmentNotRegisteredError", () => Effect.void),
    );
  const state = Effect.fn("EnvironmentRegistry.state")(function* (environmentId: EnvironmentId) {
    const supervisor = yield* acquireSupervisor(environmentId);
    return yield* SubscriptionRef.get(supervisor.state);
  });
  const stateChanges = (environmentId: EnvironmentId) =>
    followStream(
      environmentId,
      Stream.unwrap(
        EnvironmentSupervisor.EnvironmentSupervisor.pipe(
          Effect.map((supervisor) => SubscriptionRef.changes(supervisor.state)),
        ),
      ),
    );

  yield* Effect.addFinalizer(() =>
    SubscriptionRef.get(serviceScopes).pipe(
      Effect.flatMap((current) =>
        Effect.forEach(current.values(), (active) => Scope.close(active.scope, Exit.void), {
          discard: true,
        }),
      ),
    ),
  );
  // Mobile reports the status again on every foreground, mostly unchanged.
  yield* connectivity.changes.pipe(
    Stream.runForEach((status) =>
      SubscriptionRef.updateSome(networkStatus, (current) =>
        current === status ? Option.none() : Option.some(status),
      ),
    ),
    Effect.forkScoped,
  );

  return EnvironmentRegistry.of({
    entries,
    networkStatus,
    start: Effect.void,
    reconcilePlatform,
    remove,
    retryNow,
    setPinned,
    state,
    stateChanges,
    run,
    runStream,
    followStream,
  });
});

export const layer = Layer.effect(EnvironmentRegistry, make);
