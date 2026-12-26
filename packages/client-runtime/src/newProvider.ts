// Coder: the four workspace drivers use the web form, without account or registry setup.
import {
  defaultInstanceIdForDriver,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { type M, mSource, msg } from "gt-i18n";
import { providerClients } from "./providerClients.ts";
import { deriveAvailableInstanceId, deriveInstanceId } from "./providerInstanceIds.ts";
import {
  normalizeProviderAccentColor,
  resolveProviderInstanceDisplayName,
} from "./state/providerInstanceDisplay.ts";

interface NewProviderDraft {
  readonly driver: ProviderDriverKind;
  readonly label: string;
  readonly accentColor: string;
  /** Null while the ID follows the label. */
  readonly instanceIdOverride: string | null;
  readonly config: Record<string, unknown> | undefined;
}

export const takenProviderInstanceIds = (
  ...settings: ReadonlyArray<Pick<ServerSettings, "providerInstances">>
): ReadonlySet<string> =>
  new Set([
    "codex",
    "claudeAgent",
    ...settings.flatMap(({ providerInstances }) => Object.keys(providerInstances ?? {})),
  ]);

/** The ID the user typed, or one that follows the label and isn't taken. */
export function newProviderInstanceId(
  {
    driver,
    label,
    instanceIdOverride,
  }: Pick<NewProviderDraft, "driver" | "label" | "instanceIdOverride">,
  taken: ReadonlySet<string>,
): string {
  if (instanceIdOverride !== null) return instanceIdOverride;
  const fallback = driver;
  const provider = providerClients.get(driver)?.label;
  return deriveAvailableInstanceId(
    (candidate) =>
      candidate === provider ? fallback : deriveInstanceId(driver, candidate) || fallback,
    label,
    taken,
  );
}

const providerName = (driver: ProviderDriverKind) =>
  providerClients.get(driver)?.label ?? String(driver);

/** A free name to start from: the provider's own, or "Claude 2" when that account is taken. */
export function defaultNewProviderName(
  driver: ProviderDriverKind,
  taken: ReadonlySet<string>,
): string {
  const label = providerName(driver);
  const id = newProviderInstanceId({ driver, label, instanceIdOverride: null }, taken);
  return `${label}${id.slice(driver.length).replace("_", " ")}`;
}

const INSTANCE_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

export function newProviderInstanceIdProblem(
  id: string,
  taken: ReadonlySet<string>,
  resolve: M = mSource,
): string | null {
  if (id.length === 0) return resolve(msg("Enter an ID."));
  if (id.length > 64) return resolve(msg("Use 64 characters or fewer for the ID."));
  if (!INSTANCE_ID_PATTERN.test(id)) {
    return resolve(msg("Start the ID with a letter, then use only letters, digits, '-', or '_'."));
  }
  return taken.has(id)
    ? resolve(msg`Another provider already uses the ID ${{ id }}. Choose a different one.`)
    : null;
}

/**
 * The provider's own name is ignored for another account, which then goes by its ID. So the form
 * asks for one that the lists show as it is.
 */
export function newProviderNameProblem(
  { driver, label }: Pick<NewProviderDraft, "driver" | "label">,
  instanceId: ProviderInstanceId,
  resolve: M,
): string | null {
  const name = label.trim();
  if (instanceId === defaultInstanceIdForDriver(driver)) return null;
  if (name === "") return resolve(msg("Enter a name."));
  return resolveProviderInstanceDisplayName({ instanceId, driver, displayName: name }) === name
    ? null
    : resolve(
        msg`T3 Coder uses the name ${{ name }} for the provider itself. Choose another one for this account.`,
      );
}

export function newProviderInstance(draft: NewProviderDraft): ProviderInstanceConfig {
  const { driver } = draft;
  const label = draft.label.trim();
  const accentColor = normalizeProviderAccentColor(draft.accentColor);
  const config = driver === "codex" ? { ...draft.config, setupMode: "existing" } : draft.config;
  return {
    driver,
    enabled: true,
    ...(label.length > 0 ? { displayName: label } : {}),
    ...(accentColor ? { accentColor } : {}),
    ...(config !== undefined && Object.keys(config).length > 0 ? { config } : {}),
  };
}
