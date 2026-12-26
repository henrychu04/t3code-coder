import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentSessionAtoms } from "@t3tools/client-runtime/state/session";
import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

export const environmentSession = createEnvironmentSessionAtoms(connectionAtomRuntime);

// Coder: Coder authenticates the workspace owner and T3 Coder has no environment auth, so the
// connected workspace grants every scope. Upstream's scope gates keep their call sites and pass.
export function useEnvironmentScope(
  environmentId: EnvironmentId | null,
  _scope: AuthEnvironmentScope,
): boolean {
  return environmentId !== null;
}

export function useEnvironmentsWithScope(
  environments: ReadonlyArray<{ readonly environmentId: EnvironmentId }>,
  _scope: AuthEnvironmentScope,
): ReadonlySet<EnvironmentId> {
  return new Set(environments.map((environment) => environment.environmentId));
}

export function readEnvironmentScope(
  _environmentId: EnvironmentId,
  _scope: AuthEnvironmentScope,
): boolean {
  return true;
}

/**
 * Coder: there are no client sessions; the workspace owner is the only person, so workflow
 * answers carry no answering session and none reads as someone else's.
 */
export function useEnvironmentSessionId(_environmentId: EnvironmentId | null): string | null {
  return null;
}

/** Coder: no session scopes, so no scope is ever denied (see `useEnvironmentScope`). */
export function useEnvironmentScopeDenied(
  _environmentId: EnvironmentId | null,
  _scope: AuthEnvironmentScope,
): boolean {
  return false;
}

export function readEnvironmentScopeDenied(
  _environmentId: EnvironmentId,
  _scope: AuthEnvironmentScope,
): boolean {
  return false;
}

const EMPTY_PREPARED_CONNECTION_ATOM = Atom.make(Option.none()).pipe(
  Atom.withLabel("web-prepared-connection:empty"),
);

export function usePreparedConnection(environmentId: EnvironmentId | null) {
  return useAtomValue(
    environmentId === null
      ? EMPTY_PREPARED_CONNECTION_ATOM
      : environmentSession.preparedConnectionValueAtom(environmentId),
  );
}

export function readPreparedConnection(environmentId: EnvironmentId) {
  return Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
  );
}
