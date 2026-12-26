import type { ProviderRuntimeModeLimitReason } from "@t3tools/contracts/server";
import type { ClaudeSettings } from "@t3tools/contracts/settings";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";

import {
  claudeSettingsPaths,
  readClaudeLaunchArgSettings,
} from "../../provider/Drivers/ClaudeSkills.ts";

export interface ClaudeBypassAvailability {
  readonly bypassDisabled: boolean;
  readonly autoDisabled: boolean;
  /** The settings that turn auto mode off; the broadest one when several do. */
  readonly autoDisabledBy?: ProviderRuntimeModeLimitReason;
}

export const ClaudeBypassSettings = Schema.StructWithRest(
  Schema.Struct({
    disableAutoMode: Schema.optionalKey(Schema.Literals(["disable", false])),
    permissions: Schema.optionalKey(
      Schema.StructWithRest(
        Schema.Struct({
          disableBypassPermissionsMode: Schema.optionalKey(Schema.Literals(["disable", false])),
          disableAutoMode: Schema.optionalKey(Schema.Literals(["disable", false])),
        }),
        [Schema.Record(Schema.String, Schema.Unknown)],
      ),
    ),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
const decodeClaudeBypassSettings = Schema.decodeUnknownEffect(
  fromLenientJson(ClaudeBypassSettings),
);
const decodeClaudeLaunchArgBypassSettings = Schema.decodeUnknownEffect(ClaudeBypassSettings);

export function claudeSdkBypassSettings(settings: typeof ClaudeBypassSettings.Type) {
  const { disableAutoMode, permissions, ...rest } = settings;
  const {
    disableBypassPermissionsMode,
    disableAutoMode: nestedAutoMode,
    ...permissionRest
  } = permissions ?? {};
  return {
    ...rest,
    ...(disableAutoMode === "disable" ? { disableAutoMode } : {}),
    ...(permissions
      ? {
          permissions: {
            ...permissionRest,
            ...(disableBypassPermissionsMode === "disable" ? { disableBypassPermissionsMode } : {}),
            ...(nestedAutoMode === "disable" ? { disableAutoMode: nestedAutoMode } : {}),
          },
        }
      : {}),
  };
}

function claudeBypassAvailability(
  settings: typeof ClaudeBypassSettings.Type,
): ClaudeBypassAvailability {
  return {
    bypassDisabled: settings.permissions?.disableBypassPermissionsMode === "disable",
    autoDisabled:
      settings.disableAutoMode === "disable" || settings.permissions?.disableAutoMode === "disable",
  };
}

const CLAUDE_AUTO_DISABLED_BY_ORDER = [
  "managed-settings",
  "user-settings",
  "project-settings",
] as const satisfies ReadonlyArray<ProviderRuntimeModeLimitReason>;

/**
 * Which of Claude's permission modes its settings turn off for `cwd`, read from the settings
 * files without starting Claude. A setting cannot say what Claude decides at start-up, so a mode
 * reported available here can still be refused.
 */
export const resolveClaudeModeAvailability = Effect.fn("ClaudeAdapter.resolveModeAvailability")(
  function* (input: {
    readonly settings: ClaudeSettings;
    readonly homePath: string;
    // Coder: no `customHome`; the home's settings file is read directly whether or not it is custom.
    readonly cwd: string | null;
    readonly fileSystem: FileSystem.FileSystem;
    readonly path: Path.Path;
    /** Coder: the provider's environment, which locates managed settings; the host's by default. */
    readonly environment?: NodeJS.ProcessEnv | undefined;
  }) {
    const { fileSystem, path, homePath, cwd } = input;
    const readBypassSettings = (filePath: string) =>
      fileSystem.readFileString(filePath).pipe(
        Effect.flatMap(decodeClaudeBypassSettings),
        Effect.catchReason("PlatformError", "NotFound", () =>
          Effect.succeed({} as typeof ClaudeBypassSettings.Type),
        ),
      );
    // Coder: the Agent SDK is type-only, so the settings cascade is read from its files (the
    // cached remote settings, user, project, local, and managed) instead of the SDK's
    // `resolveSettings`; a mode any source disables is disabled.
    const platform = yield* HostProcess.Platform;
    const environment = input.environment ?? (yield* HostProcess.Environment);
    const remote = yield* readBypassSettings(path.join(homePath, "remote-settings.json"));
    const userPath = path.join(homePath, "settings.json");
    const projectPaths =
      cwd === null
        ? []
        : [
            path.join(cwd, ".claude", "settings.json"),
            path.join(cwd, ".claude", "settings.local.json"),
          ];
    const files = yield* Effect.forEach(
      claudeSettingsPaths(path, homePath, cwd ?? undefined, platform, environment),
      (filePath) =>
        readBypassSettings(filePath).pipe(
          Effect.map((settings) => ({
            source:
              filePath === userPath
                ? ("user" as const)
                : projectPaths.includes(filePath)
                  ? ("project" as const)
                  : ("managed" as const),
            settings,
          })),
        ),
      { concurrency: "unbounded" },
    );
    const launchArgSettings = yield* readClaudeLaunchArgSettings({
      settings: input.settings,
      cwd,
      fileSystem,
      path,
    });
    const launch = yield* decodeClaudeLaunchArgBypassSettings(launchArgSettings ?? {});
    const sources = [...files.map((file) => file.settings), remote, launch].map(
      claudeBypassAvailability,
    );
    const autoDisabledBy = new Set<ProviderRuntimeModeLimitReason>();
    if (claudeBypassAvailability(remote).autoDisabled) autoDisabledBy.add("managed-settings");
    // T3's own launch arguments are the person's, like user settings.
    if (claudeBypassAvailability(launch).autoDisabled) autoDisabledBy.add("user-settings");
    for (const { source, settings } of files) {
      if (!claudeBypassAvailability(settings).autoDisabled) continue;
      autoDisabledBy.add(
        source === "managed"
          ? "managed-settings"
          : source === "user"
            ? "user-settings"
            : "project-settings",
      );
    }
    const autoDisabled = sources.some((source) => source.autoDisabled);
    return {
      bypassDisabled: sources.some((source) => source.bypassDisabled),
      autoDisabled,
      ...(autoDisabled
        ? {
            autoDisabledBy:
              CLAUDE_AUTO_DISABLED_BY_ORDER.find((reason) => autoDisabledBy.has(reason)) ??
              ("settings" as const),
          }
        : {}),
    } satisfies ClaudeBypassAvailability;
  },
);
