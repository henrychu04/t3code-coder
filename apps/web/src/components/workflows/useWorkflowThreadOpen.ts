import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { useEnvironmentLabel } from "../../state/environments";

/**
 * Coder: no linked-thread relay (#39406 is cut), so a thread opens only through this client's own
 * connection; one on an environment it does not know is unavailable.
 */
export type WorkflowThreadOpen = "direct" | "unavailable";

/**
 * How this client opens an agent's thread on `environmentId` from a run on `viaEnvironmentId`:
 * its own connection, else not at all.
 */
export function useWorkflowThreadOpen(
  viaEnvironmentId: EnvironmentId,
  environmentId: EnvironmentId,
): { readonly open: WorkflowThreadOpen; readonly label: string | null } {
  const ownLabel = useEnvironmentLabel(environmentId);
  const open = environmentId === viaEnvironmentId || ownLabel !== null ? "direct" : "unavailable";
  return { open, label: ownLabel };
}
