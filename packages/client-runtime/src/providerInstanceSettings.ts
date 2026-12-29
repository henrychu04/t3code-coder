import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  type ProviderInstanceConfig,
  ProviderInstanceId,
  type ProviderInstanceMutation,
} from "@t3tools/contracts/providerInstance";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  DEFAULT_SERVER_SETTINGS,
  type ProjectSettingsOverrides,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { mSource, msg, type M } from "gt-i18n";

import {
  connectionErrorText,
  connectionStatusTitle,
  type EnvironmentConnectionPhase,
  type EnvironmentConnectionPresentation,
} from "./connection/index.ts";
import { thrownErrorMessage } from "./errors/index.ts";
import { providerClients } from "./providerClients.ts";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "./state/runtime.ts";
import { deriveProviderSettingsFields } from "./providerSettingsForm.ts";
import { normalizeProviderAccentColor } from "./state/providerInstanceDisplay.ts";

// Coder: a trim of upstream's module. Not carried: managed policy, provider sign-in and account
// setup, the ACP registry's managed binaries, session scopes, and local environment variables.
export type ProviderEnvironmentAccess =
  | { readonly kind: "editable" }
  | { readonly kind: "loading"; readonly reason: "config" | "permissions" }
  | { readonly kind: "read-only" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "error" };

export type ProviderOperateAccess = "granted" | "denied" | "pending";

/** Older servers save an instance without the fields their schema lacks (e.g. `usageAccess`). */
function providerInstanceFieldsDropped(
  sent: ProviderInstanceConfig,
  saved: ProviderInstanceConfig | undefined,
): boolean {
  if (saved === undefined) return false;
  return Object.entries(sent).some(
    ([key, value]) =>
      key !== "config" &&
      value !== undefined &&
      saved[key as keyof ProviderInstanceConfig] === undefined,
  );
}

/** Sends providerInstances even when empty; omission preserves the stored map for older clients. */
export function buildProviderInstanceOverridePatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectIds: readonly ProjectId[],
  instanceId: ProviderInstanceId,
  value: boolean | undefined,
): Record<ProjectId, ProjectSettingsOverrides | null> {
  const patch: Record<ProjectId, ProjectSettingsOverrides | null> = {};
  for (const projectId of projectIds) {
    const current = settings.projectSettingsOverrides[projectId];
    const instances = { ...current?.providerInstances };
    const instance = { ...instances[instanceId] };
    if (value === undefined) delete instance.enabled;
    else instance.enabled = value;
    if (Object.keys(instance).length > 0) instances[instanceId] = instance;
    else delete instances[instanceId];

    const { providerInstances: _omit, ...rest } = current ?? {};
    const nextEntry: ProjectSettingsOverrides = { ...rest, providerInstances: instances };
    patch[projectId] =
      Object.keys(rest).length === 0 && Object.keys(instances).length === 0 ? null : nextEntry;
  }
  return patch;
}

export function classifyProviderEnvironmentAccess(input: {
  readonly connectionPhase: EnvironmentConnectionPhase;
  readonly hasServerConfig: boolean;
  readonly operateAccess: ProviderOperateAccess;
}): ProviderEnvironmentAccess {
  if (input.connectionPhase === "error") {
    return { kind: "error" };
  }
  if (input.connectionPhase !== "connected") {
    return { kind: "unavailable" };
  }
  if (!input.hasServerConfig) {
    return { kind: "loading", reason: "config" };
  }
  if (input.operateAccess === "pending") {
    return { kind: "loading", reason: "permissions" };
  }
  if (input.operateAccess === "denied") {
    return { kind: "read-only" };
  }
  return { kind: "editable" };
}

export function providerEnvironmentUnavailableText(
  access: Exclude<ProviderEnvironmentAccess, { kind: "editable" | "read-only" }>,
  environment: { readonly label: string; readonly connection: EnvironmentConnectionPresentation },
  resolve: M = mSource,
): { readonly title: string; readonly description: string; readonly error: string | null } {
  if (access.kind === "loading") {
    return {
      title: resolve(msg("Loading provider settings")),
      description:
        access.reason === "permissions"
          ? resolve(msg("Checking what this session is allowed to change."))
          : resolve(msg`Waiting for ${{ environment: environment.label }}'s configuration.`),
      error: null,
    };
  }
  return {
    title:
      access.kind === "error"
        ? resolve(msg("Could not connect to this device"))
        : resolve(msg("Provider settings are unavailable")),
    description: connectionStatusTitle(environment.connection, resolve),
    error: connectionErrorText(environment.connection, resolve),
  };
}

export interface ProviderInstanceEnablement {
  /** What the switch shows: whether every checkout has it on, or the device's value. */
  readonly enabled: boolean;
  /** The project's checkouts disagree. */
  readonly mixed: boolean;
  readonly deviceEnabled: boolean;
  readonly projectScoped: boolean;
  /** At least one checkout has its own choice, so there is one to reset. */
  readonly overridden: boolean;
  /** Why the selected project cannot have its own choice here. Never fall back to the device's. */
  readonly projectDenial: "no-checkout" | "unsupported" | undefined;
}

/** Null `projectIds` is the device scope. */
export function resolveProviderInstanceEnablement(
  settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">,
  row: ProviderInstanceRow,
  projectIds: ReadonlyArray<ProjectId> | null,
  supportsProjectOverrides: boolean,
): ProviderInstanceEnablement {
  const deviceEnabled = resolveProviderInstanceEnabled(
    row.explicitInstance ?? { driver: row.driver },
  );
  const device = { enabled: deviceEnabled, mixed: false, deviceEnabled, overridden: false };
  if (projectIds === null) return { ...device, projectScoped: false, projectDenial: undefined };
  if (projectIds.length === 0 || !supportsProjectOverrides) {
    return {
      ...device,
      projectScoped: true,
      projectDenial: projectIds.length === 0 ? "no-checkout" : "unsupported",
    };
  }
  const values = projectIds.map((id) =>
    resolveProjectProviderInstanceEnabled(settings, id, row.instanceId),
  );
  const enabled = values.every(Boolean);
  return {
    enabled,
    mixed: !enabled && values.some(Boolean),
    deviceEnabled,
    projectScoped: true,
    overridden: projectIds.some(
      (id) =>
        settings.projectSettingsOverrides[id]?.providerInstances?.[row.instanceId]?.enabled !==
        undefined,
    ),
    projectDenial: undefined,
  };
}

const CURSOR_DRIVER = ProviderDriverKind.make("cursor");
const ALWAYS_LISTED_DRIVERS: ReadonlySet<string> = new Set(["codex", "claudeAgent"]);

export interface ProviderInstanceRow {
  readonly instanceId: ProviderInstanceId;
  /** Undefined for a default slot the user never configured. */
  readonly explicitInstance: ProviderInstanceConfig | undefined;
  readonly driver: ProviderDriverKind;
  /** A default slot resets instead of being deleted. */
  readonly isDefault: boolean;
}

/** Every instance Settings → Providers lists for an environment; `targetInstanceId` always shows. */
export function deriveProviderInstanceRows(
  settings: Pick<ServerSettings, "providerInstances">,
  serverProviders: ReadonlyArray<Pick<ServerProvider, "instanceId">>,
  targetInstanceId?: ProviderInstanceId,
): ReadonlyArray<ProviderInstanceRow> {
  const byDriver = new Map<ProviderDriverKind, ProviderInstanceRow[]>();
  for (const [id, instance] of Object.entries(settings.providerInstances ?? {})) {
    const list = byDriver.get(instance.driver) ?? [];
    list.push({
      instanceId: id as ProviderInstanceId,
      explicitInstance: instance,
      driver: instance.driver,
      isDefault: false,
    });
    byDriver.set(instance.driver, list);
  }

  const rows: ProviderInstanceRow[] = [];
  for (const definition of providerClients.definitions) {
    const driver = definition.driverKind;
    const defaultInstanceId = defaultInstanceIdForDriver(driver);
    if (
      driver === CURSOR_DRIVER &&
      !serverProviders.some((provider) => provider.instanceId === defaultInstanceId)
    ) {
      continue;
    }
    const explicitInstance = settings.providerInstances?.[defaultInstanceId];
    // An instance of another driver can own this id; it is listed under its own driver.
    const slotTakenByOtherDriver =
      explicitInstance !== undefined && explicitInstance.driver !== driver;
    const hasDefaultSlot =
      definition.hasDefaultInstance !== false || explicitInstance !== undefined;
    if (
      hasDefaultSlot &&
      !slotTakenByOtherDriver &&
      (ALWAYS_LISTED_DRIVERS.has(driver) ||
        explicitInstance !== undefined ||
        resolveProviderInstanceEnabled({ driver }) ||
        defaultInstanceId === targetInstanceId)
    ) {
      rows.push({ instanceId: defaultInstanceId, explicitInstance, driver, isDefault: true });
    }
    rows.push(
      ...(byDriver.get(driver) ?? []).filter((row) => row.instanceId !== defaultInstanceId),
    );
    byDriver.delete(driver);
  }
  // Drivers this build does not know keep their rows, so a fork's instances stay reachable.
  return [...rows, ...[...byDriver.values()].flat()];
}

export function providerInstanceName(instance: ProviderInstanceConfig): string {
  return (
    instance.displayName?.trim() ||
    providerClients.get(instance.driver)?.label ||
    String(instance.driver)
  );
}

export function readProviderConfigText(config: unknown, key: string): string | null {
  if (config === null || typeof config !== "object") return null;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** Older settings can also keep `enabled: false` inside `config`, which would still turn it off. */
export function withProviderEnabled(
  instance: ProviderInstanceConfig,
  enabled: boolean,
): ProviderInstanceConfig {
  const { config } = instance;
  const configOff =
    typeof config === "object" &&
    config !== null &&
    "enabled" in config &&
    config.enabled === false;
  return {
    ...instance,
    enabled,
    ...(enabled && configOff ? { config: { ...config, enabled: true } } : {}),
  };
}

export function withProviderDisplayName(
  instance: ProviderInstanceConfig,
  value: string,
): ProviderInstanceConfig {
  const { displayName: _omit, ...rest } = instance;
  const displayName = value.trim();
  return displayName.length > 0 ? { ...rest, displayName } : rest;
}

export function withProviderAccentColor(
  instance: ProviderInstanceConfig,
  value: string,
): ProviderInstanceConfig {
  const { accentColor: _omit, ...rest } = instance;
  const accentColor = normalizeProviderAccentColor(value);
  return accentColor ? { ...rest, accentColor } : rest;
}

export function withProviderConfig(
  instance: ProviderInstanceConfig,
  config: Record<string, unknown> | undefined,
): ProviderInstanceConfig {
  const { config: _omit, ...rest } = instance;
  return config !== undefined ? { ...rest, config } : rest;
}

/** The enabled, available provider that writes text such as titles: the chosen one, else the first. */
export function resolveTextGenerationProvider(
  instanceId: ProviderInstanceId,
  providers: ReadonlyArray<ServerProvider>,
): ServerProvider | undefined {
  const usable = providers.filter(
    (provider) =>
      provider.supportsTextGeneration !== false &&
      provider.enabled &&
      provider.availability !== "unavailable",
  );
  return usable.find((provider) => provider.instanceId === instanceId) ?? usable[0];
}

/**
 * The model a "use a separate model" switch starts from: the first of `candidates`, which come in
 * order of preference, that every target has, else the first the shown target has.
 */
export function chooseSeparateModel<Target>(input: {
  readonly candidates: readonly [ModelSelection, ...ModelSelection[]];
  readonly shownTarget: Target;
  readonly targetsLacking: (selection: ModelSelection) => readonly Target[];
}): ModelSelection {
  const { candidates, shownTarget, targetsLacking } = input;
  const usable = candidates.filter((selection) => selection.model !== "");
  return (
    usable.find((selection) => targetsLacking(selection).length === 0) ??
    usable.find((selection) => !targetsLacking(selection).includes(shownTarget)) ??
    candidates[0]
  );
}

type ProviderInstanceUpsert = Extract<ProviderInstanceMutation, { readonly operation: "upsert" }>;

/** The write that saves `next`. Turning off the text generation provider also resets that choice. */
export function planProviderInstanceUpdate(input: {
  readonly settings: Pick<ServerSettings, "textGenerationModelSelection">;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly instanceId: ProviderInstanceId;
  readonly previous: ProviderInstanceConfig;
  readonly next: ProviderInstanceConfig;
  readonly canWriteSettings: boolean;
}): {
  readonly patch: ServerSettingsPatch;
  readonly providerInstanceMutation: ProviderInstanceUpsert;
} {
  const { settings, providers, instanceId, previous, next } = input;
  const resetsTextGeneration =
    input.canWriteSettings &&
    next.enabled === false &&
    resolveProviderInstanceEnabled(previous) &&
    resolveTextGenerationProvider(settings.textGenerationModelSelection.instanceId, providers)
      ?.instanceId === instanceId;
  return {
    patch: resetsTextGeneration
      ? { textGenerationModelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection }
      : {},
    providerInstanceMutation: { operation: "upsert", instanceId, instance: next },
  };
}

export type ProviderInstanceSave =
  /** `instance` is the server's redacted copy, safe to keep until the config stream catches up. */
  | { readonly saved: true; readonly instance: ProviderInstanceConfig | undefined }
  /** `error` is null when the save was interrupted, which needs no message. */
  | { readonly saved: false; readonly error: string | null };

export function settleProviderInstanceSave(
  result: AtomCommandResult<Pick<ServerSettings, "providerInstances">, unknown>,
  sent: ProviderInstanceUpsert,
  resolve: M = mSource,
): ProviderInstanceSave {
  if (result._tag === "Failure") {
    return { saved: false, error: providerInstanceFailureText(result, resolve) };
  }
  const instance = result.value.providerInstances?.[sent.instanceId];
  return providerInstanceFieldsDropped(sent.instance, instance)
    ? {
        saved: false,
        error: resolve(
          msg("This environment does not support this setting. Update T3 Coder on it."),
        ),
      }
    : { saved: true, instance };
}

export function providerInstanceFailureText(
  result: Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>,
  resolve: M = mSource,
): string | null {
  if (isAtomCommandInterrupted(result)) return null;
  const error = squashAtomCommandFailure(result);
  return error instanceof Error
    ? (thrownErrorMessage(error, resolve) ?? error.message)
    : resolve(msg("The settings update failed."));
}

/** What confirming a delete, or a default instance's reset, asks. */
export function providerInstanceRemovalPrompt(
  { explicitInstance, driver, isDefault }: ProviderInstanceRow,
  resolve: M = mSource,
): { readonly question: string; readonly consequence: string } {
  const instance = explicitInstance ?? { driver };
  const provider = providerInstanceName(instance);
  const removed = msg("Its saved settings, including any custom command, will be removed.");
  if (!isDefault) {
    return {
      question: resolve(msg`Remove the ${{ provider }} provider?`),
      consequence: resolve(removed),
    };
  }
  const turnsOff =
    resolveProviderInstanceEnabled(instance) && !resolveProviderInstanceEnabled({ driver });
  return {
    question: resolve(msg`Reset the ${{ provider }} provider to its defaults?`),
    consequence: resolve(
      turnsOff
        ? msg(
            "Its saved settings, including any custom command, will be removed. It will also be turned off.",
          )
        : removed,
    ),
  };
}

/**
 * Why a provider's program didn't start, said next to the field that sets it. Null when that field
 * can't be the reason, where the environment's own message has to do.
 */
export function missingProviderProgram(
  provider: ServerProvider | undefined,
  config: unknown,
  resolve: M = mSource,
) {
  if (provider === undefined || provider.installed) return null;
  const definition = providerClients.get(provider.driver);
  if (definition === undefined) return null;
  const usual = deriveProviderSettingsFields(definition, config ?? {}, resolve).find(
    ({ key }) => key === "binaryPath",
  )?.placeholder;
  if (usual === undefined) return null;
  const configured = readProviderConfigText(config, "binaryPath") ?? usual;
  const isUsual = configured === usual;
  const command = `\`${configured}\``;
  const usualCommand = `\`${usual}\``;
  return {
    title: resolve(msg`Can't start ${{ command }}`),
    detail: isUsual
      ? resolve(msg`Install ${{ provider: definition.label }}, or enter the full path to it.`)
      : resolve(msg`Change the command, or clear it to use ${{ command: usualCommand }}.`),
    installCommand: isUsual ? definition.installCommand : undefined,
  };
}
