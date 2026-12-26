import {
  McpServerName,
  type AgentMcpServer,
  type McpServerConfig,
  type McpServerTransport,
  type McpServerVariable,
} from "@t3tools/contracts/agentTools";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { isWebUrl } from "@t3tools/shared/url";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import { type ArgumentRow, commandArgumentsEqual, newArgumentRow } from "./argumentRows.ts";
import type { AtomCommandResult } from "./state/runtime.ts";
import {
  projectMcpServerConfigs,
  saveMcpServerPatch,
  type McpServerCommands,
} from "./toolsSettings.ts";

/** What the form was opened for: a new server, a saved one, or one from an agent's own config. */
export type McpServerFormMode =
  | { readonly kind: "add" }
  | {
      readonly kind: "edit";
      readonly name: string;
      readonly config: McpServerConfig;
      /** Set for one project's own server; the environment's otherwise. */
      readonly projectId?: ProjectId | undefined;
    }
  | { readonly kind: "import"; readonly name: string; readonly server: AgentMcpServer };

/** An environment variable or header being edited. */
export interface McpVariableDraft {
  readonly id: number;
  readonly name: string;
  readonly value: string;
  readonly sensitive: boolean;
  /** The name the environment saved its secret value under; the value isn't sent to clients. */
  readonly savedAs?: string;
}

export interface McpServerDraft {
  readonly name: string;
  readonly kind: "stdio" | "http";
  readonly command: string;
  readonly args: ReadonlyArray<ArgumentRow>;
  /** The saved arguments, kept exactly while the rows above say the same. */
  readonly savedArgs?: ReadonlyArray<string>;
  readonly url: string;
  readonly variables: ReadonlyArray<McpVariableDraft>;
  // Coder: no `oauth` draft; #46510's registered OAuth clients are not carried.
}

let nextVariableId = 0;
export const newVariableDraft = (): McpVariableDraft => ({
  id: nextVariableId++,
  name: "",
  value: "",
  sensitive: true,
});

/** The saved servers the form's belongs with: a project's own, or the environment's. */
export const siblingServers = (settings: ServerSettings | null, mode: McpServerFormMode) =>
  mode.kind === "edit" && mode.projectId !== undefined
    ? projectMcpServerConfigs(settings, mode.projectId)
    : (settings?.mcpServers ?? {});

export const EVERY_AGENT_NOTE = msg(
  "Claude Code, Codex, and GitHub Copilot in this workspace get it, and Kilo Code too if it runs a command.",
);
export const PROJECT_AGENTS_NOTE = msg("Only agents working in this project get it.");

export function initialDraft(mode: McpServerFormMode): McpServerDraft {
  switch (mode.kind) {
    case "add":
      return draftOf("");
    case "edit":
      return draftOf(mode.name, mode.config.transport);
    case "import":
      return draftOf(mode.name, mode.server.transport);
  }
}

/** The names a draft can't take: every server's on the environment, except the one being edited. */
export function takenServerNames(
  mode: McpServerFormMode,
  names: Iterable<string>,
): ReadonlySet<string> {
  return new Set([...names].filter((name) => mode.kind !== "edit" || name !== mode.name));
}

export function draftOf(name: string, transport?: McpServerTransport): McpServerDraft {
  const variables = (
    transport === undefined ? [] : transport.type === "stdio" ? transport.env : transport.headers
  ).map((variable) => ({
    id: nextVariableId++,
    name: variable.name,
    value: variable.value,
    sensitive: variable.sensitive,
    ...(variable.valueRedacted === true ? { savedAs: variable.name } : {}),
  }));
  return {
    name,
    kind: transport?.type ?? "stdio",
    command: transport?.type === "stdio" ? transport.command : "",
    args: transport?.type === "stdio" ? transport.args.map((arg) => newArgumentRow(arg)) : [],
    ...(transport?.type === "stdio" ? { savedArgs: transport.args } : {}),
    url: transport?.type === "http" ? transport.url : "",
    variables,
  };
}

/** A saved secret the user hasn't replaced: the server keeps it when it comes back empty. */
export const keepsSavedValue = (variable: McpVariableDraft) =>
  variable.savedAs !== undefined && variable.value.length === 0;

export type McpServerDraftProblem =
  | { readonly field: "name"; readonly reason: "invalid" | "taken" }
  | { readonly field: "command" | "url"; readonly reason: "missing" | "invalid" }
  | {
      readonly field: "variable";
      readonly id: number;
      readonly reason: "name" | "duplicate" | "value";
    };

export function draftProblemCopy(problem: McpServerDraftProblem): string {
  switch (problem.field) {
    case "name":
      return problem.reason === "taken"
        ? msg("T3 Coder already has a server with this name.")
        : msg("Use lowercase letters, digits, - and _, starting with a letter.");
    case "command":
      return msg("Enter the command that starts the server.");
    case "url":
      return problem.reason === "missing"
        ? msg("Enter the server's URL.")
        : msg("Enter an http:// or https:// URL.");
    case "variable":
      return problem.reason === "name"
        ? msg("Give it a name without spaces.")
        : problem.reason === "duplicate"
          ? msg("This name is already used above.")
          : msg("Enter a value, or remove it.");
  }
}

const isServerName = Schema.is(McpServerName);
const VARIABLE_NAME = /^[^\s=:]+$/;
// The server expands `${NAME}`, `${NAME:-default}` and `${env:NAME}` when a session starts.
const ENVIRONMENT_REFERENCE = /\$\{(?:env:)?[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\}/g;

/** Whether `url` is an http(s) URL once expanded. A leading reference can supply the scheme. */
function isHttpUrl(url: string) {
  if (url.search(ENVIRONMENT_REFERENCE) === 0) return true;
  // A port needs digits, but a numeric last host label (`mcp.0`) is parsed as a bad IPv4.
  const filled = url.replace(ENVIRONMENT_REFERENCE, (_, offset: number) =>
    /:\d*$/.test(url.slice(0, offset)) ? "0" : "x",
  );
  return isWebUrl(filled);
}

/** The first thing stopping a save, if any. `taken` holds the other servers' names. */
export function draftProblem(
  draft: McpServerDraft,
  taken: ReadonlySet<string>,
): McpServerDraftProblem | undefined {
  const name = draft.name.trim();
  if (!isServerName(name)) return { field: "name", reason: "invalid" };
  if (taken.has(name)) return { field: "name", reason: "taken" };
  if (draft.kind === "stdio" && draft.command.trim().length === 0) {
    return { field: "command", reason: "missing" };
  }
  if (draft.kind === "http") {
    const url = draft.url.trim();
    if (url.length === 0) return { field: "url", reason: "missing" };
    if (!isHttpUrl(url)) return { field: "url", reason: "invalid" };
  }
  const seen = new Set<string>();
  for (const variable of draft.variables) {
    const variableName = variable.name.trim();
    if (!VARIABLE_NAME.test(variableName)) {
      return { field: "variable", id: variable.id, reason: "name" };
    }
    const key = draft.kind === "http" ? variableName.toLowerCase() : variableName;
    if (seen.has(key)) return { field: "variable", id: variable.id, reason: "duplicate" };
    seen.add(key);
    if (variable.value.length === 0 && variable.sensitive && !keepsSavedValue(variable)) {
      return { field: "variable", id: variable.id, reason: "value" };
    }
  }
  return undefined;
}

function variableOf(serverName: string, variable: McpVariableDraft): McpServerVariable {
  const name = variable.name.trim();
  const { savedAs } = variable;
  if (savedAs === undefined || variable.value.length > 0) {
    return { name, value: variable.value, sensitive: variable.sensitive };
  }
  return {
    name,
    value: "",
    sensitive: true,
    valueRedacted: true,
    // A renamed variable tells the server where its secret was saved, so the save moves it.
    ...(savedAs === name ? {} : { storedAs: { server: serverName, variable: savedAs } }),
  };
}

/** A row left blank isn't an argument, but a saved server can have an empty one. */
function argumentsOf({ args, savedArgs }: McpServerDraft): ReadonlyArray<string> {
  const values = args.map(({ value }) => value);
  return savedArgs !== undefined && commandArgumentsEqual(values, savedArgs)
    ? savedArgs
    : values.filter((value) => value.trim().length > 0);
}

/** The config to save. `previous` is the server being edited or imported: its switch carries over. */
export function draftConfig(
  draft: McpServerDraft,
  previous?: Pick<McpServerConfig, "enabled">,
): McpServerConfig {
  const savedUnder = draft.name.trim();
  const variables = draft.variables.map((variable) => variableOf(savedUnder, variable));
  const transport: McpServerTransport =
    draft.kind === "stdio"
      ? {
          type: "stdio",
          command: draft.command.trim(),
          args: argumentsOf(draft),
          env: variables,
        }
      : {
          type: "http",
          url: draft.url.trim(),
          headers: variables,
        };
  return { enabled: previous?.enabled ?? true, transport };
}

/** Saves a draft that `draftProblem` accepts. */
// Coder: saved alone; T3 holds no sign-in to clear first when the address moves (#47943 is cut).
export async function saveServerDraft(
  mode: McpServerFormMode,
  draft: McpServerDraft,
  { save }: McpServerCommands,
): Promise<{
  readonly name: string;
  readonly config: McpServerConfig;
  readonly result: AtomCommandResult<unknown, unknown>;
}> {
  const name = draft.name.trim();
  // An import is off only when every agent that names it has it switched off.
  const config = draftConfig(
    draft,
    mode.kind === "edit"
      ? mode.config
      : mode.kind === "import"
        ? { enabled: mode.server.sources.some((source) => source.disabled !== true) }
        : undefined,
  );
  const projectId = mode.kind === "edit" ? mode.projectId : undefined;
  return { name, config, result: await save(saveMcpServerPatch(name, config, projectId)) };
}
