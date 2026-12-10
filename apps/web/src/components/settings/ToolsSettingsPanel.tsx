import {
  mcpServerTransportSummary,
  suggestMcpServerName,
  type AgentMcpServer,
  type AgentMcpServerSource,
  type EnvironmentId,
  type McpServerConfig,
} from "@t3tools/contracts";
import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages } from "gt-react";
import { EllipsisIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { McpServerIcon } from "../McpServerIcon";
import { useMcpServerDialog } from "./McpServerDialog";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

/**
 * Settings → Tools: the environment's own MCP servers, which every agent there gets, and the
 * servers agents load from their own configs, ready to add.
 */
export function ToolsSettingsPanel() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  if (environment === null) {
    return (
      <SettingsPageContainer>
        <SettingsSection id="mcp-servers" title={gt`MCP servers`}>
          {null}
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <ToolsSections key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function ToolsSections({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { scope } = useSettingsScope();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  // Changing servers and reading other agents' configs both need the providers permission.
  // Coder: read from the scope itself; the gateway sign-in command upstream asks is cut (#47943).
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const configs = settings?.mcpServers ?? {};
  const names = new Set(Object.keys(configs));
  // Coder: no sign-in starts once a server is added; T3 holds no MCP sign-ins (#47943 is cut).
  const servers = useMcpServerDialog({ environmentId, names });
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  // Servers are environment-wide, like the other settings a project scope can't change.
  const canEdit =
    canManage &&
    canWriteSettings &&
    settings !== null &&
    scope.kind !== "project" &&
    scope.kind !== "checkout";
  // Coder: no managed policy (#27197), so no server is locked by an administrator.

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="mcp-servers"
        title={gt`MCP servers`}
        headerAction={
          canManage ? (
            <Button size="sm" variant="outline" disabled={!canEdit} onClick={servers.add}>
              <PlusIcon aria-hidden />
              <T>Add server</T>
            </Button>
          ) : null
        }
      >
        <McpServerRows
          environmentId={environmentId}
          configs={configs}
          canManage={canManage}
          canEdit={canEdit}
          onEdit={servers.edit}
        />
      </SettingsSection>
      {canManage ? (
        <AgentMcpServerRows
          environmentId={environmentId}
          configs={configs}
          canAdd={canEdit}
          onImport={servers.importServer}
        />
      ) : null}
      {servers.dialog}
    </SettingsPageContainer>
  );
}

/** Own entries only: a name such as `constructor` would otherwise read `Object.prototype`. */
const configOf = (configs: Readonly<Record<string, McpServerConfig>>, name: string) =>
  Object.hasOwn(configs, name) ? configs[name] : undefined;

function McpServerRows({
  environmentId,
  configs,
  canManage,
  canEdit,
  onEdit,
}: {
  readonly environmentId: EnvironmentId;
  readonly configs: Readonly<Record<string, McpServerConfig>>;
  readonly canManage: boolean;
  readonly canEdit: boolean;
  readonly onEdit: (name: string, config: McpServerConfig) => void;
}) {
  // Coder: the rows come from settings, with icons looked up without a sign-in; #47943's gateway,
  // which listed them with their sign-ins, is cut.
  const icons = useEnvironmentQuery(
    serverEnvironment.mcpServerIcons({ environmentId, input: {} }),
    useMessages(),
  ).data?.icons;
  const names = Object.keys(configs).toSorted((left, right) => left.localeCompare(right));
  if (names.length === 0) {
    return (
      <SettingsRow
        title={<T>No MCP servers</T>}
        description={<T>Add one here, or from the servers your agents use below.</T>}
      />
    );
  }
  return names.map((name) => (
    <McpServerRow
      key={name}
      environmentId={environmentId}
      name={name}
      icon={icons === undefined || !Object.hasOwn(icons, name) ? undefined : icons[name]}
      config={configOf(configs, name)!}
      canManage={canManage}
      canEdit={canEdit}
      onEdit={onEdit}
    />
  ));
}

function McpServerRow({
  environmentId,
  name,
  icon,
  config,
  canManage,
  canEdit,
  onEdit,
}: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly icon: string | undefined;
  readonly config: McpServerConfig;
  readonly canManage: boolean;
  /** Changing the server also needs settings:write, and the environment selected. */
  readonly canEdit: boolean;
  readonly onEdit: (name: string, config: McpServerConfig) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [removing, setRemoving] = useState<"confirm" | "busy" | null>(null);
  const remove = async () => {
    setRemoving("busy");
    const result = await save({
      environmentId,
      input: { patch: { mcpServers: { [name]: null } } },
    });
    setRemoving(null);
    toastManager.add(
      result._tag === "Failure"
        ? {
            type: "error",
            title: gt`Couldn't remove ${{ server: name }}`,
            description: formatEnvironmentQueryError(result.cause, m),
          }
        : { type: "success", title: gt`Removed ${{ server: name }}` },
    );
  };

  const control = !canManage ? null : (
    <div className="flex items-center gap-1.5">
      <Menu>
        <MenuTrigger
          render={
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={!canEdit}
              aria-label={gt`More for ${{ server: name }}`}
            />
          }
        >
          <EllipsisIcon aria-hidden />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={() => onEdit(name, config)}>
            <T>Edit</T>
          </MenuItem>
          <MenuItem variant="destructive" onClick={() => setRemoving("confirm")}>
            <T>Remove</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );

  return (
    <>
      <SettingsRow
        title={
          <McpServerTitle name={name} icon={icon} command={config.transport.type === "stdio"} />
        }
        description={mcpServerTransportSummary(config.transport)}
        status={<McpServerStatus config={config} />}
        control={control}
      />
      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open && removing !== "busy") setRemoving(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Remove ${{ server: name }}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              <T>Agents stop getting it from T3 Coder.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={removing === "busy"}
              render={<Button variant="outline" disabled={removing === "busy"} />}
            >
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={removing === "busy"}
              onClick={() => void remove()}
            >
              {removing === "busy" && <Spinner size="sm" />}
              <T>Remove</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

/**
 * Coder: upstream's gateway statuses without the sign-in ones, since T3 holds no MCP sign-ins.
 * With no sign-in probe, an HTTP server's status says only what is configured, and only Claude
 * Code and Codex get HTTP servers (provider-acp passes command servers only).
 */
function McpServerStatus({ config }: { readonly config: McpServerConfig }) {
  if (config.transport.type !== "http") {
    // Coder: the command runs in the workspace, not on the machine the browser is on.
    return <T>Runs in the workspace; agents start it themselves.</T>;
  }
  if (!config.enabled) return <T>Turned off in settings.</T>;
  return config.transport.headers.length > 0 ? (
    <T>Uses the headers set here. Claude Code and Codex get it.</T>
  ) : (
    <T>No headers set here. Claude Code and Codex get it.</T>
  );
}

function AgentMcpServerRows({
  environmentId,
  configs,
  canAdd,
  onImport,
}: {
  readonly environmentId: EnvironmentId;
  readonly configs: Readonly<Record<string, McpServerConfig>>;
  readonly canAdd: boolean;
  readonly onImport: (server: AgentMcpServer, name: string) => void;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    serverEnvironment.agentMcpServers({ environmentId, input: {} }),
    useMessages(),
  );
  const [agentFilter, setAgentFilter] = useState<string>("all");
  // Coder: the description drops upstream's "with one sign-in kept by T3 Code"; T3 holds none.
  // It names the agents that get an added server: Pi gets none, Kilo Code command ones only.
  const section = (children: ReactNode, filter?: ReactNode) => (
    <SettingsSection
      id="agent-mcp-servers"
      title={gt`Found in your agents`}
      description={
        <T>
          Servers your agents load from their own configs. Add one to T3 Coder and Claude Code and
          Codex get it, and Kilo Code too if it runs a command. The agent's own config stays as it
          is.
        </T>
      }
      headerAction={filter}
    >
      {children}
    </SettingsSection>
  );
  if (query.data === null) {
    return section(
      query.error === null ? (
        <SettingsRow
          title={<T>Reading your agents' configs…</T>}
          role="status"
          aria-live="polite"
          aria-busy="true"
        />
      ) : (
        <SettingsRow
          title={<T>Couldn't read your agents' configs</T>}
          description={<span role="alert">{query.error}</span>}
          control={
            <Button variant="outline" size="sm" onClick={() => query.refresh()}>
              <T>Try again</T>
            </Button>
          }
        />
      ),
    );
  }
  const names = new Set(Object.keys(configs));
  // Added when T3 has it at the same address under the agent's name, or the suffixed name an
  // import picks when that one is taken; another server sharing the name is offered.
  const inT3 = (server: AgentMcpServer) => {
    if (server.transport === undefined) return false;
    const base = suggestMcpServerName(server.name, new Set());
    const summary = mcpServerTransportSummary(server.transport);
    return Object.entries(configs).some(
      ([name, config]) =>
        (name === base ||
          (name.startsWith(`${base}-`) && /^\d+$/.test(name.slice(base.length + 1)))) &&
        mcpServerTransportSummary(config.transport) === summary,
    );
  };
  // The agents found, once each, in the order they first appear.
  const agents = [
    ...new Map(
      query.data.servers
        .flatMap((server) => server.sources)
        .map((source) => [source.driver, source]),
    ).values(),
  ];
  const shown = agents.some((source) => source.driver === agentFilter) ? agentFilter : "all";
  const servers = query.data.servers
    .filter((server) => shown === "all" || server.sources.some((source) => source.driver === shown))
    .toSorted((left, right) => Number(inT3(left)) - Number(inT3(right)));
  if (servers.length === 0) {
    // Coder: only the carried agents' configs are read.
    return section(
      <SettingsRow
        title={<T>No MCP servers found</T>}
        description={<T>Neither Claude nor Codex names one in its config.</T>}
      />,
    );
  }
  const filter =
    agents.length < 2 ? undefined : (
      <Select
        value={shown}
        onValueChange={(value) => {
          if (value !== null) setAgentFilter(value);
        }}
      >
        <SelectTrigger aria-label={gt`Show servers from`} className="min-w-40" size="sm">
          <SelectValue>
            {shown === "all" ? (
              <T>All agents</T>
            ) : (
              <AgentOption source={agents.find((source) => source.driver === shown)} />
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup>
          <SelectItem value="all">
            <T>All agents</T>
          </SelectItem>
          {agents.map((source) => (
            <SelectItem key={source.driver} value={source.driver}>
              <AgentOption source={source} />
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    );
  const rows = servers.map((server) => {
    const sources = server.sources
      .map((source) =>
        source.project === undefined ? source.agent : `${source.agent} · ${source.project}`,
      )
      .join(", ");
    const added = inT3(server);
    return (
      <SettingsRow
        key={`${server.name}\n${server.sources.map((source) => `${source.file}:${source.project ?? ""}`).join("\n")}`}
        title={
          <McpServerTitle
            name={server.name}
            icon={server.icon}
            command={server.transport?.type === "stdio"}
          />
        }
        description={
          server.transport === undefined ? undefined : mcpServerTransportSummary(server.transport)
        }
        status={
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <AgentIcons sources={server.sources} />
            {added
              ? gt`Already in T3 Coder. From ${{ agents: sources }}.`
              : server.unsupported === "sse"
                ? gt`Uses SSE, which T3 Coder doesn't support. From ${{ agents: sources }}.`
                : gt`From ${{ agents: sources }}.`}
          </span>
        }
        control={
          added || server.transport === undefined ? null : (
            <Button
              size="sm"
              variant="outline"
              aria-label={gt`Add ${{ server: server.name }} to T3 Coder`}
              disabled={!canAdd}
              onClick={() => onImport(server, suggestMcpServerName(server.name, names))}
            >
              <T>Add to T3 Coder</T>
            </Button>
          )
        }
        serverScoped
      />
    );
  });
  return section(rows, filter);
}

/** A server's name with its icon: the one it advertises or its site's, else what kind it is. */
function McpServerTitle({
  name,
  icon,
  command,
}: {
  readonly name: string;
  readonly icon: string | undefined;
  readonly command: boolean;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <McpServerIcon icon={icon} command={command} />
      <span className="min-w-0 truncate">{name}</span>
    </span>
  );
}

/** The agents whose configs name a server, once each; their names follow in the text. */
function AgentIcons({ sources }: { readonly sources: ReadonlyArray<AgentMcpServerSource> }) {
  const agents = [...new Map(sources.map((source) => [source.driver, source])).values()];
  return (
    <span aria-hidden className="inline-flex items-center gap-1">
      {agents.map((source) => (
        <ProviderInstanceIcon
          key={source.driver}
          driverKind={source.driver}
          displayName={source.agent}
          badgeContent="none"
          iconClassName="size-3.5"
        />
      ))}
    </span>
  );
}

/** An agent with its logo, as the filter lists it. */
function AgentOption({ source }: { readonly source: AgentMcpServerSource | undefined }) {
  if (source === undefined) return null;
  return (
    <span className="inline-flex items-center gap-2">
      <ProviderInstanceIcon
        driverKind={source.driver}
        displayName={source.agent}
        badgeContent="none"
        iconClassName="size-3.5"
      />
      {source.agent}
    </span>
  );
}
