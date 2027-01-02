// Coder: no server self-update flow; the Coder helper is versioned by the gateway.
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  SERVER_SETTINGS_DEFAULTS_DIGEST,
  canReclaimDatabase,
  shouldRecommendDatabaseCompaction,
} from "@t3tools/contracts/settings";
import {
  applyWorkflowRunsUpdate,
  type WorkflowRunsAboutInput,
  type WorkflowRunsSnapshot,
} from "@t3tools/contracts/workflow";
import {
  KEYBINDINGS_DEFAULTS_DIGEST,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";
import * as Equal from "effect/Equal";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import * as EnvironmentRegistry from "../connection/registry.ts";
import * as Persistence from "../platform/persistence.ts";
import {
  allWorkflowRunNodes,
  groupWorkflowRuns,
  type WorkflowRunNode,
  workflowRunRefreshKey,
} from "../workflows.ts";
import { requestGuarded, subscribe, type EnvironmentRpcInput } from "../rpc/client.ts";
import { sameData } from "./sameData.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
} from "./runtime.ts";
import * as EnvironmentServers from "./environmentServers.ts";
import {
  EMPTY_SERVER_LIFECYCLE_STATE,
  type EnvironmentServerLifecycleState,
  type FetchedWorkspaceSnapshot,
  makeServerConfigValueResolver,
  resolveServerWelcomeState,
} from "./environmentServers.ts";

export type { ServerConfigProjection } from "./serverConfigProjection.ts";
export {
  type EnvironmentServerWelcomeState,
  type FetchedMachineCatalog,
} from "./environmentServers.ts";
export * as EnvironmentServers from "./environmentServers.ts";

/** A run about an item, with the environment that ran it. */
export interface WorkflowRunAboutRow {
  readonly environmentId: EnvironmentId;
  readonly node: WorkflowRunNode;
}

function mapLifecycleResult<A, E>(
  result: AsyncResult.AsyncResult<EnvironmentServerLifecycleState, E>,
  select: (state: EnvironmentServerLifecycleState) => A | null,
): AsyncResult.AsyncResult<A, E> {
  return AsyncResult.flatMap(result, (state): AsyncResult.AsyncResult<A, E> => {
    const value = select(state);
    if (value === null) return AsyncResult.initial(result.waiting);
    return result._tag === "Success"
      ? AsyncResult.success(value, result)
      : AsyncResult.success(value, { waiting: result.waiting });
  });
}

/**
 * The config subscription opens in `EnvironmentServers.layer` with the session's own input, so
 * only one config subscription opens per environment.
 */
export function createServerEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    | EnvironmentRegistry.EnvironmentRegistry
    | Persistence.EnvironmentCacheStore
    | EnvironmentServers.EnvironmentServers
    | R,
    E
  >,
  options: {
    readonly initialConfigValueAtom: (
      environmentId: EnvironmentId,
    ) => Atom.Atom<ServerConfig | null>;
  },
) {
  const configScheduler = createAtomCommandScheduler();
  const configConcurrency = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };
  const configProjectionStreamFamily = Atom.family((environmentId: EnvironmentId) =>
    runtime.atom(
      Stream.unwrap(
        Effect.map(EnvironmentServers.EnvironmentServers, (servers) =>
          servers.projection(environmentId),
        ),
      ),
    ),
  );
  const configProjectionFamily = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const current = get(configProjectionStreamFamily(environmentId));
      return AsyncResult.flatMap(current, (projection) =>
        Option.match(projection, {
          onNone: () => AsyncResult.initial(current.waiting),
          onSome: (value) => AsyncResult.success(value, { waiting: current.waiting }),
        }),
      );
    }).pipe(Atom.withLabel(`environment-data:server:config-projection:${environmentId}`)),
  );
  const configProjection = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: EnvironmentRpcInput<typeof WS_METHODS.subscribeServerConfig>;
  }) => configProjectionFamily(target.environmentId);
  const EMPTY_FETCHED_SNAPSHOTS: ReadonlyArray<FetchedWorkspaceSnapshot> = [];
  const fetchedWorkspaceSnapshotsResultAtom = Atom.family((environmentId: EnvironmentId) =>
    runtime.atom(
      Stream.unwrap(
        Effect.map(EnvironmentServers.EnvironmentServers, (servers) =>
          servers.workspaceSnapshots(environmentId),
        ),
      ),
      { initialValue: EMPTY_FETCHED_SNAPSHOTS },
    ),
  );
  const fetchedWorkspaceSnapshotsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      AsyncResult.getOrElse(
        get(fetchedWorkspaceSnapshotsResultAtom(environmentId)),
        () => EMPTY_FETCHED_SNAPSHOTS,
      ),
    ).pipe(Atom.withLabel(`environment-data:server:fetched-workspace-snapshots:${environmentId}`)),
  );
  const EMPTY_SKILL_MENTIONS: ReadonlyArray<EnvironmentServers.RetainedSkillMentions> = [];
  const skillMentionsResultAtom = Atom.family((environmentId: EnvironmentId) =>
    runtime.atom(
      Stream.unwrap(
        Effect.map(EnvironmentServers.EnvironmentServers, (servers) =>
          servers.skillMentions(environmentId),
        ),
      ),
      { initialValue: EMPTY_SKILL_MENTIONS },
    ),
  );
  const skillMentionsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      AsyncResult.getOrElse(
        get(skillMentionsResultAtom(environmentId)),
        () => EMPTY_SKILL_MENTIONS,
      ),
    ).pipe(Atom.withLabel(`environment-data:server:skill-mentions:${environmentId}`)),
  );
  const emptyConfigAtom = Atom.make<ServerConfig | null>(null).pipe(
    Atom.withLabel("environment-data:server:config:empty"),
  );
  const configValueAtom = Atom.family((environmentId: EnvironmentId | null) => {
    if (environmentId === null) {
      return emptyConfigAtom;
    }
    const resolve = makeServerConfigValueResolver();
    return Atom.make((get): ServerConfig | null =>
      resolve(
        AsyncResult.getOrElse(get(configProjection({ environmentId, input: {} })), () => null),
        get(options.initialConfigValueAtom(environmentId)),
        get(fetchedWorkspaceSnapshotsAtom(environmentId)),
      ),
    ).pipe(Atom.withLabel(`environment-data:server:config:${environmentId}`));
  });
  const settingsValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(configValueAtom(environmentId))?.settings ?? null).pipe(
      Atom.withLabel(`environment-data:server:settings:${environmentId}`),
    ),
  );
  const hiddenThreadTagsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const settings = get(settingsValueAtom(environmentId));
      // Only an unknown filter (undefined) may use a replacement cache. Null means hiding is off.
      const previous = Option.getOrUndefined(get.self<ReadonlyArray<string> | null | undefined>());
      if (settings === null) return previous;
      if (previous !== undefined && get(options.initialConfigValueAtom(environmentId)) === null) {
        const projection = get(configProjectionFamily(environmentId));
        if (!AsyncResult.isSuccess(projection) || projection.value.source === "cache")
          return previous;
      }
      if (!settings.hideTaggedThreads) return null;
      // Tags are trimmed on write; trim hand-edited entries so " private" still matches.
      const tags = settings.hiddenThreadTags.map((tag) => tag.trim()).filter((tag) => tag !== "");
      return tags.length > 0 ? tags : null;
    }).pipe(
      Atom.setIdleTTL(0),
      Atom.map((tags) => tags ?? null),
      // Trimming makes a new array on every settings push; keep equal lists stable.
      Atom.withEquality(
        (a: ReadonlyArray<string> | null, b: ReadonlyArray<string> | null) =>
          a === b ||
          (a !== null &&
            b !== null &&
            a.length === b.length &&
            a.every((tag, index) => tag === b[index])),
      ),
      Atom.withLabel(`environment-data:server:hidden-thread-tags:${environmentId}`),
    ),
  );
  /** Whether the environment's Labs → Thread groups setting is on. Off until its config loads. */
  const threadGroupsEnabledAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(settingsValueAtom(environmentId))?.threadGroupsEnabled === true).pipe(
      Atom.withLabel(`environment-data:server:thread-groups-enabled:${environmentId}`),
    ),
  );
  const providersValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(configValueAtom(environmentId))?.providers ?? null).pipe(
      Atom.withLabel(`environment-data:server:providers:${environmentId}`),
    ),
  );

  // Changes whenever what the tool list reads does: settings or the providers' skill scans.
  const toolsListInputs = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const settings = get(settingsValueAtom(environmentId));
      const providers = get(providersValueAtom(environmentId));
      return {
        mcpServers: settings?.mcpServers ?? null,
        disabledSkills: settings?.disabledSkills ?? null,
        projectToolOverrides:
          settings === null
            ? null
            : Object.fromEntries(
                Object.entries(settings.projectSettingsOverrides).flatMap(([projectId, override]) =>
                  override.mcpServers === undefined && override.disabledSkills === undefined
                    ? []
                    : [
                        [
                          projectId,
                          {
                            mcpServers: override.mcpServers,
                            disabledSkills: override.disabledSkills,
                          },
                        ],
                      ],
                ),
              ),
        providers:
          providers?.map((provider) => ({
            instanceId: provider.instanceId,
            enabled: provider.enabled,
            skills: provider.skills,
            workspaceSnapshots: provider.workspaceSnapshots?.map((snapshot) => ({
              cwd: snapshot.cwd,
              skills: snapshot.skills,
            })),
          })) ?? null,
      };
    }).pipe(Atom.withEquality(sameData)),
  );
  // Only which servers sit at which addresses change an icon; other settings don't.
  // Coder: no sign-in revision; T3 holds no MCP sign-ins (#47943's gateway is cut).
  const mcpServerIconInputs = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const servers = get(settingsValueAtom(environmentId))?.mcpServers ?? {};
      return Object.entries(servers)
        .map(([name, config]) =>
          config.transport.type === "http" ? `${name} ${config.transport.url}` : name,
        )
        .sort()
        .join("\n");
    }),
  );
  const lifecycleStateFamily = Atom.family((environmentId: EnvironmentId) =>
    runtime
      .atom(
        Stream.unwrap(
          Effect.map(EnvironmentServers.EnvironmentServers, (servers) =>
            servers.lifecycle(environmentId),
          ),
        ),
        { initialValue: EMPTY_SERVER_LIFECYCLE_STATE },
      )
      .pipe(Atom.withLabel(`environment-data:server:lifecycle-state:${environmentId}`)),
  );
  const welcomeFamily = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      mapLifecycleResult(get(lifecycleStateFamily(environmentId)), resolveServerWelcomeState),
    ).pipe(
      Atom.withEquality(Equal.equals),
      Atom.withLabel(`environment-data:server:welcome:${environmentId}`),
    ),
  );
  const legacyThreadMigrationFamily = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      mapLifecycleResult(get(lifecycleStateFamily(environmentId)), (state) =>
        Option.getOrNull(state.legacyThreadMigration),
      ),
    ).pipe(
      Atom.withEquality(Equal.equals),
      Atom.withLabel(`environment-data:server:legacy-thread-migration:${environmentId}`),
    ),
  );
  const databaseStorage = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:server:database-storage",
    tag: WS_METHODS.serverGetDatabaseStorage,
    idleTtlMs: 0,
  });
  const reclaimDatabaseSpace = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:server:reclaim-database-space",
    tag: WS_METHODS.serverReclaimDatabaseSpace,
    concurrency: { mode: "singleFlight", key: ({ environmentId }) => environmentId },
  });
  // Keyed by a JSON array of environment ids so one notice can list every machine.
  const databaseCompactionRecommendations = Atom.family((environmentIdsKey: string) => {
    const sources = (JSON.parse(environmentIdsKey) as EnvironmentId[]).map((environmentId) => ({
      environmentId,
      atom: databaseStorage({ environmentId, input: {} }),
    }));
    return Atom.make((get) =>
      sources
        .flatMap(({ environmentId, atom }) => {
          const result = get(atom);
          return result._tag === "Success" &&
            result.value !== null &&
            shouldRecommendDatabaseCompaction(result.value)
            ? [
                {
                  environmentId,
                  status: result.value,
                  /** This client can start the repair. Otherwise the user runs the command. */
                  reclaimable:
                    canReclaimDatabase(result.value) &&
                    get(reclaimDatabaseSpace.permissionAtom(environmentId)),
                },
              ]
            : [];
        })
        .sort((left, right) => right.status.reclaimableBytes - left.status.reclaimableBytes),
    ).pipe(
      Atom.withLabel(
        `environment-data:server:database-compaction-recommendations:${environmentIdsKey}`,
      ),
    );
  });
  const workflowsLive = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "environment-data:server:workflows:live",
    // Asks for what changed after the first list; a server older than that sends whole lists.
    subscribe: (input: EnvironmentRpcInput<typeof WS_METHODS.workflowsSubscribe>) =>
      subscribe(WS_METHODS.workflowsSubscribe, { ...input, changes: true }).pipe(
        Stream.mapAccum(
          (): WorkflowRunsSnapshot | undefined => undefined,
          (snapshot, update) => {
            const next = applyWorkflowRunsUpdate(snapshot, update);
            return [next, [next]] as const;
          },
        ),
      ),
  });
  const liveWorkflowSnapshot = (environmentId: EnvironmentId) => {
    const live = workflowsLive({ environmentId, input: {} });
    return (get: Atom.AtomContext) => Option.getOrUndefined(AsyncResult.value(get(live)));
  };
  // Keyed by a JSON array of environment ids, like the compaction notice, to read them as one.
  const workflowsLiveAcross = Atom.family((environmentIdsKey: string) => {
    const sources = (JSON.parse(environmentIdsKey) as EnvironmentId[]).map((environmentId) => ({
      environmentId,
      atom: workflowsLive({ environmentId, input: {} }),
    }));
    return Atom.make((get) =>
      sources.map(({ environmentId, atom }) => ({ environmentId, result: get(atom) })),
    ).pipe(Atom.withLabel(`environment-data:server:workflows:live-across:${environmentIdsKey}`));
  });
  // One change of a run or file at a time per target, so a double click does not act twice.
  const workflowRunConcurrency = {
    mode: "singleFlight" as const,
    key: ({ environmentId, input }: { environmentId: EnvironmentId; input: { runId: string } }) =>
      JSON.stringify([environmentId, input.runId]),
  };
  const workflowDefinitionScheduler = createAtomCommandScheduler();
  const workflowDefinitionConcurrency = {
    mode: "serial" as const,
    key: ({ environmentId, input }: { environmentId: EnvironmentId; input: { name: string } }) =>
      JSON.stringify([environmentId, input.name]),
  };
  const welcome = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: EnvironmentRpcInput<typeof WS_METHODS.subscribeServerLifecycle>;
  }) => welcomeFamily(target.environmentId);
  const legacyThreadMigration = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: EnvironmentRpcInput<typeof WS_METHODS.subscribeServerLifecycle>;
  }) => legacyThreadMigrationFamily(target.environmentId);
  const updateSettings = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:server:update-settings",
    tag: WS_METHODS.serverUpdateSettings,
    scheduler: configScheduler,
    concurrency: configConcurrency,
    execute: (input) => {
      // Coder: the session always negotiates sparse settings (`rpc/session.ts`).
      const requestSparse = input.sparseResult ?? true;
      return requestGuarded(
        WS_METHODS.serverUpdateSettings,
        requestSparse === true
          ? {
              ...input,
              sparseResult: true,
              settingsDefaultsDigest:
                input.settingsDefaultsDigest ?? SERVER_SETTINGS_DEFAULTS_DIGEST,
            }
          : input,
      );
    },
  });

  // Read when an item's view opens: the live list holds only the newest runs of every subject.
  const workflowRunsAbout = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:workflows:about",
    tag: WS_METHODS.workflowsAbout,
  });
  // Runs are keyed by the item, not a project, so any machine's automations may have touched it.
  const workflowRunsAboutEverywhere = Atom.family(
    ({
      environmentIds,
      input,
    }: {
      readonly environmentIds: ReadonlyArray<EnvironmentId>;
      readonly input: WorkflowRunsAboutInput;
    }) =>
      Atom.make((get): ReadonlyArray<WorkflowRunAboutRow> =>
        environmentIds.flatMap((environmentId) => {
          const about = AsyncResult.getOrElse(
            get(workflowRunsAbout({ environmentId, input })),
            () => null,
          );
          if (about === null) return [];
          return allWorkflowRunNodes(groupWorkflowRuns([], about.runs, about.questions)).map(
            (node) => ({ environmentId, node }),
          );
        }),
      ).pipe(Atom.withLabel("environment-data:server:workflows:about-everywhere")),
  );

  return {
    configValueAtom,
    skillMentionsAtom,
    runStorageCleanup: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:run-storage-cleanup",
      tag: WS_METHODS.serverRunStorageCleanup,
      concurrency: { mode: "singleFlight", key: ({ environmentId }) => environmentId },
    }),
    databaseStorage,
    databaseCompactionRecommendations,
    reclaimDatabaseSpace,
    storageCleanupReport: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:server:storage-cleanup-report",
      tag: WS_METHODS.serverGetStorageCleanupReport,
      idleTtlMs: 0,
    }),
    settingsValueAtom,
    hiddenThreadTagsAtom,
    threadGroupsEnabledAtom,
    providersValueAtom,
    /** A thread's MCP servers and skills; `enabled` reads its overrides as of the last fetch. */
    toolsList: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:tools-list",
      tag: WS_METHODS.toolsList,
      refreshTrigger: ({ environmentId }) => toolsListInputs(environmentId),
    }),
    /**
     * Each server's icon by name, fetched once per environment and shared by every transcript row
     * that names the server, so no tool row carries one.
     */
    mcpServerIcons: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:mcp-server-icons",
      tag: WS_METHODS.mcpServerIcons,
      refreshTrigger: ({ environmentId }) => mcpServerIconInputs(environmentId),
    }),
    /** Servers the environment's agents load from their own configs. */
    agentMcpServers: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:agent-mcp-servers",
      tag: WS_METHODS.toolsAgentMcpServers,
    }),
    updateProvider: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:update-provider",
      tag: WS_METHODS.serverUpdateProvider,
    }),
    refreshProviders: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:refresh-providers",
      tag: WS_METHODS.serverRefreshProviders,
      // Untraced: the RPC command wrapper and `EnvironmentServers.recordProviderRefresh` own the spans.
      execute: Effect.fnUntraced(function* (input, registry, environmentId) {
        const { instanceId, cwd } = input;
        const currentConfig: ServerConfig | null = registry.get(configValueAtom(environmentId));
        const provider =
          instanceId === undefined || cwd === undefined
            ? undefined
            : currentConfig?.providers.find((candidate) => candidate.instanceId === instanceId);
        // The runtime provides the service; the command's execute cannot require it.
        const servers = yield* Effect.serviceOption(EnvironmentServers.EnvironmentServers);
        const startedToken = Option.isSome(servers)
          ? yield* servers.value.registrationToken(environmentId)
          : undefined;
        // Coder: the session always negotiates on-demand catalogs (`rpc/session.ts`).
        const result = yield* requestGuarded(WS_METHODS.serverRefreshProviders, {
          ...input,
          workspaceSnapshotsOnDemand: true,
          providerCatalogsOnDemand: true,
          // The held lists are stale or missing, so the cwd snapshot brings the current ones.
          ...(provider?.catalogDigest !== undefined &&
          provider.loadedCatalogDigest !== provider.catalogDigest
            ? { machineCatalog: true }
            : {}),
        });
        if (instanceId !== undefined && cwd !== undefined && Option.isSome(servers)) {
          yield* servers.value.recordProviderRefresh(environmentId, {
            instanceId,
            cwd,
            fresh: input.fresh === true,
            providers: result.providers,
            startedProvider: provider,
            ...(startedToken === undefined ? {} : { registrationToken: startedToken }),
          });
        }
        return result;
      }),
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([
            environmentId,
            input.instanceId ?? null,
            input.cwd ?? null,
            input.fresh ?? false,
            input.refreshModels ?? false,
            input.modelCatalogOnly ?? false,
          ]),
      },
    }),
    // Short-lived so opening a mode picker shows a setting changed a moment ago.
    providerRuntimeModeLimits: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:provider-runtime-mode-limits",
      tag: WS_METHODS.serverGetProviderRuntimeModeLimits,
      staleTimeMs: 5_000,
    }),
    workflowsLive,
    workflowsLiveAcross,
    workflowRun: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:workflows:run",
      tag: WS_METHODS.workflowsGet,
      refreshTrigger: ({ environmentId, input }) => {
        const snapshot = liveWorkflowSnapshot(environmentId);
        return Atom.make((get) => workflowRunRefreshKey(snapshot(get), input.runId));
      },
      isFinal: (detail) => detail.run.endedAt !== null,
    }),
    workflowRunsAbout,
    workflowRunsAboutEverywhere,
    // Read again whenever the server loads the files or finds them wrong, which `revision` says.
    workflowDefinition: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:workflows:definition",
      tag: WS_METHODS.workflowsGetDefinition,
      refreshTrigger: ({ environmentId }) => {
        const snapshot = liveWorkflowSnapshot(environmentId);
        return Atom.make((get) => snapshot(get)?.definition?.revision);
      },
    }),
    scheduledTasksLive: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:server:scheduled-tasks:live",
      tag: WS_METHODS.scheduledTasksSubscribe,
    }),
    configProjection,
    welcome,
    legacyThreadMigration,
    updateSettings,
    mutateProviderInstance: updateSettings,
    // Coder: of upstream's ACP Registry commands, only Kilo Code's native session list and
    // import are carried.
    listAcpRegistrySessions: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:list-sessions",
      tag: WS_METHODS.serverListAcpRegistrySessions,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          `${environmentId}:${input.instanceId}:${input.projectId}:${input.cursor ?? "first"}`,
      },
    }),
    importAcpRegistrySession: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:acp-registry:import-session",
      tag: WS_METHODS.serverImportAcpRegistrySession,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          `${environmentId}:${input.instanceId}:${input.projectId}:${input.sessionId}`,
      },
    }),
    upsertKeybinding: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:upsert-keybinding",
      tag: WS_METHODS.serverUpsertKeybinding,
      scheduler: configScheduler,
      concurrency: configConcurrency,
      execute: (input) => {
        // Coder: the session always negotiates keybinding overrides (`rpc/session.ts`).
        const requestOverridesOnly = input.overridesOnly ?? true;
        return requestGuarded(
          WS_METHODS.serverUpsertKeybinding,
          requestOverridesOnly === true
            ? {
                ...input,
                overridesOnly: true,
                keybindingsDefaultsDigest:
                  input.keybindingsDefaultsDigest ?? KEYBINDINGS_DEFAULTS_DIGEST,
              }
            : input,
        ).pipe(
          Effect.map((result) =>
            result.overridesOnly === true
              ? {
                  keybindings: mergeWithDefaultKeybindings(result.keybindings),
                  issues: result.issues,
                }
              : result,
          ),
        );
      },
    }),
    removeKeybinding: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:remove-keybinding",
      tag: WS_METHODS.serverRemoveKeybinding,
      scheduler: configScheduler,
      concurrency: configConcurrency,
      execute: (input) => {
        // Coder: the session always negotiates keybinding overrides (`rpc/session.ts`).
        const requestOverridesOnly = input.overridesOnly ?? true;
        return requestGuarded(
          WS_METHODS.serverRemoveKeybinding,
          requestOverridesOnly === true
            ? {
                ...input,
                overridesOnly: true,
                keybindingsDefaultsDigest:
                  input.keybindingsDefaultsDigest ?? KEYBINDINGS_DEFAULTS_DIGEST,
              }
            : input,
        ).pipe(
          Effect.map((result) =>
            result.overridesOnly === true
              ? {
                  keybindings: mergeWithDefaultKeybindings(result.keybindings),
                  issues: result.issues,
                }
              : result,
          ),
        );
      },
    }),
    upsertScheduledTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:upsert",
      tag: WS_METHODS.scheduledTasksUpsert,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    setScheduledTaskEnabled: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:set-enabled",
      tag: WS_METHODS.scheduledTasksSetEnabled,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    deleteScheduledTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:delete",
      tag: WS_METHODS.scheduledTasksDelete,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    // Deliberately not on the config lane: run-now blocks until the run is
    // dispatched, and a slow run must not stall settings/keybinding/provider
    // mutations (or other scheduled-task edits) queued behind it.
    answerWorkflowQuestion: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:answer",
      tag: WS_METHODS.workflowsAnswer,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.runId, input.name]),
      },
    }),
    resumeWorkflowRun: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:resume",
      tag: WS_METHODS.workflowsResume,
      concurrency: workflowRunConcurrency,
    }),
    cancelWorkflowRun: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:cancel",
      tag: WS_METHODS.workflowsCancel,
      concurrency: workflowRunConcurrency,
    }),
    // Saves and deletes of one file go one after another: each carries its own text.
    saveWorkflowDefinition: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:save-definition",
      tag: WS_METHODS.workflowsSaveDefinition,
      scheduler: workflowDefinitionScheduler,
      concurrency: workflowDefinitionConcurrency,
    }),
    deleteWorkflowDefinition: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:delete-definition",
      tag: WS_METHODS.workflowsDeleteDefinition,
      scheduler: workflowDefinitionScheduler,
      concurrency: workflowDefinitionConcurrency,
    }),
    // Off the config lane: answering a card must not queue behind settings
    // edits. One answer per card at a time.
    answerSecretRequest: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:secrets:answer-request",
      tag: WS_METHODS.secretsAnswerRequest,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.threadId, input.turnItemId]),
      },
    }),
    storePastedSecret: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:secrets:store-pasted",
      tag: WS_METHODS.secretsStorePasted,
    }),
    runScheduledTaskNow: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:run-now",
      tag: WS_METHODS.scheduledTasksRunNow,
    }),
  };
}
