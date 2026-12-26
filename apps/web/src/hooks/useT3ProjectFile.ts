import { useAtomValue, useAtomRefresh } from "@effect/atom-react";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectGetConfigResult } from "@t3tools/contracts/t3ProjectFile";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { projectEnvironment } from "../state/projects";
const empty = Atom.make(
  AsyncResult.success<ProjectGetConfigResult>({ status: "missing", file: null }),
);
export function useT3ProjectFile(
  target: { environmentId: EnvironmentId; projectId?: ProjectId | null | undefined } | null,
) {
  const atom = target?.projectId
    ? projectEnvironment.getConfig({
        environmentId: target.environmentId,
        input: { projectId: target.projectId },
      })
    : empty;
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const data =
    result._tag === "Failure"
      ? { status: "unavailable" as const, file: null }
      : Option.getOrNull(AsyncResult.value(result));
  return { status: data?.status ?? "loading", file: data?.file ?? null, refresh };
}
export async function getT3ProjectFile(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  signal?: AbortSignal,
) {
  const result = await executeAtomQuery(
    appAtomRegistry,
    projectEnvironment.getConfig({ environmentId, input: { projectId } }),
    {
      refresh: true,
      reportDefect: false,
      reportFailure: false,
      // Optional repository metadata must not block draft creation during reconnect.
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(5_000)])
        : AbortSignal.timeout(5_000),
    },
  );
  return result._tag === "Success" && result.value.status === "valid" ? result.value.file : null;
}

/**
 * The project's t3.json from an earlier read, or `undefined` when none has loaded yet. Coder:
 * upstream's `peekT3ProjectFile` (#41070) reads the file query; this reads the helper's
 * project-config query that `getT3ProjectFile` refreshes.
 */
export function peekT3ProjectFile(
  environmentId: EnvironmentId,
  projectId: ProjectId,
): ProjectGetConfigResult["file"] | undefined {
  const result = appAtomRegistry.get(
    projectEnvironment.getConfig({ environmentId, input: { projectId } }),
  );
  if (!AsyncResult.isSuccess(result)) return undefined;
  return result.value.status === "valid" ? result.value.file : null;
}
