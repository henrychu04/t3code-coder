import {
  readInstanceCustomModels,
  withCustomModels,
} from "@t3tools/client-runtime/custom-model-editor";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  withProviderAccentColor,
  withProviderConfig,
  withProviderDisplayName,
  missingProviderProgram,
} from "@t3tools/client-runtime/provider-instance-settings";
import { providerModelsForDisplay } from "@t3tools/client-runtime/provider-models";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  isProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderClientDefinition } from "@t3tools/provider-core/client";
import type { CustomModelDefinition } from "@t3tools/shared/model";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowUpCircleIcon,
  CopyIcon,
  InfoIcon,
  MoreVertical,
} from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { normalizeProviderAccentColor } from "../../providerInstances";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { AcpSessionManagementSection } from "./AcpSessionManagementSection";
import {
  type CustomModelSave,
  customModelsKey,
  pendingCustomModelSaves,
  settleCustomModelSave,
} from "./customModelSaves.logic";
import { InlineCodeText } from "./InlineCodeText";
import { ProviderAccentColorPicker } from "./ProviderAccentColorPicker";
import {
  type ProjectOverrideControl,
  ProviderEnableControl,
  providerInstanceView,
  ProviderTitleIcon,
  ProviderUpdateButton,
} from "./ProviderInstanceParts";
import { ProviderModelsSection } from "./ProviderModelsSection";
import { ProviderSettingsForm } from "./ProviderSettingsForm";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { SaveMark, useSaveFeedback } from "./SaveFeedback";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const NO_PROJECTS: ReadonlyArray<{
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}> = [];

/** A command to run by hand, with its copy button. */
function ManualCommand({
  command,
  name,
  installs = false,
}: {
  readonly command: string;
  readonly name: string;
  readonly installs?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { copyToClipboard } = useCopyToClipboard<void>({
    onCopy: () => {
      toastManager.add({
        type: "success",
        title: installs
          ? gt`${{ provider: name }} install command copied`
          : gt`${{ provider: name }} update command copied`,
        description: installs
          ? gt`Run it in a terminal, then refresh.`
          : gt`Run it in a terminal when you are ready to update.`,
      });
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: installs
            ? gt`Could not copy ${{ provider: name }} install command`
            : gt`Could not copy ${{ provider: name }} update command`,
          description: thrownErrorMessage(error, m) ?? error.message,
        }),
      );
    },
  });
  return (
    <div className="flex w-fit max-w-full min-w-0 items-center gap-1 rounded-md border border-border/70 bg-background/60 py-0.5 pr-0.5 pl-2">
      <code dir="ltr" className="min-w-0 truncate font-mono text-xs text-foreground">
        {command}
      </code>
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            onClick={() => copyToClipboard(command)}
            aria-label={installs ? gt`Copy install command` : gt`Copy update command`}
          >
            <CopyIcon />
          </Button>
        }
        label={gt`Copy command`}
      />
    </div>
  );
}

/**
 * Every custom model save writes the whole list, so the next edit starts from the last list sent
 * until the config stream echoes it, which can land before or after the save's reply.
 */
function useCustomModelSaves(
  stored: ReadonlyArray<CustomModelDefinition>,
  save: (next: ReadonlyArray<CustomModelDefinition>) => Promise<boolean>,
) {
  const [saves, setSaves] = useState<ReadonlyArray<CustomModelSave>>([]);
  const storedKey = customModelsKey(stored);
  const [previousStoredKey, setPreviousStoredKey] = useState(storedKey);
  if (previousStoredKey !== storedKey) {
    setPreviousStoredKey(storedKey);
    // Unchanged contents can match a queued restore, so only a stream change can be an echo.
    setSaves((list) => pendingCustomModelSaves(list, storedKey));
  }
  const current = saves.at(-1)?.models ?? stored;
  const update = useStableCallback(async (next: ReadonlyArray<CustomModelDefinition>) => {
    const sent: CustomModelSave = { models: next, key: customModelsKey(next) };
    setSaves((list) => [...list, sent]);
    const saved = await save(next);
    setSaves((list) => settleCustomModelSave(list, sent, saved));
    return saved;
  });
  return [current, update] as const;
}

/**
 * Everything about one provider: how it is doing, how it starts, and its models.
 * Coder: the workspace holds every sign-in, key, environment variable, and runtime, so there are no
 * account or key rows, variable editor, secret sources, managed runtime, usage switch, or policy.
 */
export function ProviderInstanceDetail({
  environmentId,
  instanceId,
  instance,
  driverOption,
  provider,
  readOnly,
  canWriteSettings,
  projectOverride,
  acpProjects = NO_PROJECTS,
  hiddenModels,
  favoriteModels,
  modelOrder,
  isUpdateDispatching,
  onUpdate,
  onRemove,
  onRunUpdate,
  onHiddenModelsChange,
  onFavoriteModelsChange,
  onToggleFavorite,
  onModelOrderChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
  /** Undefined for a driver this build does not know: its configuration is only preserved. */
  readonly driverOption: ProviderClientDefinition | undefined;
  readonly provider: ServerProvider | undefined;
  readonly readOnly: boolean;
  readonly canWriteSettings: boolean;
  readonly projectOverride: ProjectOverrideControl | undefined;
  readonly acpProjects?: typeof NO_PROJECTS | undefined;
  readonly hiddenModels: ReadonlyArray<string>;
  readonly favoriteModels: ReadonlyArray<string>;
  readonly modelOrder: ReadonlyArray<string>;
  /** This client asked for an update whose answer is still out. */
  readonly isUpdateDispatching: boolean;
  readonly onUpdate: (next: ProviderInstanceConfig) => Promise<boolean>;
  /** Undefined when there is nothing to remove: a built-in provider with no saved settings. */
  readonly onRemove: { readonly kind: "remove" | "reset"; readonly run: () => void } | undefined;
  /** Undefined where this session can't change the provider. */
  readonly onRunUpdate: ((targetVersion: string | undefined) => void) | undefined;
  readonly onHiddenModelsChange: (
    next: ReadonlyArray<string>,
    affectedModels: ReadonlyArray<string>,
  ) => Promise<boolean>;
  readonly onFavoriteModelsChange: (next: ReadonlyArray<string>) => void;
  readonly onToggleFavorite: (model: string) => void;
  readonly onModelOrderChange: (next: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { name, enabled, tone, summary, versionLabel, version, ...view } = providerInstanceView(
    { instance, provider, projectOverride, isUpdateDispatching },
    m,
  );
  const { advisory, isReinstall, isUpdating, progress, problem, restartNotice, run } = version;
  const canRunUpdate = run !== null && onRunUpdate !== undefined;
  const strongAdvisory = view.hasCompatibilityWarning || isReinstall;
  const showsProblem = (tone === "warning" || tone === "danger") && !isReinstall && !progress;
  const missing = showsProblem ? missingProviderProgram(provider, instance.config, m) : null;
  const problemDetail = missing?.detail ?? summary.detail;
  const email = provider?.auth.email?.trim();

  const [customModels, updateCustomModels] = useCustomModelSaves(
    readInstanceCustomModels(instance),
    (next) => onUpdate(withCustomModels(instance, next)),
  );
  const nameSave = useSaveFeedback();
  const inertWhenReadOnly = {
    inert: readOnly,
    "aria-disabled": readOnly || undefined,
    className: readOnly ? "opacity-50 select-none" : undefined,
  };

  return (
    <>
      <header className="flex items-center gap-3 px-3 sm:px-4">
        <ProviderTitleIcon instance={instance} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h2 dir="auto" className="truncate text-base font-semibold text-foreground">
              {name}
            </h2>
            {driverOption?.badgeLabel ? (
              <Badge variant="warning" size="sm" className="shrink-0">
                {driverOption.badgeLabel}
              </Badge>
            ) : null}
          </div>
          <div aria-live="polite" className="text-xs text-muted-foreground">
            <span>{progress ?? summary.headline}</span>
            {email && enabled && provider?.auth.status === "authenticated" ? (
              <>
                <span aria-hidden> · </span>
                <RedactedSensitiveText
                  value={email}
                  ariaLabel={gt`Toggle account email visibility`}
                  revealTooltip={gt`Click to reveal email`}
                  hideTooltip={gt`Click to hide email`}
                  className="inline-block max-w-full truncate align-bottom"
                />
              </>
            ) : null}
            {versionLabel ? (
              <>
                <span aria-hidden> · </span>
                <span className="tabular-nums">{versionLabel}</span>
              </>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {!readOnly && onRemove ? (
            <Menu>
              <SharedTooltipTrigger
                render={
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant="ghost-muted"
                        aria-label={gt`More actions for ${{ name }}`}
                      />
                    }
                  />
                }
                label={gt`More actions`}
              >
                <MoreVertical />
              </SharedTooltipTrigger>
              <MenuPopup align="end">
                <MenuItem variant="destructive" onClick={onRemove.run}>
                  {onRemove.kind === "remove" ? <T>Remove provider</T> : <T>Reset to defaults</T>}
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
          <ProviderEnableControl
            instance={instance}
            projectOverride={projectOverride}
            readOnly={readOnly}
            onUpdate={onUpdate}
          />
        </div>
      </header>

      <div className="space-y-3 px-3 empty:hidden sm:px-4">
        {projectOverride ? (
          <p className="text-xs text-muted-foreground">
            <T>
              The switch applies to this project. Everything below applies to the whole environment.
            </T>
          </p>
        ) : null}

        {showsProblem ? (
          <Alert variant={tone === "danger" ? "error" : "warning"} controlAlignment="first-line">
            <AlertTriangleIcon />
            <AlertTitle>
              <span className="text-foreground [overflow-wrap:anywhere]">
                <InlineCodeText>{missing?.title ?? summary.headline}</InlineCodeText>
              </span>
            </AlertTitle>
            {problemDetail ? (
              <AlertDescription>
                <p className="text-muted-foreground [overflow-wrap:anywhere]">
                  <InlineCodeText>{problemDetail}</InlineCodeText>
                </p>
                {missing?.installCommand ? (
                  <ManualCommand command={missing.installCommand} name={name} installs />
                ) : null}
              </AlertDescription>
            ) : null}
            {missing && !readOnly ? (
              <AlertAction>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    document.getElementById(`provider-instance-${instanceId}-binaryPath`)?.focus()
                  }
                >
                  <T>Edit command</T>
                </Button>
              </AlertAction>
            ) : null}
          </Alert>
        ) : null}

        {advisory ? (
          <Alert variant={strongAdvisory ? "warning" : "info"} role="status">
            {strongAdvisory ? <AlertTriangleIcon /> : <ArrowUpCircleIcon />}
            <AlertTitle>{advisory.title}</AlertTitle>
            <AlertDescription>
              {advisory.detail ? (
                <p className="[overflow-wrap:anywhere]">
                  <InlineCodeText>{advisory.detail}</InlineCodeText>
                </p>
              ) : null}
              {isReinstall && summary.detail ? (
                <p className="text-xs [overflow-wrap:anywhere]">
                  <InlineCodeText>{summary.detail}</InlineCodeText>
                </p>
              ) : null}
              {problem ? (
                <p className="text-warning [overflow-wrap:anywhere]">
                  <InlineCodeText>{problem}</InlineCodeText>
                </p>
              ) : null}
              {/* Shown where T3 Code can't run it, or its own try did not work. */}
              {advisory.updateCommand && (!canRunUpdate || problem) ? (
                <ManualCommand command={advisory.updateCommand} name={name} />
              ) : null}
            </AlertDescription>
            {canRunUpdate ? (
              <AlertAction>
                <ProviderUpdateButton
                  label={run.label}
                  isUpdating={isUpdating}
                  onRun={() => onRunUpdate(run.targetVersion)}
                />
              </AlertAction>
            ) : null}
          </Alert>
        ) : null}

        {restartNotice ? (
          <Alert variant="info" role="status">
            <InfoIcon />
            <AlertDescription>
              <p className="[overflow-wrap:anywhere]">
                <InlineCodeText>{restartNotice}</InlineCodeText>
              </p>
            </AlertDescription>
          </Alert>
        ) : null}
      </div>

      <SettingsSection
        title={gt`Account`}
        hideTitle
        className="has-[>[data-slot=settings-group]:empty]:hidden"
      >
        {driverOption ? (
          <div {...inertWhenReadOnly} className={cn("empty:hidden", inertWhenReadOnly.className)}>
            <ProviderSettingsForm
              definition={driverOption}
              part="signIn"
              value={instance.config}
              idPrefix={`provider-instance-${instanceId}`}
              onChange={(config) => onUpdate(withProviderConfig(instance, config))}
            />
          </div>
        ) : null}
      </SettingsSection>

      <SettingsSection title={gt`Launch settings`} {...inertWhenReadOnly}>
        {driverOption ? (
          <ProviderSettingsForm
            definition={driverOption}
            part="launch"
            value={instance.config}
            idPrefix={`provider-instance-${instanceId}`}
            onChange={(config) => onUpdate(withProviderConfig(instance, config))}
          />
        ) : (
          <SettingsRow
            title={gt`Not supported`}
            description={
              <T>
                This provider uses{" "}
                <code className="text-foreground">
                  <Var>{String(instance.driver)}</Var>
                </code>
                , which this version of T3 Coder doesn't include. Its settings are kept.
              </T>
            }
          />
        )}
      </SettingsSection>

      <SettingsSection title={gt`Appearance`}>
        <SettingsRow
          title={
            <>
              <T>Display name</T>
              <SaveMark status={nameSave.status} />
            </>
          }
          description={gt`Shown in the model picker and in threads.`}
          control={
            <div
              {...inertWhenReadOnly}
              className={cn(
                "flex w-full min-w-0 items-center justify-end gap-2 @min-[32rem]/settings-row:w-auto",
                inertWhenReadOnly.className,
              )}
            >
              <ProviderAccentColorPicker
                layout="inline"
                displayName={name}
                value={normalizeProviderAccentColor(instance.accentColor)}
                onCommit={(value) =>
                  nameSave.track(onUpdate(withProviderAccentColor(instance, value)))
                }
              />
              <DraftInput
                id={`provider-instance-${instanceId}-display-name`}
                aria-label={gt`Display name`}
                size="sm"
                className="min-w-0 flex-1 @min-[32rem]/settings-row:w-56"
                value={instance.displayName ?? ""}
                onCommit={(value) =>
                  nameSave.track(onUpdate(withProviderDisplayName(instance, value)))
                }
                placeholder={driverOption?.label ?? gt`Provider name`}
                spellCheck={false}
              />
            </div>
          }
        />
      </SettingsSection>

      {provider?.driver === "acpRegistry" ? (
        <AcpSessionManagementSection
          environmentId={environmentId}
          instanceId={instanceId}
          provider={provider}
          projects={acpProjects}
          readOnly={readOnly}
        />
      ) : null}

      {driverOption !== undefined ? (
        <ProviderModelsSection
          canManageCustomModels={!readOnly}
          canWritePreferences={canWriteSettings}
          instanceId={instanceId}
          driverKind={isProviderDriverKind(instance.driver) ? instance.driver : null}
          models={providerModelsForDisplay(provider?.models, customModels)}
          customModels={customModels}
          hiddenModels={hiddenModels}
          favoriteModels={favoriteModels}
          modelOrder={modelOrder}
          onChange={updateCustomModels}
          onHiddenModelsChange={onHiddenModelsChange}
          onFavoriteModelsChange={onFavoriteModelsChange}
          onToggleFavorite={onToggleFavorite}
          onModelOrderChange={onModelOrderChange}
        />
      ) : null}
    </>
  );
}
