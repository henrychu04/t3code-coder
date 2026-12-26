import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";

import { useEnvironment } from "../state/environments";
import { buildThreadRouteParams } from "../threadRoutes";

/**
 * Coder: stands in for upstream's `useLinkedThreadOpener` (#39406). A task delegated to a linked
 * workspace opens there when this browser is connected to it; upstream's read-only view of a
 * linked environment's thread is not carried, so otherwise nothing opens.
 */
export function useRemoteThreadOpener(
  thread: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | undefined,
): { readonly mode: "direct" | "linked"; readonly open: () => void } | null {
  const navigate = useNavigate();
  const environment = useEnvironment(thread?.environmentId ?? null);
  if (thread === undefined || environment === null) return null;
  return {
    mode: "direct",
    open: () =>
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.threadId)),
      }),
  };
}
