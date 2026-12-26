// Coder: only the native session list and import are carried, for Kilo Code. Logout and agent
// provider configuration are account and provider management; session deletion is not carried
// because Kilo Code advertises no `session/delete`.
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  canImportAcpSession,
  createAcpSessionList,
  EMPTY_ACP_SESSION_LIST,
  needsAcpSessionImport,
} from "@t3tools/client-runtime/acp-sessions";
import type { AcpRegistrySession } from "@t3tools/contracts/acpRegistry";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { useEnvironmentScope, readEnvironmentScope } from "~/state/session";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { msg, useGT, useMessages, type M } from "gt-react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";

interface AcpSessionProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}

function reportFailure(title: string, result: AtomCommandResult<unknown, unknown>, m: M) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  toastManager.add({
    type: "error",
    title,
    description:
      error instanceof Error
        ? (thrownErrorMessage(error, m) ?? error.message)
        : m(msg("The ACP operation failed.")),
  });
}

const NO_SUBSCRIPTION = () => () => {};
const NO_SESSIONS = () => EMPTY_ACP_SESSION_LIST;

interface AcpSessionManagementProps {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider;
  readonly projects: ReadonlyArray<AcpSessionProject>;
  readonly readOnly: boolean;
}

export function AcpSessionManagementSection(props: AcpSessionManagementProps) {
  const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | null>(null);
  const projectId =
    props.projects.find((project) => project.id === selectedProjectId)?.id ??
    props.projects[0]?.id ??
    null;
  if (selectedProjectId !== projectId) setSelectedProjectId(projectId);

  return (
    <InstanceSessionManagement
      key={JSON.stringify([props.environmentId, props.instanceId])}
      {...props}
      projectId={projectId}
      onProjectChange={setSelectedProjectId}
    />
  );
}

function InstanceSessionManagement(
  props: AcpSessionManagementProps & {
    readonly projectId: ProjectId | null;
    readonly onProjectChange: (projectId: ProjectId) => void;
  },
) {
  const m = useMessages();
  const gt = useGT();
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const canRead = useEnvironmentScope(props.environmentId, AuthOrchestrationReadScope);
  const { projectId } = props;
  const selectedProject = props.projects.find((project) => project.id === projectId);
  const projectGeneration = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Late continuations must not act on a replaced project scope.
  useLayoutEffect(() => {
    return () => {
      projectGeneration.current += 1;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Retiring a project invalidates its pending operations even when the instance stays mounted.
  }, [projectId]);
  const createList = () =>
    projectId === null
      ? null
      : createAcpSessionList({
          environmentId: props.environmentId,
          instanceId: props.instanceId,
          projectId,
        });
  const [list, setList] = useState(createList);
  const { sessions, nextCursor, loading, importingId } = useSyncExternalStore(
    list?.subscribe ?? NO_SUBSCRIPTION,
    list?.getState ?? NO_SESSIONS,
  );
  const [previousProjectId, setPreviousProjectId] = useState(projectId);
  if (previousProjectId !== projectId) {
    setPreviousProjectId(projectId);
    setList(createList);
  }
  const listSessions = useAtomCommand(serverEnvironment.listAcpRegistrySessions, {
    reportFailure: false,
  });
  const importSession = useAtomCommand(serverEnvironment.importAcpRegistrySession, {
    reportFailure: false,
  });
  const canList = props.provider.nativeSessions?.canList === true;
  const canImport = canImportAcpSession(props.provider);
  const projectOperationPending = loading || importingId !== null;

  if (!canList) return null;

  const loadSessions = async (cursor?: string) => {
    const generation = projectGeneration.current;
    const result = await list?.load(listSessions, cursor);
    if (result && generation === projectGeneration.current) {
      reportFailure(gt`Could not list ACP sessions`, result, m);
    }
  };

  const importNativeSession = async (session: AcpRegistrySession) => {
    const generation = projectGeneration.current;
    if (!readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope)) return;
    const result = await list?.importSession(session, importSession);
    if (!result || generation !== projectGeneration.current) return;
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: result.value.imported ? gt`ACP session imported` : gt`ACP session already imported`,
      });
    }
    reportFailure(gt`Could not import ACP session`, result, m);
  };

  return (
    <div className="grid gap-3">
      <SettingsRow
        title={gt`Native sessions`}
        description={gt`Resume agent-owned conversations as T3 threads.`}
        status={
          canList && props.projects.length === 0
            ? gt`Add a project before importing sessions.`
            : undefined
        }
        control={
          <div className="flex flex-wrap items-center gap-2">
            {canList && props.projects.length > 0 ? (
              <>
                <Select
                  value={projectId ?? ""}
                  disabled={!canRead || projectOperationPending}
                  onValueChange={(value) => {
                    if (value === null) return;
                    props.onProjectChange(value as ProjectId);
                  }}
                >
                  <SelectTrigger
                    aria-label={gt`Project for ACP sessions`}
                    className="w-40"
                    size="sm"
                  >
                    <SelectValue
                      dir={selectedProject ? textDirection(selectedProject.title) : undefined}
                    >
                      {selectedProject?.title}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {props.projects.map((project) => (
                      <SelectItem key={project.id} value={project.id} label={project.title}>
                        <span dir={textDirection(project.title)}>{project.title}</span>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!canRead || loading || projectId === null}
                  onClick={() => void loadSessions()}
                >
                  {loading ? gt`Loading` : sessions.length === 0 ? gt`List sessions` : gt`Refresh`}
                </Button>
              </>
            ) : null}
          </div>
        }
      >
        {canList && (sessions.length > 0 || nextCursor !== null) ? (
          <>
            {sessions.length > 0 ? (
              <div className="divide-y divide-border/60 border-y border-border/60">
                {sessions.map((session) => (
                  <div
                    key={session.sessionId}
                    className="flex min-w-0 items-center justify-between gap-3 py-2"
                  >
                    <div className="min-w-0">
                      <p dir="auto" className="truncate text-xs text-foreground">
                        {session.title ?? session.sessionId}
                      </p>
                      <code className="block truncate text-3xs text-muted-foreground">
                        {session.sessionId}
                      </code>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost-muted"
                        disabled={
                          !canOperate ||
                          !canImport ||
                          !needsAcpSessionImport(session) ||
                          importingId !== null
                        }
                        onClick={() => void importNativeSession(session)}
                      >
                        {!needsAcpSessionImport(session)
                          ? gt`Imported`
                          : importingId === session.sessionId
                            ? gt`Importing`
                            : gt({ context: "verb" })`Import`}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}

            {nextCursor !== null ? (
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                className="w-fit"
                disabled={!canRead || loading}
                onClick={() => void loadSessions(nextCursor)}
              >
                {loading ? gt`Loading` : gt`Load more`}
              </Button>
            ) : null}
          </>
        ) : null}
      </SettingsRow>
    </div>
  );
}
