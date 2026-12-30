// Coder: only what the browser's theme editor and import use; upstream's mobile theme file and draft
// form are not carried.
import {
  createVividThemeColors,
  getStandardThemeColors,
  isThemeColor,
} from "@t3tools/shared/themeColors";
import {
  isReservedThemeId,
  renameTheme,
  themeIdFromName,
  withInstalledThemeId,
} from "@t3tools/shared/themeFile";
import type {
  ThemeAppearance,
  ThemeColorRole,
  ThemeColors,
  ThemeDefinition,
} from "@t3tools/shared/themePalettes";
import {
  humanizeThemeName,
  numberedThemeName,
  truncateThemeName,
} from "@t3tools/shared/vscodeThemeImport";
import { msg, type Msg } from "gt-i18n";

import { translatableError } from "./errors/translatable.ts";

/** Checked before a file is read: a large one would lock the app while it is parsed. */
export const MAX_THEME_FILE_BYTES = 256 * 1024;

export const THEME_EDITOR_SIMPLE_ROLES: ReadonlyArray<ThemeColorRole> = ["canvas", "accent"];

export type ThemeEditorColorFamily = Readonly<{
  id: string;
  label: string | Msg;
  role: ThemeColorRole;
  roles: ReadonlyArray<ThemeColorRole>;
}>;

export const THEME_EDITOR_ROLE_GROUPS: ReadonlyArray<{
  id: string;
  title: string;
  families: ReadonlyArray<ThemeEditorColorFamily>;
}> = [
  {
    id: "foundation",
    title: msg("Foundation"),
    families: [
      {
        id: "background",
        label: msg("Background"),
        role: "canvas",
        roles: ["canvas", "chrome", "toolbar"],
      },
      { id: "surface", label: msg("Surface"), role: "surface", roles: ["surface"] },
      {
        id: "raised-surface",
        label: msg("Raised surface"),
        role: "surfaceRaised",
        roles: ["surfaceRaised"],
      },
      {
        id: "overlay",
        label: msg("Overlay"),
        role: "surfaceOverlay",
        roles: ["surfaceOverlay"],
      },
      {
        id: "text",
        label: msg("Text"),
        role: "text",
        roles: ["text", "toolbarForeground", "toolbarControlForeground"],
      },
      {
        id: "muted-text",
        label: msg("Muted text"),
        role: "mutedForeground",
        roles: [
          "textMuted",
          "mutedForeground",
          "placeholder",
          "secondaryLabel",
          "iconMuted",
          "sidebarMutedForeground",
        ],
      },
      {
        id: "border",
        label: msg("Border"),
        role: "border",
        roles: ["border", "toolbarBorder", "sidebarBorder"],
      },
      {
        id: "input",
        label: msg({ context: "theme color for text fields" })`Input`,
        role: "input",
        roles: ["input"],
      },
    ],
  },
  {
    id: "brand-content",
    title: msg("Brand & content"),
    families: [
      {
        id: "subtle-surface",
        label: msg("Subtle surface"),
        role: "secondary",
        roles: ["secondary", "secondaryForeground", "muted", "toolbarControl"],
      },
      {
        id: "highlight-surface",
        label: msg("Highlight surface"),
        role: "accentSurface",
        roles: ["accentSurface", "accentSurfaceForeground", "toolbarControlHover"],
      },
      {
        id: "accent",
        label: msg("Accent"),
        role: "accent",
        roles: [
          "accent",
          "accentForeground",
          "focus",
          "update",
          "updateForeground",
          "updateSurface",
          "terminalCursor",
        ],
      },
      {
        id: "action",
        label: msg("Action"),
        role: "messageAction",
        roles: ["messageAction", "messageActionForeground", "messageActionHover"],
      },
      {
        id: "message-surface",
        label: msg("Message surface"),
        role: "messageSurface",
        roles: ["messageSurface", "messageForeground"],
      },
      {
        id: "code-surface",
        label: msg("Code surface"),
        role: "codeBackground",
        roles: ["codeBackground", "codeForeground"],
      },
    ],
  },
  {
    id: "search",
    title: msg("Search"),
    families: [
      {
        id: "search-matches",
        label: msg("Search matches"),
        role: "searchMatchBackground",
        roles: ["searchMatchBackground", "searchMatchForeground"],
      },
      {
        id: "current-match",
        label: msg("Current match"),
        role: "searchMatchActiveBackground",
        roles: ["searchMatchActiveBackground", "searchMatchActiveForeground"],
      },
    ],
  },
  {
    id: "context",
    title: msg("Context"),
    families: [
      {
        id: "sidebar-background",
        label: msg("Sidebar background"),
        role: "sidebar",
        roles: ["sidebar", "sidebarForeground"],
      },
      {
        id: "sidebar-controls",
        label: msg("Sidebar controls"),
        role: "sidebarControlSurface",
        roles: ["sidebarControlSurface"],
      },
      {
        id: "sidebar-selection",
        label: msg("Sidebar selection"),
        role: "sidebarRowSelected",
        roles: ["sidebarRowHover", "sidebarRowActive", "sidebarRowSelected"],
      },
      {
        id: "terminal-background",
        label: msg("Terminal background"),
        role: "terminalBackground",
        roles: [
          "terminalBackground",
          "terminalForeground",
          "terminalSelection",
          "terminalScrollbar",
          "terminalScrollbarHover",
        ],
      },
    ],
  },
  {
    id: "status",
    title: msg("Status"),
    families: [
      {
        id: "error",
        label: msg("Error"),
        role: "error",
        roles: ["error", "errorForeground", "errorSurface"],
      },
      {
        id: "warning",
        label: msg("Warning"),
        role: "warning",
        roles: ["warning", "warningForeground", "warningSurface"],
      },
    ],
  },
];

const THEME_EDITOR_COLOR_FAMILIES = THEME_EDITOR_ROLE_GROUPS.flatMap((group) => group.families);
export const THEME_EDITOR_COLOR_FAMILY_BY_ROLE = new Map(
  THEME_EDITOR_COLOR_FAMILIES.flatMap((family) =>
    family.roles.map((role) => [role, family] as const),
  ),
);

export function isThemeEditorColor(value: string): boolean {
  return isThemeColor(value.trim());
}

export function hasValidSimpleEditorColors(colors: ThemeColors): boolean {
  return isThemeEditorColor(colors.canvas) && isThemeEditorColor(colors.accent);
}

export function getManagedEditorColors(
  appearance: ThemeAppearance,
  colors: ThemeColors,
): ThemeColors {
  const defaults = getStandardThemeColors(appearance);
  return createVividThemeColors(
    appearance,
    isThemeEditorColor(colors.canvas) ? colors.canvas : defaults.canvas,
    isThemeEditorColor(colors.accent) ? colors.accent : defaults.accent,
  );
}

const comparableName = (name: string) => name.trim().normalize("NFC").toLowerCase();

/** A copy of a theme that is already installed, under a name and id no installed theme has. */
export function copyOfInstalledTheme(
  theme: ThemeDefinition,
  installed: ReadonlyArray<ThemeDefinition>,
  fileName: string | null = null,
): ThemeDefinition {
  // A copy's name can belong to a theme installed under the id that name used to derive.
  const isFree = (copy: ThemeDefinition) => {
    const { id } = withInstalledThemeId(copy, installed);
    const name = comparableName(copy.label);
    return !installed.some(
      (existing) => existing.id === id || comparableName(existing.label) === name,
    );
  };
  // renameTheme leaves the collection behind: updating a collection replaces every theme in it.
  const name =
    fileName === null
      ? ""
      : truncateThemeName(humanizeThemeName(fileName.replace(/\.[^.]+$/, ""))).trimEnd();
  if (
    name &&
    name.toLowerCase() !== theme.label.toLowerCase() &&
    !isReservedThemeId(themeIdFromName(name))
  ) {
    const candidate = renameTheme(theme, name);
    if (isFree(candidate)) return candidate;
  }
  for (let copy = 1; copy < 100; copy += 1) {
    const candidate = renameTheme(theme, numberedThemeName(theme.label, ` (${copy})`));
    if (isFree(candidate)) return candidate;
  }
  throw translatableError(msg`Too many copies of "${{ label: theme.label }}".`);
}
