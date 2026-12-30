import { backgroundActivityOverrideSettings } from "@t3tools/client-runtime/provider-advanced";
import { isProviderUpdateActive } from "@t3tools/client-runtime/provider-update";
import { SettingsGroup } from "./SettingsGroup";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import {
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  AuthOrchestrationReadScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { type ServerProvider, resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import {
  type ServerSettings,
  type ServerSettingsPatch,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import {
  type ModelPreferenceWrite,
  outstandingModelWrites,
  settleModelWrite,
} from "@t3tools/client-runtime/provider-models";
import {
  finishProviderInstanceSave,
  observeProviderInstance,
  rebaseProviderInstance,
  startProviderInstanceSave,
  trackProviderInstance,
} from "@t3tools/client-runtime/provider-instance-saves";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { useEnvironmentScope, readEnvironmentScope } from "../../state/session";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  buildProviderInstanceOverridePatch,
  classifyProviderEnvironmentAccess,
  deriveProviderInstanceRows,
  planProviderInstanceUpdate,
  type ProviderEnvironmentAccess,
  providerEnvironmentUnavailableText,
  providerInstanceFailureText,
  providerInstanceName,
  type ProviderInstanceSave,
  type ProviderInstanceRow as ProviderInstanceRowModel,
  providerInstanceRemovalPrompt,
  resolveProviderInstanceEnablement,
  settleProviderInstanceSave,
} from "@t3tools/client-runtime/provider-instance-settings";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  getBackgroundActivityPresetSettings,
  resolveServerBackgroundActivitySettings,
} from "@t3tools/shared/backgroundActivitySettings";
import * as Arr from "effect/Array";
import * as Duration from "effect/Duration";
import * as Result from "effect/Result";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { InfoIcon, PlusIcon } from "lucide-react";
import { useContext, useRef, useState, type ReactNode } from "react";
import { getMessages, plural, T, useGT, useMessages, Var } from "gt-react";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
  useUpdateEnvironmentSettings,
  useUpdateEnvironmentModelPreferences,
} from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { ensureLocalApi } from "../../localApi";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { cn } from "../../lib/utils";
import { useEnvironments, type EnvironmentPresentation } from "../../state/environments";
import {
  EMPTY_SERVER_PROVIDERS,
  latestProviderCheckedAt,
  providerLastCheckedAtAtom,
  providerManualRefreshStampAtom,
  providersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../../state/server";
import { useProjects } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { ProviderUpdatesAction, UncheckedProvidersNote } from "../ProviderUpdatesAction";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";
import { ExpandableText } from "./ExpandableText";
import { IntervalSecondsField } from "./IntervalSecondsField";
import { ProviderInstanceDetail } from "./ProviderInstanceDetail";
import { ProviderInstanceRow } from "./ProviderInstanceRow";
import { ImportAgentSessionsDialog } from "./ImportAgentSessionsDialog";
import { providerClients } from "./providerDriverMeta";
import { useSearchableSetting, useSettingsSubsection } from "./settingsSearch";
import { CompactIdleThreadsRow } from "./SettingsPanels";
import { durationToSeconds, PROVIDER_HEALTH_INTERVAL_STEP_SECONDS } from "./SettingsPanels.logic";
import {
  PolicyTooltip,
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

async function confirmProviderInstanceRemoval(row: ProviderInstanceRowModel): Promise<boolean> {
  const { question, consequence } = providerInstanceRemovalPrompt(row, await getMessages());
  const confirmed = await settlePromise(() =>
    ensureLocalApi().dialogs.confirm(`${question}\n${consequence}`, { variant: "destructive" }),
  );
  return confirmed._tag === "Success" && confirmed.value;
}

function modelListChanges(current: ReadonlyArray<string>, next: ReadonlyArray<string>) {
  const currentSet = new Set(current);
  const nextSet = new Set(next.map((model) => model.trim()).filter(Boolean));
  return [...new Set([...currentSet, ...nextSet])]
    .filter((model) => currentSet.has(model) !== nextSet.has(model))
    .map((model) => ({ model, selected: nextSet.has(model) }));
}

// Subscribe only in the label so checkedAt updates and manual refreshes do not rerender the panel.
function ProviderLastChecked({
  environmentId,
  isRefreshing,
}: {
  readonly environmentId: EnvironmentId;
  readonly isRefreshing: boolean;
}) {
  const lastCheckedAt = useAtomValue(providerLastCheckedAtAtom(environmentId));
  const lastCheckedRelative = useRelativeTimeState(lastCheckedAt);
  const gt = useGT();

  if (!isRefreshing && lastCheckedRelative.status !== "relative") return null;

  return (
    <span aria-live="polite" className="hidden truncate text-xs text-muted-foreground sm:inline">
      {isRefreshing || lastCheckedRelative.status !== "relative" ? (
        <T>Checking…</T>
      ) : lastCheckedRelative.suffix ? (
        <T context="the time is an elapsed time such as 5m">
          Checked{" "}
          <span className="tabular-nums">
            <Var>{lastCheckedRelative.value}</Var>
          </span>{" "}
          ago
        </T>
      ) : (
        gt`Checked ${{ time: lastCheckedRelative.value }}`
      )}
    </span>
  );
}

function ProviderSettingsPlaceholder({
  icon,
  title,
  description,
  children,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}) {
  const searchableSetting = useSearchableSetting();
  return (
    <SettingsSection {...searchableSetting("providers")} variant="plain">
      <SettingsGroup divided={false} className="flex min-h-80">
        <Empty>
          <EmptyMedia variant="icon">{icon}</EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{title}</EmptyTitle>
            <EmptyDescription>{description}</EmptyDescription>
          </EmptyHeader>
          {children ? <EmptyContent className="max-w-xl">{children}</EmptyContent> : null}
        </Empty>
      </SettingsGroup>
    </SettingsSection>
  );
}

function EnvironmentUnavailablePlaceholder({
  environment,
  access,
}: {
  readonly environment: EnvironmentPresentation;
  readonly access: Exclude<ProviderEnvironmentAccess, { kind: "editable" | "read-only" }>;
}) {
  const m = useMessages();
  const { title, description, error } = providerEnvironmentUnavailableText(access, environment, m);
  // Wedged devices can remain here indefinitely; a spinner would continuously repaint.
  return (
    <ProviderSettingsPlaceholder
      icon={
        <EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(environment.serverConfig)} />
      }
      title={title}
      description={description}
    >
      {error ? (
        <ExpandableText
          key={environment.environmentId}
          text={error}
          className="w-full text-left font-mono text-xs leading-relaxed text-muted-foreground"
        />
      ) : null}
    </ProviderSettingsPlaceholder>
  );
}

export function ProviderSettingsPanel({
  environmentId,
  instanceId,
  projectIds,
}: {
  readonly environmentId: EnvironmentId;
  /** The open provider, or undefined for the first one. */
  readonly instanceId: ProviderInstanceId | undefined;
  readonly projectIds: readonly ProjectId[];
}) {
  const gt = useGT();
  const navigate = useNavigate({ from: "/settings/providers" });
  const { environments, isReady } = useEnvironments();
  const environment = environments.find((entry) => entry.environmentId === environmentId);
  const router = useRouter();
  const openInstance = (next: ProviderInstanceId | null) => {
    // A save can finish after the user left for another page.
    if (router.state.location.pathname !== "/settings/providers") return;
    void navigate({
      search: (previous) => ({ ...previous, instanceId: next ?? undefined }),
      replace: true,
      resetScroll: false,
    });
  };
  return (
    <SettingsPageContainer key={environmentId} className="@container/providers">
      {environment ? (
        <AccessGatedProviderSettings
          environment={environment}
          openInstanceId={instanceId}
          onOpenInstance={openInstance}
          projectIds={projectIds}
        />
      ) : (
        <ProviderSettingsPlaceholder
          icon={<EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(null)} />}
          title={isReady ? gt`Device unavailable` : gt`Loading devices`}
          description={
            isReady
              ? gt`Reconnect this device to set up its provider, or select another device.`
              : gt`Reading connected execution environments.`
          }
        />
      )}
    </SettingsPageContainer>
  );
}

// Coder: the gateway has no auth scopes, so every connected workspace's providers are editable
// without upstream's remote-session check.
function AccessGatedProviderSettings({
  environment,
  openInstanceId,
  onOpenInstance,
  projectIds,
}: {
  readonly environment: EnvironmentPresentation;
  readonly openInstanceId: ProviderInstanceId | undefined;
  readonly onOpenInstance: (instanceId: ProviderInstanceId | null) => void;
  readonly projectIds: readonly ProjectId[];
}) {
  const access = classifyProviderEnvironmentAccess({
    connectionPhase: environment.connection.phase,
    hasServerConfig: environment.serverConfig !== null,
    operateAccess: "granted",
  });
  if (access.kind !== "editable" && access.kind !== "read-only") {
    return <EnvironmentUnavailablePlaceholder environment={environment} access={access} />;
  }
  return (
    <EnvironmentProviderSettings
      environmentId={environment.environmentId}
      environmentLabel={environment.label}
      readOnly={access.kind === "read-only"}
      openInstanceId={openInstanceId}
      onOpenInstance={onOpenInstance}
      projectIds={projectIds}
    />
  );
}

const NO_PROJECT_IDS: readonly ProjectId[] = [];
const NO_FAVORITES: UnifiedSettings["favorites"] = [];

export function EnvironmentProviderSettings({
  environmentId,
  environmentLabel,
  readOnly = false,
  openInstanceId,
  onOpenInstance,
  projectIds = NO_PROJECT_IDS,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  /** The open provider, or undefined for the first one. */
  readonly openInstanceId?: ProviderInstanceId | undefined;
  readonly onOpenInstance: (instanceId: ProviderInstanceId | null) => void;
  readonly projectIds?: readonly ProjectId[];
  readonly readOnly?: boolean;
}) {
  const resolveNow = useMessages();
  const subsection = useSettingsSubsection();
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const settings = useEnvironmentSettings(environmentId);
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canRefreshProviders = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const saveModelPreferences = useUpdateEnvironmentModelPreferences(environmentId);
  const [storedModelWrites, setModelWrites] = useState<ReadonlyArray<ModelPreferenceWrite>>([]);
  const modelWrites = outstandingModelWrites(storedModelWrites, settings);
  if (modelWrites !== storedModelWrites) setModelWrites(modelWrites);
  // Shows a change at once and takes it back if it fails, so quick changes build on each other.
  const modelSettings: Pick<ServerSettings, "favorites" | "providerModelPreferences"> =
    modelWrites.reduce<ServerSettings>(
      (applied, { patch }) => applyServerSettingsPatch(applied, patch),
      settings,
    );
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const serverProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  // Hide overrides on older servers that silently ignore providerInstances patches.
  const supportsProjectProviderOverrides = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.projectProviderInstanceOverrides === true,
  );
  const refreshServerProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider, {
    reportFailure: false,
  });
  const [isRefreshingProviders, setIsRefreshingProviders] = useState(false);
  const [isAddInstanceDialogOpen, setIsAddInstanceDialogOpen] = useState(false);
  const [isImportSessionsOpen, setIsImportSessionsOpen] = useState(false);
  const [updatingProviderInstanceIds, setUpdatingProviderInstanceIds] = useState<
    ReadonlySet<ProviderInstanceId>
  >(() => new Set());
  const createdInstanceId = useRef<ProviderInstanceId | null>(null);
  const readOpenInstance = useStableCallback(() => openInstanceId);
  const refreshingRef = useRef(false);
  const updatingInstanceIdsRef = useRef<Set<ProviderInstanceId>>(new Set());

  const resolvedBackgroundActivity = resolveServerBackgroundActivitySettings(settings);
  const providerHealthPreset = getBackgroundActivityPresetSettings(
    resolvedBackgroundActivity.profile,
  ).providerHealthRefreshInterval;
  const providerHealthRefreshIntervalSeconds = durationToSeconds(
    resolvedBackgroundActivity.providerHealthRefreshInterval,
  );
  const defaultProviderHealthRefreshIntervalSeconds = durationToSeconds(providerHealthPreset);

  const refreshProviders = () => {
    if (refreshingRef.current || !readEnvironmentScope(environmentId, AuthOrchestrationReadScope))
      return;
    refreshingRef.current = true;
    setIsRefreshingProviders(true);
    const refreshedEnvironmentId = environmentId;
    void (async () => {
      const result = await refreshServerProviders({
        environmentId: refreshedEnvironmentId,
        input: { refreshModels: true, reloadSecrets: true },
      });
      refreshingRef.current = false;
      setIsRefreshingProviders(false);
      if (result._tag === "Success") {
        const serverCheckedAt = latestProviderCheckedAt(
          registry.get(serverEnvironment.providersValueAtom(refreshedEnvironmentId)) ??
            EMPTY_SERVER_PROVIDERS,
        );
        registry.set(providerManualRefreshStampAtom(refreshedEnvironmentId), {
          refreshedAt: new Date().toISOString(),
          serverCheckedAt,
        });
      } else if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not refresh providers`,
          description:
            error instanceof Error
              ? (errorDisplayMessage(error, resolveNow) ?? error.message)
              : gt`The environment did not answer.`,
        });
      }
    })();
  };

  const runProviderUpdate = useStableCallback(
    async (candidate: Pick<ServerProvider, "driver" | "instanceId">, targetVersion?: string) => {
      if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
      // Guard re-entry with a ref; deferred state updates cannot gate dispatch.
      if (updatingInstanceIdsRef.current.has(candidate.instanceId)) {
        return;
      }
      updatingInstanceIdsRef.current.add(candidate.instanceId);
      setUpdatingProviderInstanceIds((previous) => new Set(previous).add(candidate.instanceId));

      const result = await updateProvider({
        environmentId,
        input: {
          provider: candidate.driver,
          instanceId: candidate.instanceId,
          ...(targetVersion ? { targetVersion } : {}),
        },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not update ${{ provider: PROVIDER_DISPLAY_NAMES[candidate.driver] ?? candidate.driver }}`,
            description:
              error instanceof Error
                ? (errorDisplayMessage(error, resolveNow) ?? error.message)
                : gt`The provider update command could not be started.`,
          }),
        );
      }
      updatingInstanceIdsRef.current.delete(candidate.instanceId);
      setUpdatingProviderInstanceIds((previous) => {
        if (!previous.has(candidate.instanceId)) {
          return previous;
        }
        const next = new Set(previous);
        next.delete(candidate.instanceId);
        return next;
      });
    },
  );

  const rows = deriveProviderInstanceRows(settings, serverProviders, openInstanceId);
  // A provider that was asked for but is gone is not swapped for another account.
  const openRow = rows.find(
    (row) => openInstanceId === undefined || row.instanceId === openInstanceId,
  );

  const updateInstance = useStableCallback(
    async (
      instanceId: ProviderInstanceId,
      previous: ProviderInstanceConfig,
      next: ProviderInstanceConfig,
    ) => {
      const { patch, providerInstanceMutation } = planProviderInstanceUpdate({
        settings,
        providers: serverProviders,
        instanceId,
        previous,
        next,
        canWriteSettings: readEnvironmentScope(environmentId, AuthSettingsWriteScope),
      });
      const save = settleProviderInstanceSave(
        await persistProviderInstance(providerInstanceMutation, patch),
        providerInstanceMutation,
        resolveNow,
      );
      if (!save.saved && save.error !== null) {
        toastManager.add({
          type: "error",
          title: gt`Could not save provider settings`,
          description: save.error,
        });
      }
      return save;
    },
  );

  const removeInstance = useStableCallback(async (row: ProviderInstanceRowModel) => {
    if (!(await confirmProviderInstanceRemoval(row))) return;
    const { instanceId } = row;
    const result = await persistProviderInstance({ operation: "remove", instanceId });
    if (result._tag === "Failure") {
      const error = providerInstanceFailureText(result, resolveNow);
      if (error === null) return;
      toastManager.add({
        type: "error",
        title: row.isDefault ? gt`Could not reset provider` : gt`Could not remove provider`,
        description: error,
      });
      return;
    }
    const name = providerInstanceName(row.explicitInstance ?? { driver: row.driver });
    toastManager.add({
      type: "success",
      title: row.isDefault
        ? gt`${{ provider: name }} reset to its defaults`
        : gt`Removed ${{ provider: name }}`,
    });
    // The confirm and the save may outlast the page they were started from.
    if (!row.isDefault && readOpenInstance() === instanceId) onOpenInstance(null);
    // Coder: the ACP Registry driver runs only the workspace's local `kilo` command, so there
    // are no managed binaries to clean up.
  });

  const writeProjectOverride = useStableCallback(
    (instanceId: ProviderInstanceId, next: boolean | undefined) => {
      updateSettings({
        projectSettingsOverrides: buildProviderInstanceOverridePatch(
          settings,
          projectIds,
          instanceId,
          next,
        ),
      });
    },
  );

  const openAddDialog = () => {
    createdInstanceId.current = null;
    setIsAddInstanceDialogOpen(true);
  };
  const readSettings = useStableCallback(() => settings);
  const updateModelPreferences = useStableCallback(async (patch: ServerSettingsPatch) => {
    setModelWrites((current) => [...current, { patch, saved: null }]);
    const result = await saveModelPreferences(patch);
    const saved = result?._tag === "Success";
    const latest = readSettings();
    setModelWrites((current) => settleModelWrite(current, patch, saved ? latest : null));
    return saved;
  });
  const actions: ProviderInstanceRowActions = {
    runProviderUpdate,
    updateInstance,
    removeInstance,
    writeProjectOverride,
    updateModelPreferences,
  };
  // resolveModelPreferences falls back to a fresh `[]`; keep it stable for the rows.
  const favorites = modelSettings.favorites?.length ? modelSettings.favorites : NO_FAVORITES;

  const enablementOf = (row: ProviderInstanceRowModel) =>
    resolveProviderInstanceEnablement(
      settings,
      row,
      projectIds.length > 0 ? projectIds : null,
      supportsProjectProviderOverrides,
    );

  const renderRow = (row: ProviderInstanceRowModel) => {
    const enablement = enablementOf(row);
    return (
      <ProviderInstanceRow
        key={row.instanceId}
        instance={row.explicitInstance ?? { driver: row.driver }}
        provider={serverProviders.find((candidate) => candidate.instanceId === row.instanceId)}
        projectOverride={
          enablement.projectScoped
            ? { effectiveEnabled: enablement.enabled, mixed: enablement.mixed }
            : undefined
        }
        isUpdateDispatching={updatingProviderInstanceIds.has(row.instanceId)}
        selected={row.instanceId === openRow?.instanceId}
        onSelect={() => onOpenInstance(row.instanceId)}
      />
    );
  };

  const renderOpenProvider = (row: ProviderInstanceRowModel) => {
    const enablement = enablementOf(row);
    return (
      <ProviderInstanceEntry
        key={row.instanceId}
        environmentId={environmentId}
        instanceId={row.instanceId}
        driver={row.driver}
        explicitInstance={row.explicitInstance}
        isDefault={row.isDefault}
        readOnly={readOnly}
        canWriteSettings={canWriteSettings}
        liveProvider={serverProviders.find((candidate) => candidate.instanceId === row.instanceId)}
        isUpdateDispatching={updatingProviderInstanceIds.has(row.instanceId)}
        showProjectOverride={enablement.projectScoped}
        projectOverridden={enablement.overridden}
        projectOverrideMixed={enablement.mixed}
        projectOverrideEffectiveEnabled={enablement.enabled}
        // Coder: no session scopes, so only the settings scope stub decides whether it is writable.
        projectOverrideDisabled={enablement.projectDenial !== undefined || !canWriteSettings}
        modelPreferences={modelSettings.providerModelPreferences?.[row.instanceId]}
        favorites={favorites}
        actions={actions}
      />
    );
  };

  const readOnlyNotice = readOnly ? (
    <Alert variant="info" role="note">
      <InfoIcon />
      <AlertTitle>
        <T>Limited permissions</T>
      </AlertTitle>
      <AlertDescription>
        {gt`This session can view ${{ environment: environmentLabel }}'s providers but can't change their settings.`}
      </AlertDescription>
    </Alert>
  ) : null;

  return (
    <>
      {readOnlyNotice}
      <SettingsSection
        {...searchableSetting("providers")}
        variant="plain"
        description={<UncheckedProvidersNote />}
        headerAction={
          <div className="flex min-w-0 items-center gap-2">
            <ProviderLastChecked
              environmentId={environmentId}
              isRefreshing={isRefreshingProviders}
            />
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={isRefreshingProviders || !canRefreshProviders}
                  aria-busy={isRefreshingProviders}
                  onClick={refreshProviders}
                  aria-label={gt`Refresh provider status`}
                >
                  <RefreshIcon refreshing={isRefreshingProviders} />
                </Button>
              }
              label={gt`Refresh provider status`}
            />
            <ProviderUpdatesAction />
            {!readOnly ? (
              <Button size="xs" variant="outline" onClick={openAddDialog}>
                <PlusIcon />
                <T>Add provider</T>
              </Button>
            ) : null}
          </div>
        }
      >
        <SettingsGroup
          divided={false}
          className="overflow-hidden @min-[48rem]/providers:grid @min-[48rem]/providers:h-[min(48rem,calc(100dvh-16.5rem))] @min-[48rem]/providers:min-h-[28rem] @min-[48rem]/providers:grid-cols-[15rem_minmax(0,1fr)]"
        >
          {rows.length > 0 ? (
            <div className="min-h-0 border-b border-border/60 @min-[48rem]/providers:border-r @min-[48rem]/providers:border-b-0">
              <ScrollArea
                scrollFade
                chainVerticalScroll
                hideScrollbars
                persistentHorizontalScrollbar
                radius="none"
              >
                <nav
                  aria-label={gt`Providers`}
                  className="flex w-max gap-0.5 p-1.5 @min-[48rem]/providers:w-full @min-[48rem]/providers:contain-inline-size @min-[48rem]/providers:flex-col"
                >
                  {rows.map(renderRow)}
                </nav>
              </ScrollArea>
            </div>
          ) : null}
          <div data-provider-detail className="min-w-0 @min-[48rem]/providers:min-h-0">
            {openRow ? (
              <ScrollArea
                key={openRow.instanceId}
                scrollFade
                chainVerticalScroll
                className="@min-[48rem]/providers:h-full"
              >
                <div className="space-y-6 py-4">{renderOpenProvider(openRow)}</div>
              </ScrollArea>
            ) : (
              <p className="px-3 py-6 text-sm text-muted-foreground sm:px-4">
                {rows.length > 0 ? (
                  gt`This provider is no longer available on this device.`
                ) : (
                  <T>No providers yet. Add one to start working with an agent.</T>
                )}
              </p>
            )}
          </div>
        </SettingsGroup>
      </SettingsSection>

      {/* Coder: upstream offers this import only in its welcome wizard, which is not carried. */}
      <SettingsSection title="History">
        <SettingsRow
          title="Import Claude Code and Codex history"
          description="Add projects and conversations from Claude Code and Codex sessions in this workspace."
          control={
            <Button
              size="xs"
              variant="outline"
              disabled={readOnly}
              onClick={() => setIsImportSessionsOpen(true)}
            >
              Import
            </Button>
          }
        />
      </SettingsSection>
      <ImportAgentSessionsDialog
        environmentId={environmentId}
        open={isImportSessionsOpen}
        onOpenChange={setIsImportSessionsOpen}
      />

      {/* Coder: no usage-limit sources, text generators, or automatic provider updates. */}

      <SettingsSection {...subsection("providers-advanced")}>
        <SettingsRow
          id={searchableSetting("provider-health-check-interval").id}
          title={
            <span className="inline-flex items-center gap-1.5">
              {searchableSetting("provider-health-check-interval").title}
              <PolicyTooltip>
                {gt`This interval is configured here, then the shared Background activity policy decides whether provider probes may run when the timer fires. Custom intervals appear as Advanced in Maintenance settings.`}
              </PolicyTooltip>
            </span>
          }
          description={gt`Refresh provider status, versions, and models in the background. Set to 0 to disable.`}
          resetAction={
            providerHealthRefreshIntervalSeconds !== defaultProviderHealthRefreshIntervalSeconds ? (
              <span
                inert={!canWriteSettings}
                className={!canWriteSettings ? "opacity-50" : undefined}
              >
                <SettingResetButton
                  ariaLabel={gt`Reset provider health check interval to default`}
                  onClick={() =>
                    updateSettings(
                      backgroundActivityOverrideSettings(
                        settings.backgroundActivity,
                        resolvedBackgroundActivity,
                        { providerHealthRefreshInterval: undefined },
                      ),
                    )
                  }
                />
              </span>
            ) : null
          }
          control={
            <div
              inert={!canWriteSettings}
              aria-disabled={!canWriteSettings || undefined}
              className={cn(
                "flex shrink-0 items-center gap-2",
                !canWriteSettings && "opacity-50 select-none",
              )}
            >
              <IntervalSecondsField
                labels={{
                  decrease: gt`Decrease provider health check interval`,
                  input: gt`Provider health check interval in seconds`,
                  increase: gt`Increase provider health check interval`,
                }}
                value={providerHealthRefreshIntervalSeconds}
                min={0}
                step={PROVIDER_HEALTH_INTERVAL_STEP_SECONDS}
                onCommit={(seconds, options) =>
                  updateSettings(
                    backgroundActivityOverrideSettings(
                      settings.backgroundActivity,
                      resolvedBackgroundActivity,
                      { providerHealthRefreshInterval: Duration.seconds(seconds) },
                    ),
                    options,
                  )
                }
              />
              <span className="text-xs text-muted-foreground">
                {gt`${plural(
                  { count: providerHealthRefreshIntervalSeconds },
                  { one: "second", other: "seconds" },
                )}`}
              </span>
            </div>
          }
        />
        <CompactIdleThreadsRow />
      </SettingsSection>

      {isAddInstanceDialogOpen && !readOnly ? (
        <AddProviderInstanceDialog
          open
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          onOpenChange={(open) => {
            setIsAddInstanceDialogOpen(open);
            if (!open && createdInstanceId.current) onOpenInstance(createdInstanceId.current);
          }}
          // Opened once the dialog closes.
          onCreated={(instanceId) => {
            createdInstanceId.current = instanceId;
          }}
        />
      ) : null}
    </>
  );
}

interface ProviderInstanceRowActions {
  readonly runProviderUpdate: (
    candidate: Pick<ServerProvider, "driver" | "instanceId">,
    targetVersion?: string,
  ) => Promise<void>;
  readonly updateInstance: (
    instanceId: ProviderInstanceId,
    previous: ProviderInstanceConfig,
    next: ProviderInstanceConfig,
  ) => Promise<ProviderInstanceSave>;
  readonly removeInstance: (row: ProviderInstanceRowModel) => Promise<void>;
  readonly writeProjectOverride: (
    instanceId: ProviderInstanceId,
    next: boolean | undefined,
  ) => void;
  readonly updateModelPreferences: (patch: ServerSettingsPatch) => Promise<boolean>;
}

const NO_MODELS: ReadonlyArray<string> = [];

/** Stable props let this boundary return cached cards even when settings rebuild parent row elements. */
function ProviderInstanceEntry({
  environmentId,
  instanceId,
  driver,
  explicitInstance,
  isDefault,
  readOnly,
  canWriteSettings,
  liveProvider,
  isUpdateDispatching,
  showProjectOverride,
  projectOverridden,
  projectOverrideMixed,
  projectOverrideEffectiveEnabled,
  projectOverrideDisabled,
  modelPreferences,
  favorites,
  actions,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly explicitInstance: ProviderInstanceConfig | undefined;
  readonly isDefault: boolean;
  readonly readOnly: boolean;
  readonly canWriteSettings: boolean;
  readonly liveProvider: ServerProvider | undefined;
  readonly isUpdateDispatching: boolean;
  readonly showProjectOverride: boolean;
  readonly projectOverridden: boolean;
  readonly projectOverrideMixed: boolean;
  readonly projectOverrideEffectiveEnabled: boolean;
  readonly projectOverrideDisabled: boolean;
  readonly modelPreferences:
    | { readonly hiddenModels: ReadonlyArray<string>; readonly modelOrder: ReadonlyArray<string> }
    | undefined;
  readonly favorites: UnifiedSettings["favorites"];
  readonly actions: ProviderInstanceRowActions;
}) {
  const allProjects = useProjects();
  const acpProjects =
    liveProvider?.driver === "acpRegistry"
      ? allProjects.filter((project) => project.environmentId === environmentId)
      : undefined;
  const [storedSaves, setSaves] = useState(() => trackProviderInstance(explicitInstance));
  const saves = observeProviderInstance(storedSaves, explicitInstance);
  if (saves !== storedSaves) setSaves(saves);
  const instance = (saves.reply ? saves.reply.instance : explicitInstance) ?? { driver };
  const driverOption = providerClients.get(driver);
  const hiddenModels = modelPreferences?.hiddenModels ?? NO_MODELS;
  const modelOrder = modelPreferences?.modelOrder ?? NO_MODELS;
  const favoriteModels = Arr.filterMap(favorites, (favorite) =>
    favorite.provider === instanceId ? Result.succeed(favorite.model) : Result.failVoid,
  );
  const projectOverride = showProjectOverride
    ? {
        overridden: projectOverridden,
        mixed: projectOverrideMixed,
        effectiveEnabled: projectOverrideEffectiveEnabled,
        disabled: projectOverrideDisabled,
        onChange: (next: boolean) => actions.writeProjectOverride(instanceId, next),
        onReset: () => actions.writeProjectOverride(instanceId, undefined),
      }
    : undefined;
  const readInstance = useStableCallback(() => instance);
  const lastSave = useRef<Promise<ProviderInstanceConfig | undefined> | null>(null);
  // One save at a time, each on top of the one before: a save replaces the whole instance.
  const onUpdate = async (next: ProviderInstanceConfig) => {
    const previousSave = lastSave.current;
    let saved = false;
    const save = (async () => {
      const latest = (await previousSave) ?? readInstance();
      setSaves(startProviderInstanceSave);
      const result = await actions.updateInstance(
        instanceId,
        latest,
        rebaseProviderInstance(instance, next, latest),
      );
      saved = result.saved;
      const reply = result.saved ? result.instance : undefined;
      setSaves((current) =>
        finishProviderInstanceSave(current, reply ? { instance: reply } : null),
      );
      return reply;
    })();
    lastSave.current = save;
    await save;
    if (lastSave.current === save) lastSave.current = null;
    return saved;
  };
  const onRunUpdate =
    readOnly || liveProvider === undefined
      ? undefined
      : (targetVersion: string | undefined) => {
          if (!isUpdateDispatching && !isProviderUpdateActive(liveProvider)) {
            void actions.runProviderUpdate(liveProvider, targetVersion);
          }
        };

  return (
    <ProviderInstanceDetail
      environmentId={environmentId}
      instanceId={instanceId}
      instance={instance}
      driverOption={driverOption}
      provider={liveProvider}
      readOnly={readOnly}
      canWriteSettings={canWriteSettings}
      projectOverride={projectOverride}
      acpProjects={acpProjects}
      hiddenModels={hiddenModels}
      favoriteModels={favoriteModels}
      modelOrder={modelOrder}
      isUpdateDispatching={isUpdateDispatching}
      onUpdate={onUpdate}
      onRemove={
        isDefault && explicitInstance === undefined
          ? undefined
          : {
              kind: isDefault ? "reset" : "remove",
              run: () =>
                void actions.removeInstance({ instanceId, driver, explicitInstance, isDefault }),
            }
      }
      onRunUpdate={onRunUpdate}
      onHiddenModelsChange={(next, affectedModels) => {
        const hidden = new Set(next);
        return actions.updateModelPreferences({
          setModelsHidden: affectedModels.map((model) => ({
            provider: instanceId,
            model,
            hidden: hidden.has(model),
          })),
        });
      }}
      onToggleFavorite={(model) => {
        void actions.updateModelPreferences({
          setModelFavorites: [
            { provider: instanceId, model, favorite: !favoriteModels.includes(model) },
          ],
        });
      }}
      onFavoriteModelsChange={(next) => {
        void actions.updateModelPreferences({
          setModelFavorites: modelListChanges(favoriteModels, next).map(({ model, selected }) => ({
            provider: instanceId,
            model,
            favorite: selected,
          })),
        });
      }}
      onModelOrderChange={(nextOrder) => {
        void actions.updateModelPreferences({
          setProviderModelOrder: { provider: instanceId, modelOrder: nextOrder },
        });
      }}
    />
  );
}
