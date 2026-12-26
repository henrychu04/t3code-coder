import { createFilesystemEnvironmentAtoms } from "@t3tools/client-runtime/state/filesystem";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-react";

import { connectionAtomRuntime } from "../connection/runtime";
import { useMessages } from "gt-react";
import type { MessageResolver } from "../i18n/messages";

export const filesystemEnvironment = createFilesystemEnvironmentAtoms(connectionAtomRuntime);

// Coder: the workspace owner always holds the filesystem read scope (see `useEnvironmentScope`).
export function useFilesystemReadAccess(
  environmentId: EnvironmentId | null,
  providedResolve?: MessageResolver,
) {
  const currentMessages = useMessages();
  const resolve = providedResolve ?? currentMessages;
  return environmentId === null
    ? {
        canReadFiles: false,
        isPending: false,
        error: resolve(msg("This environment is not connected.")),
      }
    : { canReadFiles: true, isPending: false, error: null };
}
