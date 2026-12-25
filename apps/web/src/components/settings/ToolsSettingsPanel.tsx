import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  mcpServerTransportSummary,
  suggestMcpServerName,
  type AgentMcpServer,
  type AgentMcpServerSource,
  type EnvironmentId,
  type McpServerConfig,
  type ProjectId,
  type ServerSettings,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { isAgentMcpServerOff, isT3McpServer } from "@t3tools/shared/agentTools";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { cn } from "../../lib/utils";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { mcpFailuresByEnvironmentAtom } from "../../state/presentation";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { McpServerIcon } from "../McpServerIcon";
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
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { useMcpServerDialog } from "./McpServerDialog";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  configOf,
  formatAgentSourcesCompact,
  formatAgentSourcesDetail,
  isAgentMcpServerInT3,
  mcpServerNote,
  projectMcpServerConfigs,
  sortAgentMcpServers,
  type McpServerNote,
  type McpServerNoteTone,
} from "@t3tools/client-runtime/tools-settings";

const TOOLS_GRID_ACTIONS =
  "@min-[42rem]/tools-table:grid @min-[42rem]/tools-table:grid-cols-[13rem_minmax(0,1fr)_max-content_max-content]";
const TOOLS_GRID_READONLY =
  "@min-[42rem]/tools-table:grid @min-[42rem]/tools-table:grid-cols-[13rem_minmax(0,1fr)_max-content]";
const AGENT_GRID =
  "@min-[42rem]/tools-table:grid @min-[42rem]/tools-table:grid-cols-[13rem_minmax(0,1fr)_minmax(9rem,11.5rem)_max-content]";
const SUBGRID_ROW =
  "@min-[42rem]/tools-table:col-span-full @min-[42rem]/tools-table:grid-cols-subgrid @min-[42rem]/tools-table:gap-x-4";

/**
 * Settings → Tools: the environment's own MCP servers, which every agent there gets, and the
 * servers agents load from their own configs, ready to add. With a project selected, the servers
 * that project adds come first.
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
  const { scope, groups } = useSettingsScope();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  // Changing servers and reading other agents' configs both need the providers permission.
  // Coder: read from the scope itself; the gateway sign-in command upstream asks is cut (#47943).
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const projectScoped = scope.kind === "project" || scope.kind === "checkout";
  const failures =
    useAtomValue(mcpFailuresByEnvironmentAtom)
      .find((entry) => entry.environmentId === environmentId)
      ?.failures.filter(
        ({ projectId }) =>
          !projectScoped ||
          projectId === null ||
          scope.members.some(
            (member) => member.environmentId === environmentId && member.id === projectId,
          ),
      ) ?? [];
  const checkouts = new Map<ProjectId, { label: string; workspaceRoot: string }>();
  if (failures.length) {
    for (const group of groups) {
      const local = group.memberProjects.filter((member) => member.environmentId === environmentId);
      for (const { id, workspaceRoot } of local) {
        checkouts.set(id, {
          label: local.length > 1 ? workspaceRoot : group.displayName,
          workspaceRoot,
        });
      }
    }
  }
  const configs = settings?.mcpServers ?? {};
  const names = new Set(Object.keys(configs));
  // Coder: no sign-in starts once a server is added; T3 holds no MCP sign-ins (#47943 is cut).
  const servers = useMcpServerDialog({ environmentId, names });
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  // The selected project on this environment: one entry, or one per checkout it has here.
  const projects = projectScoped
    ? scope.members.filter((member) => member.environmentId === environmentId)
    : [];
  const canChange = canManage && canWriteSettings && settings !== null;
  // The environment's servers are environment-wide, like the other settings a project can't change.
  const canEdit = canChange && !projectScoped;
  const writeDisabledReason =
    canManage && !canWriteSettings
      ? gt`This connection lacks permission to change settings on the selected environment.`
      : undefined;
  const editDisabledReason =
    writeDisabledReason ??
    (canManage && projectScoped
      ? gt`These servers apply to the whole environment. Select All projects to change them.`
      : undefined);
  // Coder: no managed policy (#27197), so no server is locked by an administrator.

  return (
    <SettingsPageContainer>
      {canManage && settings && failures.length > 0 ? (
        <SettingsSection id="mcp-failures" title={gt`Needs attention`}>
          {failures.map(({ name, instanceId, provider, canDisable, definedBy, projectId }) => {
            const checkout = projectId ? checkouts.get(projectId) : undefined;
            const projectTransport = projectId
              ? settings.projectSettingsOverrides[projectId]?.mcpServers?.[name]?.transport
              : undefined;
            const config = definedBy === "settings" ? configOf(configs, name) : undefined;
            const source = config
              ? { transport: config.transport }
              : definedBy === "project" && projectId && projectTransport
                ? {
                    projectId,
                    projectLabel: checkout?.workspaceRoot ?? projectId,
                    transport: projectTransport,
                  }
                : definedBy === "agent" && canDisable && !isT3McpServer(settings, name)
                  ? ("agent" as const)
                  : null;
            return (
              <SettingsRow
                key={JSON.stringify([instanceId, name, definedBy, projectId])}
                title={
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                    <span className="flex min-w-0 items-center gap-2">
                      <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
                      <span className="min-w-0 break-all">{name}</span>
                    </span>
                    {projectId ? (
                      <span className="min-w-0 break-all text-xs text-muted-foreground">
                        {checkout?.label ?? projectId}
                      </span>
                    ) : null}
                  </span>
                }
                description={
                  // Coder: no sign-in offer; T3 starts no MCP sign-in (#47943 is cut).
                  gt`Failed to start in ${{ provider }}`
                }
                control={
                  source ? (
                    <EditControl
                      disabledReason={
                        definedBy === "project" && canWriteSettings ? undefined : editDisabledReason
                      }
                    >
                      <RemoveMcpServer
                        environmentId={environmentId}
                        name={name}
                        source={source}
                        disabled={definedBy === "project" ? !canWriteSettings : !canEdit}
                      />
                    </EditControl>
                  ) : null
                }
              />
            );
          })}
        </SettingsSection>
      ) : null}
      {projects.map((project) => {
        const own = projectMcpServerConfigs(settings, project.id);
        if (settings === null || Object.keys(own).length === 0) return null;
        return (
          <McpServerRows
            key={project.id}
            environmentId={environmentId}
            project={project}
            configs={own}
            canManage={canManage}
            canEdit={canChange}
            editDisabledReason={writeDisabledReason}
            sectionId={`project-mcp-servers-${project.id}`}
            title={gt`This project's servers`}
            description={
              <>
                <T>Only agents working in this project get these.</T>
                {projects.length > 1 ? (
                  <span className="block truncate font-mono text-xs">{project.workspaceRoot}</span>
                ) : null}
              </>
            }
          />
        );
      })}
      <McpServerRows
        environmentId={environmentId}
        configs={configs}
        canManage={canManage}
        canEdit={canEdit}
        editDisabledReason={editDisabledReason}
        onEdit={servers.edit}
        sectionId="mcp-servers"
        title={gt`MCP servers`}
        headerAction={
          canManage ? (
            <EditControl disabledReason={editDisabledReason}>
              <Button size="sm" variant="outline" disabled={!canEdit} onClick={servers.add}>
                <PlusIcon aria-hidden />
                <T>Add server</T>
              </Button>
            </EditControl>
          ) : null
        }
      />
      {canManage ? (
        <AgentMcpServerRows
          environmentId={environmentId}
          configs={configs}
          serversOff={settings?.disabledAgentMcpServers ?? []}
          projectOverrides={settings?.projectSettingsOverrides ?? {}}
          canSwitch={canWriteSettings && settings !== null && !projectScoped}
          canAdd={canEdit}
          editDisabledReason={editDisabledReason}
          onImport={servers.importServer}
        />
      ) : null}
      {servers.dialog}
    </SettingsPageContainer>
  );
}

function McpServerRows({
  environmentId,
  project,
  configs,
  canManage,
  canEdit,
  editDisabledReason,
  onEdit,
  sectionId,
  title,
  description,
  headerAction,
}: {
  readonly environmentId: EnvironmentId;
  /** Set for one project's own servers; the environment's otherwise. */
  readonly project?: { id: ProjectId; workspaceRoot: string };
  readonly configs: Readonly<Record<string, McpServerConfig>>;
  readonly canManage: boolean;
  readonly canEdit: boolean;
  readonly editDisabledReason: string | undefined;
  /** Absent where servers can't be edited, as for a project's own. */
  readonly onEdit?: (name: string, config: McpServerConfig) => void;
  readonly sectionId: string;
  readonly title: string;
  readonly description?: ReactNode;
  readonly headerAction?: ReactNode;
}) {
  // Coder: the rows come from settings, with icons looked up without a sign-in; #47943's gateway,
  // which listed them with their sign-ins, is cut. The lookup knows only the workspace's servers,
  // so a project's own rows show the generic icon.
  const icons = useEnvironmentQuery(
    serverEnvironment.mcpServerIcons({ environmentId, input: {} }),
    useMessages(),
  ).data?.icons;
  const names = Object.keys(configs).toSorted((left, right) => left.localeCompare(right));
  const section = (rows: ReactNode) => (
    <SettingsSection
      id={sectionId}
      title={title}
      description={description}
      headerAction={headerAction}
    >
      {rows}
    </SettingsSection>
  );
  const notice =
    editDisabledReason === undefined ? null : (
      <p className="px-4 py-2 text-xs text-muted-foreground first:rounded-t-xl">
        {editDisabledReason}
      </p>
    );
  if (names.length === 0) {
    return section(
      <>
        {notice}
        <SettingsRow
          title={<T>No MCP servers</T>}
          description={
            canManage ? (
              <T>Add one here, or from the servers your agents use below.</T>
            ) : (
              <T>No MCP servers configured on this environment.</T>
            )
          }
        />
      </>,
    );
  }

  const gridCols = canManage ? TOOLS_GRID_ACTIONS : TOOLS_GRID_READONLY;
  const hasTopBanner = editDisabledReason !== undefined;

  return section(
    <>
      {notice}
      <div className="@container/tools-table">
        <div className={gridCols}>
          <div
            aria-hidden
            className={cn(
              "hidden border-b border-border/50 px-4 py-2 text-xs font-normal text-muted-foreground/75 @min-[42rem]/tools-table:grid @min-[42rem]/tools-table:items-center",
              !hasTopBanner && "rounded-t-xl",
              SUBGRID_ROW,
            )}
          >
            <span>
              <T context="table column heading for MCP server name">Server</T>
            </span>
            <span>
              <T context="table column heading for MCP server URL or command">Address or command</T>
            </span>
            <span />
            {canManage ? <span /> : null}
          </div>
          {names.map((name, index) => (
            <McpServerRow
              key={`server:${name}`}
              environmentId={environmentId}
              project={project}
              name={name}
              icon={
                project || icons === undefined || !Object.hasOwn(icons, name)
                  ? undefined
                  : icons[name]
              }
              config={configOf(configs, name)!}
              canManage={canManage}
              canEdit={canEdit}
              divided={index > 0}
              topRoundedOnNarrow={!hasTopBanner && index === 0}
              editDisabledReason={editDisabledReason}
              onEdit={onEdit}
            />
          ))}
        </div>
      </div>
    </>,
  );
}

// Coder: no sign-out first; T3 holds no MCP sign-ins (#47943 is cut).
function RemoveMcpServer({
  environmentId,
  name,
  source,
  disabled,
  compact,
}: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly source:
    | "agent"
    | {
        readonly transport: McpServerConfig["transport"];
        readonly projectId?: ProjectId;
        readonly projectLabel?: string;
      };
  readonly disabled: boolean;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [removing, setRemoving] = useState<"confirm" | "busy" | null>(null);
  const removeServer = async () => {
    if (source === "agent") {
      return save({
        environmentId,
        input: { patch: { setAgentMcpServerOff: { name, off: true } } },
      });
    }
    const patch = source.projectId
      ? { removeProjectMcpServer: { projectId: source.projectId, name } }
      : { mcpServers: { [name]: null } };
    return save({ environmentId, input: { patch } });
  };
  const remove = async () => {
    setRemoving("busy");
    const result = await removeServer();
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

  return (
    <>
      <Button
        variant={compact ? "ghost" : "outline"}
        size={compact ? "icon-sm" : "sm"}
        disabled={disabled}
        aria-label={gt`Remove ${{ server: name }} from T3 Coder`}
        onClick={() => setRemoving("confirm")}
      >
        <Trash2Icon aria-hidden />
        {compact ? null : <T>Remove</T>}
      </Button>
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
              {source !== "agent" && source.projectLabel ? (
                <span className="block break-all">{source.projectLabel}</span>
              ) : null}
              {source === "agent" ? (
                <T>
                  Agents in T3 Coder will stop loading this server. The original config stays in
                  place. You can turn it back on under Found in your agents.
                </T>
              ) : (
                <T>Agents stop getting it from T3 Coder.</T>
              )}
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

function McpServerRow({
  environmentId,
  project,
  name,
  icon,
  config,
  canManage,
  canEdit,
  divided,
  topRoundedOnNarrow,
  editDisabledReason,
  onEdit,
}: {
  readonly environmentId: EnvironmentId;
  /** The project whose own server this is; one of the environment's otherwise. */
  readonly project: { id: ProjectId; workspaceRoot: string } | undefined;
  readonly name: string;
  readonly icon: string | undefined;
  readonly config: McpServerConfig;
  readonly canManage: boolean;
  readonly canEdit: boolean;
  readonly divided: boolean;
  readonly topRoundedOnNarrow: boolean;
  readonly editDisabledReason: string | undefined;
  readonly onEdit: ((name: string, config: McpServerConfig) => void) | undefined;
}) {
  const gt = useGT();
  const noteBadge = (
    <McpServerNoteBadge note={mcpServerNote(config)} project={project !== undefined} />
  );
  const turnedOff = !config.enabled;
  const save = useAtomCommand(serverEnvironment.updateSettings);

  const actions = !canManage ? null : (
    <div className="flex items-center justify-end gap-1.5">
      <EditControl disabledReason={editDisabledReason}>
        {onEdit && config.enabled === false && (
          <Button
            size="sm"
            variant="outline"
            disabled={!canEdit}
            aria-label={gt`Turn ${{ server: name }} back on for agents in T3 Coder`}
            onClick={() =>
              void save({
                environmentId,
                input: { patch: { mcpServers: { [name]: { ...config, enabled: true } } } },
              })
            }
          >
            <T context="lets agents load an MCP server again">Turn on</T>
          </Button>
        )}
        {onEdit && (
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={!canEdit}
            aria-label={gt`Edit ${{ server: name }}`}
            onClick={() => onEdit(name, config)}
          >
            <PencilIcon aria-hidden />
          </Button>
        )}
        <RemoveMcpServer
          environmentId={environmentId}
          name={name}
          source={{
            transport: config.transport,
            ...(project === undefined
              ? {}
              : { projectId: project.id, projectLabel: project.workspaceRoot }),
          }}
          disabled={!canEdit}
          compact
        />
      </EditControl>
    </div>
  );

  return (
    <div
      className={cn(
        "grid min-h-10.5 items-center gap-y-0.5 px-4 py-2 transition-colors last:rounded-b-xl hover:bg-muted/25 @min-[42rem]/tools-table:py-1.5",
        canManage ? "grid-cols-[minmax(0,1fr)_auto] gap-x-3" : "grid-cols-1",
        SUBGRID_ROW,
        divided && "border-t border-border/50",
        topRoundedOnNarrow && "@max-[42rem]/tools-table:rounded-t-xl",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <McpServerTitle
          name={name}
          icon={icon}
          command={config.transport.type === "stdio"}
          dimmed={turnedOff}
        />
        <span className="inline-flex shrink-0 @min-[42rem]/tools-table:hidden">{noteBadge}</span>
      </div>

      <div className="col-start-1 row-start-2 min-w-0 @min-[42rem]/tools-table:col-start-2 @min-[42rem]/tools-table:row-start-1">
        <ServerAddressText summary={mcpServerTransportSummary(config.transport)} />
      </div>

      <div className="hidden min-w-0 @min-[42rem]/tools-table:block">{noteBadge}</div>

      {canManage ? (
        <div className="col-start-2 row-span-2 row-start-1 flex items-center justify-end @min-[42rem]/tools-table:col-start-4 @min-[42rem]/tools-table:row-span-1">
          {actions}
        </div>
      ) : null}
    </div>
  );
}

const NOTE_DOT_CLASSNAME: Readonly<Record<McpServerNoteTone, string>> = {
  ready: "bg-muted-foreground/45",
  muted: "bg-muted-foreground/30",
  warning: "bg-warning",
  error: "bg-destructive",
};

function McpServerNoteBadge({
  note,
  project,
}: {
  readonly note: McpServerNote;
  /** One of a project's own servers, which only that project's agents get. */
  readonly project: boolean;
}) {
  const gt = useGT();
  const { label, detail } = mcpServerNoteCopy(note, project, gt);
  return (
    <SharedTooltipTrigger
      render={
        <span
          tabIndex={0}
          className="inline-flex max-w-full cursor-default items-center gap-1.5 rounded-xs text-xs leading-5 text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
      label={detail}
    >
      <span
        aria-hidden
        className={cn("size-2 shrink-0 rounded-full", NOTE_DOT_CLASSNAME[note.tone])}
      />
      <span className="truncate">{label}</span>
    </SharedTooltipTrigger>
  );
}

function mcpServerNoteCopy(
  note: McpServerNote,
  project: boolean,
  gt: ReturnType<typeof useGT>,
): {
  readonly label: string;
  readonly detail: string;
} {
  // Coder: the fork's statuses (see `mcpServerNote`); the command runs in the workspace, not on
  // the machine the browser is on.
  switch (note.kind) {
    case "command":
      return {
        label: gt({ context: "MCP server runs as a command in the workspace" })`Command`,
        detail: gt`Runs in the workspace; agents start it themselves.`,
      };
    case "turned-off":
      return {
        label: gt({ context: "MCP server status" })`Turned off`,
        detail: gt`Turned off in settings.`,
      };
    case "headers":
      return {
        label: gt({ context: "MCP server authenticates via custom HTTP headers" })`Uses headers`,
        detail: project
          ? gt`Uses the headers set here. Claude Code and Codex get it in this project.`
          : gt`Uses the headers set here. Claude Code and Codex get it.`,
      };
    case "no-headers":
      return {
        label: gt({ context: "MCP server has no custom HTTP headers" })`No headers`,
        detail: project
          ? gt`No headers set here. Claude Code and Codex get it in this project.`
          : gt`No headers set here. Claude Code and Codex get it.`,
      };
  }
}

function ServerAddressText({ summary }: { readonly summary: string }) {
  return (
    <SharedTooltipTrigger
      render={<span className="block truncate font-mono text-xs leading-5 text-muted-foreground" />}
      label={summary}
      align="start"
      variant="code"
    >
      {summary}
    </SharedTooltipTrigger>
  );
}

/** Wraps an unavailable edit control so hover and keyboard focus still explain why it is off. */
function EditControl({
  disabledReason,
  children,
}: {
  readonly disabledReason: string | undefined;
  readonly children: ReactNode;
}) {
  // Coder: no managed policy (#27197), so no administrator's lock to explain.
  if (disabledReason === undefined) return children;
  return (
    <SharedTooltipTrigger
      render={
        <span
          tabIndex={0}
          role="group"
          aria-disabled="true"
          aria-label={disabledReason}
          className="inline-flex rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
      label={disabledReason}
    >
      <span inert className="inline-flex">
        {children}
      </span>
    </SharedTooltipTrigger>
  );
}

function AgentMcpServerRows({
  environmentId,
  configs,
  serversOff,
  projectOverrides,
  canSwitch,
  canAdd,
  editDisabledReason,
  onImport,
}: {
  readonly environmentId: EnvironmentId;
  readonly configs: Readonly<Record<string, McpServerConfig>>;
  readonly serversOff: ReadonlyArray<string>;
  readonly projectOverrides: ServerSettings["projectSettingsOverrides"];
  readonly canSwitch: boolean;
  readonly canAdd: boolean;
  readonly editDisabledReason: string | undefined;
  readonly onImport: (server: AgentMcpServer, name: string) => void;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    serverEnvironment.agentMcpServers({ environmentId, input: {} }),
    useMessages(),
  );
  const [agentFilter, setAgentFilter] = useState<string>("all");
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const isOff = (name: string) =>
    isAgentMcpServerOff(
      {
        disabledAgentMcpServers: serversOff,
        mcpServers: configs,
        projectSettingsOverrides: projectOverrides,
      },
      name,
    );
  // The dimmed row and "Turn on" carry the off state; status text would widen the action column.
  const turnedOff = (name: string) => (
    <EditControl disabledReason={editDisabledReason}>
      <Button
        size="sm"
        variant="outline"
        aria-label={gt`Turn ${{ server: name }} back on for agents in T3 Coder`}
        disabled={!canSwitch}
        // Coder: no whole-list write; the helper always takes the per-server update.
        onClick={() =>
          void updateSettings({
            environmentId,
            input: { patch: { setAgentMcpServerOff: { name, off: false } } },
          })
        }
      >
        <T context="lets agents load an MCP server again">Turn on</T>
      </Button>
    </EditControl>
  );
  // Coder: the description names the agents that get an added server: Pi gets none, Kilo Code
  // command ones only.
  const section = (children: ReactNode, filter?: ReactNode) => (
    <SettingsSection
      id="agent-mcp-servers"
      title={gt`Found in your agents`}
      description={
        <T>
          Servers from your agents' own configs. Adding one copies it to T3 Coder without changing
          their files; Claude Code and Codex get it, and Kilo Code too if it runs a command.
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
          title={
            <span className="inline-flex items-center gap-2">
              <Spinner size="sm" tone="muted" />
              <T>Reading your agents' configs…</T>
            </span>
          }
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
  // The agents found, once each, in the order they first appear.
  const agents = [
    ...new Map(
      query.data.servers
        .flatMap((server) => server.sources)
        .map((source) => [source.driver, source]),
    ).values(),
  ];
  const shown = agents.some((source) => source.driver === agentFilter) ? agentFilter : "all";
  const servers = sortAgentMcpServers(
    query.data.servers.filter(
      (server) => shown === "all" || server.sources.some((source) => source.driver === shown),
    ),
    configs,
  );
  // A disabled server may come from a file T3 doesn't read, such as a plugin's.
  const found = new Set(query.data.servers.map((server) => server.name));
  const unlisted =
    shown === "all" ? serversOff.filter((name) => isOff(name) && !found.has(name)) : [];
  if (servers.length === 0 && unlisted.length === 0) {
    return section(
      <SettingsRow
        title={<T>No MCP servers found</T>}
        // Coder: only the carried agents' configs are read.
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

  return section(
    <div className="@container/tools-table">
      <div className={AGENT_GRID}>
        <div
          aria-hidden
          className={cn(
            "hidden border-b border-border/50 px-4 py-2 text-xs font-normal text-muted-foreground/75 first:rounded-t-xl @min-[42rem]/tools-table:grid @min-[42rem]/tools-table:items-center",
            SUBGRID_ROW,
          )}
        >
          <span>
            <T context="table column heading for MCP server name">Server</T>
          </span>
          <span>
            <T context="table column heading for MCP server URL or command">Address or command</T>
          </span>
          <span>
            <T context="table column heading for which agents configure an MCP server">From</T>
          </span>
          <span />
        </div>
        {servers.map((server, index) => {
          const added = isAgentMcpServerInT3(server, configs);
          const unsupported = server.transport === undefined;
          const off = isOff(server.name);
          const quiet = added || unsupported || off;
          const compactSources = formatAgentSourcesCompact(server.sources);
          const detailSources = formatAgentSourcesDetail(server.sources);
          const summary =
            server.transport === undefined
              ? undefined
              : mcpServerTransportSummary(server.transport);
          return (
            <div
              key={`${server.name}\n${server.sources.map((source) => `${source.file}:${source.project ?? ""}`).join("\n")}`}
              className={cn(
                "grid min-h-10.5 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-4 py-2 transition-colors last:rounded-b-xl hover:bg-muted/25 @min-[42rem]/tools-table:py-1.5",
                SUBGRID_ROW,
                index > 0 ? "border-t border-border/50" : "@max-[42rem]/tools-table:rounded-t-xl",
              )}
            >
              <div className="min-w-0">
                <McpServerTitle
                  name={server.name}
                  icon={server.icon}
                  command={server.transport?.type === "stdio"}
                  dimmed={quiet}
                />
              </div>

              <div className="col-start-1 row-start-2 min-w-0 @min-[42rem]/tools-table:col-start-2 @min-[42rem]/tools-table:row-start-1">
                {summary !== undefined ? (
                  <ServerAddressText summary={summary} />
                ) : server.unsupported === "sse" ? (
                  <span className="block truncate text-xs leading-5 text-muted-foreground">
                    <T>SSE transport</T>
                  </span>
                ) : null}
              </div>

              <div className="col-start-1 row-start-3 min-w-0 @min-[42rem]/tools-table:col-start-3 @min-[42rem]/tools-table:row-start-1">
                <SharedTooltipTrigger
                  render={
                    <span
                      tabIndex={0}
                      className="inline-flex max-w-full cursor-default items-center gap-1.5 rounded-xs text-xs leading-5 text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                  }
                  label={detailSources}
                  className="whitespace-pre-line"
                >
                  <AgentIcons sources={server.sources} dimmed={quiet} />
                  <span className="truncate">{compactSources}</span>
                </SharedTooltipTrigger>
              </div>

              <div className="col-start-2 row-span-3 row-start-1 flex items-center justify-end @min-[42rem]/tools-table:col-start-4 @min-[42rem]/tools-table:row-span-1">
                {off ? (
                  turnedOff(server.name)
                ) : added ? (
                  <SharedTooltipTrigger
                    render={
                      <span className="inline-flex cursor-default items-center gap-1 text-xs leading-5 text-muted-foreground" />
                    }
                    label={gt`Already in T3 Coder.`}
                  >
                    <CheckIcon aria-hidden className="size-3.5 shrink-0" />
                    <T context="agent MCP server already added to T3 Coder">Added</T>
                  </SharedTooltipTrigger>
                ) : unsupported ? (
                  <SharedTooltipTrigger
                    render={
                      <span
                        tabIndex={0}
                        className="inline-flex cursor-default items-center gap-1.5 rounded-xs text-xs leading-5 text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      />
                    }
                    label={gt`Uses SSE, which T3 Coder doesn't support.`}
                  >
                    <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
                    <T context="agent MCP server uses unsupported transport">Unsupported</T>
                  </SharedTooltipTrigger>
                ) : (
                  <EditControl disabledReason={editDisabledReason}>
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={gt`Add ${{ server: server.name }} to T3 Coder`}
                      disabled={!canAdd}
                      onClick={() => onImport(server, suggestMcpServerName(server.name, names))}
                    >
                      <T context="verb, adds an agent's MCP server to T3 Coder">Add</T>
                    </Button>
                  </EditControl>
                )}
              </div>
            </div>
          );
        })}
        {unlisted.map((name, index) => (
          <div
            key={`off:${name}`}
            className={cn(
              "grid min-h-10.5 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-2 last:rounded-b-xl @min-[42rem]/tools-table:py-1.5",
              SUBGRID_ROW,
              servers.length + index > 0
                ? "border-t border-border/50"
                : "@max-[42rem]/tools-table:rounded-t-xl",
            )}
          >
            <div className="min-w-0">
              <McpServerTitle name={name} icon={undefined} command={false} dimmed />
            </div>
            <div className="col-start-2 row-start-1 flex items-center justify-end @min-[42rem]/tools-table:col-start-4">
              {turnedOff(name)}
            </div>
          </div>
        ))}
      </div>
    </div>,
    filter,
  );
}

/** A server's name with its icon: the one it advertises or its site's, else what kind it is. */
function McpServerTitle({
  name,
  icon,
  command,
  dimmed = false,
}: {
  readonly name: string;
  readonly icon: string | undefined;
  readonly command: boolean;
  readonly dimmed?: boolean;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <McpServerIcon
        icon={icon}
        command={command}
        className={cn("size-4", dimmed && "opacity-55")}
      />
      <SharedTooltipTrigger
        render={
          <span
            className={cn(
              "min-w-0 truncate text-sm leading-5 font-medium",
              dimmed ? "text-muted-foreground" : "text-foreground",
            )}
          />
        }
        label={name}
        align="start"
      >
        {name}
      </SharedTooltipTrigger>
    </span>
  );
}

/** The agents whose configs name a server, once each; their names follow in the text. */
function AgentIcons({
  sources,
  dimmed = false,
}: {
  readonly sources: ReadonlyArray<AgentMcpServerSource>;
  readonly dimmed?: boolean;
}) {
  const agents = [...new Map(sources.map((source) => [source.driver, source])).values()];
  return (
    <span
      aria-hidden
      className={cn("inline-flex shrink-0 items-center gap-1", dimmed && "opacity-60")}
    >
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
