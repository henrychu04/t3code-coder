import {
  isSuggestedMcpServerName,
  type AgentMcpServer,
  type AgentMcpServerSource,
  type McpServerConfig,
  type McpServerTransport,
  type ProjectId,
  type ServerSettings,
} from "@t3tools/contracts";
import { fileDisplayName } from "@t3tools/shared/path";

// Coder: T3 holds no MCP sign-ins (#47943's gateway is cut), so a server's note comes from its
// saved config alone and the rows are not grouped by sign-in.
export type McpServerNoteKind = "headers" | "no-headers" | "command" | "turned-off";

export type McpServerNoteTone = "ready" | "muted" | "warning" | "error";

export interface McpServerNote {
  readonly kind: McpServerNoteKind;
  readonly tone: McpServerNoteTone;
}

/** Own entries only: a name such as `constructor` would otherwise read `Object.prototype`. */
export function configOf(
  configs: Readonly<Record<string, McpServerConfig>>,
  name: string,
): McpServerConfig | undefined {
  return Object.hasOwn(configs, name) ? configs[name] : undefined;
}

/** A project's own servers. An entry without a transport only switches the environment's server. */
export function projectMcpServerConfigs(
  settings: Pick<ServerSettings, "projectSettingsOverrides"> | null,
  projectId: ProjectId,
): Readonly<Record<string, McpServerConfig>> {
  return Object.fromEntries(
    Object.entries(settings?.projectSettingsOverrides[projectId]?.mcpServers ?? {}).flatMap(
      ([name, { enabled, transport }]) =>
        transport === undefined ? [] : [[name, { enabled, transport }]],
    ),
  );
}

/**
 * Coder: the fork's statuses: a command runs in the workspace whether or not it is turned off,
 * and only Claude Code and Codex get HTTP servers (provider-acp passes command servers only).
 */
export function mcpServerNote(config: McpServerConfig): McpServerNote {
  if (config.transport.type !== "http") return { kind: "command", tone: "ready" };
  if (!config.enabled) return { kind: "turned-off", tone: "muted" };
  return config.transport.headers.length > 0
    ? { kind: "headers", tone: "ready" }
    : { kind: "no-headers", tone: "ready" };
}

const variablesOf = (transport: McpServerTransport) =>
  transport.type === "stdio" ? transport.env : transport.headers;

// Arguments compare one by one: `["a b"]` and `["a", "b"]` show the same command line.
function sameAddress(found: McpServerTransport, saved: McpServerTransport): boolean {
  if (found.type === "http" || saved.type === "http") {
    return found.type === "http" && saved.type === "http" && found.url === saved.url;
  }
  return (
    found.command === saved.command &&
    found.args.length === saved.args.length &&
    found.args.every((arg, index) => arg === saved.args[index])
  );
}

// Variables or headers pair up one to one by name (HTTP header names ignore case), and `${NAME}`
// references by value too; a written value is re-entered on import, so it can't be compared.
function sameVariables(found: McpServerTransport, saved: McpServerTransport): boolean {
  const theirs = variablesOf(found);
  const remaining = [...variablesOf(saved)];
  if (remaining.length !== theirs.length) return false;
  const key = (name: string) => (found.type === "http" ? name.toLowerCase() : name);
  // Pair exact values first so a sensitive entry, which matches any value, can't take their partner.
  const ordered = [
    ...theirs.filter((variable) => !variable.sensitive),
    ...theirs.filter((variable) => variable.sensitive),
  ];
  return ordered.every((variable) => {
    const match = remaining.findIndex(
      (own) =>
        key(own.name) === key(variable.name) &&
        (variable.sensitive || own.value === variable.value),
    );
    if (match === -1) return false;
    remaining.splice(match, 1);
    return true;
  });
}

/**
 * Added when T3 has the server at the same address and variables under the agent's name, or the
 * `-<n>` name an import picks when that one is taken; a different server sharing the name is still
 * offered.
 */
export function isAgentMcpServerInT3(
  server: AgentMcpServer,
  configs: Readonly<Record<string, McpServerConfig>>,
): boolean {
  const transport = server.transport;
  if (transport === undefined) return false;
  return Object.entries(configs).some(
    ([name, config]) =>
      isSuggestedMcpServerName(server.name, name) &&
      sameAddress(transport, config.transport) &&
      sameVariables(transport, config.transport),
  );
}

export function sortAgentMcpServers(
  servers: ReadonlyArray<AgentMcpServer>,
  configs: Readonly<Record<string, McpServerConfig>>,
): ReadonlyArray<AgentMcpServer> {
  const rank = (server: AgentMcpServer) => {
    if (server.transport === undefined) return 2;
    return isAgentMcpServerInT3(server, configs) ? 1 : 0;
  };
  return [...servers].sort(
    (left, right) => rank(left) - rank(right) || left.name.localeCompare(right.name),
  );
}

/** Short label for the From column, using project folder names instead of full paths. */
export function formatAgentSourcesCompact(sources: ReadonlyArray<AgentMcpServerSource>): string {
  const labels: Array<string> = [];
  const seen = new Set<string>();
  for (const source of sources) {
    const label =
      source.project === undefined
        ? source.agent
        : `${source.agent} · ${fileDisplayName(source.project)}`;
    if (!seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  }
  return labels.join(", ");
}

/** Full origin details for hover/focus tooltips, including full project folders and config files. */
export function formatAgentSourcesDetail(sources: ReadonlyArray<AgentMcpServerSource>): string {
  const lines: Array<string> = [];
  const seen = new Set<string>();
  for (const source of sources) {
    const line =
      source.project === undefined
        ? `${source.agent} (${source.file})`
        : `${source.agent} · ${source.project} (${source.file})`;
    if (!seen.has(line)) {
      seen.add(line);
      lines.push(line);
    }
  }
  return lines.join("\n");
}
